// 「ログインできた」の後の確かめ（openWithSaved）。保存した状態で開き直してログイン画面かを見る。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { openWithSaved } from '../dist/login.js';

/** Cookie が無ければ /login へ送るサービス */
async function serve() {
  const server = http.createServer((req, res) => {
    const signedIn = /(^|;\s*)sid=ok/.test(req.headers.cookie ?? '');
    if (req.url === '/' && !signedIn) {
      res.writeHead(302, { location: '/login?returnTo=%2F' });
      return res.end();
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(req.url.startsWith('/login') ? '<input type="password">' : '<h1>home</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

function storage(dir, base, cookies) {
  const file = path.join(dir, `${cookies.length}.json`);
  const { hostname } = new URL(base);
  const list = cookies.map((value) => ({ name: 'sid', value, domain: hostname, path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }));
  fs.writeFileSync(file, JSON.stringify({ cookies: list, origins: [] }));
  return file;
}

test('openWithSaved: ログインできていればトップに着き、壁ではない', async () => {
  const srv = await serve();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-login-'));
  const browser = await chromium.launch();
  try {
    const config = { baseUrl: srv.base, viewport: { width: 800, height: 600 }, stepTimeoutMs: 5000 };
    const ok = await openWithSaved(browser, config, storage(dir, srv.base, ['ok']), undefined);
    assert.deepEqual(ok, { url: `${srv.base}/`, wall: false });
    const ng = await openWithSaved(browser, config, storage(dir, srv.base, []), undefined);
    assert.equal(ng.wall, true);
    assert.equal(new URL(ng.url).pathname, '/login');
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
