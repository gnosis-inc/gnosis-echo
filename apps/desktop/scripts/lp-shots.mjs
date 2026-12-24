// LP（apps/site）に載せる製品の画面を撮る（#1518）。画面を変えたらこれで撮り直す。撮り方は demo-shots.mjs、写す中身は lp-demo.mjs。
//
//   npm run build -w @gnosis-echo/desktop        先に out/renderer を作る
//   node apps/desktop/scripts/lp-shots.mjs [出力フォルダ]      既定は apps/site/src/assets（上書き）
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shoot, stopVideo } from './demo-shots.mjs';
import { NOW, demoEcho, demoPage } from './lp-demo.mjs';

const out = path.resolve(process.argv[2] ?? fileURLToPath(new URL('../../site/src/assets', import.meta.url)));

const openChange = async (page) => {
  await page.locator('[data-nav="change"]').first().click();
  await page.locator('.chs-rowtitle').first().click();
  await page.locator('.co-screen img').first().waitFor();
};

const openTests = async (page) => {
  await page.locator('[data-nav="tests"]').first().click();
  await page.locator('[data-test-id]').nth(4).waitFor();
};

/** width は撮るときの窓の幅。4 つのステップは LP で小さく出るので、狭い窓で撮って字を大きくする */
const SCENES = [
  { name: 'lp-hero', width: 1440, chat: { width: 390, height: 440 }, run: async (page) => { await openChange(page); await page.locator('.chat-pick').selectOption('c1'); await page.locator('.chat-msg').last().waitFor(); } },
  { name: 'lp-step-pick', width: 1040, run: async (page) => { await page.locator('[data-nav="change"]').first().click(); await page.locator('.chs-row').nth(5).waitFor(); } },
  { name: 'lp-step-read', width: 1040, run: async (page) => { await openChange(page); await page.locator('.co-summary').evaluate((el) => el.scrollIntoView({ block: 'start' })); } },
  { name: 'lp-step-look', width: 1040, page: (lang) => demoPage(lang, 'bulk'), run: async (page) => {
    await openChange(page);
    // カードの「見に行く」で、その画面をブラウザで開く
    await page.locator('[data-target="bulk"] .co-screen-actions button').first().click();
    await page.waitForFunction(() => window.__page);
  } },
  // テストの一覧（後ろ）と、その 1 本の結果（手前）。どちらも左の欄を除いた本文だけを重ねて 1 枚にする
  { name: 'lp-step-keep', width: 1040, pet: { right: 10, bottom: 50 }, back: openTests, run: async (page) => {
    await page.locator('[data-test-id="save-notifications"]').getByRole('button', { name: /^(結果|Results?)$/ }).click();
    // 録画の最後（保存できた所）で止める
    await stopVideo(page, 4.8);
  } },
];

await shoot({
  out,
  langs: ['ja', 'en'],
  scenes: SCENES,
  pages: (lang) => ({ home: demoPage(lang, 'home'), notify: demoPage(lang, 'notify'), off: demoPage(lang, 'notify', { off: true }), saved: demoPage(lang, 'notify', { off: true, saved: true }), bulk: demoPage(lang, 'bulk') }),
  film: ['home', 'notify', 'off', 'saved'],
  demo: demoEcho,
  now: NOW,
  file: (name, lang) => `${name}.${lang}.webp`,
});
