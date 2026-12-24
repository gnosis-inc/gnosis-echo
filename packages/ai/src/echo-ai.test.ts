import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AiConnection } from './ai-connections.ts';
import { connectionsView, createProvider, listModels, resolveDraft } from './ai-connections.ts';
import { describeAiError } from './ai-provider.ts';
import { answerEcho, chooseEcho, pickDefault, echoAiFetch, echoBaseUrl, echoModelApi, readEchoAi, reconcileEcho, type EchoAiModel, type EchoAiSettings } from './echo-ai.ts';

const MODELS: EchoAiModel[] = [
  { id: 'claude-sonnet-5-5', api: 'anthropic', label: 'Claude Sonnet 5.5' },
  { id: 'claude-opus-5-5', api: 'anthropic', label: 'Claude Opus 5.5' },
  { id: 'gemini-3.5-flash', api: 'openai', label: 'Gemini 3.5 Flash' },
];
const claude: AiConnection = { id: 'c1', label: 'Claude', kind: 'anthropic', apiKey: 'k', model: 'claude-opus-5-5' };
const echoOf = (ws: string, extra: Partial<AiConnection> = {}): AiConnection => ({ id: `echo-${ws}`, label: 'echo', kind: 'echo', apiKey: '', model: 'claude-opus-5-5', workspace: ws, models: MODELS, ...extra });
const apply = (s: EchoAiSettings, patch: EchoAiSettings | null): EchoAiSettings => ({ ...s, ...(patch ?? {}) });

test('接続が無ければ echo を作って既定にし、聞かない。モデルは Opus', () => {
  const r = reconcileEcho({}, 'org_a', { state: 'ok', models: MODELS });
  assert.equal(r.ask, null);
  assert.equal(r.patch?.aiDefaultConnection, 'echo-org_a');
  assert.deepEqual(r.patch?.aiConnections?.map((c) => [c.id, c.kind, c.model, c.workspace]), [['echo-org_a', 'echo', 'claude-opus-5-5', 'org_a']]);
});

test('ほかの接続があれば echo を足し、既定は替えずに 1 回だけ聞く', () => {
  const s: EchoAiSettings = { aiConnections: [claude], aiDefaultConnection: 'c1' };
  const r = reconcileEcho(s, 'org_a', { state: 'ok', models: MODELS });
  assert.equal(r.ask, 'org_a');
  assert.equal(r.patch?.aiDefaultConnection, undefined);
  assert.equal(r.patch?.aiConnections?.length, 2);
  const yes = apply(apply(s, r.patch), answerEcho(apply(s, r.patch), 'org_a', true));
  assert.equal(yes.aiDefaultConnection, 'echo-org_a');
  assert.equal(yes.aiEchoPrevDefault, 'c1');
  // 答えたワークスペースではもう聞かない（今のままを選んだときも）
  const no = apply(s, answerEcho(s, 'org_a', false));
  assert.equal(no.aiDefaultConnection, 'c1');
  assert.equal(reconcileEcho(no, 'org_a', { state: 'ok', models: MODELS }).ask, null);
  // 読み直しても、もう echo があれば聞かない
  assert.equal(reconcileEcho(apply(s, r.patch), 'org_a', { state: 'ok', models: MODELS }).ask, null);
});

test('同じ一覧なら何も書かない。モデルが消えたら選び直し、no_credits の印は消す', () => {
  const s: EchoAiSettings = { aiConnections: [echoOf('org_a')], aiDefaultConnection: 'echo-org_a' };
  assert.equal(reconcileEcho(s, 'org_a', { state: 'ok', models: MODELS }).patch, null);
  const only = [MODELS[2]!];
  const r = reconcileEcho({ aiConnections: [echoOf('org_a', { blocked: 'no_credits' })] }, 'org_a', { state: 'ok', models: only });
  const c = r.patch?.aiConnections?.[0];
  assert.equal(c?.model, 'gemini-3.5-flash');
  assert.equal(c?.blocked, undefined);
});

test('no_credits なら echo は残して印を付ける（既定も替えない）', () => {
  const s: EchoAiSettings = { aiConnections: [claude, echoOf('org_a')], aiDefaultConnection: 'echo-org_a' };
  const r = reconcileEcho(s, 'org_a', { state: 'no_credits' });
  assert.equal(r.reverted, null);
  assert.equal(r.patch?.aiConnections?.find((c) => c.kind === 'echo')?.blocked, 'no_credits');
  assert.equal(r.patch?.aiDefaultConnection, undefined);
});

test('使えなくなったら echo を消し、既定なら前の接続に戻して知らせる', () => {
  const s: EchoAiSettings = { aiConnections: [{ ...claude, id: 'c0', label: 'Other' }, claude, echoOf('org_a')], aiDefaultConnection: 'echo-org_a', aiEchoPrevDefault: 'c1' };
  const r = reconcileEcho(s, 'org_a', { state: 'gone' });
  assert.equal(r.reverted, 'Claude');
  assert.equal(r.patch?.aiDefaultConnection, 'c1');
  assert.deepEqual(r.patch?.aiConnections?.map((c) => c.id), ['c0', 'c1']);
  // 既定でなければ知らせない
  const r2 = reconcileEcho({ ...s, aiDefaultConnection: 'c0' }, 'org_a', { state: 'gone' });
  assert.equal(r2.reverted, null);
  assert.equal(r2.patch?.aiConnections?.length, 2);
  // echo しか無かったら戻す先は無い（空の名前）
  const r3 = reconcileEcho({ aiConnections: [echoOf('org_a')] }, 'org_a', { state: 'gone' });
  assert.equal(r3.reverted, '');
  assert.deepEqual(r3.patch?.aiConnections, []);
});

test('分からない（通信できない）ときは何も変えない', () => {
  const s: EchoAiSettings = { aiConnections: [echoOf('org_a')], aiDefaultConnection: 'echo-org_a' };
  assert.deepEqual(reconcileEcho(s, 'org_a', { state: 'unknown' }), { patch: null, ask: null, reverted: null });
});

test('ワークスペースを替えたら前の echo を消し、既定だったら新しい方を既定にする', () => {
  const s: EchoAiSettings = { aiConnections: [claude, echoOf('org_a')], aiDefaultConnection: 'echo-org_a', aiEchoPrevDefault: 'c1' };
  const r = reconcileEcho(s, 'org_b', { state: 'ok', models: MODELS });
  assert.equal(r.ask, null);
  assert.equal(r.patch?.aiDefaultConnection, 'echo-org_b');
  assert.deepEqual(r.patch?.aiConnections?.map((c) => c.id), ['c1', 'echo-org_b']);
  // 新しい方で使えなければ前の既定へ
  const r2 = reconcileEcho(s, 'org_b', { state: 'gone' });
  assert.equal(r2.patch?.aiDefaultConnection, 'c1');
  assert.equal(r2.reverted, 'Claude');
});

test('既定を echo にするときは前の既定を覚える（echo から echo では上書きしない）', () => {
  assert.deepEqual(chooseEcho({ aiConnections: [claude, echoOf('org_a')], aiDefaultConnection: 'c1' }, 'echo-org_a'), { aiDefaultConnection: 'echo-org_a', aiEchoPrevDefault: 'c1', aiEchoAsked: { org_a: 'yes' } });
  assert.deepEqual(chooseEcho({ aiConnections: [claude, echoOf('org_a')], aiDefaultConnection: 'echo-org_a' }, 'echo-org_a'), { aiDefaultConnection: 'echo-org_a', aiEchoAsked: { org_a: 'yes' } });
});

test('人が既定を選ぶ: echo からほかへ替えたら、サインインし直しても echo へ戻さない', () => {
  const s: EchoAiSettings = { aiConnections: [claude, echoOf('org_a')], aiDefaultConnection: 'echo-org_a', aiEchoAsked: { org_a: 'yes' } };
  const away = pickDefault(s, 'c1');
  assert.deepEqual(away, { aiDefaultConnection: 'c1', aiEchoAsked: { org_a: 'no' } });
  assert.deepEqual(pickDefault({ ...s, aiDefaultConnection: 'c1' }, 'echo-org_a').aiDefaultConnection, 'echo-org_a');
  assert.deepEqual(pickDefault({ aiConnections: [claude, { ...claude, id: 'c2' }], aiDefaultConnection: 'c1' }, 'c2'), { aiDefaultConnection: 'c2' });
});

test('サインアウトで外れた echo は、サインインし直すと選んでいた人には聞かずに既定へ戻る', () => {
  const s: EchoAiSettings = { aiConnections: [claude, echoOf('org_a')], aiDefaultConnection: 'echo-org_a', aiEchoPrevDefault: 'c1', aiEchoAsked: { org_a: 'yes' } };
  const out = apply(s, reconcileEcho(s, null, { state: 'gone' }).patch);
  assert.equal(out.aiDefaultConnection, 'c1');
  const back = reconcileEcho(out, 'org_a', { state: 'ok', models: MODELS });
  assert.equal(back.ask, null);
  assert.equal(back.patch?.aiDefaultConnection, 'echo-org_a');
  assert.equal(back.patch?.aiEchoPrevDefault, 'c1');
  // 「今のままにする」を選んでいた人は戻さない
  const kept = reconcileEcho({ ...out, aiEchoAsked: { org_a: 'no' } }, 'org_a', { state: 'ok', models: MODELS });
  assert.equal(kept.patch?.aiDefaultConnection, undefined);
});

test('一覧の読み方: モデルあり・空・no_credits・契約なし・401・通信できない', async () => {
  const res = (status: number, body: unknown) => async () => ({ ok: status < 300, status, json: async () => body });
  const base = { server: 'https://echo.example/', token: 'tok', workspace: 'org a' };
  let seen = '';
  const ok = await readEchoAi({
    ...base,
    fetch: async (url, init) => {
      seen = `${url} ${init.headers.Authorization}`;
      return { ok: true, status: 200, json: async () => ({ models: [...MODELS, { id: 'bad id', api: 'anthropic', label: 'x' }, { id: 'x', api: 'gemini', label: 'x' }], usage: {} }) };
    },
  });
  assert.equal(seen, 'https://echo.example/v1/workspaces/org%20a/ai Bearer tok');
  assert.deepEqual(ok, { state: 'ok', models: MODELS });
  assert.deepEqual(await readEchoAi({ ...base, fetch: res(200, { models: [] }) }), { state: 'gone' });
  assert.deepEqual(await readEchoAi({ ...base, fetch: res(403, { error: 'not_available', detail: 'no_credits' }) }), { state: 'no_credits' });
  assert.deepEqual(await readEchoAi({ ...base, fetch: res(403, { error: 'not_available', detail: 'no_contract' }) }), { state: 'gone' });
  assert.deepEqual(await readEchoAi({ ...base, fetch: res(404, { error: 'not_found' }) }), { state: 'gone' });
  assert.deepEqual(await readEchoAi({ ...base, fetch: res(401, { error: 'unauthorized' }) }), { state: 'unknown' });
  assert.deepEqual(await readEchoAi({ ...base, fetch: res(503, null) }), { state: 'unknown' });
  assert.deepEqual(
    await readEchoAi({
      ...base,
      fetch: async () => {
        throw new Error('offline');
      },
    }),
    { state: 'unknown' },
  );
  // サインインしていない・ワークスペースが無い
  assert.deepEqual(await readEchoAi({ ...base, token: null, fetch: res(200, { models: MODELS }) }), { state: 'gone' });
});

test('送り先・話し方・トークンの差し込み', async () => {
  assert.equal(echoBaseUrl('https://s.example', 'org_a', 'anthropic'), 'https://s.example/v1/workspaces/org_a/ai/anthropic');
  assert.equal(echoModelApi({ model: 'gemini-3.5-flash', models: MODELS }), 'openai');
  assert.equal(echoModelApi({ model: 'claude-haiku-5-5', models: [] }), 'anthropic');
  let headers: Headers | undefined;
  let redirect: RequestInit['redirect'];
  const f = echoAiFetch(async () => 'tok', (async (_u: unknown, init?: RequestInit) => {
    headers = new Headers(init?.headers);
    redirect = init?.redirect;
    return new Response('{}');
  }) as typeof fetch);
  await f('https://s.example/x', { headers: { 'x-api-key': 'echo', authorization: 'Bearer echo' } });
  assert.equal(headers?.get('authorization'), 'Bearer tok');
  assert.equal(headers?.has('x-api-key'), false);
  assert.equal(redirect, 'error');
  const none = echoAiFetch(async () => null, (async () => new Response('{}')) as typeof fetch);
  await assert.rejects(() => none('https://s.example/x'), (e: { status?: number }) => e.status === 401);
});

test('Claude のモデルは Messages の口へ、トークンつきで送る', async () => {
  const calls: Array<{ url: string; auth: string | null }> = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ error: 'not_available', detail: 'no_credits' }), { status: 403, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const p = createProvider(echoOf('org_a'), { echo: { server: () => 'https://s.example', token: async () => 'tok', fetch: fake } });
  await assert.rejects(
    () => p.structured({ system: 's', text: 't', schema: { type: 'object' }, maxTokens: 16 }),
    (e: Error) => /クレジット/.test(e.message),
  );
  assert.equal(calls[0]?.url, 'https://s.example/v1/workspaces/org_a/ai/anthropic/v1/messages');
  assert.equal(calls[0]?.auth, 'Bearer tok');
  // Gemini は Chat Completions の口へ
  const g = createProvider(echoOf('org_a', { model: 'gemini-3.5-flash' }), { echo: { server: () => 'https://s.example', token: async () => 'tok', fetch: fake } });
  await assert.rejects(() => g.structured({ system: 's', text: 't', schema: { type: 'object' }, maxTokens: 16 }));
  assert.equal(calls.at(-1)?.url, 'https://s.example/v1/workspaces/org_a/ai/openai/chat/completions');
  // main が echo の口を渡さない所（CLI など）では使えない
  assert.throws(() => createProvider(echoOf('org_a')));
});

test('Claude の構造化出力は道具の引数で受ける（Vertex が受けない fallbacks・output_config は送らない）', async () => {
  let body: Record<string, unknown> = {};
  let beta: string | null = null;
  const reply = { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 3, output_tokens: 4 }, content: [{ type: 'tool_use', id: 't1', name: 'answer', input: { ok: true, list: [1, 2, 3] } }] };
  const fake = (async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    beta = new Headers(init?.headers).get('anthropic-beta');
    const events = [
      ['message_start', { type: 'message_start', message: { ...reply, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'answer', input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.content[0]!.input) } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 4 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const p = createProvider(echoOf('org_a'), { echo: { server: () => 'https://s.example', token: async () => 'tok', fetch: fake } });
  const r = await p.structured({ system: 's', text: 't', schema: { type: 'object', properties: { ok: { type: 'boolean' }, list: { type: 'array', maxItems: 2 } } }, maxTokens: 16 });
  assert.deepEqual(r, { refused: false, text: JSON.stringify({ ok: true, list: [1, 2] }) });
  assert.equal(body.fallbacks, undefined);
  assert.equal(body.output_config, undefined);
  assert.equal(body.tool_choice, undefined);
  assert.equal((body.tools as Array<{ name: string }>)[0]?.name, 'answer');
  assert.equal((body.system as unknown[]).length, 2);
  assert.equal(beta, null);
});

test('断りの文: サーバー自身の断りと、上流の誤りを見分ける', () => {
  const where = (e: unknown, status: number) => describeAiError('echo', Object.assign(new Error(`${status} ${JSON.stringify((e as { error?: unknown }).error)}`), { status, ...(e as object) }), { echo: true }).message;
  assert.match(where({ error: { error: 'unauthorized' } }, 401), /サインインし直して/);
  assert.match(where({ error: 'unauthorized' }, 401), /サインインし直して/);
  // 上流（Vertex）の 401 はサインインの問題ではない
  assert.match(where({ error: [{ error: { code: 401, status: 'UNAUTHENTICATED' } }] }, 401), /サーバーが AI を呼べませんでした/);
  assert.match(where({ error: { error: 'not_available', detail: 'no_credits' } }, 403), /クレジットが足りません/);
  assert.match(where({ error: { error: 'not_available', detail: 'no_contract' } }, 403), /echo の AI を使えません/);
  assert.match(where({ error: { error: 'not_available', detail: 'limit_reached' } }, 403), /今月の上限/);
  assert.match(where({ error: 'not_available' }, 403), /echo の AI を使えません/);
  assert.match(where({ error: { error: 'rate_limited' } }, 429), /少し待って/);
});

test('一覧・編集: キーが無くても使える、モデルはサーバーの一覧から、ほかは作れない', async () => {
  const s: EchoAiSettings = { aiConnections: [echoOf('org_a')] };
  assert.equal(connectionsView(s)[0]?.hasKey, true);
  assert.deepEqual(await listModels(echoOf('org_a')), ['claude-opus-5-5', 'claude-sonnet-5-5', 'gemini-3.5-flash']);
  assert.equal(resolveDraft(s, { id: 'echo-org_a', model: 'gemini-3.5-flash', label: 'echo' }).model, 'gemini-3.5-flash');
  assert.throws(() => resolveDraft(s, { id: 'echo-org_a', model: 'gpt-x' }));
  assert.throws(() => resolveDraft(s, { kind: 'echo', model: 'claude-opus-5-5' }));
});
