import { randomUUID } from 'node:crypto';
import { mailInboxProblem, mailMessageListProblem, MAIL_MAX_LIMIT } from './mail';
import type { CheckResult } from './check';

/**
 * echo-mail の適合テスト。契約のある検査用ワークスペースで、読むだけを確かめる。
 * 符号の作り直し・保存期間の変更・全部消すは、使っている人のアドレスや預かり物を変えるので当てない。
 * 受け取り（Worker → サーバー）は運営と Worker の間の約束なので、ここでは確かめない。
 */
export type MailCheckOptions = {
  /** 契約のあるワークスペース（token のユーザーが所属している） */
  workspace: string;
  /** 契約の無いワークスペース（token のユーザーが所属している）。あれば 403 no_contract も確かめる */
  unsubscribedWorkspace?: string;
};
type Call = (path: string, init?: RequestInit & { token?: string | null }) => Promise<Response>;

export async function checkMail(o: MailCheckOptions, call: Call, otherToken?: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const base = (ws: string) => `/v1/workspaces/${encodeURIComponent(ws)}/mail`;
  const json = async (r: Response): Promise<any> => r.json().catch(() => null);
  const record = (id: string, ok: boolean, detail: string) => results.push({ id: `mail.${id}`, ok, detail });
  const skip = (id: string, detail: string) => results.push({ id: `mail.${id}`, ok: true, skipped: true, detail });
  const get = (path: string, token?: string | null) => call(path, { token, signal: AbortSignal.timeout(10_000) });

  {
    const r = await get(`${base(o.workspace)}/inbox`, null);
    record('auth', r.status === 401, `トークン無しで受信箱 → ${r.status}（401）`);
  }
  if (otherToken) {
    const r = await get(`${base(o.workspace)}/messages`, otherToken);
    record('membership', r.status === 404, `所属していない人がメールを読む → ${r.status}（404）`);
  } else skip('membership', 'otherToken が無いので飛ばす');

  const inbox = await get(`${base(o.workspace)}/inbox`);
  const ib = inbox.ok ? await json(inbox) : null;
  const ip = ib ? mailInboxProblem(ib) : `→ ${inbox.status}`;
  record('inbox', inbox.status === 200 && !ip, `受信箱 → ${inbox.status}${ip ? `・${ip}` : `・保存 ${ib.retentionDays} 日`}`);
  if (ib && !ip) {
    const again = await get(`${base(o.workspace)}/inbox`);
    const b2 = again.ok ? await json(again) : null;
    record('inbox.stable', b2?.code === ib.code, `もう一度読んでも同じアドレス → ${again.status}`);
  }

  const list = await get(`${base(o.workspace)}/messages?limit=${MAIL_MAX_LIMIT}`);
  const lb = list.ok ? await json(list) : null;
  const lp = lb ? mailMessageListProblem(lb) : `→ ${list.status}`;
  record('messages', list.status === 200 && !lp, `メールの一覧 → ${list.status}${lp ? `・${lp}` : `・${lb.items.length} 通`}`);
  {
    const since = new Date(Date.now() + 86_400_000).toISOString();
    const r = await get(`${base(o.workspace)}/messages?since=${encodeURIComponent(since)}`);
    const b = r.ok ? await json(r) : null;
    record('messages.since', r.status === 200 && Array.isArray(b?.items) && b.items.length === 0, `明日より後 → ${r.status}・${Array.isArray(b?.items) ? `${b.items.length} 通（0）` : '形が違う'}`);
  }
  for (const [id, query] of [['messages.since.invalid', 'since=yesterday'], ['messages.limit.zero', 'limit=0'], ['messages.limit.over', `limit=${MAIL_MAX_LIMIT + 1}`]] as const) {
    const r = await get(`${base(o.workspace)}/messages?${query}`);
    record(id, r.status === 400 && (await json(r))?.error === 'bad_request', `${query} → ${r.status}（400）`);
  }
  {
    const r = await call(`${base(o.workspace)}/messages/${randomUUID().replace(/-/g, '')}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) });
    record('delete.unknown', r.status === 404, `無いメールを消す → ${r.status}（404）`);
  }
  if (o.unsubscribedWorkspace) {
    for (const path of ['inbox', 'messages']) {
      const r = await get(`${base(o.unsubscribedWorkspace)}/${path}`);
      const b = await json(r);
      record(`no-contract.${path}`, r.status === 403 && b?.error === 'not_available' && b?.detail === 'no_contract', `契約の無いワークスペースの ${path} → ${r.status}・${b?.detail ?? '理由なし'}（403 no_contract）`);
    }
  } else skip('no-contract', 'unsubscribedWorkspace が無いので飛ばす');
  return results;
}
