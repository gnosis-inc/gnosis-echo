import { checkAi, type AiCheckOptions } from './check-ai';
import { checkCodeReview, type CodeReviewCheckOptions } from './check-code-review';
import { checkMail, type MailCheckOptions } from './check-mail';
import { DELETE_REASONS, DELETION_SEQ, DISCOVERY_PATH, creditsProblem, RUN_STATES, WORKSPACE_CONTRACTS, RUN_TOKEN_PREFIX, VAULT_TOKEN_PREFIX, runResultProblem, type Discovery, type RunStatus, type RunTokenCreated, type VaultTokenCreated } from './spec';

/**
 * 適合テスト。どのサーバーにも当てて、約束ごとどおりに振る舞うかを確かめる。
 * 自前のサーバーを作る人にとっては実質の仕様書で、gnosis のサーバーも CI で同じものを通す。
 *
 * 書き込みは箱の中の echo-check/<乱数>/ の下だけで行い、終わったら消す。
 * webhook は project があるときだけ確かめる。実行トークンを 1 つ作って（終わったら取り消す）、タグ echo-check で実行を 1 つ始める
 * （合うテストが無ければ no_tests で終わる）。
 * workspaces / workspace-blobs は申告していれば確かめる。箱の出し入れは workspace があるときだけで、echo-check/<乱数>/ の下に追記し、
 * 終わったら消す（ワークスペースの箱は追記だけなので、消した跡はワークスペースに残る）。
 * credits は申告していて workspace があれば、残りと内訳を読むだけ（gnosis のサーバーは初めて読んだワークスペースにお試しの分を足す）。
 * vault-tokens は申告していれば確かめる。トークンを 1 つ作り（終わったら取り消す）、vault/ci/echo-check/ と vault/ci/echo-other/ の下だけを読み書きする。
 */
export type CheckOptions = {
  /** サーバーの URL（末尾の / は有っても無くても） */
  url: string;
  /** サインインしたユーザーのアクセストークン（Bearer に付けるもの） */
  token: string;
  /** 別のユーザーのトークン。あれば、他人の箱が見えないことも確かめる */
  otherToken?: string;
  /**
   * token のユーザーが所属し、書ける（契約がある）ワークスペースの id。あれば workspace-blobs の出し入れも確かめる。
   * 検査専用のワークスペースを渡すこと（消した跡が残る）
   */
  workspace?: string;
  /**
   * workspace の管理者ではないメンバー（token とは別のユーザー）のトークン。あれば、他人が書いたものを消せないことも確かめる。
   * 省けば codeReview.memberToken（codeReview.workspace が同じとき）を使う
   */
  memberToken?: string;
  /** サーバーに登録してあるプロジェクトの id（token のユーザーのもの）。あれば webhook も確かめる */
  project?: string;
  /** 同じユーザーの、サーバーで回せない（契約など）プロジェクトの id。あれば、始めるのが 403 not_available になることも確かめる */
  unavailableProject?: string;
  /** webhook で始めた実行が終わるのを待つ上限（ミリ秒。既定 60 秒）。終わらなければ結果の検査は落ちる */
  waitMs?: number;
  /** 検査専用 workspace。code-review.md の前提と副作用を確認すること。 */
  codeReview?: CodeReviewCheckOptions;
  /** echo-mail（README の「echo-mail」）。契約のある検査用ワークスペース。読むだけで、アドレスや預かり物は変えない */
  mail?: MailCheckOptions;
  /** AI の受付（ai.md）。call を付けたときだけモデルを呼ぶ（費用がかかる） */
  ai?: AiCheckOptions;
  fetch?: typeof fetch;
};

export type CheckResult = { id: string; ok: boolean; detail: string; skipped?: boolean };

export async function checkServer(o: CheckOptions): Promise<CheckResult[]> {
  const base = o.url.replace(/\/+$/, '');
  const f = o.fetch ?? fetch;
  const results: CheckResult[] = [];
  const record = (id: string, ok: boolean, detail: string) => {
    results.push({ id, ok, detail });
    return ok;
  };
  const skip = (id: string, detail: string) => results.push({ id, ok: true, detail, skipped: true });
  const call = (path: string, init: RequestInit & { token?: string | null } = {}) => {
    const headers = new Headers(init.headers);
    const token = init.token === undefined ? o.token : init.token;
    if (token) headers.set('authorization', `Bearer ${token}`);
    return f(base + path, { ...init, headers });
  };
  const json = async (r: Response): Promise<any> => r.json().catch(() => null);

  // 申告
  let discovery: Discovery | null = null;
  {
    const r = await call(DISCOVERY_PATH, { token: null }).catch(() => null);
    const d = r?.ok ? await json(r) : null;
    if (d && typeof d.protocol === 'number' && Array.isArray(d.features)) discovery = d;
    record('discovery', Boolean(discovery), discovery ? `protocol ${discovery.protocol}・機能 ${discovery.features.join(', ') || '（なし）'}` : `${DISCOVERY_PATH} が { protocol, features } を返さない（${r?.status ?? '接続できない'}）`);
    if (!r) return results;
  }
  {
    const r = await call('/health', { token: null }).catch(() => null);
    record('health', r?.status === 200, `GET /health → ${r?.status ?? '接続できない'}`);
  }

  // サインイン
  {
    const r = await call('/v1/me', { token: null });
    record('auth.missing', r.status === 401 && (await json(r))?.error === 'unauthorized', `トークン無し → ${r.status}`);
  }
  {
    const r = await call('/v1/me', { token: 'not-a-token' });
    record('auth.invalid', r.status === 401, `確かめられないトークン → ${r.status}`);
  }
  const me = await call('/v1/me');
  const meBody = me.ok ? await json(me) : null;
  if (!record('me', typeof meBody?.sub === 'string' && meBody.sub.length > 0, `GET /v1/me → ${me.status}${meBody?.sub ? `（sub ${meBody.sub}）` : ''}`)) {
    return results; // トークンが通らなければ、この先は確かめられない
  }

  if (discovery?.features.includes('blobs')) await checkBlobs();
  else skip('blobs', 'blobs を申告していないので飛ばす');

  if (discovery?.features.includes('workspaces')) await checkWorkspaces();
  else skip('workspaces', 'workspaces を申告していないので飛ばす');
  if (!discovery?.features.includes('workspace-blobs')) skip('workspace-blobs', 'workspace-blobs を申告していないので飛ばす');
  else if (!o.workspace) skip('workspace-blobs', 'workspace が無いので飛ばす');
  else await checkWorkspaceBlobs(o.workspace);

  if (!discovery?.features.includes('credits')) skip('credits', 'credits を申告していないので飛ばす');
  else if (!o.workspace) skip('credits', 'workspace が無いので飛ばす');
  else await checkCredits(o.workspace);

  if (!discovery?.features.includes('webhook')) skip('webhook', 'webhook を申告していないので飛ばす');
  else if (!o.project) skip('webhook', 'project が無いので飛ばす');
  else await checkWebhook(o.project);
  if (!discovery?.features.includes('vault-tokens')) skip('vault-tokens', 'vault-tokens を申告していないので飛ばす');
  else await checkVaultTokens();
  if (!discovery?.features.includes('code-review')) skip('code-review', 'code-review を申告していないので飛ばす');
  else if (!o.codeReview) skip('code-review', 'codeReview が無いので飛ばす');
  else results.push(...await checkCodeReview(o.codeReview, call, meBody.sub));
  if (!discovery?.features.includes('mail')) skip('mail', 'mail を申告していないので飛ばす');
  else if (!o.mail) skip('mail', 'mail が無いので飛ばす');
  else results.push(...await checkMail(o.mail, call, o.otherToken));
  if (!discovery?.features.includes('ai')) skip('ai', 'ai を申告していないので飛ばす');
  else if (!o.ai) skip('ai', 'ai が無いので飛ばす');
  else results.push(...await checkAi(o.ai, call, o.otherToken));
  return results;

  async function checkBlobs() {
    const dir = `echo-check/${Math.random().toString(36).slice(2, 10)}`;
    const name = `${dir}/a.bin`;
    const path = `/v1/blobs/${name}`;
    const body = new Uint8Array([0, 1, 2, 250, 251, 252]);
    const etag = (r: Response) => /^"?(\d+)"?$/.exec(r.headers.get('etag') ?? '')?.[1] ?? null;
    const second = `${dir}/b.bin`;
    let generation: string | null = null;
    let secondGeneration: string | null = null;
    try {
      {
        const r = await call(path, { method: 'PUT', body });
        record('put.precondition', r.status === 428, `世代無しの PUT → ${r.status}（428 であること）`);
      }
      {
        const r = await call(path, { method: 'PUT', body, headers: { 'if-none-match': '*' } });
        const b = r.ok ? await json(r) : null;
        generation = typeof b?.generation === 'string' && /^\d+$/.test(b.generation) && b.generation !== '0' ? b.generation : null;
        record('put.create', Boolean(generation) && etag(r) === generation, `If-None-Match: * で作る → ${r.status}・世代 ${b?.generation ?? '無し'}・ETag ${r.headers.get('etag') ?? '無し'}`);
      }
      if (!generation) return;
      {
        const r = await call(path, { method: 'PUT', body, headers: { 'if-none-match': '*' } });
        record('put.create.conflict', r.status === 412 && (await json(r))?.error === 'conflict', `有るものをもう一度作る → ${r.status}（412 であること）`);
      }
      {
        const r = await call(path);
        const got = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        record('get', Boolean(got) && Buffer.from(got!).equals(Buffer.from(body)) && etag(r) === generation, `GET → ${r.status}・中身 ${got ? (Buffer.from(got).equals(Buffer.from(body)) ? '一致' : '不一致') : '無し'}・ETag ${r.headers.get('etag') ?? '無し'}`);
      }
      {
        const r = await call(`/v1/blobs?prefix=${encodeURIComponent(dir)}`);
        const items: unknown[] = r.ok ? ((await json(r))?.items ?? []) : [];
        const it = items.find((x: any) => x?.name === name) as any;
        record('list', Boolean(it) && it.generation === generation && it.size === body.length && typeof it.updated === 'string', `prefix で一覧 → ${r.status}・${it ? `${name} あり` : `${name} が無い`}`);
      }
      {
        // 一覧の続き: after=<名前> はその名前より後ろだけ
        const r2 = await call(`/v1/blobs/${second}`, { method: 'PUT', body, headers: { 'if-none-match': '*' } });
        secondGeneration = r2.ok ? ((await json(r2))?.generation ?? null) : null;
        const r = await call(`/v1/blobs?prefix=${encodeURIComponent(dir)}&after=${encodeURIComponent(name)}`);
        const names: unknown[] = r.ok ? ((await json(r))?.items ?? []).map((x: any) => x?.name) : [];
        record('list.after', Boolean(secondGeneration) && names.includes(second) && !names.includes(name), `after=${name} で一覧 → ${r.status}・${names.join(', ') || '（空）'}（${second} だけであること）`);
      }
      {
        const r = await call('/v1/usage');
        const u = r.ok ? await json(r) : null;
        const shape = ['bytes', 'limit', 'objects', 'maxObjects'].every((k) => Number.isInteger(u?.[k]) && u[k] >= 0);
        record('usage', shape && u.bytes >= body.length && u.objects >= 2, `GET /v1/usage → ${r.status}・${shape ? `${u.bytes} / ${u.limit || '上限なし'} バイト・${u.objects} / ${u.maxObjects || '上限なし'} 件` : '{ bytes, limit, objects, maxObjects } でない'}`);
      }
      {
        const r = await call(path, { method: 'PUT', body, headers: { 'if-match': `"${generation}9"` } });
        record('put.stale', r.status === 412, `古い世代で書き換え → ${r.status}（412 であること）`);
      }
      {
        const r = await call(path, { method: 'PUT', body: new Uint8Array([9]), headers: { 'if-match': `"${generation}"` } });
        const b = r.ok ? await json(r) : null;
        const next = typeof b?.generation === 'string' ? b.generation : null;
        record('put.update', r.ok && Boolean(next) && next !== generation, `今の世代で書き換え → ${r.status}・世代 ${generation} → ${next ?? '無し'}`);
        if (next) generation = next;
      }
      {
        const r = await call(`/v1/blobs/${dir}/.hidden`);
        record('name.invalid', r.status === 400 && (await json(r))?.error === 'bad_name', `. で始まる名前 → ${r.status}（400 であること）`);
      }
      if (o.otherToken) {
        const r = await call(path, { token: o.otherToken });
        record('isolation', r.status === 404, `別のユーザーが同じ名前を読む → ${r.status}（404 であること）`);
      } else skip('isolation', '別のユーザーのトークンが無いので飛ばす');
      {
        const r = await call(path, { method: 'DELETE' });
        record('delete.precondition', r.status === 428, `世代無しの DELETE → ${r.status}（428 であること）`);
      }
      {
        const r = await call(path, { method: 'DELETE', headers: { 'if-match': `"${generation}9"` } });
        record('delete.stale', r.status === 412, `古い世代で消す → ${r.status}（412 であること）`);
      }
      {
        const r = await call(path, { method: 'DELETE', headers: { 'if-match': `"${generation}"` } });
        const after = await call(path);
        record('delete', r.status === 204 && after.status === 404, `今の世代で消す → ${r.status}・そのあと GET → ${after.status}`);
        if (r.status === 204) generation = null;
      }
    } finally {
      if (generation) await call(path, { method: 'DELETE', headers: { 'if-match': `"${generation}"` } }).catch(() => {});
      if (secondGeneration) await call(`/v1/blobs/${second}`, { method: 'DELETE', headers: { 'if-match': `"${secondGeneration}"` } }).catch(() => {});
    }
  }

  async function checkWorkspaces() {
    const r = await call('/v1/workspaces');
    const items: any[] | null = r.ok ? ((await json(r))?.items ?? null) : null;
    const shape = Array.isArray(items) && items.every((w) => typeof w?.id === 'string' && w.id && typeof w.name === 'string' && typeof w.role === 'string');
    const mine = o.workspace ? items?.find((w) => w?.id === o.workspace) : undefined;
    record('workspaces.list', shape && (!o.workspace || Boolean(mine)), `GET /v1/workspaces → ${r.status}・${shape ? `${items!.length} 件${o.workspace ? (mine ? `・${o.workspace}（${mine.role}）あり` : `・${o.workspace} が無い`) : ''}` : '{ items: [{ id, name, role }] } でない'}`);
    if (o.otherToken) {
      const other = await call('/v1/workspaces', { token: o.otherToken });
      const theirs: any[] = other.ok ? ((await json(other))?.items ?? []) : [];
      record('workspaces.isolation', other.ok && (!o.workspace || !theirs.some((w) => w?.id === o.workspace)), `別のユーザーの一覧 → ${other.status}${o.workspace ? `・${o.workspace} が${theirs.some((w) => w?.id === o.workspace) ? '見える' : '無い'}（無いこと）` : ''}`);
    } else skip('workspaces.isolation', '別のユーザーのトークンが無いので飛ばす');
  }

  async function checkCredits(ws: string) {
    const path = `/v1/workspaces/${encodeURIComponent(ws)}/credits`;
    const r = await call(path);
    const problem = r.ok ? creditsProblem(await json(r)) : `${r.status}`;
    record('credits.get', problem === null, `GET ${path} → ${r.status}${problem && r.ok ? `・${problem}` : ''}`);
    if (o.otherToken) {
      const other = await call(path, { token: o.otherToken });
      record('credits.isolation', other.status === 404, `所属していないユーザー → ${other.status}（404 であること）`);
    } else skip('credits.isolation', '別のユーザーのトークンが無いので飛ばす');
  }

  async function checkWorkspaceBlobs(ws: string) {
    const root = `/v1/workspaces/${encodeURIComponent(ws)}`;
    const dir = `echo-check/${Math.random().toString(36).slice(2, 10)}`;
    const name = `${dir}/a.bin`;
    const second = `${dir}/b.bin`;
    const theirs = `${dir}/m.bin`;
    const path = (n: string) => `${root}/blobs/${n}`;
    const body = new Uint8Array([3, 1, 4, 1, 5]);
    const etag = (r: Response) => /^"?(\d+)"?$/.exec(r.headers.get('etag') ?? '')?.[1] ?? null;
    const errorOf = async (r: Response) => {
      const b = await json(r);
      return { error: b?.error, detail: b?.detail };
    };
    const member = o.memberToken ?? (o.codeReview && o.codeReview.workspace === ws ? o.codeReview.memberToken : undefined);
    const written = new Map<string, { generation: string; token?: string }>();
    const create = async (n: string, token?: string) => {
      const r = await call(path(n), { method: 'PUT', body, headers: { 'if-none-match': '*' }, ...(token ? { token } : {}) });
      const b = r.ok ? await json(r) : await errorOf(r);
      const gen = r.ok && typeof b?.generation === 'string' && /^\d+$/.test(b.generation) && b.generation !== '0' ? b.generation : null;
      if (gen) written.set(n, { generation: gen, token });
      return { r, b, gen };
    };
    const del = (n: string, generation: string, o2: { token?: string; reason?: string } = {}) =>
      call(`${path(n)}${o2.reason ? `?reason=${encodeURIComponent(o2.reason)}` : ''}`, { method: 'DELETE', headers: { 'if-match': `"${generation}"` }, ...(o2.token ? { token: o2.token } : {}) });
    const deletions = async (q: string) => {
      const r = await call(`${root}/deletions${q}`);
      const b = r.ok ? await json(r) : null;
      return { r, items: Array.isArray(b?.items) ? (b.items as any[]) : null, next: b?.next };
    };
    try {
      {
        const r = await call(path(name), { method: 'PUT', body });
        record('workspace.put.precondition', r.status === 428, `世代無しの PUT → ${r.status}（428 であること）`);
      }
      let generation: string | null;
      {
        const { r, b, gen } = await create(name);
        generation = gen;
        const why = r.status === 403 && b?.error === 'not_available' ? `（契約が無い: ${b.detail ?? ''}。書けるワークスペースを渡すこと）` : '';
        record('workspace.put.create', Boolean(gen) && etag(r) === gen, `If-None-Match: * で作る → ${r.status}・世代 ${gen ?? '無し'}・ETag ${r.headers.get('etag') ?? '無し'}${why}`);
      }
      if (!generation) return;
      {
        const r = await call(path(name), { method: 'PUT', body, headers: { 'if-none-match': '*' } });
        record('workspace.put.create.conflict', r.status === 412 && (await json(r))?.error === 'conflict', `有るものをもう一度作る → ${r.status}（412 であること）`);
      }
      {
        const r = await call(path(name), { method: 'PUT', body: new Uint8Array([9]), headers: { 'if-match': `"${generation}"` } });
        const e = await errorOf(r);
        record('workspace.put.appendOnly', r.status === 403 && e.error === 'forbidden' && e.detail === 'append_only', `今の世代で書き換え → ${r.status} ${e.error ?? ''}${e.detail ? ` / ${e.detail}` : ''}（403 forbidden / append_only であること）`);
      }
      {
        const r = await call(path(name));
        const got = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        const same = Boolean(got) && Buffer.from(got!).equals(Buffer.from(body));
        record('workspace.get', same && etag(r) === generation, `GET → ${r.status}・中身 ${got ? (same ? '一致' : '不一致') : '無し'}・ETag ${r.headers.get('etag') ?? '無し'}`);
      }
      {
        const r = await call(`${root}/blobs?prefix=${encodeURIComponent(dir)}`);
        const items: any[] = r.ok ? ((await json(r))?.items ?? []) : [];
        const it = items.find((x) => x?.name === name);
        record('workspace.list', Boolean(it) && it.generation === generation && it.size === body.length && typeof it.updated === 'string' && it.by === meBody.sub, `prefix で一覧 → ${r.status}・${it ? `${name} あり・by ${it.by ?? '無し'}（${meBody.sub} であること）` : `${name} が無い`}`);
      }
      {
        const { gen } = await create(second);
        const r = await call(`${root}/blobs?prefix=${encodeURIComponent(dir)}&after=${encodeURIComponent(name)}`);
        const names: unknown[] = r.ok ? ((await json(r))?.items ?? []).map((x: any) => x?.name) : [];
        record('workspace.list.after', Boolean(gen) && names.includes(second) && !names.includes(name), `after=${name} で一覧 → ${r.status}・${names.join(', ') || '（空）'}（${second} だけであること）`);
      }
      {
        const r = await call(`${root}/usage`);
        const u = r.ok ? await json(r) : null;
        const shape = ['bytes', 'limit', 'objects'].every((k) => Number.isInteger(u?.[k]) && u[k] >= 0)
          && WORKSPACE_CONTRACTS.includes(u.contract)
          && (u.plan === undefined || typeof u.plan === 'string')
          && (u.evidenceDays === undefined || (Number.isInteger(u.evidenceDays) && u.evidenceDays >= 0));
        record('workspace.usage', shape && u.bytes >= body.length * 2 && u.objects >= 2 && u.contract !== 'none', `GET usage → ${r.status}・${shape ? `${u.bytes} / ${u.limit || '上限なし'} バイト・${u.objects} 件・契約 ${u.contract}${u.plan ? `（${u.plan}）` : ''}${u.evidenceDays ? `・証拠 ${u.evidenceDays} 日` : ''}` : '{ bytes, limit, objects, contract, plan?, evidenceDays? } でない'}`);
      }
      if (o.otherToken) {
        const token = o.otherToken;
        const tries: Array<[string, string, RequestInit]> = [
          ['GET', path(name), {}],
          ['一覧', `${root}/blobs?prefix=${encodeURIComponent(dir)}`, {}],
          ['PUT', path(`${dir}/x.bin`), { method: 'PUT', body, headers: { 'if-none-match': '*' } }],
          ['DELETE', path(name), { method: 'DELETE', headers: { 'if-match': `"${generation}"` } }],
          ['usage', `${root}/usage`, {}],
          ['deletions', `${root}/deletions`, {}],
        ];
        const got: string[] = [];
        for (const [label, p, init] of tries) {
          const r = await call(p, { ...init, token });
          if (r.ok && label === 'PUT') {
            const g = (await json(r))?.generation;
            if (typeof g === 'string') written.set(`${dir}/x.bin`, { generation: g });
          }
          got.push(`${label} ${r.status}`);
        }
        record('workspace.isolation', got.every((x) => x.endsWith(' 404')), `所属していないユーザー → ${got.join('・')}（すべて 404 であること）`);
      } else skip('workspace.isolation', '別のユーザーのトークンが無いので飛ばす');
      {
        const r = await call(path(name), { method: 'DELETE' });
        record('workspace.delete.precondition', r.status === 428, `世代無しの DELETE → ${r.status}（428 であること）`);
      }
      {
        const r = await call(path(name), { method: 'DELETE', headers: { 'if-match': `"${generation}9"` } });
        record('workspace.delete.stale', r.status === 412, `古い世代で消す → ${r.status}（412 であること）`);
      }
      {
        const r = await del(name, generation, { reason: 'bogus' });
        const e = await errorOf(r);
        record('workspace.delete.reason', r.status === 400 && e.error === 'bad_request', `知らない reason で消す → ${r.status} ${e.error ?? ''}（400 bad_request であること）`);
      }
      if (member) {
        {
          const r = await del(name, generation, { token: member });
          const e = await errorOf(r);
          const still = await call(path(name));
          record('workspace.delete.notWriter', r.status === 403 && e.error === 'forbidden' && e.detail === 'not_writer' && still.ok, `管理者でないメンバーが他人のものを消す → ${r.status} ${e.error ?? ''}${e.detail ? ` / ${e.detail}` : ''}・そのあと GET ${still.status}（403 forbidden / not_writer で残ること）`);
        }
        {
          const { r, gen } = await create(theirs, member);
          const d = gen ? await del(theirs, gen, { token: member }) : null;
          if (d?.status === 204) written.delete(theirs);
          record('workspace.delete.ownByMember', Boolean(gen) && d?.status === 204, `メンバーが自分で書いたものを消す → 作る ${r.status}・消す ${d?.status ?? '－'}（204 であること）`);
        }
      } else {
        skip('workspace.delete.notWriter', '管理者でないメンバーのトークンが無いので飛ばす');
        skip('workspace.delete.ownByMember', '管理者でないメンバーのトークンが無いので飛ばす');
      }
      {
        const r = await del(name, generation);
        const after = await call(path(name));
        if (r.status === 204) written.delete(name);
        record('workspace.delete', r.status === 204 && after.status === 404, `今の世代で消す → ${r.status}・そのあと GET → ${after.status}`);
      }
      const secondGen = written.get(second)?.generation;
      if (secondGen) {
        const r = await del(second, secondGen, { reason: 'quota' });
        if (r.status === 204) written.delete(second);
        record('workspace.delete.quota', r.status === 204, `reason=quota で消す → ${r.status}（204 であること）`);
      }
      {
        const { r, items, next } = await deletions(`?prefix=${encodeURIComponent(dir)}`);
        const shape = Array.isArray(items) && items.every((d) => typeof d?.seq === 'string' && DELETION_SEQ.test(d.seq) && typeof d.name === 'string' && Number.isInteger(d.size) && typeof d.by === 'string' && typeof d.deletedBy === 'string' && typeof d.deletedAt === 'string' && DELETE_REASONS.includes(d.reason));
        const a = items?.find((d) => d?.name === name);
        const b = items?.find((d) => d?.name === second);
        const ordered = Boolean(items) && items!.every((d, i) => i === 0 || items![i - 1].seq < d.seq);
        const ok = shape && ordered && next === undefined
          && a?.by === meBody.sub && a?.deletedBy === meBody.sub && a?.reason === 'deleted' && a?.size === body.length
          && (!secondGen || (b?.reason === 'quota' && b?.deletedBy === meBody.sub))
          && (!member || items!.some((d) => d?.name === theirs && d.deletedBy === d.by && d.by !== meBody.sub));
        record('workspace.deletions', ok, `消した跡 → ${r.status}・${items ? items.map((d) => `${d?.name?.split('/').pop()}（${d?.reason}・${d?.deletedBy === meBody.sub ? '自分' : d?.deletedBy}）`).join('、') || '（空）' : '{ items: [{ seq, name, size, by, deletedBy, deletedAt, reason }] } でない'}`);
        if (a && items!.length > 1) {
          const later = await deletions(`?prefix=${encodeURIComponent(dir)}&after=${a.seq}`);
          const seqs = later.items?.map((d) => d?.seq) ?? [];
          record('workspace.deletions.after', Boolean(later.items) && seqs.length > 0 && seqs.every((x) => x > a.seq), `after=${a.seq} → ${later.r.status}・${seqs.length} 件（それより後ろだけであること）`);
        }
      }
    } finally {
      for (const [n, w] of written) await del(n, w.generation, { token: w.token }).catch(() => null);
    }
  }

  async function checkVaultTokens() {
    const post = (body: unknown, token?: string | null): RequestInit & { token?: string | null } => ({
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      ...(token === undefined ? {} : { token }),
    });
    const revoke = (id: string) => call(`/v1/vault-tokens/${id}`, { method: 'DELETE' }).catch(() => null);
    const name = `vault/ci/echo-check/${Math.random().toString(36).slice(2, 10)}.bin`;
    const other = `vault/ci/echo-other/${Math.random().toString(36).slice(2, 10)}.bin`;
    let created: VaultTokenCreated | null = null;
    let createdId: string | null = null;
    {
      const r = await call('/v1/vault-tokens', post({ box: 'echo-check', label: 'echo-check' }));
      const body = await json(r);
      if (typeof body?.id === 'string') createdId = body.id;
      const b = r.status === 201 ? body : null;
      if (b && typeof b.id === 'string' && typeof b.token === 'string' && b.token.startsWith(VAULT_TOKEN_PREFIX) && b.box === 'echo-check') created = b;
      record('vault.token.create', Boolean(created), `共有を読むトークンを作る → ${r.status}（201・${VAULT_TOKEN_PREFIX}… であること）`);
      if (!created) {
        if (createdId) await revoke(createdId);
        return;
      }
    }
    const token = created.token;
    let generation: string | null = null;
    let otherGeneration: string | null = null;
    try {
      {
        const r = await call('/v1/vault-tokens', post({ box: 'echo-check' }, null));
        record('vault.token.auth', r.status === 401, `サインイン無しでトークンを作る → ${r.status}（401 であること）`);
        const leaked = (await json(r))?.id;
        if (typeof leaked === 'string') await revoke(leaked);
      }
      {
        const r = await call('/v1/vault-tokens', post({ box: 'echo check!' }));
        record('vault.token.bad', r.status === 400, `形の違う box → ${r.status}（400 であること）`);
        const leaked = (await json(r))?.id;
        if (typeof leaked === 'string') await revoke(leaked);
      }
      {
        const r = await call('/v1/vault-tokens');
        const items: any[] = r.ok ? ((await json(r))?.items ?? []) : [];
        const it = items.find((x) => x?.id === created!.id);
        record('vault.token.list', Boolean(it) && !('token' in it), `一覧 → ${r.status}・${it ? (it.token ? 'token が見えてしまう' : '作ったものがある') : '作ったものが無い'}`);
      }
      // サインインのトークンで置いたものを、共有を読むトークンで読む
      const put = await call(`/v1/blobs/${name}`, { method: 'PUT', body: new Uint8Array([7, 8, 9]), headers: { 'if-none-match': '*' } });
      generation = put.ok ? ((await json(put))?.generation ?? null) : null;
      const putOther = await call(`/v1/blobs/${other}`, { method: 'PUT', body: new Uint8Array([1]), headers: { 'if-none-match': '*' } });
      otherGeneration = putOther.ok ? ((await json(putOther))?.generation ?? null) : null;
      {
        const r = await call(`/v1/blobs/${name}`, { token });
        const got = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        record('vault.token.read', Boolean(got) && got!.join(',') === '7,8,9', `トークンで vault/ の中身を読む → ${r.status}`);
      }
      {
        const r = await call(`/v1/blobs?prefix=${encodeURIComponent('vault/ci/echo-check')}`, { token });
        const items: any[] = r.ok ? ((await json(r))?.items ?? []) : [];
        record('vault.token.listBlobs', items.some((x) => x?.name === name), `トークンで vault/ の一覧 → ${r.status}`);
      }
      for (const [id, path, init] of [
        ['vault.token.noWrite', `/v1/blobs/${name}`, { method: 'PUT', body: new Uint8Array([1]), headers: { 'if-match': `"${generation ?? '0'}"` } }],
        ['vault.token.noDelete', `/v1/blobs/${name}`, { method: 'DELETE', headers: { 'if-match': `"${generation ?? '0'}"` } }],
        ['vault.token.noOutside', '/v1/blobs/echo-check/x.bin', {}],
        ['vault.token.noOtherBox', `/v1/blobs/${other}`, {}],
        ['vault.token.noOtherBoxList', `/v1/blobs?prefix=${encodeURIComponent('vault/ci/echo-other')}`, {}],
        ['vault.token.noVaultRest', `/v1/blobs?prefix=${encodeURIComponent('vault')}`, {}],
        ['vault.token.noOutsideList', `/v1/blobs?prefix=${encodeURIComponent('echo-check')}`, {}],
        ['vault.token.noMe', '/v1/me', {}],
        ['vault.token.noManage', '/v1/vault-tokens', {}],
      ] as const) {
        const r = await call(path, { ...(init as RequestInit), token });
        record(id, r.status === 401, `トークンで ${(init as RequestInit).method ?? 'GET'} ${path.split('?')[0]} → ${r.status}（401 であること）`);
      }
      {
        const r = await call(`/v1/vault-tokens/${created.id}`, { method: 'DELETE' });
        const after = await call(`/v1/blobs/${name}`, { token });
        record('vault.token.revoke', r.status === 204 && after.status === 401, `取り消し → ${r.status}・その後に読む → ${after.status}（204 と 401 であること）`);
        if (r.status === 204) createdId = null;
      }
    } finally {
      if (createdId) await revoke(createdId);
      if (generation) await call(`/v1/blobs/${name}`, { method: 'DELETE', headers: { 'if-match': `"${generation}"` } }).catch(() => null);
      if (otherGeneration) await call(`/v1/blobs/${other}`, { method: 'DELETE', headers: { 'if-match': `"${otherGeneration}"` } }).catch(() => null);
    }
  }

  async function checkWebhook(project: string) {
    const jsonInit = (body: unknown, token?: string | null): RequestInit & { token?: string | null } => ({
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      ...(token === undefined ? {} : { token }),
    });
    // 実行トークンを作る（1 時間に 1 回だけ。上限と取り消しを確かめるため）。返事が約束と違っても、id が取れていれば終わりに取り消す
    const revoke = (id: string) => call(`/v1/run-tokens/${id}`, { method: 'DELETE' }).catch(() => null);
    let created: RunTokenCreated | null = null;
    let createdId: string | null = null;
    {
      const r = await call('/v1/run-tokens', jsonInit({ project, label: 'echo-check', limitPerHour: 1 }));
      // 201 以外でも本文は読む。作れてしまっていれば id で取り消す
      const body = await json(r);
      if (typeof body?.id === 'string') createdId = body.id;
      const b = r.status === 201 ? body : null;
      if (b && typeof b.id === 'string' && typeof b.token === 'string' && b.token.startsWith(RUN_TOKEN_PREFIX) && b.project === project && b.limitPerHour === 1) created = b;
      record('webhook.token.create', Boolean(created), `実行トークンを作る → ${r.status}${b?.token ? `・先頭 ${String(b.token).slice(0, RUN_TOKEN_PREFIX.length)}` : ''}（201・${RUN_TOKEN_PREFIX}… であること）`);
      if (!created) {
        if (createdId) await revoke(createdId);
        return;
      }
    }
    const runToken = created.token;
    try {
      {
        const r = await call('/v1/run-tokens', jsonInit({ project }, null));
        record('webhook.token.auth', r.status === 401, `サインイン無しで実行トークンを作る → ${r.status}（401 であること）`);
        const leaked = (await json(r))?.id; // 誤って作れてしまったら（201 以外の返事でも）、それも取り消す
        if (typeof leaked === 'string') await revoke(leaked);
      }
      {
        const r = await call(`/v1/run-tokens?project=${encodeURIComponent(project)}`);
        const items: any[] = r.ok ? ((await json(r))?.items ?? []) : [];
        const it = items.find((x) => x?.id === created!.id);
        record('webhook.token.list', Boolean(it) && !('token' in it), `一覧 → ${r.status}・${it ? (it.token ? 'token が見えてしまう' : '作ったものがある') : '作ったものが無い'}`);
      }
      {
        const r = await call('/v1/me', { token: runToken });
        record('webhook.token.scope', r.status === 401, `実行トークンで /v1/me → ${r.status}（401 であること）`);
      }
      if (discovery?.features.includes('blobs')) {
        const list = await call('/v1/blobs?prefix=echo-check', { token: runToken });
        const one = await call('/v1/blobs/echo-check/a.bin', { token: runToken });
        record('webhook.token.blobs', list.status === 401 && one.status === 401, `実行トークンで blobs を読む → 一覧 ${list.status}・1 件 ${one.status}（401 であること）`);
      } else skip('webhook.token.blobs', 'blobs を申告していないので飛ばす');
      {
        const r = await call('/v1/runs', jsonInit({ tags: ['echo-check'] }, null));
        record('webhook.run.auth', r.status === 401, `トークン無しで始める → ${r.status}（401 であること）`);
      }
      {
        // 400 で断った依頼は回数に数えない約束。上限 1 回のトークンでこの 2 つを先に送り、そのあと正しい依頼が通ることで確かめる
        const r = await call('/v1/runs', jsonInit({ tags: ['echo-check'], url: 'https://example.com' }, runToken));
        const b = await json(r);
        record('webhook.run.reject', r.status === 400 && b?.error === 'bad_request', `知らない項目（url）つきで始める → ${r.status}（400 bad_request であること）`);
      }
      {
        const r = await call('/v1/runs', jsonInit({ tests: ['a'], tags: ['echo-check'] }, runToken));
        record('webhook.run.exclusive', r.status === 400, `tests と tags の両方で始める → ${r.status}（400 であること）`);
      }
      let runId: string | null = null;
      {
        const r = await call('/v1/runs', jsonInit({ tags: ['echo-check'], label: 'echo-check' }, runToken));
        const b = r.status === 202 ? await json(r) : null;
        runId = typeof b?.id === 'string' && b.state === 'queued' ? b.id : null;
        record('webhook.run.start', Boolean(runId), `タグ echo-check で始める → ${r.status}・state ${b?.state ?? '無し'}（202 queued であること。400 の分を数えていれば 429 になる）`);
      }
      if (!runId) return;
      {
        // 終わるまで（上限 waitMs）待ってから形を見る。終わらなければ合格にしない
        // 通信も残り時間で打ち切る（返事が来ない・本文が終わらないサーバーで待ち続けない）
        const deadline = Date.now() + (o.waitMs ?? 60_000);
        let status: number | string = 0;
        let b: RunStatus | null = null;
        for (;;) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          try {
            const r = await call(`/v1/runs/${runId}`, { token: runToken, signal: AbortSignal.timeout(remaining) });
            status = r.status;
            b = r.ok ? await r.json() as RunStatus : null;
          } catch {
            status = '応答なし';
            b = null;
            break;
          }
          if (!b || b.state === 'finished' || b.state === 'rejected') break;
          await new Promise((res) => setTimeout(res, Math.min(1000, Math.max(0, deadline - Date.now()))));
        }
        const shape = Boolean(b) && b!.id === runId && b!.project === project && RUN_STATES.includes(b!.state) && b!.trigger === 'webhook' && b!.host?.kind === 'server' && b!.definition !== null && typeof b!.definition === 'object' && !Array.isArray(b!.definition) && (b!.definition.commit === undefined || typeof b!.definition.commit === 'string') && (b!.definition.branch === undefined || typeof b!.definition.branch === 'string') && Array.isArray(b!.records) && typeof b!.createdAt === 'string';
        const problem = b ? runResultProblem(b) : status === '応答なし' ? 'not finished' : 'no body';
        record('webhook.run.status', shape && !problem, `実行トークンで結果を読む → ${status}・state ${b?.state ?? '無し'}${b?.reason ? `（${b.reason}）` : ''}・result ${b?.result ?? '無し'}・trigger ${b?.trigger ?? '無し'}${problem ? `・${problem === 'not finished' ? '時間内に終わらない' : problem}` : ''}`);
      }
      // サインイン・別ユーザーで読む経路も、通信と本文読み取りを期限で打ち切る
      const readRun = async (token?: string) => {
        try {
          const r = await call(`/v1/runs/${runId}`, { token, signal: AbortSignal.timeout(o.waitMs ?? 60_000) });
          return { status: r.status, body: r.ok ? await r.json() as RunStatus : null };
        } catch {
          return { status: '応答なし', body: null };
        }
      };
      {
        const r = await readRun();
        record('webhook.run.status.user', r.status === 200 && r.body?.id === runId, `サインインのトークンで結果を読む → ${r.status}`);
      }
      if (o.otherToken) {
        const r = await readRun(o.otherToken);
        record('webhook.run.isolation', r.status === 404, `別のユーザーが結果を読む → ${r.status}（404 であること）`);
      } else skip('webhook.run.isolation', '別のユーザーのトークンが無いので飛ばす');
      {
        const r = await call('/v1/runs', jsonInit({ tags: ['echo-check'] }, runToken));
        const retry = r.headers.get('retry-after');
        record('webhook.limit', r.status === 429 && (await json(r))?.error === 'rate_limited' && /^\d+$/.test(retry ?? ''), `上限 1 回のトークンで 2 回目 → ${r.status}・Retry-After ${retry ?? '無し'}（429 rate_limited であること）`);
      }
      {
        const r = await call(`/v1/run-tokens/${created.id}`, { method: 'DELETE' });
        const after = await call('/v1/runs', jsonInit({ tags: ['echo-check'] }, runToken));
        record('webhook.token.revoke', r.status === 204 && after.status === 401, `取り消す → ${r.status}・そのあと始める → ${after.status}（204 と 401 であること）`);
        if (r.status === 204) createdId = null;
      }
    } finally {
      if (createdId) await revoke(createdId);
    }

    // サーバーで回せないプロジェクト（契約など）では、トークンは作れても始められない
    if (!o.unavailableProject) {
      skip('webhook.unavailable', 'unavailableProject が無いので飛ばす');
      return;
    }
    let offId: string | null = null;
    try {
      const r = await call('/v1/run-tokens', jsonInit({ project: o.unavailableProject, label: 'echo-check', limitPerHour: 1 }));
      const made = await json(r); // 201 以外でも本文は読み、作れていれば取り消す
      if (typeof made?.id === 'string') offId = made.id;
      const b = r.status === 201 ? made : null;
      const start = typeof b?.token === 'string' ? await call('/v1/runs', jsonInit({ tags: ['echo-check'] }, b.token)) : null;
      const body = start ? await json(start) : null;
      record('webhook.unavailable', start?.status === 403 && body?.error === 'not_available', `回せないプロジェクトのトークンで始める → ${start?.status ?? `トークンを作れない（${r.status}）`}（403 not_available であること）`);
    } finally {
      if (offId) await revoke(offId);
    }
  }
}
