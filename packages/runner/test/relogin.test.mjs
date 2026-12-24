// 切れたログイン状態を、保存したログイン＋認証アプリの鍵でログインし直す（reloginIfExpired。CLI の run・look、#942）。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。値の置き場は偽物（本物のキーチェーンに触らない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { addAuthenticator, chooseAuthenticator, parseTotp, readStorageState, saveLogin, setLoginAuto, totpCode } from '@gnosis-echo/core';
import { reloginAll, reloginIfExpired } from '../dist/relogin.js';

const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const USER = 'a@example.test';
const PASS = 'pw-1';

function memoryStore() {
  const m = new Map();
  return { get: (n) => m.get(n) ?? null, set: (n, v) => void m.set(n, v), remove: (n) => void m.delete(n) };
}

/** Cookie が無ければ /login へ。/login（ユーザー名・パスワード）→ /mfa（コード）→ Cookie を付けて / */
async function serve({ bridge = false, hang = false, mfaFirst = false, publicTop = false } = {}) {
  const posts = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const signedIn = /(^|;\s*)sid=(ok|other)/.test(req.headers.cookie ?? '');
    const html = (body) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><body>${body}</body>`);
    };
    const go = (to, cookie) => {
      res.writeHead(302, { location: to, ...(cookie ? { 'set-cookie': cookie } : {}) });
      res.end();
    };
    if (url.pathname === '/check') {
      posts.push('check');
      return go(url.searchParams.get('u') === USER && url.searchParams.get('p') === PASS ? (bridge ? '/wait' : '/mfa') : '/login?bad=1');
    }
    if (url.pathname === '/verify') {
      posts.push('verify');
      const p = parseTotp(SEED);
      const ok = [-1, 0, 1].some((k) => totpCode(p, Date.now() + k * p.period * 1000) === url.searchParams.get('c'));
      return go(ok ? '/' : '/login', ok ? 'sid=ok; Path=/' : undefined);
    }
    // 途中の画面（ログインの欄が無い）から、少しして画面の中でコードの画面へ移るサービス
    if (url.pathname === '/wait') return html('<p>loading</p><script>setTimeout(() => location.replace("/mfa"), 1000)</script>');
    // ページが echo の見分けの関数を、返事をしないものに差し替える
    if (url.pathname === '/login' && hang) return html('<script>window.__echoLoginScan = () => new Promise(() => {})</script><form action="/check"><input name="p" type="password"></form>');
    if (url.pathname === '/login') return html('<form action="/check"><input name="u" type="email" autocomplete="username"><input name="p" type="password"><button>ログイン</button></form>');
    if (url.pathname === '/mfa') return html('<form action="/verify"><input name="c" autocomplete="one-time-code"><button>認証する</button></form>');
    // トップは公開で、中（/app）だけログインが要るサイト
    if (publicTop && url.pathname === '/') return html('<h1>welcome</h1>');
    if (!signedIn) return go(mfaFirst ? '/mfa' : '/login');
    return html('<h1>home</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, posts, close: () => new Promise((r) => server.close(r)) };
}

async function withSite(fn, opts) {
  const srv = await serve(opts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-relogin-'));
  const browser = await chromium.launch();
  const sp = path.join(dir, 'admin.json');
  fs.writeFileSync(sp, JSON.stringify({ cookies: [], origins: [] }));
  const config = { baseUrl: srv.base, viewport: { width: 800, height: 600 }, stepTimeoutMs: 5000, browser: 'chromium' };
  try {
    await fn({ srv, dir, sp, config, browser, store: memoryStore() });
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const hasSid = (sp) => (readStorageState(sp)?.cookies ?? []).some((c) => c.name === 'sid' && c.value === 'ok');

test('reloginIfExpired: 切れていれば保存したログインとコードで入り、ログイン状態を保存し直す。次は切れていない', async () => {
  await withSite(async ({ srv, dir, sp, config, browser, store }) => {
    saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
    const key = addAuthenticator(dir, { origin: srv.base, totp: SEED, user: USER }, store);
    chooseAuthenticator(sp, srv.base, key.id);
    assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'relogged' });
    assert.ok(hasSid(sp));
    assert.deepEqual(srv.posts, ['check', 'verify']);
    assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'valid' });
  });
});

test('reloginIfExpired: 送ったあと途中の画面を挟んでコードの画面が出ても、コードだけ入れて通る（ID・パスワードは入れ直さない）', async () => {
  await withSite(
    async ({ srv, dir, sp, config, browser, store }) => {
      saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
      addAuthenticator(dir, { origin: srv.base, totp: SEED, user: USER }, store);
      assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'relogged' });
      assert.deepEqual(srv.posts, ['check', 'verify']);
    },
    { bridge: true },
  );
});

test('reloginIfExpired: 保存したログインが無い・自動が切ってあるなら何もしない（ブラウザで開きもしない）', async () => {
  await withSite(async ({ srv, sp, config, browser, store, dir }) => {
    assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'skipped' });
    saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
    setLoginAuto(sp, false);
    assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'skipped' });
    assert.deepEqual(srv.posts, []);
  });
});

test('reloginIfExpired: 鍵が無ければコードの欄で失敗にする（人に聞かない）。保存は書き換えない', async () => {
  await withSite(async ({ srv, sp, config, browser, store, dir }) => {
    saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
    const r = await reloginIfExpired(browser, config, sp, { dir, store });
    assert.equal(r.kind, 'failed');
    assert.ok(!JSON.stringify(r).includes(PASS));
    assert.ok(!hasSid(sp));
  });
});

test('reloginIfExpired: 保存した origin と違うサイトのログイン画面には入れない', async () => {
  await withSite(async ({ srv, sp, config, browser, store, dir }) => {
    saveLogin(sp, { origin: 'http://id.example.test', loginUrl: 'http://id.example.test/login', username: USER, password: PASS }, store);
    const r = await reloginIfExpired(browser, config, sp, { dir, store });
    assert.equal(r.kind, 'failed');
    assert.deepEqual(srv.posts, []);
  });
});

test('reloginIfExpired: 送っても通らなければ印を付け、少しの間は同じ保存したログインで試し直さない（古いパスワードで失敗回数を減らし続けない）', async () => {
  await withSite(async ({ srv, sp, config, browser, store, dir }) => {
    saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: 'old' }, store);
    assert.equal((await reloginIfExpired(browser, config, sp, { dir, store })).kind, 'failed');
    assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'held' });
    assert.deepEqual(srv.posts, ['check']);
    // 保存したログインを保存し直したら（パスワードを直した）また試す
    saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store, new Date(Date.now() + 1000));
    addAuthenticator(dir, { origin: srv.base, totp: SEED, user: USER }, store);
    assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'relogged' });
  });
});

test('reloginIfExpired: 開いた先がコードの画面（URL・パスワードの欄で分からない）でも、ログインしていないとみなす', async () => {
  await withSite(
    async ({ srv, sp, config, browser, store, dir }) => {
      saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
      assert.notEqual((await reloginIfExpired(browser, config, sp, { dir, store })).kind, 'valid');
    },
    { mfaFirst: true },
  );
});

test('reloginIfExpired: ページが見分けの関数を返事をしないものに差し替えても、止まらずに失敗で終わる', { timeout: 60_000 }, async () => {
  await withSite(
    async ({ srv, sp, config, browser, store, dir }) => {
      saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
      assert.equal((await reloginIfExpired(browser, config, sp, { dir, store })).kind, 'failed');
      assert.deepEqual(srv.posts, []);
    },
    { hang: true },
  );
});

// ---- CI の環境変数（GNOSIS_ECHO_ACCOUNT_<アカウント>_*、#1073）----

function withEnv(vars, fn) {
  const before = {};
  for (const k of Object.keys(vars)) {
    before[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  return Promise.resolve(fn()).finally(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test('reloginIfExpired: 環境変数の ID・パスワード・認証アプリの鍵で、保存したログインが無くても入り、保存を書く', async () => {
  await withSite(async ({ srv, sp, config, browser, store }) => {
    fs.rmSync(sp);
    await withEnv(
      { GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: USER, GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: PASS, GNOSIS_ECHO_ACCOUNT_ADMIN_TOTP: SEED, GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: srv.base },
      async () => {
        assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'relogged' });
        assert.ok(hasSid(sp));
        // 環境変数のときは保存を持ち込まないので、毎回その場でログインする
        assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'relogged' });
        // 失敗の印は保存したログインのときだけ
        assert.equal(fs.existsSync(sp.replace(/\.json$/, '.relogin.json')), false);
      },
    );
  });
});

test('reloginIfExpired: 環境変数の _ORIGIN に無いサイトのログイン画面には入れない（無ければどこにも入れない）', async () => {
  await withSite(async ({ srv, sp, config, browser, store }) => {
    await withEnv({ GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: USER, GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: PASS, GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: undefined }, async () => {
      const r = await reloginIfExpired(browser, config, sp, { store }, 'admin');
      assert.equal(r.kind, 'failed');
      assert.deepEqual(srv.posts, []);
    });
    await withEnv({ GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: USER, GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: PASS, GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: 'https://other.example.test' }, async () => {
      assert.equal((await reloginIfExpired(browser, config, sp, { store }, 'admin')).kind, 'failed');
      assert.deepEqual(srv.posts, []);
    });
  });
});

test('reloginIfExpired: --clerk でその場でサインインするアカウントは、走らせる前のログインをしない', async () => {
  await withSite(async ({ srv, sp, config, browser, store }) => {
    await withEnv(
      { GNOSIS_ECHO_CLERK: JSON.stringify({ fapi: 'x.clerk.accounts.dev', token: 't' }), GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: USER, GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: PASS, GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: srv.base },
      async () => assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'skipped' }),
    );
  });
});

const envOf = (srv, extra = {}) => ({ GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: USER, GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: PASS, GNOSIS_ECHO_ACCOUNT_ADMIN_TOTP: SEED, GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: srv.base, GNOSIS_ECHO_ACCOUNT_ADMIN_LOGIN_URL: undefined, ...extra });

test('reloginIfExpired: 環境変数のときは、保存に別の人が入っていてもその人として切れていないとせず、渡した人でログインする（#1087）', async () => {
  await withSite(async ({ srv, sp, config, browser, store }) => {
    fs.writeFileSync(sp, JSON.stringify({ cookies: [{ name: 'sid', value: 'other', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    await withEnv(envOf(srv), async () => {
      assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'relogged' });
      assert.ok(hasSid(sp));
      assert.deepEqual(srv.posts, ['check', 'verify']);
    });
  });
});

test('reloginIfExpired: トップが公開のサービスは _LOGIN_URL のログイン画面から入る。無ければ今まで通り / だけを見る（#1087）', async () => {
  await withSite(
    async ({ srv, sp, config, browser, store }) => {
      fs.rmSync(sp);
      await withEnv(envOf(srv), async () => {
        assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'valid' });
        assert.deepEqual(srv.posts, []);
      });
      await withEnv(envOf(srv, { GNOSIS_ECHO_ACCOUNT_ADMIN_LOGIN_URL: '/login' }), async () => {
        assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'relogged' });
        assert.ok(hasSid(sp));
      });
      // 絶対 URL でも同じ。_ORIGIN に無いサイトのログイン画面には入れない
      await withEnv(envOf(srv, { GNOSIS_ECHO_ACCOUNT_ADMIN_LOGIN_URL: `${srv.base}/login`, GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: 'https://other.example.test' }), async () => {
        srv.posts.length = 0;
        assert.equal((await reloginIfExpired(browser, config, sp, { store }, 'admin')).kind, 'failed');
        assert.deepEqual(srv.posts, []);
      });
    },
    { publicTop: true },
  );
});

test('reloginIfExpired: トップが公開のサイトでも、checkAt の画面で切れていると分かれば入り直す', async () => {
  await withSite(
    async ({ srv, dir, sp, config, browser, store }) => {
      saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
      addAuthenticator(dir, { origin: srv.base, totp: SEED, user: USER }, store);
      assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store }), { kind: 'valid' });
      assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store, checkAt: '/app' }), { kind: 'relogged' });
      assert.ok(hasSid(sp));
    },
    { publicTop: true },
  );
});

test('reloginIfExpired: 環境変数で 2 回目のログインに失敗したら、前のテストの一時のログイン状態を残さない（#1116）', async () => {
  await withSite(async ({ srv, sp, config, browser, store }) => {
    fs.rmSync(sp);
    await withEnv(envOf(srv), async () => {
      assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'relogged' });
      assert.ok(hasSid(sp));
    });
    await withEnv(envOf(srv, { GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: 'wrong' }), async () => {
      assert.equal((await reloginIfExpired(browser, config, sp, { store }, 'admin')).kind, 'failed');
      assert.equal(fs.existsSync(sp), false);
    });
  });
});

test('reloginAll: 自分でログインするテストには、環境変数のアカウントで先回りしてログインせず、前の一時の状態も消す（#1116）', async () => {
  await withSite(async ({ srv, sp, config }) => {
    fs.writeFileSync(sp, JSON.stringify({ cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    const logs = [];
    await withEnv(envOf(srv), () => reloginAll(config, { admin: sp }, (m) => logs.push(m), { handlesLogin: true }));
    assert.deepEqual(srv.posts, []);
    assert.equal(fs.existsSync(sp), false);
    assert.deepEqual(logs, []);
  });
});

test('reloginIfExpired: 環境変数で「切れていない」と判断しても、前のテストの一時のログイン状態は使わない（#1116）', async () => {
  await withSite(
    async ({ srv, sp, config, browser, store }) => {
      fs.writeFileSync(sp, JSON.stringify({ cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
      await withEnv(envOf(srv), async () => {
        assert.deepEqual(await reloginIfExpired(browser, config, sp, { store }, 'admin'), { kind: 'valid' });
        assert.equal(fs.existsSync(sp), false);
      });
    },
    { publicTop: true },
  );
});

test('reloginIfExpired: ログイン画面に当たったと分かっていれば（walled）、確かめる画面が公開でも保存したログインのログイン画面で確かめて入り直す', async () => {
  await withSite(
    async ({ srv, dir, sp, config, browser, store }) => {
      saveLogin(sp, { origin: srv.base, loginUrl: `${srv.base}/login`, username: USER, password: PASS }, store);
      addAuthenticator(dir, { origin: srv.base, totp: SEED, user: USER }, store);
      assert.deepEqual(await reloginIfExpired(browser, config, sp, { dir, store, checkAt: '/', walled: true }), { kind: 'relogged' });
      assert.ok(hasSid(sp));
    },
    { publicTop: true },
  );
});
