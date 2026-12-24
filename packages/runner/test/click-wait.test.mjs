// viewport を決めていないページ（Electron の窓と同じ。viewportSize() が null）での押す手の待ち。
// 前は位置を取れないと押す待ちが 2 秒に縮み、遅い初回起動の Electron で落ちた（#722）。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { captureBox, execWebStep } from '../dist/drivers/web.js';

// ボタンを覆いが ms の間ふさぐページ
const covered = (ms) => `<!doctype html><html><body style="margin:0">
<button id="go" onclick="document.body.dataset.done='1'">進む</button>
<div id="cover" style="position:fixed;inset:0;background:#fff8"></div>
<script>setTimeout(() => cover.remove(), ${ms});</script></body></html>`;

async function withViewportlessPage(html, fn) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ viewport: null })).newPage();
    await page.setContent(html);
    assert.equal(page.viewportSize(), null);
    await fn(page);
  } finally {
    await browser.close();
  }
}

const run = (page, step, timeoutMs) => execWebStep(page, { describe: 'x', ...step }, timeoutMs, 0, () => {}, async () => {});

test('viewport の無いページでも位置を取れる', async () => {
  await withViewportlessPage(covered(0), async (page) => {
    const box = await captureBox(page, page.getByRole('button', { name: '進む' }));
    assert.ok(box && box.w > 0 && box.h > 0, JSON.stringify(box));
  });
});

test('見えている要素が押せるようになるまで、2 秒を超えてもステップの上限まで待つ', async () => {
  await withViewportlessPage(covered(3000), async (page) => {
    await run(page, { action: 'click', role: 'button', name: '進む' }, 8000);
    assert.equal(await page.evaluate(() => document.body.dataset.done), '1');
  });
});
