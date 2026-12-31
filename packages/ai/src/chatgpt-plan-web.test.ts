import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PLAN_SCOPE, type PlanCredential } from './chatgpt-plan-protocol.ts';
import { PlanSignInError } from './chatgpt-plan-token.ts';
import { WebPlan, verifyIdTokenWeb, type PlanCallback } from './chatgpt-plan-web.ts';

const NOW = 1_800_000_000_000;
const good = { iss: 'https://auth.openai.com', aud: 'oaiapp_1', sub: 'user-1', email: 'a@example.com', exp: NOW / 1000 + 3600, nonce: 'n1' };
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwkOf = (key: crypto.KeyObject, kid: string) => ({ ...key.export({ format: 'jwk' }), kid, use: 'sig' }) as { kid: string };
const keys = [jwkOf(rsa.publicKey, 'k1'), jwkOf(ec.publicKey, 'k2')];

function idToken(claims: Record<string, unknown>, alg = 'RS256', key = rsa.privateKey): string {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const text = `${part({ alg, kid: alg === 'ES256' ? 'k2' : 'k1' })}.${part(claims)}`;
  const how = alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' as const } : alg === 'PS256' ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 } : key;
  return `${text}.${crypto.sign('sha256', Buffer.from(text), how).toString('base64url')}`;
}

test('ID トークン: 署名の方式ごとに通り、署名・発行元・宛先・期限・nonce が違えば断る', async () => {
  const expect = { clientId: 'oaiapp_1', nonce: 'n1', now: NOW };
  for (const [alg, key] of [['RS256', rsa.privateKey], ['PS256', rsa.privateKey], ['ES256', ec.privateKey]] as const) {
    assert.deepEqual(await verifyIdTokenWeb(idToken({ ...good, email: 'あ@example.com' }, alg, key), keys, expect), { sub: 'user-1', email: 'あ@example.com' }, alg);
  }
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(verifyIdTokenWeb(idToken(good, 'RS256', other), keys, expect), /署名が合いません/);
  await assert.rejects(verifyIdTokenWeb(idToken({ ...good, iss: 'https://evil.example' }), keys, expect), /発行元/);
  await assert.rejects(verifyIdTokenWeb(idToken({ ...good, aud: 'x' }), keys, expect), /宛先/);
  await assert.rejects(verifyIdTokenWeb(idToken({ ...good, exp: NOW / 1000 - 3600 }), keys, expect), /期限/);
  await assert.rejects(verifyIdTokenWeb(idToken({ ...good, nonce: 'x' }), keys, expect), /今回のログイン/);
  await assert.rejects(verifyIdTokenWeb(idToken(good), [{ kid: 'a' }, { kid: 'b' }], expect), /鍵が見つかりません/);
  // 署名なし・Object の持ち物の名前は、方式として受けない
  for (const alg of ['none', 'constructor']) {
    const token = `${Buffer.from(JSON.stringify({ alg, kid: 'k1' })).toString('base64url')}.${idToken(good).split('.')[1]}.AAAA`;
    await assert.rejects(verifyIdTokenWeb(token, keys, expect), /署名方式/);
  }
});

type Reply = { status: number; body: unknown };
function world(opts: { saved?: PlanCredential; back?: (cb: PlanCallback) => PlanCallback; scope?: string; sub?: string; refresh?: () => Reply | Promise<Reply> } = {}) {
  const w = {
    now: NOW, saved: opts.saved ?? (null as PlanCredential | null), calls: [] as URLSearchParams[], urls: [] as string[], opened: [] as URL[], closed: 0,
    save: async (c: PlanCredential | null): Promise<void> => void (w.saved = c),
    start: () => WebPlan.start({
      load: async () => w.saved,
      save: (c) => w.save(c),
      hostId: async () => 'urn:uuid:h',
      listen: async () => ({ redirectUri: 'http://127.0.0.1:1455/auth/callback', callback, close: async () => void w.closed++ }),
      open: async (url) => {
        const u = new URL(url);
        w.opened.push(u);
        const cb = { state: u.searchParams.get('state')!, code: 'code-1', ...(u.searchParams.get('client_id') === 'dynamic_agent_client' ? { clientId: 'oaiapp_1' } : {}) };
        resolve(opts.back ? opts.back(cb) : cb);
      },
      jwks: async () => ({ keys }),
      now: () => w.now,
      fetch: async (url, init) => {
        const body = new URLSearchParams(init?.body ?? '');
        w.urls.push(url);
        w.calls.push(body);
        const r: Reply = body.get('grant_type') === 'authorization_code'
          ? { status: 200, body: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope: opts.scope ?? `openid ${PLAN_SCOPE}`, id_token: idToken({ ...good, sub: opts.sub ?? 'user-1', nonce: w.opened.at(-1)!.searchParams.get('nonce') }) } }
          : body.get('grant_type') === 'refresh_token' ? await (opts.refresh?.() ?? { status: 200, body: { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 } })
            : { status: 200, body: { models: [{ slug: 'gpt-a', display_name: 'GPT A', visibility: 'list' }] } };
        return { ok: r.status < 300, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
      },
    }),
  };
  let resolve!: (cb: PlanCallback) => void;
  const callback = new Promise<PlanCallback>((ok) => (resolve = ok));
  return w;
}
const cred: PlanCredential = { subject: 'user-1', email: 'a@example.com', clientId: 'oaiapp_1', scopes: [PLAN_SCOPE], idToken: 'old', accessToken: 'at-0', refreshToken: 'rt-0', expiresAt: NOW - 1 };

test('ログイン: PKCE の組が合い、受け取り口を閉じ、保存して、開き直しても使える', async () => {
  const w = world();
  const plan = await w.start();
  assert.equal(plan.account(), null);
  await assert.rejects(plan.accessToken(), PlanSignInError);
  await plan.signIn();
  assert.equal(crypto.createHash('sha256').update(w.calls[0]!.get('code_verifier')!).digest('base64url'), w.opened[0]!.searchParams.get('code_challenge'));
  assert.equal(w.calls[0]!.get('redirect_uri'), 'http://127.0.0.1:1455/auth/callback');
  assert.equal(w.closed, 1);
  assert.deepEqual(plan.account(), { email: 'a@example.com', signedIn: true, planAllowed: true });
  assert.equal(await (await w.start()).accessToken(), 'at-1');
  assert.deepEqual(await plan.models(), [{ slug: 'gpt-a', name: 'GPT A' }]);
});

test('ログイン: 合わない戻り・断られた・別の登録・別のアカウントでは、鍵に引き換えない・保存しない', async () => {
  for (const [back, why] of [
    [(cb: PlanCallback) => ({ ...cb, state: 'x' }), /echo が始めたものではありません/],
    [(cb: PlanCallback) => ({ state: cb.state, error: 'access_denied' }), /やめられました/],
    [(cb: PlanCallback) => ({ ...cb, code: undefined }), /コードがありません/],
    [(cb: PlanCallback) => ({ ...cb, clientId: undefined }), /登録が終わっていません/],
  ] as const) {
    const w = world({ back });
    await assert.rejects((await w.start()).signIn(), why);
    assert.deepEqual([w.calls.length, w.saved, w.closed], [0, null, 1]);
  }
  const other = world({ saved: cred, back: (cb) => ({ ...cb, clientId: 'oaiapp_2' }) });
  await assert.rejects((await other.start()).signIn(), /この接続の登録と違います/);
  const who = world({ saved: cred, sub: 'user-2' });
  await assert.rejects((await who.start()).signIn(), /別の ChatGPT アカウント/);
  assert.deepEqual(who.saved, cred);
});

test('更新: 同時に頼んでも 1 回だけ。入れ替わった鍵を保存する', async () => {
  const w = world({ saved: cred });
  const plan = await w.start();
  assert.deepEqual(await Promise.all([plan.accessToken(), plan.accessToken()]), ['at-2', 'at-2']);
  assert.equal(w.calls.length, 1);
  assert.equal(w.saved?.refreshToken, 'rt-2');
  w.now += 3600_000;
  await plan.accessToken();
  assert.equal(w.calls[1]!.get('refresh_token'), 'rt-2');
});

test('更新: 取り消されていたらつなぎ直し。通信できないだけなら鍵を残す', async () => {
  const dead = world({ saved: cred, refresh: () => ({ status: 400, body: { error: 'invalid_grant' } }) });
  const plan = await dead.start();
  await assert.rejects(plan.accessToken(), PlanSignInError);
  assert.deepEqual(plan.account(), { email: 'a@example.com', signedIn: false, planAllowed: true });
  assert.equal(dead.saved?.refreshToken, undefined);
  const down = world({ saved: cred, refresh: () => ({ status: 503, body: {} }) });
  await assert.rejects((await down.start()).accessToken(), /更新できませんでした/);
  assert.equal(down.saved?.refreshToken, 'rt-0');
});

test('切る: 手元から消して取り消す。更新の途中で切ったら、後から届いた鍵を書き戻さない', async () => {
  let answer!: (r: Reply) => void;
  const w = world({ saved: cred, refresh: () => new Promise((ok) => (answer = ok)) });
  const plan = await w.start();
  const late = plan.accessToken();
  await plan.remove();
  answer({ status: 200, body: { access_token: 'at-9', refresh_token: 'rt-9' } });
  await assert.rejects(late, PlanSignInError);
  assert.equal(w.saved, null);
  assert.equal(plan.account(), null);
  assert.ok(w.urls.at(-1)!.endsWith('/revoke'));
});

test('切る: 消している間に更新が届いても、鍵を書き戻さない', async () => {
  let answer!: (r: Reply) => void;
  const w = world({ saved: cred, refresh: () => new Promise((ok) => (answer = ok)) });
  let erase!: () => void;
  const written: unknown[] = [];
  w.save = async (c) => {
    if (!c) await new Promise<void>((ok) => (erase = ok));
    written.push(c);
  };
  const plan = await w.start();
  const late = plan.accessToken();
  const off = plan.remove();
  await new Promise((ok) => setTimeout(ok));
  answer({ status: 200, body: { access_token: 'at-9', refresh_token: 'rt-9' } });
  await assert.rejects(late, PlanSignInError);
  erase();
  await off;
  assert.deepEqual(written, [null]);
  assert.equal(plan.account(), null);
});

test('プランの利用を許可していなければ、呼ばずに知らせる', async () => {
  const w = world({ scope: 'openid' });
  const plan = await w.start();
  await plan.signIn();
  assert.equal(plan.account()?.planAllowed, false);
  await assert.rejects(plan.models(), /許可されていません/);
});
