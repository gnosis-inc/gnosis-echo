// ログイン画面の見立て（loginWallOf）のパスワード欄の数え方。
// new-password を持つ欄（新しいパスワード・API キーなど、ログインで打たない秘密の欄）は数えない。off は今どおり数える。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { loginWallOf } from '../dist/drivers/web.js';

const cases = [
  ['無印のパスワード欄はログイン画面', '<input type="password">', 'wall'],
  ['current-password の欄はログイン画面', '<input autocomplete="username"><input type="password" autocomplete="current-password">', 'wall'],
  ['パスワードを変える画面（current-password と new-password が並ぶ）はログイン画面のまま', '<input type="password" autocomplete="current-password"><input type="password" autocomplete="new-password">', 'wall'],
  ['off だけの欄はログイン画面のまま（ログインの欄に off を付けるサイトが多い）', '<input type="password" autocomplete="off">', 'wall'],
  ['new-password だけの欄（API キーの欄など）はログイン画面ではない', '<input placeholder="名前"><input type="password" autocomplete="new-password">', 'clear'],
  ['new-password は大文字でも、ほかの語と並んでいても数えない', '<input type="password" autocomplete="section-ai NEW-PASSWORD">', 'clear'],
  ['見えないパスワード欄は数えない', '<input type="password" hidden>', 'clear'],
];

test('ログイン画面の見立て: パスワード欄の autocomplete の扱い', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const [name, html, want] of cases) {
      await t.test(name, async () => {
        await page.setContent(`<!doctype html><html><body><form>${html}</form></body></html>`);
        assert.equal(await loginWallOf(page, 'http://example.test'), want);
      });
    }
  } finally {
    await browser.close();
  }
});
