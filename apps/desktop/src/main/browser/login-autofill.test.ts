// 保存したログインを入れる流れ（runLoginFlow）を本物の Chromium で確かめる。WebContents は Playwright のページで代わりをする
import test from 'node:test';
import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import { chromium, type Page } from 'playwright';
import { loginFillOf, parseTotp, totpCode } from '@gnosis-echo/core';
import { LOGIN_FORM_JS } from '@gnosis-echo/core';
import { runLoginFlow, type LoginFlow } from './login-autofill.ts';

const ORIGIN = 'http://id.example.test';
// 試すたびに別の鍵（echo は使ったコードの区切りを鍵ごとに覚えるので、同じ鍵だとほかの試しの分まで待つ）
let SEED = '';
const freshSeed = () => (SEED = Array.from({ length: 32 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[Math.floor(Math.random() * 32)]).join(''));

/** 画面: /login（ユーザー名）→ /password → /mfa（コード）→ /home。答えが違えば /login に戻す */
const PAGES: Record<string, string> = {
  '/login': `<form method="get" action="/password"><input type="email" name="u" autocomplete="username"><button>次へ</button></form>`,
  '/password': `<form method="get" action="/check"><input type="password" name="p"><button>ログイン</button></form>`,
  '/mfa': `<form method="get" action="/verify"><div>${Array.from({ length: 6 }, (_, i) => `<input maxlength="1" name="c${i}">`).join('')}</div><button>認証する</button></form>`,
  '/home': `<h1>ようこそ</h1>`,
};

const screen = { now: '/login' };

async function withSite(fn: (page: Page, wc: WebContents, seen: string[]) => Promise<void>, expected = { u: 'a@example.test', p: 'pw-1' }): Promise<void> {
  freshSeed();
  const browser = await chromium.launch({ headless: true });
  const seen: string[] = [];
  // 一度通ったコードは同じ区切りの間もう通さない（同じコードを使い回せないサイト）
  const usedCodes = new Set<string>();
  try {
    const page = await browser.newPage();
    // 302 で移すと Playwright の route では移動が失敗するので、行き先の画面をそのまま返す（screen = いまの論理の画面）
    const serve = (route: Parameters<Parameters<Page['route']>[1]>[0], name: string) => {
      screen.now = name;
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${PAGES[name] ?? ''}</body>` });
    };
    await page.route(`${ORIGIN}/**`, (route) => {
      const u = new URL(route.request().url());
      seen.push(`${u.pathname}${u.search}`);
      if (u.pathname === '/password' && u.searchParams.get('u') !== expected.u) return serve(route, '/login');
      if (u.pathname === '/check') return serve(route, u.searchParams.get('p') === expected.p ? '/mfa' : '/password');
      if (u.pathname === '/verify') {
        const code = Array.from({ length: 6 }, (_, i) => u.searchParams.get(`c${i}`) ?? '').join('');
        const p = parseTotp(SEED)!;
        const ok = !usedCodes.has(code) && [-1, 0, 1].some((k) => totpCode(p, Date.now() + k * p.period * 1000) === code);
        if (ok) usedCodes.add(code);
        return serve(route, ok ? '/home' : '/login');
      }
      return serve(route, u.pathname);
    });
    await page.addInitScript(LOGIN_FORM_JS);
    await page.goto(`${ORIGIN}/login`);
    const wc = {
      isDestroyed: () => page.isClosed(),
      isLoading: () => false,
      getURL: () => page.url(),
      executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>) => {
        try {
          return await page.evaluate(scripts[0].code);
        } catch {
          return null;
        }
      },
    } as unknown as WebContents;
    await fn(page, wc, seen);
  } finally {
    await browser.close();
  }
}

const flow = (fill: LoginFlow['fill']): LoginFlow => ({
  origin: ORIGIN,
  codeOrigins: [ORIGIN],
  fill,
  weakUser: () => true,
  onLogin: async () => screen.now !== '/home',
});

test('ユーザー名だけの画面 → パスワードの画面 → 1 桁ずつのコードの欄を、鍵があれば最後まで入れる', async () => {
  await withSite(async (page, wc) => {
    const r = await runLoginFlow(() => wc, flow(loginFillOf({ username: 'a@example.test', password: 'pw-1' }, parseTotp(SEED))), () => false);
    assert.deepEqual(r, { kind: 'done' });
    assert.equal(screen.now, '/home');
  });
});

test('人が ID とパスワードを打ったあとのコードの画面から: ID・パスワード無しでも、鍵があればコードだけ入れて通る（別のブラウザでも同じ鍵）', async () => {
  await withSite(async (page, wc, seen) => {
    await page.goto(`${ORIGIN}/mfa`);
    const r = await runLoginFlow(() => wc, flow(loginFillOf({}, parseTotp(SEED))), () => false);
    assert.deepEqual(r, { kind: 'done' });
    assert.equal(screen.now, '/home');
    // ID・パスワードの画面には何も送っていない
    assert.ok(!seen.some((x) => x.startsWith('/password') || x.startsWith('/check')));
  });
});

test('ログアウトしてすぐログインし直しても、前と同じコードは入れず次の区切りのコードで通る', async () => {
  await withSite(async (page, wc, seen) => {
    // 区切り 10 秒の鍵（30 秒待たずに試す）。サイトも同じ鍵で確かめ、一度通ったコードは通さない
    SEED = `otpauth://totp/Id:a?secret=${SEED}&period=10`;
    const fill = () => loginFillOf({}, parseTotp(SEED));
    // 区切りの頭にそろえ、同じ区切りの中で 2 回コードの画面に来る
    await new Promise((r) => setTimeout(r, 10_000 - (Date.now() % 10_000) + 100));
    await page.goto(`${ORIGIN}/mfa`);
    assert.deepEqual(await runLoginFlow(() => wc, flow(fill()), () => false), { kind: 'done' });
    assert.equal(screen.now, '/home');
    await page.goto(`${ORIGIN}/mfa`);
    assert.deepEqual(await runLoginFlow(() => wc, flow(fill()), () => false), { kind: 'done' });
    assert.equal(screen.now, '/home');
    const codes = seen.filter((x) => x.startsWith('/verify'));
    assert.equal(codes.length, 2);
    assert.notEqual(codes[0], codes[1]);
  });
});

test('鍵が無ければコードの欄で人に渡す', async () => {
  await withSite(async (page, wc) => {
    const r = await runLoginFlow(() => wc, flow(loginFillOf({ username: 'a@example.test', password: 'pw-1' })), () => false);
    assert.deepEqual(r, { kind: 'handed', origin: ORIGIN });
    assert.equal(screen.now, '/mfa');
  });
});

test('鍵のサイトでないページのコードの欄には打たない（人に渡す）', async () => {
  await withSite(async (_page, wc) => {
    const r = await runLoginFlow(() => wc, { ...flow(loginFillOf({ username: 'a@example.test', password: 'pw-1' }, parseTotp(SEED))), codeOrigins: ['https://other.example.test'] }, () => false);
    assert.deepEqual(r, { kind: 'handed', origin: ORIGIN });
  });
});

test('パスワードが違えば、パスワードの画面に戻されたところで失敗にする（繰り返し送らない）', async () => {
  await withSite(async (_page, wc, seen) => {
    const r = await runLoginFlow(() => wc, flow(loginFillOf({ username: 'a@example.test', password: 'old' }, parseTotp(SEED))), () => false);
    assert.equal(r.kind, 'failed');
    assert.equal(seen.filter((x) => x.startsWith('/check')).length, 1);
  });
});

test('ユーザー名を持たずに、隠しのパスワード欄のあるユーザー名の画面（Clerk）に来たら、パスワードだけ入れて送らない', async () => {
  const before = PAGES['/login'];
  PAGES['/login'] = `<form method="get" action="/password"><input type="text" name="u" autocomplete="email"><div aria-hidden="true" style="position:absolute;opacity:0"><input type="password" name="p" tabindex="-1"></div><button>続ける</button></form>`;
  try {
    await withSite(async (page, wc, seen) => {
      let stop = false;
      setTimeout(() => (stop = true), 2_000);
      const r = await runLoginFlow(() => wc, flow(loginFillOf({ password: 'pw-1' })), () => stop);
      assert.equal(r.kind, 'failed');
      assert.equal(await page.inputValue('[name=p]'), '');
      assert.equal(seen.filter((x) => x.startsWith('/password')).length, 0);
    });
  } finally {
    PAGES['/login'] = before;
  }
});

test('隠しの欄に入れたパスワードを受け取らず、改めてパスワードの画面を出すサイトでも入れる。違うパスワードは見える欄に 1 回だけ送る', async () => {
  const before = PAGES['/login'];
  PAGES['/login'] = `<form method="get" action="/password"><input type="text" name="u" autocomplete="email"><div aria-hidden="true" style="position:absolute;opacity:0"><input type="password" name="p" tabindex="-1"></div><button>続ける</button></form>`;
  try {
    await withSite(async (_page, wc, seen) => {
      const r = await runLoginFlow(() => wc, flow(loginFillOf({ username: 'a@example.test', password: 'pw-1' }, parseTotp(SEED))), () => false);
      assert.deepEqual(r, { kind: 'done' });
      assert.equal(screen.now, '/home');
      assert.equal(seen.filter((x) => x.startsWith('/check')).length, 1);
    });
    await withSite(async (_page, wc, seen) => {
      const r = await runLoginFlow(() => wc, flow(loginFillOf({ username: 'a@example.test', password: 'old' }, parseTotp(SEED))), () => false);
      assert.equal(r.kind, 'failed');
      assert.equal(seen.filter((x) => x.startsWith('/check')).length, 1);
    });
  } finally {
    PAGES['/login'] = before;
  }
});

test('origin が違うページには入れない', async () => {
  await withSite(async (page, wc) => {
    const r = await runLoginFlow(() => wc, { ...flow(loginFillOf({ username: 'a@example.test', password: 'pw-1' })), origin: 'https://other.example.test' }, () => false);
    assert.equal(r.kind, 'failed');
    assert.equal(await page.inputValue('[name=u]'), '');
  });
});

test('コードだけ入れる流れが ID・パスワードの画面に戻されたら、欄を待たずにすぐ返す（ほかの自動ログインを止めない）', async () => {
  await withSite(async (page, wc) => {
    await page.goto(`${ORIGIN}/password`);
    const started = Date.now();
    const r = await runLoginFlow(() => wc, flow(loginFillOf({}, parseTotp(SEED)!)), () => false);
    assert.equal(r.kind, 'back-to-login');
    assert.ok(Date.now() - started < 5_000, `待たずに返す（${Date.now() - started} ms）`);
  });
});
