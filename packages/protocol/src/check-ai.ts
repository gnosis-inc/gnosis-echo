import { AI_APIS, AI_ENDPOINTS, AI_UNAVAILABLE, aiBasePath, aiInfoProblem, aiSdkBasePath, type AiApi, type AiInfo } from './ai';
import type { CheckResult } from './check';

export type AiCheckOptions = {
  /** token のユーザーが所属し、AI の契約があるワークスペース */
  workspace: string;
  /** 所属していないユーザーのトークン。省けば CheckOptions.otherToken */
  outsiderToken?: string;
  /** token のユーザーが所属し、AI の契約が無い（か上限に達した）ワークスペース。あれば 403 not_available も確かめる */
  unavailableWorkspace?: string;
  /**
   * true なら、api ごとに最初のモデルへ短い要求（max_tokens 16）をふつうとストリームで 1 回ずつ送る。
   * モデルの費用がかかり、ワークスペースの使用量に数えられる。省けばモデルを呼ぶ検査は飛ばす
   */
  call?: boolean;
};
type Call = (path: string, init?: RequestInit & { token?: string | null }) => Promise<Response>;

/** モデルを呼ばずに済む検査を先に行い、call のときだけ本物を 1 回ずつ呼ぶ */
export async function checkAi(o: AiCheckOptions, call: Call, otherToken?: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const record = (id: string, ok: boolean, detail: string) => results.push({ id: `ai.${id}`, ok, detail });
  const skip = (id: string, detail: string) => results.push({ id: `ai.${id}`, ok: true, skipped: true, detail });
  const json = async (r: Response): Promise<any> => r.json().catch(() => null);
  const get = (workspace: string, token?: string | null) => call(aiBasePath(workspace), { token, signal: AbortSignal.timeout(10_000) });
  const post = (workspace: string, api: AiApi, body: unknown, token?: string | null, timeout = 10_000) =>
    call(aiSdkBasePath(workspace, api) + AI_ENDPOINTS[api], {
      method: 'POST', token, signal: AbortSignal.timeout(timeout),
      headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const ask = (model: string, stream: boolean) => ({ model, max_tokens: 16, stream, messages: [{ role: 'user', content: 'Reply with OK.' }] });

  {
    const r = await get(o.workspace, null);
    record('auth', r.status === 401 && (await json(r))?.error === 'unauthorized', `トークン無しで GET → ${r.status}（401 unauthorized であること）`);
  }
  const outsider = o.outsiderToken ?? otherToken;
  if (outsider) {
    const g = await get(o.workspace, outsider);
    const p = await post(o.workspace, 'anthropic', ask('echo-check', false), outsider);
    record('membership', g.status === 404 && p.status === 404, `所属していない人が GET → ${g.status}・POST → ${p.status}（どちらも 404 であること）`);
  } else skip('membership', '所属していない人のトークンが無いので飛ばす');

  const r = await get(o.workspace);
  const info: AiInfo | null = r.status === 200 ? await json(r) : null;
  const problem = info ? aiInfoProblem(info) : `status ${r.status}`;
  const noStore = /no-store/i.test(r.headers.get('cache-control') ?? '');
  record('info', !problem && info!.models.length > 0 && noStore, `GET → ${r.status}・${problem ?? (info!.models.length ? `モデル ${info!.models.map((m) => m.id).join(', ')}` : 'モデルが 0 件')}・Cache-Control ${noStore ? 'no-store' : '無し'}`);
  if (problem || !info) return results;

  for (const api of AI_APIS) {
    {
      const x = await post(o.workspace, api, ask('echo-check', false), null);
      record(`${api}.auth`, x.status === 401, `トークン無しで POST → ${x.status}（401 であること）`);
    }
    {
      const x = await post(o.workspace, api, ask('echo-check-no-such-model', false));
      const b = await json(x);
      record(`${api}.unknown-model`, x.status === 400 && b?.error === 'bad_request', `知らないモデルで POST → ${x.status}・${b?.error ?? '本文なし'}（400 bad_request であること。上流に送らない）`);
    }
    {
      const x = await post(o.workspace, api, '[]');
      record(`${api}.bad-body`, x.status === 400, `object でない本文で POST → ${x.status}（400 であること）`);
    }
    const other = info.models.find((m) => m.api !== api);
    if (other) {
      const x = await post(o.workspace, api, ask(other.id, false));
      record(`${api}.wrong-api`, x.status === 400, `${other.api} のモデル ${other.id} を ${api} の口に送る → ${x.status}（400 であること）`);
    } else skip(`${api}.wrong-api`, 'ほかの話し方のモデルが無いので飛ばす');
  }

  if (o.unavailableWorkspace) {
    const g = await get(o.unavailableWorkspace);
    const gb = await json(g);
    const p = await post(o.unavailableWorkspace, 'anthropic', ask(info.models[0].id, false));
    const pb = await json(p);
    const ok = (s: number, b: any) => s === 403 && b?.error === 'not_available' && AI_UNAVAILABLE.includes(b?.detail);
    record('unavailable', ok(g.status, gb) && ok(p.status, pb), `契約の無いワークスペースで GET → ${g.status} ${gb?.detail ?? ''}・POST → ${p.status} ${pb?.detail ?? ''}（403 not_available・${AI_UNAVAILABLE.join(' / ')} であること）`);
  } else skip('unavailable', 'unavailableWorkspace が無いので飛ばす');

  if (!o.call) {
    skip('call', 'call が無いのでモデルを呼ばない');
    return results;
  }
  for (const api of AI_APIS) {
    const model = info.models.find((m) => m.api === api);
    if (!model) {
      skip(`${api}.call`, `${api} のモデルが無いので飛ばす`);
      continue;
    }
    {
      const x = await post(o.workspace, api, ask(model.id, false), undefined, 60_000);
      const b = await json(x);
      const shape = api === 'anthropic' ? b?.type === 'message' && Array.isArray(b?.content) : Array.isArray(b?.choices);
      record(`${api}.call`, x.status === 200 && shape, `${model.id} に短い要求 → ${x.status}（200 で提供元の形のまま返ること）`);
    }
    {
      const x = await post(o.workspace, api, ask(model.id, true), undefined, 60_000);
      const text = x.status === 200 ? await x.text().catch(() => '') : '';
      const sse = /text\/event-stream/i.test(x.headers.get('content-type') ?? '');
      const done = api === 'anthropic' ? text.includes('message_stop') : text.includes('[DONE]');
      record(`${api}.stream`, x.status === 200 && sse && done, `${model.id} にストリームで要求 → ${x.status}・${sse ? 'text/event-stream' : 'event-stream でない'}・${done ? '終わりまで届いた' : '終わりが無い'}`);
    }
  }
  {
    const x = await get(o.workspace);
    const after: AiInfo | null = x.status === 200 ? await json(x) : null;
    record('usage', Boolean(after) && after!.usage.used >= info.usage.used, `呼んだあとの使用量 ${info.usage.used} → ${after?.usage.used ?? '読めない'}（減らないこと）`);
  }
  return results;
}
