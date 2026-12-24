// Google でログイン（OAuth）のテスト。実際の Google には繋がず、キーチェーンにも書かない（環境変数と差し替えの保存先）。
import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { deleteInternalSecret, resolveInternalSecret, setInternalSecret, googleAuthUrl, googlePickUrl, googleLogin, googleOAuthConfig, signInGoogleDrive, googleAccessToken, useGoogleLoginStore, signOutGoogleDrive, fetchDriveFile, cancelGoogleSignIn, pickGoogleDriveFiles, googlePickedToken, driveFileNames } from '../dist/index.js';

const realFetch = globalThis.fetch;
const ENV = { ECHO_GOOGLE_CLIENT_ID: 'cid', ECHO_GOOGLE_CLIENT_SECRET: 'sec' };
let saved = null;
beforeEach(() => {
  Object.assign(process.env, ENV);
  saved = null;
  useGoogleLoginStore({ read: () => saved, write: (v) => (saved = v), remove: () => { const had = saved !== null; saved = null; return had; } });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  useGoogleLoginStore(null);
  for (const k of Object.keys(ENV)) delete process.env[k];
});
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });

test('スコープは drive.file だけで、PKCE とリフレッシュトークンを求める', () => {
  const u = new URL(googleAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1:1/oauth/callback', state: 's', challenge: 'c' }));
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'offline');
});

test('組み込みのクライアントが揃っていて、環境変数で 1 つずつ差し替えられる', () => {
  for (const k of Object.keys(ENV)) delete process.env[k];
  const built = googleOAuthConfig();
  assert.ok(built, '組み込みの値が欠けると「Google でログイン」が出ない');
  assert.match(built.clientId, /\.apps\.googleusercontent\.com$/);
  assert.deepEqual(Object.keys(built).sort(), ['clientId', 'clientSecret'], 'API キー・appId は要らない（ピッカーは認可の URL で出す）');
  process.env.ECHO_GOOGLE_CLIENT_SECRET = 'sec';
  assert.deepEqual(googleOAuthConfig(), { ...built, clientSecret: 'sec' });
});

test('ファイルを選ぶ URL は同じクライアント・drive.file に trigger_onepick を足し、リフレッシュトークンは求めない', () => {
  const u = new URL(googlePickUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1:1/oauth/callback', state: 's', challenge: 'c', loginHint: 'me@example.com' }));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(u.searchParams.get('trigger_onepick'), 'true');
  assert.equal(u.searchParams.get('allow_multiple'), 'true');
  assert.equal(u.searchParams.get('prompt'), 'consent');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('login_hint'), 'me@example.com');
  assert.equal(u.searchParams.get('access_type'), null);
});

test('state が合わない戻りは捨て、合う戻りのコードを交換して保存する', async () => {
  const posts = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.includes('/token')) {
      posts.push(new URLSearchParams(init.body));
      return json({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600 });
    }
    return json({ user: { emailAddress: 'me@example.com' } });
  };
  const login = await signInGoogleDrive({
    openExternal: async (url) => {
      const u = new URL(url);
      const back = new URL(u.searchParams.get('redirect_uri'));
      back.searchParams.set('code', 'evil');
      back.searchParams.set('state', 'wrong');
      assert.equal((await realFetch(back)).status, 400);
      back.searchParams.set('code', 'good');
      back.searchParams.set('state', u.searchParams.get('state'));
      assert.equal((await realFetch(back)).status, 200);
    },
  });
  assert.deepEqual(login, { refreshToken: 'r1', email: 'me@example.com' });
  assert.deepEqual(JSON.parse(saved), login);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].get('code'), 'good');
  assert.ok(posts[0].get('code_verifier'));
});

test('リフレッシュトークンからアクセストークンを得て、使い回す', async () => {
  saved = JSON.stringify({ refreshToken: 'r2' });
  const posts = [];
  globalThis.fetch = async (_u, init) => {
    posts.push(new URLSearchParams(init.body));
    return json({ access_token: 'a2', expires_in: 3600 });
  };
  assert.equal(await googleAccessToken(), 'a2');
  assert.equal(posts[0].get('grant_type'), 'refresh_token');
  assert.equal(posts[0].get('refresh_token'), 'r2');
  assert.equal(await googleAccessToken(), 'a2');
  assert.equal(posts.length, 1);
});

test('取り消されたログインは手元から消す。ログアウトは取り消しの失敗を返す', async () => {
  saved = JSON.stringify({ refreshToken: 'r3' });
  globalThis.fetch = async () => json({ error: 'invalid_grant' }, 400);
  await assert.rejects(googleAccessToken());
  assert.equal(saved, null);
  saved = JSON.stringify({ refreshToken: 'r4' });
  globalThis.fetch = async () => new Response('', { status: 500 });
  assert.deepEqual(await signOutGoogleDrive(), { removed: true, revoked: false });
  assert.equal(saved, null);
});

// Windows の資格情報は 1 件 2560 バイト（UTF-16 で 1280 文字）まで。本物に書くので CI の Windows だけで走らせる
test('Google の上限いっぱいのトークンでも Windows の資格情報に保存でき、読み戻せる', { skip: !(process.platform === 'win32' && process.env.CI) }, async () => {
  // 本物の保存先だが、使い捨ての名前にして本物のログインには触らない
  const name = `GNOSIS_ECHO_TEST_${process.pid}_${Date.now()}`;
  useGoogleLoginStore({ read: () => resolveInternalSecret(name)?.value ?? null, write: (v) => setInternalSecret(name, v), remove: () => deleteInternalSecret(name) });
  const refreshToken = 'r'.repeat(512); // Google の文書の上限
  const email = `${'m'.repeat(64)}@${'d'.repeat(250)}.jp`;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.includes('/token')) return json({ access_token: 'a', refresh_token: refreshToken, expires_in: 3600 });
    if (url.includes('/revoke')) return json({});
    return json({ user: { emailAddress: email } });
  };
  try {
    await signInGoogleDrive({
      openExternal: async (url) => {
        const u = new URL(url);
        const back = new URL(u.searchParams.get('redirect_uri'));
        back.searchParams.set('code', 'c');
        back.searchParams.set('state', u.searchParams.get('state'));
        await realFetch(back);
      },
    });
    assert.deepEqual(googleLogin(), { refreshToken, email });
  } finally {
    await signOutGoogleDrive();
  }
  assert.equal(googleLogin(), null);
});

test('ログインで読んだドライブのファイルには、サービスアカウントの印を付けない（送り先を絞る対象になる）', async () => {
  saved = JSON.stringify({ refreshToken: 'r5' });
  const auth = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/token')) return json({ access_token: 'a5', expires_in: 3600 });
    auth.push(new Headers(init?.headers).get('authorization'));
    if (url.includes('fields=')) return json({ id: 'f1', name: 'memo.txt', mimeType: 'text/plain', size: '2' });
    return new Response('hi');
  };
  const doc = await fetchDriveFile('1AbCdEfGhIjKlMnOpQrStUvWxYz012345');
  assert.equal(doc.kind, 'bytes');
  assert.equal(doc.readWith, undefined);
  assert.ok(auth.every((a) => a === 'Bearer a5'));
});

/** 既定のブラウザの代わりに、Google から戻ってきたことにする */
const comeBack = async (url, code = 'c') => {
  const u = new URL(url);
  const back = new URL(u.searchParams.get('redirect_uri'));
  back.searchParams.set('code', code);
  back.searchParams.set('state', u.searchParams.get('state'));
  await realFetch(back);
};

test('戻りを受けた後にやめたログインは保存せず、得たトークンは取り消す', async () => {
  const revoked = [];
  let cancelDuringExchange = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.includes('/revoke')) return (revoked.push(new URLSearchParams(init.body).get('token')), new Response(''));
    if (url.includes('/token')) {
      if (cancelDuringExchange) cancelGoogleSignIn();
      return json({ access_token: 'a6', refresh_token: 'r6', expires_in: 3600 });
    }
    return json({ user: { emailAddress: 'me@example.com' } });
  };
  cancelDuringExchange = true;
  await assert.rejects(signInGoogleDrive({ openExternal: (url) => comeBack(url) }));
  assert.equal(saved, null);
  assert.deepEqual(revoked, ['r6']);
});

test('トークンの交換の後（メールアドレスを引いている間）にログアウトしても、ログインを保存し直さない', async () => {
  const revoked = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.includes('/revoke')) return (revoked.push(new URLSearchParams(init.body).get('token')), new Response(''));
    if (url.includes('/token')) return json({ access_token: 'a7', refresh_token: 'r7', expires_in: 3600 });
    // メールアドレスを引いている間にログアウト
    await signOutGoogleDrive();
    return json({ user: { emailAddress: 'me@example.com' } });
  };
  await assert.rejects(signInGoogleDrive({ openExternal: (url) => comeBack(url) }), /やめました/);
  assert.equal(saved, null);
  assert.deepEqual(revoked, ['r7']);
});

test('同じアカウントで入り直しても古いトークンを取り消さない（許可ごと消えるため）。別アカウントなら取り消す', async () => {
  const revoked = [];
  let next = { rt: 'new1', email: 'me@example.com' };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.includes('/revoke')) return (revoked.push(new URLSearchParams(init.body).get('token')), new Response(''));
    if (url.includes('/token')) return json({ access_token: 'a', refresh_token: next.rt, expires_in: 3600 });
    return json({ user: { emailAddress: next.email } });
  };
  saved = JSON.stringify({ refreshToken: 'old', email: 'me@example.com' });
  await signInGoogleDrive({ openExternal: (url) => comeBack(url) });
  assert.deepEqual(revoked, []);
  assert.equal(JSON.parse(saved).refreshToken, 'new1');
  next = { rt: 'new2', email: 'other@example.com' };
  await signInGoogleDrive({ openExternal: (url) => comeBack(url) });
  assert.deepEqual(revoked, ['new1']);
  assert.equal(JSON.parse(saved).refreshToken, 'new2');
});

test('古いログインの更新が取り消し済みで返っても、その間に入り直した新しいログインは消さない', async () => {
  saved = JSON.stringify({ refreshToken: 'stale' });
  globalThis.fetch = async () => {
    // 更新の通信中に、別のログインへ入れ替わった
    saved = JSON.stringify({ refreshToken: 'fresh' });
    return json({ error: 'invalid_grant' }, 400);
  };
  await assert.rejects(googleAccessToken());
  assert.equal(JSON.parse(saved).refreshToken, 'fresh');
});

test('ログインで読めないとき: 見つからない・権限が無いなら選び直しの案内、通信や Google 側の失敗はやり直しの案内', async () => {
  for (const [status, expect] of [
    [404, /選ばれていない/],
    [403, /選ばれていない/],
    [503, /少し待ってからやり直してください（503 Service Unavailable）/],
  ]) {
    saved = JSON.stringify({ refreshToken: 'r6' });
    globalThis.fetch = async (input) => {
      if (String(input).includes('/token')) return json({ access_token: 'a6', expires_in: 3600 });
      return new Response('{"error":{}}', { status, statusText: status === 503 ? 'Service Unavailable' : status === 404 ? 'Not Found' : 'Forbidden' });
    };
    await assert.rejects(fetchDriveFile('1AbCdEfGhIjKlMnOpQrStUvWxYz012345'), (e) => expect.test(e.message) && !e.message.includes('{"error"'));
  }
  globalThis.fetch = async (input) => {
    if (String(input).includes('/token')) return json({ access_token: 'a6', expires_in: 3600 });
    throw new TypeError('fetch failed');
  };
  await assert.rejects(fetchDriveFile('1AbCdEfGhIjKlMnOpQrStUvWxYz012345'), /少し待ってからやり直してください（fetch failed）/);
});

test('選ぶ流れ: 戻りの picked_file_ids を返し、交換したトークンでその id だけ読める。保存はしない', async () => {
  saved = JSON.stringify({ refreshToken: 'login', email: 'me@example.com' });
  const posts = [];
  const auth = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.includes('/token')) {
      posts.push(new URLSearchParams(init.body));
      return json({ access_token: 'picked-token', expires_in: 3600 });
    }
    auth.push(new Headers(init?.headers).get('authorization'));
    if (url.includes('fields=id,name&')) return json({ id: url.match(/files\/([^?]+)/)[1], name: `name-${url.match(/files\/([^?]+)/)[1]}` });
    if (url.includes('fields=')) return json({ id: 'f1', name: 'memo.txt', mimeType: 'text/plain', size: '2' });
    return new Response('hi');
  };
  const ids = await pickGoogleDriveFiles({
    open: async (url, cancel) => {
      assert.equal(typeof cancel, 'function');
      const u = new URL(url);
      assert.equal(u.searchParams.get('trigger_onepick'), 'true');
      assert.equal(u.searchParams.get('login_hint'), 'me@example.com');
      const back = new URL(u.searchParams.get('redirect_uri'));
      back.searchParams.set('code', 'pick-code');
      back.searchParams.set('state', u.searchParams.get('state'));
      back.searchParams.set('picked_file_ids', 'AbCdEfGhIj, KlMnOpQrSt');
      back.searchParams.set('scope', 'https://www.googleapis.com/auth/drive.file');
      const res = await realFetch(back);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /echo に戻って/);
    },
  });
  assert.deepEqual(ids, ['AbCdEfGhIj', 'KlMnOpQrSt']);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].get('code'), 'pick-code');
  assert.ok(posts[0].get('code_verifier'));
  // ログインの保存はそのまま
  assert.deepEqual(JSON.parse(saved), { refreshToken: 'login', email: 'me@example.com' });
  assert.equal(googlePickedToken('AbCdEfGhIj'), 'picked-token');
  assert.equal(googlePickedToken('other'), null);
  assert.deepEqual(await driveFileNames(['AbCdEfGhIj', 'zzzzzz']), [{ id: 'AbCdEfGhIj', name: 'name-AbCdEfGhIj' }, { id: 'zzzzzz', name: 'zzzzzz' }]);
  // 選んだファイルは、ログインのトークンの更新をせずにそのトークンで読む
  const doc = await fetchDriveFile('AbCdEfGhIj');
  assert.equal(doc.kind, 'bytes');
  assert.equal(doc.readWith, undefined, 'ログインと同じく送り先を絞る対象');
  assert.ok(auth.every((a) => a === 'Bearer picked-token'), auth.join());
  assert.equal(posts.length, 1, 'リフレッシュトークンの交換は起きない');
});

test('選ぶ流れ: Google の画面でやめた（access_denied）・echo がやめた・何も選ばなかったら null か空で、失敗にしない', async () => {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    return json({ access_token: 'x', expires_in: 3600 });
  };
  const deny = await pickGoogleDriveFiles({
    open: async (url) => {
      const u = new URL(url);
      const back = new URL(u.searchParams.get('redirect_uri'));
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('state', u.searchParams.get('state'));
      await realFetch(back);
    },
  });
  assert.equal(deny, null);
  assert.equal(await pickGoogleDriveFiles({ open: () => cancelGoogleSignIn() }), null);
  // 渡された cancel はその流れだけをやめる
  assert.equal(await pickGoogleDriveFiles({ open: (_url, cancel) => cancel() }), null);
  assert.deepEqual(await pickGoogleDriveFiles({ open: (url) => comeBack(url) }), []);
  assert.equal(googlePickedToken('anything'), null);
});

test('選ぶ流れの cancel は、後から始まったログインを巻き込まない', async () => {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url.includes('/token')) return json({ access_token: 'a8', refresh_token: 'r8', expires_in: 3600 });
    return json({ user: { emailAddress: 'me@example.com' } });
  };
  let staleCancel;
  const pick = pickGoogleDriveFiles({ open: (_url, cancel) => void (staleCancel = cancel) });
  // ログインを始めると選ぶ流れはやめになる。古い流れの cancel を呼んでもログインは止まらない
  const login = signInGoogleDrive({
    openExternal: async (url) => {
      staleCancel();
      await comeBack(url);
    },
  });
  assert.equal(await pick, null);
  assert.deepEqual(await login, { refreshToken: 'r8', email: 'me@example.com' });
});

test('選ぶ流れ: それ以外の error は失敗として伝える', async () => {
  globalThis.fetch = async (input, init) => (String(input).startsWith('http://127.0.0.1') ? realFetch(input, init) : json({}));
  await assert.rejects(
    pickGoogleDriveFiles({
      open: async (url) => {
        const u = new URL(url);
        const back = new URL(u.searchParams.get('redirect_uri'));
        back.searchParams.set('error', 'invalid_client');
        back.searchParams.set('state', u.searchParams.get('state'));
        await realFetch(back);
      },
    }),
    /invalid_client/,
  );
});
