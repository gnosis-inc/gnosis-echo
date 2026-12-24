// 秘密（fill の valueFrom）は「使えるページ」の要素にだけ入ること。違うページ・埋め込まれた別サイトには入れずに失敗する。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
// 値は環境変数で渡す（本物のキーチェーンを汚さない）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Step } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';

const NAME = `ECHO_TEST_ORIGIN_${process.pid}`;
process.env[`GNOSIS_ECHO_SECRET_${NAME}`] = 'p@ss-123';
process.env[`GNOSIS_ECHO_ORIGINS_${NAME}`] = 'http://app.test';

const run = (page, step) => execWebStep(page, Step.parse(step), 3000, 0, () => undefined, async () => undefined);
const FORM = '<!doctype html><meta charset="utf-8"><label>パスワード <input id="pw" type="password"></label>';
const fill = { action: 'fill', role: 'textbox', name: 'パスワード', valueFrom: NAME, describe: 'パスワードを入れる' };

async function withPages(fn) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    await ctx.route('http://app.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: FORM }));
    await ctx.route('http://evil.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: FORM }));
    await ctx.route('http://host.test/**', (r) =>
      r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><iframe src="http://evil.test/" width="400" height="200"></iframe>' }),
    );
    await fn(await ctx.newPage());
  } finally {
    await browser.close();
  }
}

test('使えるページなら入る', async () => {
  await withPages(async (page) => {
    await page.goto('http://app.test/login');
    await run(page, fill);
    assert.equal(await page.inputValue('#pw'), 'p@ss-123');
  });
});

test('違うページには入れずに失敗する', async () => {
  await withPages(async (page) => {
    await page.goto('http://evil.test/login');
    await assert.rejects(run(page, fill), /このページ（http:\/\/evil\.test）では使えません/);
    assert.equal(await page.inputValue('#pw'), '');
  });
});

test('使えるページに見えなくても、要素が別サイトの埋め込みの中なら入れない', async () => {
  await withPages(async (page) => {
    await page.goto('http://host.test/');
    const frame = page.frameLocator('iframe');
    await frame.locator('#pw').waitFor();
    // ページの外側は host.test、要素は evil.test の中。外側が使えるページでも埋め込みには入れない
    process.env[`GNOSIS_ECHO_ORIGINS_${NAME}`] = 'http://app.test,http://host.test';
    try {
      await assert.rejects(run(page, { ...fill, role: undefined, name: undefined, selector: 'iframe >> internal:control=enter-frame >> #pw' }), /evil\.test/);
    } finally {
      process.env[`GNOSIS_ECHO_ORIGINS_${NAME}`] = 'http://app.test';
    }
    assert.equal(await frame.locator('#pw').inputValue(), '');
  });
});
