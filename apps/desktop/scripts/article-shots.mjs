// 紹介記事に載せる製品の画面を撮る（#1592）。撮り方は demo-shots.mjs、写す中身は article-demo.mjs。
//
//   npm run build -w @gnosis-echo/desktop        先に out/renderer を作る
//   node apps/desktop/scripts/article-shots.mjs <出力フォルダ>
//
// できた PNG は記事のページに置く（リポジトリには入れない）
import path from 'node:path';
import { shoot, stopVideo } from './demo-shots.mjs';
import { NOW } from './lp-demo.mjs';
import { articleEcho, articlePage, browserAt } from './article-demo.mjs';

if (!process.argv[2]) {
  console.error('出力フォルダを渡してください: node apps/desktop/scripts/article-shots.mjs <出力フォルダ>');
  process.exit(1);
}

const openTests = async (page) => {
  await page.locator('[data-nav="tests"]').first().click();
  await page.locator('[data-test-id]').nth(5).waitFor();
};
/** ブラウザを前に出したまま撮る。ページを重ねるのは shoot */
const browser = (tab, name) => ({ values: (v) => browserAt(v, tab), page: () => articlePage(name), run: (page) => page.waitForFunction(() => window.__page) });

const SCENES = [
  { name: '1-browser', width: 1200, ...browser('t1', 'empty') },
  { name: '2-plan', width: 1200, chat: { width: 600, height: 690 }, ...browser('t1', 'empty'), run: async (page) => { await page.locator('.chat-pick').selectOption('c1'); await page.locator('.chat-card-foot').waitFor(); } },
  { name: '3-accounts', width: 1200, ...browser('t3', 'detail') },
  { name: '4-tags', width: 1040, run: async (page) => { await openTests(page); await page.locator('.tag-filter .tag', { hasText: 'smoke' }).click(); } },
  { name: '5-failure', width: 1200, pet: { right: 20, bottom: 110 }, run: async (page) => {
    await openTests(page);
    await page.locator('[data-test-id="test-1"]').getByRole('button', { name: '結果', exact: true }).click();
    // 録画は、承認が断られた所で止める
    await stopVideo(page, 6.4);
  } },
  { name: '6-change', width: 1200, run: async (page) => {
    await page.locator('[data-nav="change"]').first().click();
    await page.locator('.chs-rowtitle').first().click();
    await page.locator('.co-screen img').first().waitFor();
  } },
];

await shoot({
  out: path.resolve(process.argv[2]),
  langs: ['ja'],
  scenes: SCENES,
  pages: () => Object.fromEntries(['empty', 'filled', 'list', 'detail', 'refused'].map((name) => [name, articlePage(name)])),
  film: ['list', 'filled', 'detail', 'detail', 'refused'],
  demo: articleEcho,
  now: NOW,
  file: (name) => `echo-${name}.png`,
});
