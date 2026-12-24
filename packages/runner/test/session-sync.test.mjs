// ブラウザを閉じる前のログイン状態の書き戻し（saveStateBack）。対象がセッションの中身を変えたとき、保存が追いつくか。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { loadedState, restorePageMemory, saveStateBack, setAsidePageMemory, testStartState } from '../dist/drivers/session-sync.js';
import { readStorageState } from '@gnosis-echo/core';
import { isLoginWall } from '../dist/drivers/web.js';

/**
 * テナント付きのセッションを持つサービスの模型。
 * sid=ok が無ければ /login へ。/switch?to=b はサーバー側のテナントを b に変え、Cookie tenant=b を配る。
 * Cookie の tenant がサーバー側と違えば「別のテナントの流用」として /login へ送る（本物の対象と同じ振る舞い）
 */
async function serve() {
  let current = 'a';
  const server = http.createServer((req, res) => {
    const cookie = req.headers.cookie ?? '';
    const signedIn = /(^|;\s*)sid=ok/.test(cookie);
    const tenant = /(^|;\s*)tenant=([^;]+)/.exec(cookie)?.[2];
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/switch') {
      current = url.searchParams.get('to');
      res.writeHead(302, { location: '/', 'set-cookie': `tenant=${current}; Path=/` });
      return res.end();
    }
    if (url.pathname === '/logout') {
      res.writeHead(302, { location: '/login', 'set-cookie': 'sid=; Path=/; Max-Age=0' });
      return res.end();
    }
    if (url.pathname === '/' && (!signedIn || (tenant && tenant !== current))) {
      res.writeHead(302, { location: '/login?returnTo=%2F' });
      return res.end();
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(url.pathname.startsWith('/login') ? '<input type="password">' : `<h1>home ${current}</h1>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

function saved(dir, base, cookies) {
  const file = path.join(dir, 'admin.json');
  const { hostname } = new URL(base);
  const list = Object.entries(cookies).map(([name, value]) => ({ name, value, domain: hostname, path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }));
  fs.writeFileSync(file, JSON.stringify({ cookies: list, origins: [] }, null, 2));
  return file;
}

const cookieOf = (file, name) => JSON.parse(fs.readFileSync(file, 'utf8')).cookies.find((c) => c.name === name)?.value;

async function withBrowser(fn) {
  const srv = await serve();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-sync-'));
  const browser = await chromium.launch();
  try {
    await fn({ srv, dir, browser, open: async (file) => browser.newContext({ baseURL: srv.base, storageState: file }) });
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('saveStateBack: テナントを切り替えたブラウザを閉じる前に、保存の Cookie が追いつく', async () => {
  await withBrowser(async ({ srv, dir, open }) => {
    const file = saved(dir, srv.base, { sid: 'ok', tenant: 'a' });
    const loaded = loadedState(file);
    const context = await open(file);
    const page = await context.newPage();
    await page.goto('/switch?to=b');
    assert.equal(await page.textContent('h1'), 'home b');
    const r = await saveStateBack({ context, loaded, page, isWall: (p) => isLoginWall(p, srv.base, file) });
    assert.equal(r, 'saved');
    assert.equal(cookieOf(file, 'tenant'), 'b');
    await context.close();
    // 書き戻した保存から開き直すと、ログイン画面に送られずトップに着く（書き戻さなければ tenant=a で /login 行き）
    const again = await open(file);
    const p2 = await again.newPage();
    await p2.goto('/');
    assert.equal(new URL(p2.url()).pathname, '/');
    assert.equal(await isLoginWall(p2, srv.base, file), false);
    await again.close();
  });
});

test('saveStateBack: 何も変わっていなければ書かない', async () => {
  await withBrowser(async ({ srv, dir, open }) => {
    const file = saved(dir, srv.base, { sid: 'ok', tenant: 'a' });
    const loaded = loadedState(file);
    const context = await open(file);
    const page = await context.newPage();
    await page.goto('/');
    const before = fs.statSync(file).mtimeMs;
    assert.equal(await saveStateBack({ context, loaded, page, isWall: async () => false }), 'unchanged');
    assert.equal(fs.statSync(file).mtimeMs, before);
    assert.equal(cookieOf(file, 'tenant'), 'a');
    await context.close();
  });
});

test('saveStateBack: ログイン画面なら書き戻さない（ログアウトした状態で保存を壊さない）', async () => {
  await withBrowser(async ({ srv, dir, open }) => {
    const file = saved(dir, srv.base, { sid: 'ok', tenant: 'a' });
    const text = fs.readFileSync(file, 'utf8');
    const loaded = loadedState(file);
    const context = await open(file);
    const page = await context.newPage();
    await page.goto('/logout');
    assert.equal(new URL(page.url()).pathname, '/login');
    assert.equal(await saveStateBack({ context, loaded, page, isWall: (p) => isLoginWall(p, srv.base, file) }), 'skipped');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    await context.close();
  });
});

test('saveStateBack: 開いた後に保存が書き直された・消された・保存から開いていない、なら書き戻さない', async () => {
  await withBrowser(async ({ srv, dir, open }) => {
    const file = saved(dir, srv.base, { sid: 'ok', tenant: 'a' });
    const loaded = loadedState(file);
    const context = await open(file);
    const page = await context.newPage();
    await page.goto('/switch?to=b');
    // ログインし直した（新しい保存）
    await new Promise((r) => setTimeout(r, 20));
    saved(dir, srv.base, { sid: 'ok', tenant: 'new' });
    assert.equal(await saveStateBack({ context, loaded, page, isWall: async () => false }), 'skipped');
    assert.equal(cookieOf(file, 'tenant'), 'new');
    // 消された（アカウントのログインを消した）
    fs.rmSync(file);
    assert.equal(await saveStateBack({ context, loaded, page, isWall: async () => false }), 'skipped');
    assert.equal(fs.existsSync(file), false);
    // 保存から開いていない
    assert.equal(await saveStateBack({ context, loaded: undefined, page, isWall: async () => false }), 'skipped');
    assert.equal(loadedState(undefined), undefined);
    assert.equal(loadedState(path.join(dir, 'none.json')), undefined);
    await context.close();
  });
});

test('saveStateBack: タブが全部閉じていれば書き戻さない', async () => {
  await withBrowser(async ({ srv, dir, open }) => {
    const file = saved(dir, srv.base, { sid: 'ok', tenant: 'a' });
    const text = fs.readFileSync(file, 'utf8');
    const loaded = loadedState(file);
    const context = await open(file);
    const page = await context.newPage();
    await page.goto('/switch?to=b');
    await page.close();
    assert.equal(await saveStateBack({ context, loaded, isWall: async () => false }), 'skipped');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    await context.close();
  });
});

// 画面の覚え（localStorage のうちログインに要らないもの）を、テストが持ち込まない・書き戻さない
function savedWithMemory(dir, base) {
  const file = saved(dir, base, { sid: 'ok', tenant: 'a' });
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.origins = [{ origin: base, localStorage: [{ name: 'accessToken', value: 't1' }, { name: 'dataDrawer', value: 'search=echo-test-1-join' }] }];
  fs.writeFileSync(file, JSON.stringify(state));
  return file;
}
const localOf = (page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])));

test('testStartState: 保存のうちログインに要るものだけで始める（前のテストの検索語は持ち込まない）', async () => {
  await withBrowser(async ({ srv, dir, browser }) => {
    const file = savedWithMemory(dir, srv.base);
    const context = await browser.newContext({ baseURL: srv.base, storageState: testStartState(file) });
    const page = await context.newPage();
    await page.goto('/');
    assert.equal(await page.textContent('h1'), 'home a');
    assert.deepEqual(await localOf(page), { accessToken: 't1' });
    assert.equal(testStartState(path.join(dir, 'none.json')), undefined);
    await context.close();
  });
});

test('saveStateBack: ログインの変化は書き戻し、テストで変えた画面の覚えは保存の値のまま', async () => {
  await withBrowser(async ({ srv, dir, browser }) => {
    const file = savedWithMemory(dir, srv.base);
    const loaded = loadedState(file);
    const context = await browser.newContext({ baseURL: srv.base, storageState: testStartState(file) });
    const page = await context.newPage();
    await page.goto('/switch?to=b');
    await page.evaluate(() => {
      localStorage.setItem('accessToken', 't2');
      localStorage.setItem('dataDrawer', 'search=echo-test-2-join');
      localStorage.setItem('sortOrder', 'desc');
    });
    assert.equal(await saveStateBack({ context, loaded, page, isWall: async () => false }), 'saved');
    const after = readStorageState(file);
    assert.equal(after.cookies.find((c) => c.name === 'tenant').value, 'b');
    const memory = Object.fromEntries(after.origins.find((o) => o.origin === srv.base).localStorage.map((e) => [e.name, e.value]));
    assert.deepEqual(memory, { accessToken: 't2', dataDrawer: 'search=echo-test-1-join' });
    await context.close();
  });
});

test('setAsidePageMemory / restorePageMemory: 人と同じタブでも、画面の覚えを外して始め、終わったら人の値に戻す', async () => {
  await withBrowser(async ({ srv, browser }) => {
    const context = await browser.newContext({ baseURL: srv.base });
    const page = await context.newPage();
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem('accessToken', 't1');
      localStorage.setItem('dataDrawer', 'search=human');
    });
    const aside = await setAsidePageMemory(page, srv.base);
    assert.deepEqual(aside, { origin: srv.base, entries: [{ name: 'dataDrawer', value: 'search=human' }] });
    assert.deepEqual(await localOf(page), { accessToken: 't1' });
    // テストが画面の覚えを作り、ログインのトークンを回した
    await page.evaluate(() => {
      localStorage.setItem('dataDrawer', 'search=echo-test-3-join');
      localStorage.setItem('expanded', '[1,2]');
      localStorage.setItem('accessToken', 't2');
    });
    await restorePageMemory(context, aside);
    assert.deepEqual(await localOf(page), { accessToken: 't2', dataDrawer: 'search=human' });
    // テスト先にいないタブ・テスト先が無いときは何もしない
    await page.goto('about:blank');
    assert.equal(await setAsidePageMemory(page, srv.base), undefined);
    assert.equal(await setAsidePageMemory(page, undefined), undefined);
    await context.close();
  });
});
