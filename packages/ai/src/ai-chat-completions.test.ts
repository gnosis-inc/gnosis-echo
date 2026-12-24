// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ChatCompletionsProvider, compatibleBaseUrl, flatten, toChatMessages, toContent, unfence } from './ai-chat-completions.ts';

test('compatibleBaseUrl: …/v1 まで。/chat/completions まで貼られても外す。http は手元だけ', () => {
  assert.equal(compatibleBaseUrl('https://api.example.com/v1'), 'https://api.example.com/v1');
  assert.equal(compatibleBaseUrl(' https://api.example.com/v1/ '), 'https://api.example.com/v1');
  assert.equal(compatibleBaseUrl('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1');
  assert.equal(compatibleBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1');
  assert.throws(() => compatibleBaseUrl('http://api.example.com/v1'), /https/);
});

test('toContent: 添付が先、依頼文が最後。media が false なら画像・PDF を文に置き換える', () => {
  const atts = [
    { name: '画面.png', kind: 'image' as const, mediaType: 'image/png' as const, data: 'iVBO' },
    { name: '仕様.pdf', kind: 'pdf' as const, data: 'JVBE' },
  ];
  assert.deepEqual(toContent(atts, '依頼', true), [
    { type: 'text', text: '添付資料（画像）: 画面.png' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBO' } },
    { type: 'file', file: { filename: '仕様.pdf', file_data: 'data:application/pdf;base64,JVBE' } },
    { type: 'text', text: '依頼' },
  ]);
  const plain = toContent(atts, '依頼', false);
  assert.ok(plain.every((p) => p.type === 'text'));
  assert.equal(plain.length, 3);
});

test('toChatMessages: 道具の結果は文だけ、画像は全部の結果のあとの user で渡す', () => {
  const out = toChatMessages(
    [
      { role: 'user', parts: [{ type: 'text', text: '見て' }] },
      { role: 'assistant', text: '', calls: [], raw: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: '{}' } }] } },
      { role: 'tool', results: [{ callId: 'c1', name: 'look', parts: [{ type: 'text', text: '画面' }, { type: 'image', mediaType: 'image/png', data: 'AA' }] }] },
    ],
    true,
  );
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'tool', 'user']);
  assert.deepEqual(out[2], { role: 'tool', tool_call_id: 'c1', content: '画面' });
});

test('flatten: 文だけの中身は 1 つの文字列に。画像が入っていればそのまま', () => {
  assert.deepEqual(flatten({ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), { role: 'user', content: 'a\n\nb' });
  const img = { role: 'user' as const, content: [{ type: 'image_url' as const, image_url: { url: 'data:' } }] };
  assert.equal(flatten(img), img);
});

test('unfence: ```json の囲みを外す', () => {
  assert.equal(unfence('```json\n{"ok":true}\n```'), '{"ok":true}');
  assert.equal(unfence('{"ok":true}'), '{"ok":true}');
});

/** 送られた本文を記録し、順に用意した応答を返す偽のサーバー */
async function fakeServer(reply: (body: Record<string, unknown>) => { status: number; json: unknown }) {
  const bodies: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(body);
      const r = reply(body);
      res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.json));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${(server.address() as AddressInfo).port}/v1`;
  return { url, bodies, close: () => server.close() };
}

const completion = (message: Record<string, unknown>, finish = 'stop') => ({
  id: 'x',
  object: 'chat.completion',
  created: 0,
  model: 'm',
  choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', ...message } }],
  usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
});

test('structured: max_completion_tokens と strict の json_schema を送り、max_tokens・stream は送らない', async () => {
  const s = await fakeServer(() => ({ status: 200, json: completion({ content: '```json\n{"ok":true,"note":null}\n```' }) }));
  try {
    const p = new ChatCompletionsProvider({ label: '互換', apiKey: 'k', model: 'm', baseURL: compatibleBaseUrl(s.url) });
    const res = await p.structured({ system: 'sys', text: 't', schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' }, note: { type: 'string' } } }, maxTokens: 100 });
    assert.deepEqual(res, { refused: false, text: '{"ok":true}' });
    const b = s.bodies[0]!;
    assert.equal(b.max_completion_tokens, 100);
    assert.ok(!('max_tokens' in b) && !('stream' in b) && !('store' in b));
    assert.equal((b.response_format as { json_schema: { strict: boolean } }).json_schema.strict, true);
    assert.deepEqual(b.messages, [{ role: 'system', content: 'sys' }, { role: 'user', content: 't' }]);
  } finally {
    s.close();
  }
});

test('turn: 道具には tool_choice auto を付け、strict を送らない。画像で 400 なら外して送り直し、以後は外す', async () => {
  const s = await fakeServer((b) =>
    JSON.stringify(b.messages).includes('image_url')
      ? { status: 400, json: { message: 'Invalid JSON or disallowed fields' } }
      : { status: 200, json: completion({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: '{"a":1}' } }] }, 'tool_calls') },
  );
  try {
    const p = new ChatCompletionsProvider({ label: '互換', apiKey: 'k', model: 'm', baseURL: s.url });
    const req = {
      system: 'sys',
      tools: [{ name: 'look', description: 'd', parameters: { type: 'object', properties: {} } }],
      messages: [{ role: 'user' as const, parts: [{ type: 'image' as const, mediaType: 'image/png' as const, data: 'AA' }] }],
      maxTokens: 50,
    };
    const r = await p.turn(req);
    assert.equal(r.stop, 'tool');
    assert.deepEqual(r.calls, [{ id: 'c1', name: 'look', input: { a: 1 } }]);
    assert.deepEqual(r.raw, { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'look', arguments: '{"a":1}' } }] });
    assert.equal(s.bodies.length, 2);
    assert.equal(s.bodies[1]!.tool_choice, 'auto');
    assert.ok(!JSON.stringify(s.bodies[1]!.tools).includes('strict'));
    await p.turn(req);
    assert.equal(s.bodies.length, 3, '2 回目からは最初から画像を外す');
  } finally {
    s.close();
  }
});
