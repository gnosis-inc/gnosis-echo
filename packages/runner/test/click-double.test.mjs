// クリックの手の double。true なら dblclick が起きる（2 回押して click も 2 回）、省略は今までどおり 1 回。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Step } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<button id="pet">ペット</button>
<p id="log"></p>
<script>
const pet=document.getElementById('pet');const log=document.getElementById('log');
pet.addEventListener('click',()=>{log.textContent+='click;';});
pet.addEventListener('dblclick',()=>{log.textContent+='dbl;';});
</script></body></html>`;

const run = (page, step) => execWebStep(page, Step.parse(step), 4000, 0, () => undefined, async () => undefined);

async function withPage(fn) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.route('http://fixture.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    const page = await ctx.newPage();
    await page.goto('http://fixture.test/');
    await fn(page);
  } finally {
    await browser.close();
  }
}

test('手の形: double は真偽だけ。省略できる', () => {
  assert.equal(Step.parse({ action: 'click', selector: '#a', describe: 'x', double: true }).double, true);
  assert.equal(Step.parse({ action: 'click', selector: '#a', describe: 'x' }).double, undefined);
  assert.equal(Step.safeParse({ action: 'click', selector: '#a', describe: 'x', double: 2 }).success, false);
});

test('再生: double: true はダブルクリック、省略は 1 回だけ', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'click', role: 'button', name: 'ペット', double: true, describe: '「ペット」をダブルクリックする' });
    assert.equal(await page.locator('#log').textContent(), 'click;click;dbl;');
    await run(page, { action: 'click', role: 'button', name: 'ペット', describe: '「ペット」を押す' });
    assert.equal(await page.locator('#log').textContent(), 'click;click;dbl;click;');
  });
});
