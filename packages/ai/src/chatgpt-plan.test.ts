// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHATGPT_API, PLAN_SCOPE, authorizeUrl, modelsFrom } from './chatgpt-plan-protocol.ts';
import { ChatGptPlan, PlanSignInError, verifyIdToken, type PlanDeps } from './chatgpt-plan.ts';
import { OpenAiProvider } from './ai-openai.ts';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as crypto.JsonWebKey), kid: 'k1', alg: 'RS256' };

function idToken(claims: Record<string, unknown>, key = privateKey, kid = 'k1'): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const s = crypto.sign('sha256', Buffer.from(`${h}.${p}`), key).toString('base64url');
  return `${h}.${p}.${s}`;
}

const NOW = 1_800_000_000_000;
const good = { iss: 'https://auth.openai.com', aud: 'oaiapp_1', sub: 'user-1', email: 'a@example.com', exp: NOW / 1000 + 3600, nonce: 'n1' };

test('authorizeUrl: 最初は dynamic_agent_client と名前、ログインし直しは発行済みの client_id とヒント', () => {
  const base = { hostId: 'urn:uuid:h', redirectUri: 'http://127.0.0.1:1455/auth/callback', state: 's', nonce: 'n', challenge: 'c' };
  const first = new URL(authorizeUrl(base));
  assert.equal(first.origin + first.pathname, 'https://auth.openai.com/api/accounts/authorize');
  assert.equal(first.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(first.searchParams.get('agent_name_hint'), 'gnosis-echo');
  assert.equal(first.searchParams.get('ext_agent_host_id'), 'urn:uuid:h');
  assert.equal(first.searchParams.get('resource'), CHATGPT_API);
  assert.equal(first.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(first.searchParams.get('scope')!.split(' ').includes(PLAN_SCOPE));
  assert.equal(first.searchParams.get('prompt'), null);
  const again = new URL(authorizeUrl({ ...base, clientId: 'oaiapp_1', idTokenHint: 'tok', loginHint: 'a@example.com', consent: true }));
  assert.equal(again.searchParams.get('client_id'), 'oaiapp_1');
  assert.equal(again.searchParams.get('agent_name_hint'), null);
  assert.equal(again.searchParams.get('id_token_hint'), 'tok');
  assert.equal(again.searchParams.get('login_hint'), 'a@example.com');
  assert.equal(again.searchParams.get('prompt'), 'consent');
});

test('verifyIdToken: 署名・発行元・宛先・期限・nonce を確かめる', () => {
  const expect = { clientId: 'oaiapp_1', nonce: 'n1', now: NOW };
  assert.deepEqual(verifyIdToken(idToken(good), [jwk], expect), { sub: 'user-1', email: 'a@example.com' });
  // 宛先は配列でもよい
  assert.equal(verifyIdToken(idToken({ ...good, aud: ['x', 'oaiapp_1'] }), [jwk], expect).sub, 'user-1');
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  assert.throws(() => verifyIdToken(idToken(good, other), [jwk], expect), /署名/);
  assert.throws(() => verifyIdToken(idToken({ ...good, iss: 'https://evil.example' }), [jwk], expect), /発行元/);
  assert.throws(() => verifyIdToken(idToken({ ...good, aud: 'oaiapp_2' }), [jwk], expect), /宛先/);
  assert.throws(() => verifyIdToken(idToken({ ...good, exp: NOW / 1000 - 3600 }), [jwk], expect), /期限/);
  assert.throws(() => verifyIdToken(idToken({ ...good, nonce: 'other' }), [jwk], expect), /今回のログイン/);
  assert.throws(() => verifyIdToken(idToken(good, privateKey, 'k2'), [jwk, { ...jwk, kid: 'k3' }], expect), /鍵/);
});

test('modelsFrom: 表示用（visibility: list）だけを並びのまま。名前が無ければ slug', () => {
  assert.deepEqual(
    modelsFrom({
      models: [
        { slug: 'gpt-a', display_name: 'GPT A', visibility: 'list' },
        { slug: 'gpt-hidden', display_name: 'H', visibility: 'hide' },
        { slug: 'gpt-b', visibility: 'list' },
      ],
    }),
    [
      { slug: 'gpt-a', name: 'GPT A' },
      { slug: 'gpt-b', name: 'gpt-b' },
    ],
  );
  assert.deepEqual(modelsFrom({ data: [{ id: 'm1' }] }), [{ slug: 'm1', name: 'm1' }]);
  assert.deepEqual(modelsFrom(null), []);
});

type Call = { url: string; body?: URLSearchParams };

/** OpenAI の認可の窓口のふり。openExternal でブラウザの代わりに受信口へ戻りを送る */
function fakeOpenAi(opts: { scope?: string; refresh?: (body: URLSearchParams) => { status: number; body: unknown } } = {}) {
  const calls: Call[] = [];
  let nonce = '';
  let now = NOW;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-plan-'));
  const deps: PlanDeps = {
    dir,
    encrypt: (plain) => Buffer.from(`enc:${plain}`),
    decrypt: (data) => data.toString().replace(/^enc:/, ''),
    now: () => now,
    openExternal: async (url) => {
      const u = new URL(url);
      nonce = u.searchParams.get('nonce')!;
      const back = new URL(u.searchParams.get('redirect_uri')!);
      back.searchParams.set('code', 'code-1');
      back.searchParams.set('state', u.searchParams.get('state')!);
      if (u.searchParams.get('client_id') === 'dynamic_agent_client') back.searchParams.set('client_id', 'oaiapp_1');
      // 戻りは echo の受信口へ（本物ではブラウザが送る）
      void fetch(back);
    },
    fetch: async (url, init) => {
      const body = init?.body ? new URLSearchParams(init.body) : undefined;
      calls.push({ url, body });
      const json = (status: number, b: unknown) => ({ ok: status < 300, status, json: async () => b, text: async () => JSON.stringify(b) });
      if (url.endsWith('/.well-known/jwks.json')) return json(200, { keys: [jwk] });
      if (url.endsWith('/oauth/token') && body?.get('grant_type') === 'authorization_code') {
        return json(200, {
          access_token: 'at-1',
          refresh_token: 'rt-1',
          id_token: idToken({ ...good, nonce }),
          expires_in: 3600,
          scope: opts.scope ?? `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`,
        });
      }
      if (url.endsWith('/oauth/token') && body?.get('grant_type') === 'refresh_token') {
        const r = opts.refresh?.(body) ?? { status: 200, body: { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 } };
        return json(r.status, r.body);
      }
      if (url.endsWith('/oauth/revoke')) return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
      if (url === `${CHATGPT_API}/models`) return json(200, { models: [{ slug: 'gpt-a', display_name: 'GPT A', visibility: 'list' }] });
      return json(404, {});
    },
  };
  return { deps, calls, dir, advance: (ms: number) => (now += ms) };
}

test('signIn: 受信口で戻りを受け、発行された client_id でコードを交換し、暗号化して保存する', async () => {
  const f = fakeOpenAi();
  const plan = new ChatGptPlan(f.deps);
  const r = await plan.signIn();
  assert.equal(r.email, 'a@example.com');
  assert.equal(r.planAllowed, true);
  const exchange = f.calls.find((c) => c.body?.get('grant_type') === 'authorization_code')!;
  assert.equal(exchange.body!.get('client_id'), 'oaiapp_1');
  assert.equal(exchange.body!.get('resource'), CHATGPT_API);
  assert.match(exchange.body!.get('redirect_uri')!, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.ok(exchange.body!.get('code_verifier'));
  // 書いたものは暗号化されている（平文のトークンがファイルに無い）
  const saved = fs.readFileSync(path.join(f.dir, `${r.credentialId}.json`), 'utf8');
  assert.ok(!saved.includes('at-1'));
  assert.equal(await new ChatGptPlan(f.deps).accessToken(r.credentialId), 'at-1');
  assert.deepEqual(await plan.models(r.credentialId), [{ slug: 'gpt-a', name: 'GPT A' }]);
  // host id は使い回す
  assert.equal(plan.hostId(), new ChatGptPlan(f.deps).hostId());
  assert.match(plan.hostId(), /^urn:uuid:/);
});

test('accessToken: 期限が近ければリフレッシュし、入れ替わったリフレッシュトークンを保存する。同時の呼び出しは 1 本にまとめる', async () => {
  const f = fakeOpenAi();
  const plan = new ChatGptPlan(f.deps);
  const { credentialId } = await plan.signIn();
  f.advance(3600 * 1000);
  const [a, b] = await Promise.all([plan.accessToken(credentialId), plan.accessToken(credentialId)]);
  assert.equal(a, 'at-2');
  assert.equal(b, 'at-2');
  const refreshes = f.calls.filter((c) => c.body?.get('grant_type') === 'refresh_token');
  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0]!.body!.get('client_id'), 'oaiapp_1');
  assert.equal(refreshes[0]!.body!.get('refresh_token'), 'rt-1');
  f.advance(3600 * 1000);
  await new ChatGptPlan(f.deps).accessToken(credentialId);
  assert.equal(f.calls.filter((c) => c.body?.get('grant_type') === 'refresh_token').at(-1)!.body!.get('refresh_token'), 'rt-2');
});

test('accessToken: リフレッシュが断られたら（invalid_grant）ログインし直し。プランの許可が無ければ使わない', async () => {
  const f = fakeOpenAi({ refresh: () => ({ status: 400, body: { error: 'invalid_grant' } }) });
  const plan = new ChatGptPlan(f.deps);
  const { credentialId } = await plan.signIn();
  f.advance(3600 * 1000);
  await assert.rejects(plan.accessToken(credentialId), PlanSignInError);
  assert.equal(plan.account(credentialId)?.signedIn, false);

  const g = fakeOpenAi({ scope: 'openid profile email offline_access' });
  const denied = new ChatGptPlan(g.deps);
  const r = await denied.signIn();
  assert.equal(r.planAllowed, false);
  await assert.rejects(denied.accessToken(r.credentialId), /許可されていません/);
});

test('signIn: ログインし直しは同じ client_id とヒントで。remove はリフレッシュトークンを取り消して消す', async () => {
  const f = fakeOpenAi();
  let opened = '';
  const open = f.deps.openExternal;
  f.deps.openExternal = async (url) => {
    opened = url;
    await open(url);
  };
  const plan = new ChatGptPlan(f.deps);
  const { credentialId } = await plan.signIn();
  const again = await plan.signIn({ id: credentialId });
  assert.equal(again.credentialId, credentialId);
  const u = new URL(opened);
  assert.equal(u.searchParams.get('client_id'), 'oaiapp_1');
  assert.ok(u.searchParams.get('id_token_hint'));
  assert.equal(u.searchParams.get('login_hint'), 'a@example.com');
  await plan.remove(credentialId);
  const revoke = f.calls.find((c) => c.url.endsWith('/oauth/revoke'))!;
  assert.equal(revoke.body!.get('token_type_hint'), 'refresh_token');
  assert.equal(revoke.body!.get('client_id'), 'oaiapp_1');
  assert.equal(plan.has(credentialId), false);
});

test('OpenAiProvider（plan）: ログインのトークンを Bearer で送り、max_output_tokens を送らない。上限の 429 は再試行しない', async () => {
  const real = globalThis.fetch;
  const sent: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  let status = 200;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    sent.push({ url, auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    if (status !== 200) {
      return new Response(JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } }), { status, headers: { 'content-type': 'application/json' } });
    }
    const response = {
      id: 'r1',
      object: 'response',
      status: 'completed',
      output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '{"ok":true}', annotations: [] }] }],
      usage: { input_tokens: 12, input_tokens_details: { cached_tokens: 4 }, output_tokens: 3, total_tokens: 15 },
    };
    // 本物の流れ方: SDK の知らない response.metadata が混じり、終わりの output は空（出力は output_item.done で届く）
    const ev = (o: Record<string, unknown>) => `event: ${String(o.type)}\ndata: ${JSON.stringify(o)}\n\n`;
    const sse = [
      ev({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }),
      ev({ type: 'response.output_item.done', output_index: 0, item: response.output[0] }),
      ev({ type: 'response.metadata', response_id: 'r1', metadata: {} }),
      ev({ type: 'response.completed', response: { ...response, output: [] } }),
    ].join('');
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    const used: unknown[] = [];
    const p = new OpenAiProvider({ label: 'ChatGPT', model: 'gpt-a', plan: async () => 'at-9', onUsage: (u) => used.push(u) });
    const r = await p.structured({ system: 's', text: 'x', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }, maxTokens: 100 });
    assert.deepEqual(r, { refused: false, text: '{"ok":true}' });
    assert.equal(sent[0]!.url, `${CHATGPT_API}/responses`);
    assert.equal(sent[0]!.auth, 'Bearer at-9');
    assert.equal(sent[0]!.body.store, false);
    assert.equal(sent[0]!.body.stream, true);
    assert.equal('max_output_tokens' in sent[0]!.body, false);
    // 使った量は記録に渡る
    assert.deepEqual(used, [{ input: 12, output: 3, cacheRead: 4 }]);
    status = 429;
    sent.length = 0;
    await assert.rejects(p.structured({ system: 's', text: 'x', schema: { type: 'object' }, maxTokens: 100 }), (e: Error & { retryable?: boolean }) => /利用上限/.test(e.message) && e.retryable === false);
    assert.equal(sent.length, 1);
    // ログインし直しが要るときは、その文言のまま止まる
    const out = new OpenAiProvider({ label: 'ChatGPT', model: 'gpt-a', plan: async () => Promise.reject(new PlanSignInError('ログインし直してください')) });
    await assert.rejects(out.structured({ system: 's', text: 'x', schema: { type: 'object' }, maxTokens: 100 }), PlanSignInError);
  } finally {
    globalThis.fetch = real;
  }
});

test('プランの経路にもキャッシュの指定を付け、断られたら外して送り直す（以後も外す）', async () => {
  const real = globalThis.fetch;
  const keys: unknown[] = [];
  let refuse = false;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    keys.push(body.prompt_cache_key);
    if (refuse && 'prompt_cache_key' in body) {
      // 使えない項目の名前は param にだけ入る
      return new Response(JSON.stringify({ error: { code: 'subscription_sharing_unsupported_capability', param: 'prompt_cache_key', message: 'unsupported' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    const response = { id: 'r1', object: 'response', status: 'completed', output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'はい', annotations: [] }] }] };
    return new Response(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    const p = new OpenAiProvider({ label: 'ChatGPT', model: 'gpt-a', plan: async () => 'at-9' });
    const turn = () => p.turn({ system: 's', tools: [], messages: [{ role: 'user', parts: [{ type: 'text', text: 'x' }] }], maxTokens: 100, cacheKey: 'k1' });
    assert.equal((await turn()).text, 'はい');
    assert.deepEqual(keys, ['k1']);
    refuse = true;
    keys.length = 0;
    assert.equal((await turn()).text, 'はい');
    assert.equal((await turn()).text, 'はい');
    assert.deepEqual(keys, ['k1', undefined, undefined]);
  } finally {
    globalThis.fetch = real;
  }
});
