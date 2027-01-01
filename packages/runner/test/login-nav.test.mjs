// 映した画面への「戻る・進む・再読み込み」（LoginInput の nav）の確認。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { applyInput } from '../dist/screen-input.js';

const VP = { width: 800, height: 600 };

async function serve() {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<title>${req.url}</title><a href="/second">next</a>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)), hits: () => hits };
}

/** nav は読み込みの終わりを待たずに返るので、URL が変わるまで待つ */
async function until(page, pred) {
  await page.waitForFunction(pred, undefined, { timeout: 5000 });
}

test('nav: 戻る・進む・再読み込みが映したページに届く', async () => {
  const srv = await serve();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: VP });
    await page.goto(`${srv.base}/first`);
    await page.goto(`${srv.base}/second`);

    await applyInput(page, { kind: 'nav', action: 'back' }, VP);
    await until(page, 'location.pathname === "/first"');

    await applyInput(page, { kind: 'nav', action: 'forward' }, VP);
    await until(page, 'location.pathname === "/second"');

    const before = srv.hits();
    await applyInput(page, { kind: 'nav', action: 'reload' }, VP);
    await page.waitForLoadState('domcontentloaded');
    for (let i = 0; i < 50 && srv.hits() === before; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(srv.hits(), before + 1);
    assert.equal(new URL(page.url()).pathname, '/second');
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('nav: 最初の画面で「戻る」を押しても、開いた時の空ページ（about:blank）には戻らない', async () => {
  const srv = await serve();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: VP });
    await page.goto(`${srv.base}/only`);
    await applyInput(page, { kind: 'nav', action: 'back' }, VP);
    await new Promise((r) => setTimeout(r, 300));
    await until(page, 'location.pathname === "/only"');
    assert.equal(new URL(page.url()).pathname, '/only');
  } finally {
    await browser.close();
    await srv.close();
  }
});
