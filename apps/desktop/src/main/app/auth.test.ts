// gnosis-echo へのサインイン（OAuth public client + PKCE）。発行元は偽物の fetch、暗号化は素通し
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTH_REDIRECT_URI, AuthService, authorizeUrl, parseCallback, pkcePair, tokensFrom, userFrom, type AuthDeps, type AuthStatus } from './auth.ts';

const ISSUER = 'https://clerk.example.test';

function setup(opts: { tokenStatus?: number; noKeychain?: boolean; config?: () => { issuer: string; clientId: string } | null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-auth-'));
  const opened: string[] = [];
  const posts: Array<{ url: string; body: URLSearchParams }> = [];
  const changes: AuthStatus[] = [];
  let now = 1_000_000;
  let tokenStatus = opts.tokenStatus ?? 200;
  let seq = 0;
  /** userinfo が返す人（アカウントの追加を試す） */
  let who = { sub: 'user_1', name: '山田', email: 'me@example.test' };
  const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const deps: AuthDeps = {
    config: opts.config ?? (() => ({ issuer: `${ISSUER}/`, clientId: 'cid' })),
    file: path.join(dir, 'auth.json'),
    encrypt: (plain) => (opts.noKeychain ? null : Buffer.from(`enc:${plain}`)),
    decrypt: (data) => {
      const s = data.toString();
      return s.startsWith('enc:') ? s.slice(4) : null;
    },
    ready: () => true,
    openExternal: async (url) => {
      opened.push(url);
    },
    fetch: async (url, init) => {
      if (url === `${ISSUER}/.well-known/openid-configuration`)
        return json(200, { authorization_endpoint: `${ISSUER}/oauth/authorize`, token_endpoint: `${ISSUER}/oauth/token`, userinfo_endpoint: `${ISSUER}/oauth/userinfo`, revocation_endpoint: `${ISSUER}/oauth/token/revoke` });
      if (url === `${ISSUER}/oauth/token`) {
        posts.push({ url, body: new URLSearchParams(init?.body ?? '') });
        if (tokenStatus !== 200) return json(tokenStatus, { error: 'invalid_grant', error_description: 'refresh token revoked' });
        seq++;
        const code = new URLSearchParams(init?.body ?? '').get('grant_type') === 'authorization_code';
        return json(200, { access_token: `at-${seq}`, refresh_token: code ? `rt-${seq}` : undefined, expires_in: 3600, token_type: 'Bearer' });
      }
      if (url === `${ISSUER}/oauth/userinfo`) {
        assert.match(init?.headers?.authorization ?? '', /^Bearer at-/);
        return json(200, who);
      }
      if (url === `${ISSUER}/oauth/token/revoke`) {
        posts.push({ url, body: new URLSearchParams(init?.body ?? '') });
        return json(200, {});
      }
      return json(404, {});
    },
    onChange: (s) => changes.push(s),
    now: () => now,
  };
  return {
    deps,
    opened,
    posts,
    changes,
    tick: (ms: number) => (now += ms),
    setTokenStatus: (s: number) => (tokenStatus = s),
    as: (next: { sub: string; name: string; email: string }) => (who = next),
  };
}

const stateOf = (url: string) => new URL(url).searchParams.get('state') ?? '';

test('PKCE: challenge は verifier の SHA-256（base64url）', () => {
  const { verifier, challenge } = pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
});

test('発行元の画面の URL: public client + PKCE、戻りはディープリンク', () => {
  const u = new URL(authorizeUrl(`${ISSUER}/oauth/authorize`, { clientId: 'cid', challenge: 'ch', state: 'st' }));
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('redirect_uri'), 'gnosis-echo://auth/callback');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(u.searchParams.get('scope') ?? '', /offline_access/);
  assert.equal(u.searchParams.has('client_secret'), false);
});

test('ディープリンクの読み分け: サインインの戻りだけ拾う', () => {
  assert.deepEqual(parseCallback('gnosis-echo://auth/callback?code=c&state=s'), { code: 'c', state: 's', error: undefined });
  assert.equal(parseCallback('gnosis-echo://auth/callback?error=access_denied&error_description=やめました&state=s')?.error, 'やめました');
  assert.equal(parseCallback('gnosis-echo://other/x?code=c'), null);
  assert.equal(parseCallback('https://auth/callback?code=c'), null);
  assert.equal(parseCallback('nope'), null);
});

test('トークンとユーザーの読み取り', () => {
  assert.deepEqual(tokensFrom({ access_token: 'a', refresh_token: 'r', expires_in: 60 }, 0), { accessToken: 'a', refreshToken: 'r', idToken: undefined, expiresAt: 60_000 });
  assert.equal(tokensFrom({ access_token: 'b' }, 0, { accessToken: 'a', refreshToken: 'r', expiresAt: 0 }).refreshToken, 'r');
  assert.throws(() => tokensFrom({}, 0));
  assert.deepEqual(userFrom({ sub: 'u', given_name: '太郎', family_name: '山田' }), { id: 'u', name: '太郎 山田' });
  assert.equal(userFrom({ name: 'x' }), null);
});

test('サインインの通し: ブラウザを開く → 戻りでコードを交換 → ユーザーを読み、暗号化して保存 → 起動し直しても残る', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  assert.deepEqual(auth.status(), { configured: true, signedIn: false, pending: false, user: null, accounts: [] });
  await auth.signIn();
  assert.equal(auth.status().pending, true);
  const url = t.opened[0]!;
  assert.ok(url.startsWith(`${ISSUER}/oauth/authorize?`));
  assert.equal(await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=the-code&state=${stateOf(url)}`), true);
  const ex = t.posts[0]!.body;
  assert.equal(ex.get('grant_type'), 'authorization_code');
  assert.equal(ex.get('code'), 'the-code');
  assert.equal(ex.get('client_id'), 'cid');
  // 送った verifier が challenge と合う
  assert.equal(crypto.createHash('sha256').update(ex.get('code_verifier') ?? '').digest('base64url'), new URL(url).searchParams.get('code_challenge'));
  const me = { id: 'user_1', name: '山田', email: 'me@example.test' };
  assert.deepEqual(auth.status(), { configured: true, signedIn: true, pending: false, user: me, accounts: [me] });
  assert.equal(t.changes.at(-1)?.signedIn, true);
  // 保存は暗号化されている（平文のトークンが無い）
  const raw = fs.readFileSync(t.deps.file, 'utf8');
  assert.ok(!raw.includes('at-1'));
  const again = new AuthService(t.deps);
  assert.equal(again.status().user?.id, 'user_1');
  assert.equal(await again.accessToken(), 'at-1');
});

test('鍵を使える前（app の ready より前）に聞かれても、サインアウトしたと覚えない（#1615）', async () => {
  const t = setup();
  const first = new AuthService(t.deps);
  await first.signIn();
  await first.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened[0]!)}`);
  // 起動し直した直後: 鍵はまだ使えない
  let ready = false;
  const again = new AuthService({ ...t.deps, ready: () => ready, decrypt: (d) => (ready ? t.deps.decrypt(d) : null) });
  assert.equal(again.status().signedIn, false);
  assert.equal(await again.accessToken(), null);
  assert.ok(fs.existsSync(t.deps.file));
  ready = true;
  assert.equal(again.status().user?.id, 'user_1');
  assert.equal(await again.accessToken(), 'at-1');
});

test('state が合わない・待っていない戻りは捨てる', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await assert.rejects(auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=x`), /合いません/);
  await auth.signIn();
  await assert.rejects(auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=wrong`), /合いません/);
  assert.equal(t.posts.length, 0);
  // 10 分を過ぎた戻りも捨てる
  t.tick(11 * 60 * 1000);
  await assert.rejects(auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened[0]!)}`), /合いません/);
  assert.equal(await auth.handleCallback('gnosis-echo://other'), false);
});

test('待ちが時間切れになったら外して知らせる', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const t = setup();
    const auth = new AuthService(t.deps);
    await auth.signIn();
    assert.equal(t.changes.at(-1)?.pending, true);
    mock.timers.tick(10 * 60 * 1000);
    assert.equal(t.changes.at(-1)?.pending, false);
    assert.equal(auth.status().pending, false);
  } finally {
    mock.timers.reset();
  }
});

test('発行元の画面でやめた: エラーを返し、待ちは外れる', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await auth.signIn();
  await assert.rejects(auth.handleCallback(`${AUTH_REDIRECT_URI}?error=access_denied&state=${stateOf(t.opened[0]!)}`), /access_denied/);
  assert.equal(auth.status().pending, false);
  assert.equal(auth.status().signedIn, false);
});

test('アクセストークンが切れたらリフレッシュ（新しいリフレッシュトークンが無ければ前のを使う）。発行元が断ったらサインアウト', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await auth.signIn();
  await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened[0]!)}`);
  assert.equal(await auth.accessToken(), 'at-1');
  t.tick(3600 * 1000);
  assert.equal(await auth.accessToken(), 'at-2');
  assert.equal(t.posts.at(-1)!.body.get('grant_type'), 'refresh_token');
  assert.equal(t.posts.at(-1)!.body.get('refresh_token'), 'rt-1');
  t.tick(3600 * 1000);
  assert.equal(await auth.accessToken(), 'at-3');
  assert.equal(t.posts.at(-1)!.body.get('refresh_token'), 'rt-1');
  t.tick(3600 * 1000);
  t.setTokenStatus(400);
  assert.equal(await auth.accessToken(), null);
  assert.equal(auth.status().signedIn, false);
  assert.ok(!fs.existsSync(t.deps.file));
});

test('通信できないだけならサインインのまま', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await auth.signIn();
  await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened[0]!)}`);
  t.tick(3600 * 1000);
  t.setTokenStatus(503);
  await assert.rejects(auth.accessToken(), /接続できませんでした/);
  assert.equal(auth.status().signedIn, true);
});

test('サインアウト: 手元の保存を消し、リフレッシュトークンの取り消しを頼む', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await auth.signIn();
  await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened[0]!)}`);
  await auth.signOut();
  assert.equal(auth.status().signedIn, false);
  assert.ok(!fs.existsSync(t.deps.file));
  assert.equal(t.posts.at(-1)!.url, `${ISSUER}/oauth/token/revoke`);
  assert.equal(t.posts.at(-1)!.body.get('token'), 'rt-1');
});

test('キーチェーンが使えなければ保存しない（その起動の間だけサインイン）', async () => {
  const t = setup({ noKeychain: true });
  const auth = new AuthService(t.deps);
  await auth.signIn();
  await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened[0]!)}`);
  assert.equal(auth.status().signedIn, true);
  assert.ok(!fs.existsSync(t.deps.file));
});

test('発行元が未設定ならサインインを始めない', async () => {
  const t = setup();
  const auth = new AuthService({ ...t.deps, config: () => null });
  assert.equal(auth.status().configured, false);
  await assert.rejects(auth.signIn(), /設定されていません/);
});

test('発行元・クライアントが替わったら、保存したトークンを新しい発行元へ送らずに消す（開発の Clerk → 本番）', async () => {
  let config = { issuer: `${ISSUER}/`, clientId: 'cid' };
  const t = setup({ config: () => config });
  const auth = new AuthService(t.deps);
  await auth.signIn();
  await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened[0]!)}`);
  assert.equal(new AuthService(t.deps).status().signedIn, true); // 同じ発行元なら残る
  let sent = t.posts.length;
  for (const next of [{ issuer: 'https://clerk.other.test', clientId: 'cid' }, { issuer: `${ISSUER}/`, clientId: 'other' }]) {
    config = next;
    const after = new AuthService(t.deps);
    assert.equal(after.status().signedIn, false);
    assert.equal(await after.accessToken(), null);
    await after.signOut();
    assert.equal(t.posts.length, sent, '新しい発行元へリフレッシュ・取り消しを送らない');
    assert.equal(fs.existsSync(t.deps.file), false);
    // 戻しても消えたまま（入り直し）
    config = { issuer: `${ISSUER}/`, clientId: 'cid' };
    assert.equal(new AuthService(t.deps).status().signedIn, false);
    await auth.signIn();
    await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(t.opened.at(-1)!)}`);
    sent = t.posts.length;
  }
});

test('どこの発行元のものか書いていない前の形式の保存は読まない', () => {
  const t = setup();
  fs.writeFileSync(t.deps.file, JSON.stringify({ data: Buffer.from(`enc:${JSON.stringify({ accessToken: 'old', refreshToken: 'rt', expiresAt: 0, user: { id: 'u' } })}`).toString('base64') }));
  const auth = new AuthService(t.deps);
  assert.equal(auth.status().signedIn, false);
  assert.equal(fs.existsSync(t.deps.file), false);
});

/** サインインして戻ってくるまで（userinfo は who の人） */
async function signInAs(t: ReturnType<typeof setup>, auth: AuthService, who: { sub: string; name: string; email: string }, add = true) {
  t.as(who);
  await auth.signIn({ add });
  const url = t.opened.at(-1)!;
  await auth.handleCallback(`${AUTH_REDIRECT_URI}?code=c&state=${stateOf(url)}`);
  return url;
}
const A = { sub: 'user_a', name: 'A さん', email: 'a@example.test' };
const B = { sub: 'user_b', name: 'B さん', email: 'b@example.test' };

test('複数のアカウント: 追加は選び直させ、足した人を使う。切り替えるとトークンもその人のもの。起動し直しても残る', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  const first = await signInAs(t, auth, A);
  // 一人目はいつものサインイン（選び直させない）
  assert.equal(new URL(first).searchParams.has('prompt'), false);
  const second = await signInAs(t, auth, B);
  assert.equal(new URL(second).searchParams.get('prompt'), 'login');
  assert.deepEqual(auth.status().accounts.map((u) => u.id), ['user_a', 'user_b']);
  assert.equal(auth.status().user?.id, 'user_b');
  assert.equal(await auth.accessToken(), 'at-2');
  auth.switchTo('user_a');
  assert.equal(auth.status().user?.id, 'user_a');
  assert.equal(t.changes.at(-1)?.user?.id, 'user_a');
  assert.equal(await auth.accessToken(), 'at-1');
  assert.throws(() => auth.switchTo('nobody'), /サインインしていません/);
  const again = new AuthService(t.deps);
  assert.equal(again.status().user?.id, 'user_a');
  assert.deepEqual(again.status().accounts.map((u) => u.id), ['user_a', 'user_b']);
  assert.ok(!fs.readFileSync(t.deps.file, 'utf8').includes('at-2'));
});

test('複数のアカウント: 同じ人を足し直すと一覧は増えず、トークンが新しくなる', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await signInAs(t, auth, A);
  await signInAs(t, auth, B);
  await signInAs(t, auth, A);
  assert.deepEqual(auth.status().accounts.map((u) => u.id), ['user_a', 'user_b']);
  assert.equal(auth.status().user?.id, 'user_a');
  assert.equal(await auth.accessToken(), 'at-3');
});

test('複数のアカウント: 人ごとにサインアウト。使っている人を外したら残りの先頭を使う', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await signInAs(t, auth, A);
  await signInAs(t, auth, B);
  await auth.signOut('user_a');
  assert.equal(t.posts.at(-1)!.body.get('token'), 'rt-1');
  assert.equal(auth.status().user?.id, 'user_b');
  assert.deepEqual(auth.status().accounts.map((u) => u.id), ['user_b']);
  await signInAs(t, auth, A);
  await auth.signOut();
  assert.equal(auth.status().user?.id, 'user_b');
  await auth.signOut();
  assert.equal(auth.status().signedIn, false);
  assert.ok(!fs.existsSync(t.deps.file));
});

test('複数のアカウント: 使っている人のトークンが断られたらその人だけ外し、別の人に勝手に替えない', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await signInAs(t, auth, A);
  await signInAs(t, auth, B);
  t.tick(3600 * 1000);
  t.setTokenStatus(400);
  assert.equal(await auth.accessToken(), null);
  assert.equal(auth.status().signedIn, false);
  assert.equal(auth.status().user, null);
  assert.deepEqual(auth.status().accounts.map((u) => u.id), ['user_a']);
  t.setTokenStatus(200);
  auth.switchTo('user_a');
  assert.equal(await auth.accessToken(), 'at-3');
  assert.equal(t.posts.at(-1)!.body.get('refresh_token'), 'rt-1');
});

test('前の版の保存（1 人分）はそのまま読み、使っているアカウントにする', () => {
  const t = setup();
  const old = { accessToken: 'old', refreshToken: 'rt', expiresAt: 9e15, user: { id: 'u_old' }, issuer: ISSUER, clientId: 'cid' };
  fs.writeFileSync(t.deps.file, JSON.stringify({ data: Buffer.from(`enc:${JSON.stringify(old)}`).toString('base64') }));
  const auth = new AuthService(t.deps);
  assert.equal(auth.status().user?.id, 'u_old');
  assert.deepEqual(auth.status().accounts.map((u) => u.id), ['u_old']);
});

test('複数のアカウント: 使用中でない人のトークンも id で取れる（端末どうしの共有は共有を入れた人で続ける）。いない人は null', async () => {
  const t = setup();
  const auth = new AuthService(t.deps);
  await signInAs(t, auth, A);
  await signInAs(t, auth, B);
  assert.equal(auth.status().user?.id, 'user_b');
  assert.equal(await auth.accessToken('user_a'), 'at-1');
  assert.equal(await auth.accessToken('user_b'), 'at-2');
  assert.equal(await auth.accessToken('nobody'), null);
  // 切れていればその人のトークンをリフレッシュする（使用中は替わらない）
  t.tick(2 * 3600 * 1000);
  assert.equal(await auth.accessToken('user_a'), 'at-3');
  assert.equal(auth.status().user?.id, 'user_b');
});
