// 開かせないサイト（echo-context.ts）。本物の Chromium で、外へは出さずに確かめる（止めた要求は外に出ない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { newEchoContext } from '../dist/echo-context.js';

test('金融機関の画面は止めた画面に差し替わり、埋め込みの要求は外に出ない', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await newEchoContext(browser, {}, {});
    const page = await context.newPage();
    const res = await page.goto('https://www.sbisec.co.jp/ETGate');
    assert.equal(res?.status(), 403);
    assert.equal(await page.title(), 'このサイトは開けません');
    assert.match(await page.textContent('body'), /SBI証券/);

    const failed = [];
    page.on('requestfailed', (r) => failed.push(r.url()));
    await page.setContent('<img src="https://www.rakuten-bank.co.jp/x.png"><iframe src="https://direct.bk.mufg.jp/"></iframe>');
    await page.waitForTimeout(300);
    assert.ok(failed.includes('https://www.rakuten-bank.co.jp/x.png'), failed.join(','));
    const frame = page.frames().find((f) => f.url().includes('mufg.jp'));
    assert.equal(await frame?.title(), 'このサイトは開けません');
  } finally {
    await browser.close();
  }
});
