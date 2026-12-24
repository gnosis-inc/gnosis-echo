// CI の --clerk: アカウントのブラウザを開いた直後に、sign-in ticket でその場で Clerk にサインインする（clerk-sign-in.ts、#1073）。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。Clerk の画面と Backend API は手元の偽物
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { clerkSignIn, clerkSignInFor } from '../dist/clerk-sign-in.js';

const EMAIL = 'admin+clerk_test@example.test';

/** / = Clerk を読み込んだふりのページ（ticket が正しければ setActive で user が入る）。/v1/... = Backend API の偽物 */
async function serve() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/v1/')) {
      calls.push({ path: url.pathname, query: url.search, auth: req.headers.authorization });
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/v1/users') return res.end(JSON.stringify(url.searchParams.get('email_address') === EMAIL ? [{ id: 'user_1' }] : []));
      if (url.pathname === '/v1/sign_in_tokens') return res.end(JSON.stringify({ token: 'ticket-for-user_1' }));
      res.statusCode = 404;
      return res.end('{}');
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    const startAs = url.searchParams.get('start');
    res.end(`<!doctype html><body><script>window.__startAs = ${JSON.stringify(startAs)};
      window.Clerk = {
        loaded: false, user: window.__startAs ? { id: 'saved', emailAddresses: [{ emailAddress: window.__startAs }] } : null,
        signOut: async () => { window.Clerk.user = null; },
        client: { signIn: { create: async ({ strategy, ticket }) => ({ status: strategy === 'ticket' && ticket === 'ticket-for-user_1' ? 'complete' : 'needs_first_factor', createdSessionId: 'sess_1' }) } },
        setActive: async ({ session }) => { if (session === 'sess_1') window.Clerk.user = { id: 'user_1', emailAddresses: [{ emailAddress: '${EMAIL}' }] }; },
      };
      setTimeout(() => { window.Clerk.loaded = true; }, 200);
    </script></body>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, calls, close: () => new Promise((r) => server.close(r)) };
}

async function withEnv(vars, fn) {
  const before = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function withPage(base, fn) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: base });
    await fn(await context.newPage());
  } finally {
    await browser.close();
  }
}

const clerkEnv = (srv, origin) => ({
  GNOSIS_ECHO_CLERK: JSON.stringify({ fapi: 'x.clerk.accounts.dev', token: 'tt' }),
  CLERK_SECRET_KEY: 'sk_test_fake',
  CLERK_API_URL: srv.base,
  GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: EMAIL,
  GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: origin,
});

test('clerkSignIn: メールアドレスのユーザーの ticket を作り、ページの Clerk でサインインする', async () => {
  const srv = await serve();
  try {
    await withEnv(clerkEnv(srv, srv.base), () =>
      withPage(srv.base, async (page) => {
        await clerkSignIn(page, 'admin', 5000);
        assert.equal(await page.evaluate(() => window.Clerk.user.id), 'user_1');
        assert.deepEqual(srv.calls.map((c) => c.path), ['/v1/users', '/v1/sign_in_tokens']);
        assert.ok(srv.calls.every((c) => c.auth === 'Bearer sk_test_fake'));
      }),
    );
  } finally {
    await srv.close();
  }
});

test('clerkSignIn: _ORIGIN に無いページには ticket を作りも渡しもしない', async () => {
  const srv = await serve();
  try {
    await withEnv(clerkEnv(srv, 'https://app.example.test'), () =>
      withPage(srv.base, async (page) => {
        await assert.rejects(() => clerkSignIn(page, 'admin', 5000), /GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN/);
        assert.deepEqual(srv.calls, []);
        assert.equal(await page.evaluate(() => window.Clerk.user), null);
      }),
    );
  } finally {
    await srv.close();
  }
});

test('clerkSignInFor: --clerk（GNOSIS_ECHO_CLERK）とメールアドレスの両方があるときだけ', async () => {
  await withEnv({ GNOSIS_ECHO_CLERK: undefined, GNOSIS_ECHO_ACCOUNT_VIEWER_USERNAME: EMAIL, GNOSIS_ECHO_ACCOUNT_VIEWER_ORIGIN: 'https://a.example.test' }, () => {
    assert.equal(clerkSignInFor('viewer'), null);
  });
  await withEnv({ GNOSIS_ECHO_CLERK: JSON.stringify({ fapi: 'x.clerk.accounts.dev', token: 'tt' }), GNOSIS_ECHO_ACCOUNT_VIEWER_USERNAME: EMAIL, GNOSIS_ECHO_ACCOUNT_VIEWER_ORIGIN: 'https://a.example.test/x' }, () => {
    assert.deepEqual(clerkSignInFor('viewer'), { email: EMAIL, origins: ['https://a.example.test'] });
    assert.equal(clerkSignInFor('admin'), null);
  });
});

test('clerkSignIn: 保存から戻ったのが別の人なら、サインアウトしてから指定のメールの人で入る。同じ人ならそのまま', async () => {
  const srv = await serve();
  try {
    await withEnv(clerkEnv(srv, srv.base), () =>
      withPage(srv.base, async (page) => {
        // 最初の / を「別の人が入っている」画面にする
        await page.route('**/', (route) => route.continue({ url: `${srv.base}/?start=boss@example.test` }));
        await clerkSignIn(page, 'admin', 5000);
        assert.equal(await page.evaluate(() => window.Clerk.user.id), 'user_1');
        assert.deepEqual(srv.calls.map((c) => c.path), ['/v1/users', '/v1/sign_in_tokens']);
        // 同じ人で入っていれば ticket を作らない
        await page.unroute('**/');
        await page.route('**/', (route) => route.continue({ url: `${srv.base}/?start=${encodeURIComponent(EMAIL)}` }));
        await clerkSignIn(page, 'admin', 5000);
        assert.equal(srv.calls.length, 2);
      }),
    );
  } finally {
    await srv.close();
  }
});

test('clerkSignInFor: --no-login（signIn: false）ならサインインしない', async () => {
  await withEnv({ GNOSIS_ECHO_CLERK: JSON.stringify({ fapi: 'x.clerk.accounts.dev', token: 'tt', signIn: false }), GNOSIS_ECHO_ACCOUNT_VIEWER_USERNAME: EMAIL, GNOSIS_ECHO_ACCOUNT_VIEWER_ORIGIN: 'https://a.example.test' }, () => {
    assert.equal(clerkSignInFor('viewer'), null);
  });
});

test('Testing Token の口: Frontend API に開かせないサイトを指しても、共通の判定で止める（Token も付けない・通信しない）', async () => {
  const { newEchoContext } = await import('../dist/echo-context.js');
  await withEnv({ GNOSIS_ECHO_CLERK: JSON.stringify({ fapi: 'www.paypal.com', token: 'tt' }) }, async () => {
    const browser = await chromium.launch();
    try {
      const context = await newEchoContext(browser, {}, {});
      const page = await context.newPage();
      const res = await page.goto('https://www.paypal.com/v1/client');
      assert.equal(res.status(), 403);
      assert.ok(!res.url().includes('__clerk_testing_token'));
    } finally {
      await browser.close();
    }
  });
});

test('clerkSignIn: ticket を作る間にページが別のサイトへ移ったら、渡さずに止める', async () => {
  const srv = await serve();
  const other = await serve();
  try {
    await withEnv(clerkEnv(srv, srv.base), () =>
      withPage(srv.base, async (page) => {
        // ticket を作る問い合わせ（/v1/sign_in_tokens）が来たら、ページを別のサイトの偽の Clerk へ移す
        const orig = srv.calls.push.bind(srv.calls);
        srv.calls.push = (c) => {
          if (c.path === '/v1/sign_in_tokens') void page.goto(other.base).catch(() => undefined);
          return orig(c);
        };
        await assert.rejects(() => clerkSignIn(page, 'admin', 5000), /origin|Execution context|navigat/i);
        // 別のサイトの Clerk はサインインしていない（ticket を受け取っていない）
        await page.waitForLoadState('domcontentloaded').catch(() => undefined);
        if (page.url().startsWith(other.base)) assert.equal(await page.evaluate(() => window.Clerk.user), null);
      }),
    );
  } finally {
    await srv.close();
    await other.close();
  }
});
