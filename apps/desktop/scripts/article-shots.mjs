// 紹介記事に載せる製品の画面を撮る（#1592）。撮り方は demo-shots.mjs、写す中身は article-demo.mjs。
// 1 つの PR を、AI の確認 → 結果 → 見落とし → PR へのコメント → テストに残す、の順に写す
//
//   npm run build -w @gnosis-echo/desktop        先に out/renderer を作る
//   node apps/desktop/scripts/article-shots.mjs <出力フォルダ>
//
// できた PNG は記事のページに置く（リポジトリには入れない）
import path from 'node:path';
import { shoot } from './demo-shots.mjs';
import { NOW } from './lp-demo.mjs';
import { articleEcho, articlePage, browserAt, checking } from './article-demo.mjs';

if (!process.argv[2]) {
  console.error('出力フォルダを渡してください: node apps/desktop/scripts/article-shots.mjs <出力フォルダ>');
  process.exit(1);
}

const openChange = async (page) => {
  await page.locator('[data-nav="change"]').first().click();
  await page.locator('.chs-rowtitle').first().click();
  await page.locator('.co-screen img').first().waitFor();
};
/** ブラウザを前に出したまま撮る。ページを重ねるのは shoot */
const browser = (tab, name) => ({ values: (v) => browserAt(v, tab), page: () => articlePage(name), run: (page) => page.waitForFunction(() => window.__page) });

const SCENES = [
  { name: '1-checking', width: 1280, tools: { width: 400, height: 640 }, values: checking, page: () => articlePage('empty'), run: async (page) => {
    await page.locator('.review-target-detail').waitFor();
    await page.evaluate(() => window.__emit('onBrowserAi', [{ now: '「登録する」を押す', running: true, by: 'PR review', doing: 'act', key: 'PR review:' }]));
    await page.locator('[data-testid="ai-at-work"]').waitFor();
  } },
  { name: '2-result', width: 1200, run: openChange },
  { name: '3-finding', width: 1200, run: async (page) => { await openChange(page); await page.locator('.co-zoom').first().click(); await page.locator('.co-compare').waitFor(); } },
  { name: '4-report', width: 1200, run: async (page) => {
    await openChange(page);
    await page.locator('.co-outcome .co-link').first().click();
    await page.locator('.co-report').waitFor();
  } },
  { name: '5-plan', width: 1200, chat: { width: 600, height: 690 }, ...browser('t1', 'empty'), run: async (page) => { await page.locator('.chat-pick').selectOption('c1'); await page.locator('.chat-card-foot').waitFor(); } },
  { name: '6-accounts', width: 1200, ...browser('t3', 'detail') },
];

await shoot({
  out: path.resolve(process.argv[2]),
  langs: ['ja'],
  scenes: SCENES,
  pages: () => Object.fromEntries(['empty', 'edit', 'list'].map((name) => [name, articlePage(name)])),
  demo: articleEcho,
  now: NOW,
  file: (name) => `echo-${name}.png`,
});
