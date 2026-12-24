// echo-test/desktop の origin はローカルの bare リポジトリ。
// 実際の GitLab 認証や応答速度に依存せず、ページ間の表示を Chromium で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

test('GitLab の途中結果と件数、100 件を超える検索・追加表示、通信失敗後の表示', async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/renderer/src/', import.meta.url)),
      loader: 'jsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { ChangeList } from './ChangeList';
        window.echo = {
          changeList: async () => ({ changes: [], auto: false }),
          changePick: async () => 0,
          onChangeChanged: () => () => {},
          changeRemote: progress => new Promise(resolve => {
            window.progress = progress;
            window.finish = resolve;
          }),
        };
        createRoot(document.body).render(<ChangeList />);
      `,
    },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.waitForFunction(() => !!window.progress);
  const head = page.locator('.chs-boxhead');
  const rows = page.locator('.chs-row');
  await page.evaluate(() => window.progress(Array.from({ length: 120 }, (_, i) => ({
    number: i + 1, url: 'https://git.example.test/group/app/-/merge_requests/' + (i + 1),
    title: 'request ' + (i + 1), state: 'open', updatedAt: '2026-11-01T00:00:00Z',
  }))));
  await head.getByText(/読んでいます…\s*120/).waitFor();
  assert.equal(await rows.count(), 100);
  await page.getByText('変更 100 / 120 件を表示').waitFor();
  const search = page.getByRole('searchbox');
  await search.fill('!120');
  await rows.filter({ hasText: 'request 120' }).waitFor();
  assert.equal(await rows.count(), 1);
  await search.fill('');
  await page.getByRole('button', { name: 'さらに読み込む' }).click();
  await rows.nth(119).waitFor();
  await page.getByText('変更 120 / 120 件を表示').waitFor();
  await page.evaluate(() => window.finish({ items: [], error: 'HTTP 503' }));
  await head.getByText(/HTTP 503/).waitFor();
  assert.doesNotMatch(await head.innerText(), /読んでいます/);
  assert.equal(await rows.count(), 120);
});
