// 新しいタブ（window.open / target="_blank"）を追う TabTracker の確認。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { TabTracker } from '../dist/drivers/tabs.js';
import { execWebStep } from '../dist/drivers/web.js';
import { Step } from '@gnosis-echo/core';

const PAGES = {
  '/': `<button id="open" onclick="window.open('/second', '_blank', 'noopener')">open</button>
        <a id="link" href="/third" target="_blank">link</a>
        <button id="self" onclick="window.open('/fourth', '_self')">self</button>
        <p id="who">first</p>`,
  '/second': `<p id="who">second</p>`,
  '/third': `<p id="who">third</p>`,
  '/fourth': `<p id="who">fourth</p>`,
};

async function withServer(fn) {
  const server = http.createServer((req, res) => {
    const body = PAGES[req.url] ?? '';
    // 新しいタブの初期化が遅いサービス（別タブで開く管理画面など）を模して、少し待ってから返す
    setTimeout(() => {
      res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>${body}</body></html>`);
    }, req.url === '/' ? 0 : 400);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    await fn(browser, base);
  } finally {
    await browser.close();
    server.close();
  }
}

test('window.open で開いたタブへ移り、次の操作をそのタブで行う', async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ baseURL: base });
    const first = await context.newPage();
    const tabs = await TabTracker.attach(context, first, 5000);
    await first.goto('/');
    assert.equal(await tabs.current(), first);

    await (await tabs.current()).locator('#open').click();
    // 新しいタブが届いて読み込まれるまで current() が待つ（元のタブで次の操作が通らない）
    const second = await tabs.current();
    assert.notEqual(second, first);
    assert.ok(second.url().endsWith('/second'), second.url());
    assert.equal(await second.locator('#who').innerText(), 'second');

    // 新しいタブが閉じられたら元のタブへ戻る（noopener のタブは window.close() で閉じられないので外から閉じる）
    await second.close();
    assert.equal(await tabs.current(), first);
    await context.close();
  });
});

test('target="_blank" のリンクでも新しいタブへ移る', async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ baseURL: base });
    const first = await context.newPage();
    const tabs = await TabTracker.attach(context, first, 5000);
    await first.goto('/');
    await (await tabs.current()).locator('#link').click();
    const third = await tabs.current();
    assert.ok(third.url().endsWith('/third'), third.url());
    await context.close();
  });
});

test('同じタブに開く window.open(_self) では待たない', async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ baseURL: base });
    const first = await context.newPage();
    const tabs = await TabTracker.attach(context, first, 5000);
    await first.goto('/');
    const t0 = Date.now();
    await (await tabs.current()).locator('#self').click();
    const cur = await tabs.current();
    assert.equal(cur, first);
    assert.ok(Date.now() - t0 < 3000, '待ちすぎ');
    await cur.waitForURL(/\/fourth$/);
    await context.close();
  });
});

/** テストの手を 1 つ、いまのタブで走らせる（ランナーと同じく、手ごとに tabs.current() を取る） */
async function run(tabs, step) {
  return execWebStep(await tabs.current(), Step.parse(step), 3000, 0, () => undefined);
}

test('closeTab: 別窓を閉じて開いた元のタブへ戻り、次の手は元のタブで行う（#1406）', async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ baseURL: base });
    const first = await context.newPage();
    const tabs = await TabTracker.attach(context, first, 5000);
    await first.goto('/');
    await run(tabs, { action: 'click', describe: '別窓で開く', selector: '#open' });
    assert.ok((await tabs.current()).url().endsWith('/second'));
    await run(tabs, { action: 'expectText', describe: '別窓の中身', selector: '#who', contains: 'second' });
    await run(tabs, { action: 'closeTab', describe: '別窓を閉じて戻る' });
    assert.equal(await tabs.current(), first);
    assert.equal(context.pages().length, 1);
    // 元のタブで続けられる
    await run(tabs, { action: 'expectText', describe: '元のタブの中身', selector: '#who', contains: 'first' });
    await context.close();
  });
});

test('closeTab: タブが 1 つだけなら閉じずに失敗する', async () => {
  await withServer(async (browser, base) => {
    const context = await browser.newContext({ baseURL: base });
    const first = await context.newPage();
    let allClosed = false;
    const tabs = await TabTracker.attach(context, first, 5000, () => (allClosed = true));
    await first.goto('/');
    await assert.rejects(run(tabs, { action: 'closeTab', describe: '閉じる' }), /閉じて戻るタブがありません|no tab to go back/);
    assert.equal(first.isClosed(), false);
    assert.equal(allClosed, false);
    await context.close();
  });
});
