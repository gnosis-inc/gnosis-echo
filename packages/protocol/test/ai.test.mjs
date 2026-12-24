import test from 'node:test';
import assert from 'node:assert/strict';
import { checkServer, aiInfoProblem, aiRequestProblem, aiSdkBasePath, validAiModelId, FEATURES } from '../dist/index.js';

const models = [{ id: 'claude-opus-5-5', api: 'anthropic', label: 'Claude Opus 5.5' }, { id: 'google/gemini-3-pro', api: 'openai', label: 'Gemini 3 Pro' }];

test('ai の本文の検査はモデルと話し方の組と stream だけを見る', () => {
  assert.ok(FEATURES.includes('ai'));
  assert.equal(aiSdkBasePath('org_a/b', 'openai'), '/v1/workspaces/org_a%2Fb/ai/openai');
  assert.equal(aiRequestProblem('anthropic', { model: 'claude-opus-5-5', messages: [], max_tokens: 1, anything: 1 }, models), null);
  assert.equal(aiRequestProblem('openai', { model: 'google/gemini-3-pro', stream: true }, models), null);
  for (const [api, body] of [['anthropic', { model: 'google/gemini-3-pro' }], ['openai', { model: 'claude-opus-5-5' }], ['anthropic', { model: 'nope' }], ['anthropic', {}], ['anthropic', []], ['anthropic', null], ['anthropic', { model: 'claude-opus-5-5', stream: 'yes' }]]) {
    assert.ok(aiRequestProblem(api, body, models), JSON.stringify(body));
  }
  for (const id of ['', '-a', 'a b', 'x'.repeat(101), 1]) assert.equal(validAiModelId(id), false);
});

test('GET の返事の形の検査', () => {
  const usage = { used: 0, limit: null, resetsAt: '2026-12-01T00:00:00.000Z' };
  assert.equal(aiInfoProblem({ models, usage }), null);
  for (const b of [{ models }, { models: [{ ...models[0], api: 'gemini' }], usage }, { models: [models[0], models[0]], usage }, { models, usage: { ...usage, used: -1 } }, { models, usage: { ...usage, limit: 'many' } }, { models, usage: { ...usage, resetsAt: 'soon' } }]) {
    assert.ok(aiInfoProblem(b), JSON.stringify(b));
  }
});

// 約束どおりのメモリ上のサーバー。breaks で 1 つだけ破る
function server(breaks = '') {
  const users = { owner: 'user-a', outsider: 'user-c' };
  const contracts = { check: true, off: false, empty: false };
  let used = 0, upstream = 0;
  const send = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const error = (status, detail) => send(status, { error: { 400: 'bad_request', 401: 'unauthorized', 403: 'not_available', 404: 'not_found' }[status], ...(detail ? { detail } : {}) });
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === '/.well-known/gnosis-echo') return send(200, { protocol: 1, features: ['ai'] });
    if (path === '/health') return send(200, {});
    const sub = users[new Headers(init.headers).get('authorization')?.replace('Bearer ', '')];
    if (!sub && breaks !== 'auth') return error(401);
    if (path === '/v1/me') return send(200, { sub });
    const m = /^\/v1\/workspaces\/([^/]+)\/ai(?:\/(anthropic|openai)(\/v1\/messages|\/chat\/completions))?$/.exec(path);
    if (!m) return error(404);
    const [, ws, api] = m;
    if ((sub === 'user-c' || !(ws in contracts)) && breaks !== 'membership') return error(404);
    if (!contracts[ws] && breaks !== 'contract') return error(403, ws === 'empty' ? 'no_credits' : 'no_contract');
    if (!api) return send(200, { models, usage: { used, limit: 1000, resetsAt: '2026-12-01T00:00:00.000Z' } }, breaks === 'cache' ? {} : { 'cache-control': 'no-store' });
    let body;
    try { body = JSON.parse(init.body); } catch { return error(400); }
    const problem = aiRequestProblem(api, body, models);
    if (problem && !(breaks === 'model' && problem === 'unknown_model')) return error(400, problem);
    upstream++;
    if (problem) return send(502, { error: 'upstream' });
    used += 10;
    if (body.stream) {
      const end = api === 'anthropic' ? 'event: message_stop\ndata: {"type":"message_stop"}\n\n' : 'data: [DONE]\n\n';
      return new Response(breaks === 'stream' ? 'data: {}\n\n' : end, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return send(200, api === 'anthropic' ? { type: 'message', content: [{ type: 'text', text: 'OK' }] } : { choices: [{ message: { content: 'OK' } }] });
  };
  return { fetch, upstream: () => upstream };
}
const options = (s, extra = {}) => ({ url: 'https://server.example', token: 'owner', otherToken: 'outsider', fetch: s.fetch, ai: { workspace: 'check', unavailableWorkspace: 'off', ...extra } });

test('ai の適合検査は正常系を通し、call が無ければモデルを呼ばない', async () => {
  const s = server();
  const checks = await checkServer(options(s));
  assert.deepEqual(checks.filter((x) => !x.ok), []);
  assert.ok(checks.some((x) => x.id === 'ai.call' && x.skipped));
  assert.equal(s.upstream(), 0);
});

test('call: true なら話し方ごとにふつうとストリームで 1 回ずつ呼ぶ', async () => {
  const s = server();
  const checks = await checkServer(options(s, { call: true }));
  assert.deepEqual(checks.filter((x) => !x.ok), []);
  for (const id of ['anthropic.call', 'anthropic.stream', 'openai.call', 'openai.stream', 'usage']) assert.ok(checks.some((x) => x.id === `ai.${id}` && x.ok && !x.skipped), id);
  assert.equal(s.upstream(), 4);
});

for (const [fault, id] of [['auth', 'ai.auth'], ['membership', 'ai.membership'], ['contract', 'ai.unavailable'], ['cache', 'ai.info'], ['model', 'ai.anthropic.unknown-model']]) {
  test(`ai の適合検査が ${fault} の違反を検出する`, async () => {
    const checks = await checkServer(options(server(fault)));
    assert.ok(checks.some((c) => c.id === id && !c.ok), fault);
  });
}

test('ストリームが終わりまで届かなければ落とす', async () => {
  const checks = await checkServer(options(server('stream'), { call: true }));
  assert.ok(checks.some((c) => c.id === 'ai.anthropic.stream' && !c.ok));
});

test('未申告・未設定なら飛ばす', async () => {
  const s = server();
  const o = options(s);
  delete o.ai;
  const checks = await checkServer(o);
  assert.ok(checks.some((c) => c.id === 'ai' && c.skipped));
});

test('クレジットの残りが無いワークスペースの no_credits も使えない理由として通る', async () => {
  const s = server();
  const checks = await checkServer(options(s, { unavailableWorkspace: 'empty' }));
  assert.ok(checks.some((c) => c.id === 'ai.unavailable' && c.ok && !c.skipped));
});
