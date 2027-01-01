// 「変更」の一覧で選んだ行をまとめて見る。マージ前の PR は GitHub が要るので、本物の部品に決まった値を渡して Chromium で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const SOURCE = `
  import { createRoot } from 'react-dom/client';
  import { ChangeList } from './ChangeList';
  const pr = (n, state) => ({ number: n, url: 'https://github.com/o/r/pull/' + n, title: 'PR ' + n, state, draft: false, target: 'main', updatedAt: '2026-11-0' + n + 'T00:00:00Z' });
  const row = (id, extra) => ({ id, at: '2026-11-05T00:00:00Z', url: 'echo-change:' + id, head: id.repeat(40), label: id, title: 'コミット ' + id, branch: '', root: '/a', baseUrl: '', trigger: 'ui', state: 'idle', message: '', current: true, ...extra });
  window.echo = {
    changeList: async () => ({ auto: false, old: 0, changes: [row('a', { label: '#55' }), row('b', { current: false }), row('c', { url: 'echo-set:x,y', label: '×2', title: 'まとめ', members: [{ url: 'echo-change:a', label: 'aaaaaaa', title: 'コミット a' }, { url: 'x', label: '#77', title: '中の題' }] })] }),
    changePick: async () => 0,
    changeRemote: async () => ({ items: [pr(1, 'open'), pr(2, 'merged')] }),
    onChangeChanged: () => () => {},
    changeBundle: async (urls) => { window.sent = urls; if (window.fail) throw new Error('読めない'); return 'made'; },
  };
  createRoot(document.body.appendChild(document.createElement('div'))).render(<ChangeList selected={null} onSelect={(id) => { window.opened = id; }} onAdd={() => {}} onOpened={() => {}} onError={(m) => { window.error = m; }} onTriggers={() => {}} />);
`;

test('2 件以上選ぶとまとめて開ける。絞り込みを替えても選んだものは残り、古い順に渡る', async (t) => {
  const { outputFiles } = await build({
    stdin: { resolveDir: fileURLToPath(new URL('../src/renderer/src/', import.meta.url)), loader: 'jsx', contents: SOURCE },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0].text });
  const box = (title) => page.getByRole('checkbox', { name: `${title} を選ぶ`, exact: true });
  const go = page.getByRole('button', { name: 'まとめて見る', exact: true });
  await box('コミット a').check();
  assert.equal(await go.isDisabled(), true, '1 件ではまとめられない');
  assert.equal(await box('コミット b').isDisabled(), true, '別のブランチの行は選べない');
  await page.getByRole('button', { name: /^マージ済み/ }).click();
  await page.getByRole('button', { name: 'まとめ', exact: true }).waitFor();
  await box('PR 2').check();
  await page.getByText('2 件を選択中').waitFor();
  await page.evaluate(() => { window.fail = true; });
  await go.click();
  await page.waitForFunction(() => window.error);
  await page.getByText('2 件を選択中').waitFor();
  await page.evaluate(() => { window.fail = false; });
  await go.click();
  await page.waitForFunction(() => window.opened === 'made');
  assert.equal(await page.evaluate(() => window.error), null, '開けたら前の失敗の知らせは消える');
  assert.deepEqual(await page.evaluate(() => window.sent), ['https://github.com/o/r/pull/2', 'echo-change:a']);
  await go.waitFor({ state: 'detached' });
  await page.getByRole('searchbox').fill('#77');
  await page.getByRole('button', { name: 'まとめ', exact: true }).waitFor();
  assert.equal(await page.locator('.chs-row').count(), 1, 'まとめた変更は中の番号でも見つかる');
  await page.getByRole('button', { name: /^すべて/ }).click();
  await page.getByRole('searchbox').fill('#55');
  await page.getByRole('button', { name: 'まとめ', exact: true }).waitFor();
  assert.equal(await page.locator('.chs-row').count(), 2, '中の 1 件の行に出ている番号でも、その行と一緒に見つかる');
});
