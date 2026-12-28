import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AiError, describeAiError, type AgentTurnRequest, type AiProvider } from './ai-provider.ts';
import { FallbackProvider, LIMIT_COOLDOWN_MS, isCoolingDown, markLimited, resetLimited, type FallbackCandidate } from './ai-fallback.ts';
import { connectionOrder, connectionsView, moveConnection, type AiConnection, type AiKind } from './ai-connections.ts';

beforeEach(() => resetLimited());

/** 呼ばれた順を calls に残す偽物。fail が返すエラーで断る */
function fake(label: string, calls: string[], fail?: () => Error): AiProvider {
  return {
    label,
    model: `${label}-m`,
    structured: async () => {
      calls.push(label);
      const e = fail?.();
      if (e) throw e;
      return { refused: false, text: label };
    },
    turn: async () => {
      calls.push(label);
      const e = fail?.();
      if (e) throw e;
      return { text: label, calls: [], raw: null, usage: { input: 0, output: 0 }, stop: 'end' };
    },
  };
}
const limit = () => new AiError('上限', true, true);
const cand = (id: string, kind: AiKind, p: AiProvider): FallbackCandidate => ({ id, kind, make: () => p });
const req = (history: boolean): AgentTurnRequest => ({
  system: '',
  tools: [],
  maxTokens: 10,
  messages: [{ role: 'user', parts: [{ type: 'text', text: 'q' }] }, ...(history ? [{ role: 'assistant' as const, text: 'a', calls: [], raw: null }] : [])],
});

test('上限で断られたら次の接続で同じ依頼を送り、以後はそちらで続ける', async () => {
  const calls: string[] = [];
  const a = fake('A', calls, limit);
  const switched: string[] = [];
  const p = new FallbackProvider([cand('a', 'chatgpt', a), cand('b', 'chatgpt', fake('B', calls))], a, (f, to) => switched.push(`${f}>${to}`));
  assert.deepEqual(await p.structured({ system: '', text: '', schema: {}, maxTokens: 1 }), { refused: false, text: 'B' });
  assert.equal(p.label, 'B');
  assert.equal(p.connectionId, 'b');
  await p.turn(req(true));
  assert.deepEqual(calls, ['A', 'B', 'B']);
  assert.deepEqual(switched, ['a>b']);
  assert.equal(isCoolingDown('a'), true);
});

test('上限以外のエラーでは切り替えない。全部上限なら最後のエラー', async () => {
  const calls: string[] = [];
  const a = fake('A', calls, () => new AiError('キーが違う', false));
  const p = new FallbackProvider([cand('a', 'openai', a), cand('b', 'openai', fake('B', calls))], a);
  await assert.rejects(p.turn(req(false)), /キーが違う/);
  assert.deepEqual(calls, ['A']);

  const calls2: string[] = [];
  const x = fake('X', calls2, limit);
  const q = new FallbackProvider([cand('x', 'openai', x), cand('y', 'openai', fake('Y', calls2, () => new AiError('Y も上限', true, true)))], x);
  await assert.rejects(q.turn(req(false)), /Y も上限/);
  assert.deepEqual(calls2, ['X', 'Y']);
});

test('作業の途中（履歴に AI の返事がある）でも、順番の次が別の種類なら切り替える（#1681）', async () => {
  const calls: string[] = [];
  let n = 0;
  // 1 回目は答え、2 回目から上限（作業の途中でクレジットが切れる）
  const a = fake('A', calls, () => (n++ > 0 ? limit() : (undefined as unknown as Error)));
  const p = new FallbackProvider([{ ...cand('a', 'echo', a), format: 'echo-anthropic' }, cand('c', 'anthropic', fake('C', calls)), cand('b', 'chatgpt', fake('B', calls))], a);
  const first = await p.turn(req(false));
  assert.deepEqual(first.from, { connection: 'a', format: 'echo-anthropic' });
  const second = await p.turn(req(true));
  assert.equal(second.text, 'C');
  assert.deepEqual(second.from, { connection: 'c', format: 'anthropic' });
  // 返事のあとの structured も、上限なら別の種類へ
  assert.deepEqual(await p.structured({ system: '', text: '', schema: {}, maxTokens: 1 }), { refused: false, text: 'C' });
  assert.deepEqual(calls, ['A', 'A', 'C', 'C']);
});

test('並んだ呼び出しが同時に上限になっても、次の接続を飛ばさない', async () => {
  const calls: string[] = [];
  const a = fake('A', calls, limit);
  const p = new FallbackProvider([cand('a', 'echo', a), cand('b', 'anthropic', fake('B', calls)), cand('c', 'chatgpt', fake('C', calls))], a);
  const res = await Promise.all([p.turn(req(false)), p.turn(req(false)), p.turn(req(true))]);
  assert.deepEqual(res.map((r) => r.text), ['B', 'B', 'B']);
  assert.equal(isCoolingDown('b'), false);
});

test('作れない候補は飛ばす。休ませている先頭は最初の呼び出しで飛ばす', async () => {
  const calls: string[] = [];
  const a = fake('A', calls, limit);
  const p = new FallbackProvider(
    [cand('a', 'openai', a), { id: 'bad', kind: 'openai', make: () => { throw new Error('開けない'); } }, cand('b', 'openai', fake('B', calls))],
    a,
  );
  assert.equal((await p.turn(req(false))).text, 'B');

  const calls2: string[] = [];
  markLimited('a');
  const a2 = fake('A', calls2);
  const q = new FallbackProvider([cand('a', 'openai', a2), cand('b', 'openai', fake('B', calls2))], a2);
  await q.turn(req(false));
  assert.deepEqual(calls2, ['B']);
  assert.equal(isCoolingDown('a', Date.now() + LIMIT_COOLDOWN_MS + 1), false);
});

test('describeAiError: 利用上限の断りには limit の印', () => {
  assert.equal(describeAiError('x', Object.assign(new Error('rate'), { status: 429 })).limit, true);
  assert.equal(describeAiError('x', Object.assign(new Error('rate'), { status: 429 }), { plan: true }).limit, true);
  assert.equal(describeAiError('x', Object.assign(new Error('e'), { code: 'subscription_sharing_usage_limit_exceeded' })).limit, true);
  assert.equal(describeAiError('x', Object.assign(new Error('bad'), { status: 401 })).limit, false);
  assert.equal(describeAiError('x', Object.assign(new Error('down'), { status: 503 })).limit, false);
});

test('同じ種類の別アカウントへ途中で移ったら、それまでの返事の推論を外して送る（Responses の種類だけ）', async () => {
  const seen: unknown[] = [];
  const a: AiProvider = { ...fake('A', [], limit) };
  const b: AiProvider = {
    ...fake('B', []),
    turn: async (r) => {
      seen.push(r.messages.map((m) => (m.role === 'assistant' ? m.raw : null)));
      return { text: 'B', calls: [], raw: [{ type: 'reasoning', id: 'rb' }, { type: 'message' }], usage: { input: 0, output: 0 }, stop: 'end' };
    },
  };
  const p = new FallbackProvider([cand('a', 'chatgpt', a), cand('b', 'chatgpt', b)], a);
  const history: AgentTurnRequest = {
    ...req(false),
    messages: [{ role: 'user', parts: [{ type: 'text', text: 'q' }] }, { role: 'assistant', text: '', calls: [], raw: [{ type: 'reasoning', id: 'ra' }, { type: 'function_call' }], from: { connection: 'a', format: 'chatgpt' } }],
  };
  await p.turn(history);
  // B が出した返事を足した次の turn では、A の返事だけから外し、B の推論は残す
  await p.turn({ ...history, messages: [...history.messages, { role: 'assistant', text: '', calls: [], raw: [{ type: 'reasoning', id: 'rb' }], from: { connection: 'b', format: 'chatgpt' } }] });
  assert.deepEqual(seen, [
    [null, [{ type: 'function_call' }]],
    [null, [{ type: 'function_call' }], [{ type: 'reasoning', id: 'rb' }]],
  ]);
});

const conn = (id: string): AiConnection => ({ id, label: id, kind: 'chatgpt', apiKey: '', model: 'm', credential: id });

test('connectionOrder: 既定がいちばん上、残りは並べた順。選んだ接続があれば先頭', () => {
  const s = { aiConnections: [conn('a'), conn('b'), conn('c')], aiDefaultConnection: 'b' };
  assert.deepEqual(connectionOrder(s).map((c) => c.id), ['b', 'a', 'c']);
  assert.deepEqual(connectionOrder(s, 'c').map((c) => c.id), ['c', 'a', 'b']);
  assert.deepEqual(connectionOrder(s, 'gone').map((c) => c.id), ['b', 'a', 'c']);
  assert.deepEqual(connectionsView(s).map((c) => c.id), ['b', 'a', 'c']);
  assert.deepEqual(connectionOrder({}), []);
});

test('moveConnection: 既定より下で入れ替える。既定の位置へは動かさない', () => {
  const s = { aiConnections: [conn('a'), conn('b'), conn('c')], aiDefaultConnection: 'a' };
  assert.deepEqual(moveConnection(s, 'c', -1).aiConnections!.map((c) => c.id), ['a', 'c', 'b']);
  assert.deepEqual(moveConnection(s, 'b', -1).aiConnections!.map((c) => c.id), ['a', 'b', 'c']);
  assert.deepEqual(moveConnection(s, 'c', 1).aiConnections!.map((c) => c.id), ['a', 'b', 'c']);
  assert.deepEqual(moveConnection(s, 'a', 1).aiConnections!.map((c) => c.id), ['a', 'b', 'c']);
  assert.throws(() => moveConnection(s, 'gone', 1));
});
