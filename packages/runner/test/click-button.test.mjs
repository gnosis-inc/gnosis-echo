// クリックの手の button（#1464）。right は右クリック（contextmenu）、middle はホイールクリック（auxclick）、省略は左。
// 手の形は変な値を断り、タスクの節の AI が書いた button も捨てずに残す。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Step } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<button id="tile">テスト先</button>
<ul id="menu" role="menu" hidden><li role="menuitem">取り除く</li></ul>
<p id="log"></p>
<script>
const tile=document.getElementById('tile');const log=document.getElementById('log');
tile.addEventListener('click',()=>{log.textContent+='left;';});
tile.addEventListener('auxclick',e=>{if(e.button===1)log.textContent+='middle;';});
tile.addEventListener('contextmenu',e=>{e.preventDefault();log.textContent+='right;';document.getElementById('menu').hidden=false;});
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

test('手の形: button は left / right / middle だけ。省略できる', () => {
  for (const button of ['left', 'right', 'middle']) {
    assert.equal(Step.parse({ action: 'click', selector: '#a', describe: 'x', button }).button, button);
  }
  assert.equal(Step.parse({ action: 'click', selector: '#a', describe: 'x' }).button, undefined);
  assert.equal(Step.safeParse({ action: 'click', selector: '#a', describe: 'x', button: 'back' }).success, false);
});

test('再生: button: right は右クリックでメニューを開き、左のクリックは起きない', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'click', role: 'button', name: 'テスト先', button: 'right', describe: '「テスト先」を右クリックする' });
    assert.equal(await page.locator('#log').textContent(), 'right;');
    assert.equal(await page.getByRole('menu').isVisible(), true);
  });
});

test('再生: button: middle はホイールクリック、省略は今までどおり左', async () => {
  await withPage(async (page) => {
    await run(page, { action: 'click', role: 'button', name: 'テスト先', button: 'middle', describe: '「テスト先」をホイールで押す' });
    await run(page, { action: 'click', role: 'button', name: 'テスト先', describe: '「テスト先」を押す' });
    assert.equal(await page.locator('#log').textContent(), 'middle;left;');
  });
});
