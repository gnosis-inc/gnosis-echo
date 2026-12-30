import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toChatMessages } from './ai-chat-completions.ts';
import { toClaudeMessages } from './ai-claude.ts';
import { historyFormat } from './ai-connections.ts';
import { FallbackProvider, resetLimited } from './ai-fallback.ts';
import { adaptHistory } from './ai-history.ts';
import { toOpenAiInput } from './ai-openai.ts';
import { AiError, type AgentMessage, type AiProvider } from './ai-provider.ts';

const ECHO = { connection: 'e', format: 'echo-anthropic' };
const CHATGPT = { connection: 'g', format: 'chatgpt' };
const COMPATIBLE = { connection: 'c', format: 'compatible' };
const CLAUDE = { connection: 'a', format: 'anthropic' };

/** 依頼 → 道具を 2 つ呼ぶ返事 → 結果 → 文だけの返事 → 補足 */
const history = (raw: unknown, from = ECHO): AgentMessage[] => [
  { role: 'user', parts: [{ type: 'text', text: '確かめて' }] },
  { role: 'assistant', text: '見ます', calls: [{ id: 'x:1', name: 'look', input: { a: 1 } }, { id: 'x:1', name: 'act', input: {} }], raw, from },
  { role: 'tool', results: [{ callId: 'x:1', name: 'look', parts: [{ type: 'text', text: '画面' }] }, { callId: 'x:1', name: 'act', parts: [{ type: 'text', text: '押した' }] }] },
  { role: 'assistant', text: '', calls: [], raw: [], from },
  { role: 'user', parts: [{ type: 'text', text: '続けて' }] },
];

test('Claude の形の履歴を、Responses API・Chat Completions で送れる形に直す', () => {
  const h = history([{ type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', id: 'x:1', name: 'look', input: { a: 1 } }]);
  assert.deepEqual(toOpenAiInput(adaptHistory(h, CHATGPT), true).slice(1, 7), [
    { role: 'assistant', content: '見ます' },
    { type: 'function_call', call_id: 'echo_1_0', name: 'look', arguments: '{"a":1}' },
    { type: 'function_call', call_id: 'echo_1_1', name: 'act', arguments: '{}' },
    { type: 'function_call_output', call_id: 'echo_1_0', output: '画面' },
    { type: 'function_call_output', call_id: 'echo_1_1', output: '押した' },
    { role: 'assistant', content: '（空）' },
  ]);
  assert.deepEqual(toChatMessages(adaptHistory(h, COMPATIBLE), true).slice(1, 5), [
    {
      role: 'assistant',
      content: '見ます',
      tool_calls: [
        { id: 'echo_1_0', type: 'function', function: { name: 'look', arguments: '{"a":1}' } },
        { id: 'echo_1_1', type: 'function', function: { name: 'act', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'echo_1_0', content: '画面' },
    { role: 'tool', tool_call_id: 'echo_1_1', content: '押した' },
    { role: 'assistant', content: '（空）' },
  ]);
});

test('Responses API の形の履歴を Claude で送れる形に直す（推論は渡さない）', () => {
  const h = history([{ type: 'reasoning', id: 'r' }, { type: 'function_call' }], CHATGPT);
  const out = toClaudeMessages(adaptHistory(h, CLAUDE));
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.deepEqual(out[1]!.content, [
    { type: 'text', text: '見ます' },
    { type: 'tool_use', id: 'echo_1_0', name: 'look', input: { a: 1 } },
    { type: 'tool_use', id: 'echo_1_1', name: 'act', input: {} },
  ]);
  assert.deepEqual((out[2]!.content as Array<{ tool_use_id?: string }>).map((b) => b.tool_use_id), ['echo_1_0', 'echo_1_1']);
  assert.deepEqual(out[3]!.content, [{ type: 'text', text: '（空）' }]);
});

test('自分の返事はそのまま返す。印の無い返事（前の版の控え）は、誰の形か分からないので組み直す', () => {
  const h = history([{ type: 'thinking' }]);
  assert.deepEqual(adaptHistory(h, ECHO), h);
  const bare = h.map((m) => (m.role === 'assistant' ? { ...m, from: undefined } : m));
  assert.deepEqual((adaptHistory(bare, ECHO)[1] as { raw: Array<{ type: string }> }).raw.map((b) => b.type), ['text', 'tool_use', 'tool_use']);
});

test('echo → Claude → ChatGPT と続けて上限になっても、返事と道具の結果を足しながら次の操作まで進む', async () => {
  resetLimited();
  const limited = new Set<string>();
  const sent: Array<{ who: string; input: unknown }> = [];
  /** 本物と同じ組み立てで送る形を作り、道具を 1 つ呼ぶ偽の接続 */
  const provider = (who: string, wire: (m: AgentMessage[]) => unknown, raw: (id: string) => unknown): AiProvider => ({
    label: who,
    model: who,
    structured: async () => ({ refused: true }),
    turn: async (req) => {
      if (limited.has(who)) throw new AiError('上限', false, true);
      sent.push({ who, input: wire(req.messages) });
      const id = `${who}-${sent.length}`;
      return { text: '', calls: [{ id, name: 'look', input: {} }], raw: raw(id), usage: { input: 0, output: 0 }, stop: 'tool' };
    },
  });
  const claudeRaw = (id: string) => [{ type: 'thinking', thinking: '', signature: id }, { type: 'tool_use', id, name: 'look', input: {} }];
  const echo = provider('echo', toClaudeMessages, claudeRaw);
  const claude = provider('claude', toClaudeMessages, claudeRaw);
  const chatgpt = provider('chatgpt', (m) => toOpenAiInput(m, true), (id) => [{ type: 'reasoning', id: 'r' }, { type: 'function_call', call_id: id, name: 'look', arguments: '{}' }]);
  const p = new FallbackProvider(
    [
      { id: 'echo', kind: 'echo', format: 'echo-anthropic', make: () => echo },
      { id: 'claude', kind: 'anthropic', make: () => claude },
      { id: 'chatgpt', kind: 'chatgpt', make: () => chatgpt },
    ],
    echo,
  );
  const messages: AgentMessage[] = [{ role: 'user', parts: [{ type: 'text', text: '確かめて' }] }];
  for (const spent of [null, 'echo', null, 'claude', null]) {
    if (spent) limited.add(spent);
    const res = await p.turn({ system: '', tools: [], maxTokens: 1, messages });
    messages.push({ role: 'assistant', text: res.text, calls: res.calls, raw: res.raw, from: res.from });
    messages.push({ role: 'tool', results: res.calls.map((c) => ({ callId: c.id, name: c.name, parts: [{ type: 'text', text: '画面' }] })) });
  }
  assert.deepEqual(sent.map((s) => s.who), ['echo', 'claude', 'claude', 'chatgpt', 'chatgpt']);
  // どの送信でも、呼び出しと結果の id が順に対応し、重ならない
  for (const { who, input } of sent) {
    const json = JSON.stringify(input);
    const ids = (re: RegExp) => [...json.matchAll(re)].map((m) => m[1]);
    const [uses, results] =
      who === 'chatgpt'
        ? [ids(/"type":"function_call","call_id":"([^"]+)"/g), ids(/"type":"function_call_output","call_id":"([^"]+)"/g)]
        : [ids(/"type":"tool_use","id":"([^"]+)"/g), ids(/"tool_use_id":"([^"]+)"/g)];
    assert.deepEqual(uses, results);
    assert.equal(new Set(uses).size, uses.length);
  }
  const last = JSON.stringify(sent.at(-1)!.input);
  assert.equal(last.match(/"type":"function_call"/g)!.length, 4);
  // Claude の思考は渡さず、ChatGPT 自身の推論は残す
  assert.equal(last.includes('thinking'), false);
  assert.equal(last.includes('"type":"reasoning"'), true);
});

test('historyFormat: echo の AI は、モデルの話し方で形が分かれる', () => {
  assert.equal(historyFormat({ kind: 'echo', model: 'claude-opus-5-5' }), 'echo-anthropic');
  assert.equal(historyFormat({ kind: 'echo', model: 'gemini-3.5-flash' }), 'echo-openai');
});
