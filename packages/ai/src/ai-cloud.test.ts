// `npm test -w @gnosis-echo/ai`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { bedrockEndpoint, parseGoogleKey, vertexEndpoint, vertexFamily } from './ai-cloud.ts';
import { createProvider, editDraft, historyFormat, resolveDraft, type AiConnection } from './ai-connections.ts';
import type { AgentMessage } from './ai-provider.ts';

const BEDROCK = 'https://bedrock-runtime.ap-northeast-1.amazonaws.com';
const bedrock: AiConnection = { id: 'b', label: '会社の Bedrock', kind: 'bedrock', apiKey: 'bedrock-key', model: 'jp.anthropic.claude-opus-5-5', endpoint: BEDROCK };
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const GOOGLE = JSON.stringify({ type: 'service_account', client_email: 'echo@my-project.iam.gserviceaccount.com', private_key: privateKey });
const vertex: AiConnection = { id: 'v', label: 'Vertex', kind: 'vertex', apiKey: GOOGLE, model: 'claude-opus-5-5', endpoint: vertexEndpoint('my-project/global') };
const SCHEMA = { type: 'object', required: ['ok'], additionalProperties: false, properties: { ok: { type: 'boolean' } } };

type Call = { url: string; headers: Headers; body: Record<string, unknown>; redirect?: string };
/** 送ったものを受け取る偽の通信。Google のトークンの口には決まったトークンを返す */
function fakeApi(answer: (body: Record<string, unknown>, n: number) => Response) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/oauth2|\/token$/.test(url)) return Response.json({ access_token: 'google-token', expires_in: 3600, token_type: 'Bearer' });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url, headers: new Headers(init?.headers), body, redirect: init?.redirect });
    return answer(body, calls.length);
  }) as typeof fetch;
  return { f, calls };
}
/** 道具 answer で答える Claude のストリーム */
function claudeAnswer(): Response {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const body = [
    ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } }),
    ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 't1', name: 'answer', input: {} } }),
    ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"ok":true}' } }),
    ev('content_block_stop', { index: 0 }),
    ev('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 3 } }),
    ev('message_stop', {}),
  ].join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

test('送り先: リージョンの短い書き方と URL を同じ形にし、AWS・Google 以外のホストは断る', () => {
  assert.equal(bedrockEndpoint(' ap-northeast-1 '), BEDROCK);
  assert.equal(bedrockEndpoint(`${BEDROCK}/`), BEDROCK);
  for (const bad of ['', 'tokyo', 'https://evil.example.com', 'https://bedrock-runtime.ap-northeast-1.amazonaws.com.evil.example', 'http://bedrock-runtime.ap-northeast-1.amazonaws.com', 'evil.example/ap-northeast-1']) {
    assert.throws(() => bedrockEndpoint(bad), /リージョン/, bad);
  }
  const global = 'https://aiplatform.googleapis.com/v1/projects/my-project/locations/global';
  assert.equal(vertexEndpoint('my-project'), global);
  assert.equal(vertexEndpoint('my-project/global'), global);
  assert.equal(vertexEndpoint(global), global);
  assert.equal(vertexEndpoint('my-project/us'), 'https://aiplatform.us.rep.googleapis.com/v1/projects/my-project/locations/us');
  assert.equal(vertexEndpoint('my-project/asia-northeast1'), 'https://asia-northeast1-aiplatform.googleapis.com/v1/projects/my-project/locations/asia-northeast1');
  for (const bad of ['', '/global', 'my-project/evil.example/x', 'my-project/evil.example', 'https://evil.example/v1/projects/my-project/locations/global']) {
    assert.throws(() => vertexEndpoint(bad), /プロジェクト ID/, bad);
  }
});

test('認証の JSON: サービスアカウントと gcloud のログインだけ受け取る', () => {
  assert.equal(parseGoogleKey(GOOGLE).type, 'service_account');
  assert.equal(parseGoogleKey('{"type":"authorized_user","client_id":"a","client_secret":"b","refresh_token":"c"}').type, 'authorized_user');
  for (const bad of ['', 'null', 'AIza-key', '{"type":"service_account"}', '{"type":"external_account","token_url":"https://evil.example"}']) assert.throws(() => parseGoogleKey(bad), /認証の JSON/);
});

test('resolveDraft / editDraft: 送り先を URL で保存し、同じリージョンならキーを引き継ぎ、変えるなら入れ直してもらう', () => {
  const b = resolveDraft({}, { kind: 'bedrock', endpoint: 'ap-northeast-1', model: bedrock.model, apiKey: 'k' });
  assert.equal(b.endpoint, BEDROCK);
  assert.throws(() => resolveDraft({}, { kind: 'bedrock', endpoint: 'ap-northeast-1', model: 'amazon.nova-pro-v1:0', apiKey: 'k' }), /Claude/);
  assert.throws(() => resolveDraft({}, { kind: 'vertex', endpoint: 'my-project', model: 'claude-opus-5-5', apiKey: 'AIza' }), /認証の JSON/);
  assert.throws(() => resolveDraft({}, { kind: 'vertex', endpoint: 'my-project', model: 'llama', apiKey: GOOGLE }), /Gemini/);
  assert.equal(resolveDraft({ aiConnections: [bedrock] }, editDraft(bedrock, { endpoint: 'ap-northeast-1' })).apiKey, 'bedrock-key');
  assert.throws(() => editDraft(bedrock, { endpoint: 'us-east-1' }), /API キーも入れ直して/);
  assert.throws(() => editDraft(vertex, { endpoint: 'other-project/global' }), /API キーも入れ直して/);
});

test('Bedrock: 東京の口へ Bearer で送り、Anthropic の API だけの指定は入れず、道具で答えを受け取る', async () => {
  const { f, calls } = fakeApi(claudeAnswer);
  const res = await createProvider(bedrock, { fetch: f }).structured({ system: '指示', text: '依頼', schema: SCHEMA, maxTokens: 100 });
  assert.deepEqual(res, { refused: false, text: '{"ok":true}' });
  const [c] = calls;
  assert.equal(c.url, `${BEDROCK}/model/jp.anthropic.claude-opus-5-5/invoke-with-response-stream`);
  assert.equal(c.headers.get('authorization'), 'Bearer bedrock-key');
  assert.equal(c.redirect, 'error');
  for (const k of ['fallbacks', 'output_config', 'anthropic_beta', 'tool_choice']) assert.equal(k in c.body, false, k);
});

test('認証の情報は Google のトークンの口にだけ送り、転送には従わない（JSON の中の URL は使わない）', async () => {
  const user = { type: 'authorized_user', client_id: 'a', client_secret: 'b', refresh_token: 'c' };
  for (const key of [JSON.parse(GOOGLE) as object, user]) {
    const seen: { url: string; redirect?: string }[] = [];
    const { f } = fakeApi(claudeAnswer);
    const spy = ((input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input instanceof Request ? input.url : input), redirect: init?.redirect });
      return f(input, init);
    }) as typeof fetch;
    const apiKey = JSON.stringify({ ...key, token_uri: 'https://evil.example/token', universe_domain: 'evil.example' });
    await createProvider({ ...vertex, apiKey }, { fetch: spy }).structured({ system: 's', text: 't', schema: SCHEMA, maxTokens: 10 });
    assert.deepEqual(seen.map((s) => new URL(s.url).hostname), [new URL(seen[0].url).hostname, 'aiplatform.googleapis.com']);
    assert.match(new URL(seen[0].url).hostname, /^(oauth2|www)\.googleapis\.com$/);
    assert.ok(seen.every((s) => s.redirect === 'error'));
  }
});

test('Vertex AI の Claude: プロジェクトとリージョンの口へ、Google のトークンで送る', async () => {
  const { f, calls } = fakeApi(claudeAnswer);
  const res = await createProvider(vertex, { fetch: f }).structured({ system: '指示', text: '依頼', schema: SCHEMA, maxTokens: 100 });
  assert.deepEqual(res, { refused: false, text: '{"ok":true}' });
  assert.equal(calls[0].url, 'https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers/anthropic/models/claude-opus-5-5:streamRawPredict');
  assert.equal(calls[0].headers.get('authorization'), 'Bearer google-token');
  assert.equal('fallbacks' in calls[0].body, false);
});

test('Vertex AI の Gemini: OpenAI 互換の口へ、Google のトークンで送る', async () => {
  const { f, calls } = fakeApi(() => Response.json({ id: 'x', object: 'chat.completion', created: 1, model: 'g', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"ok":true}' } }] }));
  const res = await createProvider({ ...vertex, model: 'gemini-3.1-pro-preview' }, { fetch: f }).structured({ system: '指示', text: '依頼', schema: SCHEMA, maxTokens: 100 });
  assert.deepEqual(res, { refused: false, text: '{"ok":true}' });
  assert.equal(calls[0].url, 'https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/endpoints/openapi/chat/completions');
  assert.equal(calls[0].headers.get('authorization'), 'Bearer google-token');
  assert.equal(calls[0].body.model, 'google/gemini-3.1-pro-preview');
});

test('履歴の形: Vertex AI の Claude と Gemini は別（上限での切り替えで、前の返事を渡し合わない）', () => {
  assert.equal(vertexFamily('google/gemini-3.1-pro-preview'), 'gemini');
  assert.notEqual(historyFormat(vertex), historyFormat({ ...vertex, model: 'gemini-3.1-pro-preview' }));
  assert.equal(historyFormat(bedrock), 'bedrock');
});

test('断られた理由（IP の制限など）をそのまま見せる', async () => {
  const { f } = fakeApi(() => Response.json({ message: 'not authorized ... explicit deny' }, { status: 403 }));
  await assert.rejects(createProvider(bedrock, { fetch: f }).structured({ system: 's', text: 't', schema: SCHEMA, maxTokens: 10 }), /403.*会社の IP.*explicit deny/s);
});

test('履歴が変わって思考の記録を断られたら、そこまでの思考だけ外して 1 回送り直す', async () => {
  const thinking = (body: Record<string, unknown>) => JSON.stringify(body.messages).split('"type":"thinking"').length - 1;
  const { f, calls } = fakeApi((body) =>
    thinking(body) > 0 && JSON.stringify(body.messages).includes('"signature":"old"')
      ? Response.json({ message: 'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.' }, { status: 400 })
      : claudeAnswer(),
  );
  const ai = createProvider(bedrock, { fetch: f });
  const reply = (signature: string): AgentMessage => ({ role: 'assistant', text: '', calls: [], raw: [{ type: 'thinking', thinking: '', signature }, { type: 'text', text: 'はい' }] });
  const user = (text: string): AgentMessage => ({ role: 'user', parts: [{ type: 'text', text }] });
  const messages = [user('1'), reply('old'), user('2')];
  await ai.turn({ system: 's', messages, tools: [], maxTokens: 100 });
  assert.deepEqual(calls.map((c) => thinking(c.body)), [1, 0]);
  // 次からは、外した所より後ろの思考だけを付けて 1 回で送る
  await ai.turn({ system: 's', messages: [...messages, reply('new'), user('3')], tools: [], maxTokens: 100 });
  assert.deepEqual(calls.map((c) => thinking(c.body)), [1, 0, 1]);
  // ほかの 400 では送り直さない
  const other = fakeApi(() => Response.json({ message: 'max_tokens is too large' }, { status: 400 }));
  await assert.rejects(createProvider(bedrock, { fetch: other.f }).turn({ system: 's', messages, tools: [], maxTokens: 100 }), /max_tokens/);
  assert.equal(other.calls.length, 1);
});
