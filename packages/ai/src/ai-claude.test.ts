// `npm test -w @gnosis-echo/ai`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeProvider, toClaudeMessages } from './ai-claude.ts';

/** Messages API のストリームの返事（JSON を 1 つ返して終わる）。usage のキャッシュの内訳も載せる */
function sse(text: string, usage: Record<string, number>): string {
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify({ type, ...(data as object) })}\n\n`;
  return [
    ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } }),
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }),
    ev('content_block_stop', { index: 0 }),
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }),
    ev('message_stop', {}),
  ].join('');
}

/** 送った本文を受け取る偽の通信で ClaudeProvider を作る（SDK は作った時の fetch を使う） */
function withFakeApi(usage: Record<string, number>) {
  const bodies: Array<Record<string, unknown>> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(sse('{"ok":true}', usage), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const metered: Array<Record<string, number | undefined>> = [];
  try {
    const ai = new ClaudeProvider({ label: 'c', apiKey: 'test-key', model: 'claude-opus-5', onUsage: (u) => metered.push(u) });
    return { ai, bodies, metered };
  } finally {
    globalThis.fetch = real;
  }
}

const SCHEMA = { type: 'object', required: ['ok'], additionalProperties: false, properties: { ok: { type: 'boolean' } } };
const SHOT = { kind: 'image' as const, name: '画面', mediaType: 'image/jpeg' as const, data: 'AAAA' };

test('structured: システムプロンプトと毎回同じ頭にキャッシュの区切りを付け、写し・依頼文には付けない（#1178）', async () => {
  const { ai, bodies } = withFakeApi({ input_tokens: 10, output_tokens: 3 });
  await ai.structured({ system: '指示', head: '{"goal":"申請する"}', attachments: [SHOT], text: '{"now":"画面"}', schema: SCHEMA, maxTokens: 100 });
  const body = bodies[0] as { system: unknown; messages: Array<{ content: Array<Record<string, unknown>> }> };
  assert.deepEqual(body.system, [{ type: 'text', text: '指示', cache_control: { type: 'ephemeral' } }]);
  const content = body.messages[0].content;
  // 頭 → 写し（名前の札と画像）→ 依頼文の順（先頭から同じ所までがキャッシュされる）
  assert.deepEqual(content.map((b) => b.type), ['text', 'text', 'image', 'text']);
  assert.deepEqual(content[0], { type: 'text', text: '{"goal":"申請する"}', cache_control: { type: 'ephemeral' } });
  assert.deepEqual(content.at(-1), { type: 'text', text: '{"now":"画面"}' });
  assert.deepEqual(content.slice(1).filter((b) => b.cache_control), [], '毎回変わる写し・依頼文には区切りを付けない');
});

test('structured: 頭が無ければ今までどおり 写し → 依頼文（システムプロンプトには区切りを付ける）', async () => {
  const { ai, bodies } = withFakeApi({ input_tokens: 10, output_tokens: 3 });
  await ai.structured({ system: '指示', attachments: [SHOT], text: '依頼', schema: SCHEMA, maxTokens: 100 });
  const body = bodies[0] as { system: Array<Record<string, unknown>>; messages: Array<{ content: Array<Record<string, unknown>> }> };
  assert.deepEqual(body.system[0].cache_control, { type: 'ephemeral' });
  const content = body.messages[0].content;
  assert.deepEqual(content.map((b) => b.type), ['text', 'image', 'text']);
  assert.deepEqual(content.filter((b) => b.cache_control), []);
});

test('structured: キャッシュから読んだ量・書いた量を記録に渡す（入力はその分も足した全部）', async () => {
  const { ai, metered } = withFakeApi({ input_tokens: 900, output_tokens: 3, cache_read_input_tokens: 1500, cache_creation_input_tokens: 0 });
  await ai.structured({ system: '指示', head: '頭', text: '依頼', schema: SCHEMA, maxTokens: 100 });
  assert.deepEqual(metered[0], { input: 2400, output: 3, cacheRead: 1500, cacheWrite: 0 });
});

test('toClaudeMessages: 区切りは最初の依頼の終わりと最後の部品だけ（添付ごとには付けない・上限 4 を超えない）', () => {
  const img = { kind: 'image' as const, name: 'a', mediaType: 'image/png' as const, data: 'AA' };
  const out = toClaudeMessages([
    { role: 'user', parts: [{ type: 'text', text: '依頼' }], attachments: [img] },
    { role: 'assistant', text: '', calls: [{ id: 't1', name: 'look', input: {} }], raw: [{ type: 'tool_use', id: 't1', name: 'look', input: {} }] },
    { role: 'tool', results: [{ callId: 't1', name: 'look', parts: [{ type: 'text', text: '画面' }] }] },
    { role: 'user', parts: [{ type: 'text', text: '補足' }], attachments: [img] },
  ]);
  const marked = out.flatMap((m, i) => (Array.isArray(m.content) ? m.content.map((b, j) => ((b as { cache_control?: unknown }).cache_control ? `${i}:${j}` : '')) : [])).filter(Boolean);
  // 最初の依頼の文（0 番目の user の最後）と、最後の部品（補足の文）
  assert.deepEqual(marked, ['0:2', '2:3']);
});
