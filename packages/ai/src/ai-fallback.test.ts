import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AiError, describeAiError, type AgentTurnRequest, type AiProvider } from './ai-provider.ts';
import { FallbackProvider, LIMIT_COOLDOWN_MS, isCoolingDown, markLimited, resetLimited, withoutReasoning, type FallbackCandidate } from './ai-fallback.ts';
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

test('履歴に AI の返事がある turn は同じ種類の接続にだけ切り替える。履歴が無ければ種類を越える', async () => {
  const calls: string[] = [];
  const a = fake('A', calls, limit);
  const p = new FallbackProvider([cand('a', 'chatgpt', a), cand('c', 'anthropic', fake('C', calls)), cand('b', 'chatgpt', fake('B', calls))], a);
  assert.equal((await p.turn(req(true))).text, 'B');

  resetLimited();
  const calls2: string[] = [];
  const a2 = fake('A', calls2, limit);
  const q = new FallbackProvider([cand('a', 'chatgpt', a2), cand('c', 'anthropic', fake('C', calls2))], a2);
  assert.equal((await q.turn(req(false))).text, 'C');
  // 一度 turn を返したら、structured でも別の種類へは行かない
  resetLimited();
  const calls3: string[] = [];
  const b3 = fake('B', calls3);
  let n = 0;
  const a3 = fake('A', calls3, () => (n++ > 0 ? limit() : undefined as unknown as Error));
  const r = new FallbackProvider([cand('a', 'chatgpt', a3), cand('c', 'anthropic', b3)], a3);
  await r.turn(req(false));
  await assert.rejects(r.structured({ system: '', text: '', schema: {}, maxTokens: 1 }), /上限/);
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
    messages: [{ role: 'user', parts: [{ type: 'text', text: 'q' }] }, { role: 'assistant', text: '', calls: [], raw: [{ type: 'reasoning', id: 'ra' }, { type: 'function_call' }] }],
  };
  await p.turn(history);
  // B が出した返事を足した次の turn では、A の返事だけから外し、B の推論は残す
  await p.turn({ ...history, messages: [...history.messages, { role: 'assistant', text: '', calls: [], raw: [{ type: 'reasoning', id: 'rb' }] }] });
  assert.deepEqual(seen, [
    [null, [{ type: 'function_call' }]],
    [null, [{ type: 'function_call' }], [{ type: 'reasoning', id: 'rb' }]],
  ]);
  assert.deepEqual(withoutReasoning([{ role: 'assistant', text: '', calls: [], raw: 'x' }], 1)[0], { role: 'assistant', text: '', calls: [], raw: 'x' });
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
