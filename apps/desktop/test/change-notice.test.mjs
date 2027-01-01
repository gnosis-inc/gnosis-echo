// 左の欄の数字で知らせているもの（承認待ち・裏で確認が終わった変更 #1795）が、「変更」を開くと一番上に出る。
// GitLab の承認待ちと AI の確認が要る状態なので、本物の部品に決まった値を渡して Chromium で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

/** テスト先 a（通知 7 件・GitLab の承認待ち 1 件）と b（通知 1 件）。印は本物と同じく、一覧を開くと（changePick）消える */
const SOURCE = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { ChangeList } from './ChangeList';
  import { APPROVAL_SHOWN, ApprovalBox, ApprovalOverview } from './Approvals';
  import './change-flow.css';
  const row = (target, n, extra) => ({ id: target + n, at: new Date(Date.UTC(2026, 10, n)).toISOString(), url: 'echo-change:' + target + n, head: String(n).repeat(40), label: 'c' + n, title: target + ' の変更 ' + n, branch: '', root: '/' + target, baseUrl: '', trigger: 'watch', run: 'r' + n, state: 'done', message: '確認が終わりました', current: true, ...extra });
  const data = {
    // 題が「(#n)」の行はマージ済み。既定の「マージ前」の一覧には出ない
    a: [...Array.from({ length: 7 }, (_, i) => row('a', i + 1, { unread: true, ...(i === 6 ? { title: 'a の取り込み済み (#70)' } : {}) })), row('a', 8)],
    b: [row('b', 1, { unread: true })],
  };
  let now = 'a';
  window.echo = {
    changeList: async () => ({ auto: true, old: 0, changes: structuredClone(data[now]) }),
    changePick: async () => { for (const c of data[now]) delete c.unread; return 0; },
    changeRemote: async () => ({ items: [] }),
    onChangeChanged: () => () => {},
  };
  const counts = { create: 0, update: 2, delete: 0, replace: 0 };
  const approval = { id: 41, planJob: 42, env: 'dev', ref: 'develop', approveJob: 'apply', commit: 'e'.repeat(40), createdAt: '2026-11-01T00:00:00Z', total: 2, counts, persistent: 0, outputs: [], changes: [{ action: 'update', address: 'module.app.service' }], truncated: false, needsAllowDestroy: false, older: 0 };
  const views = { a: { supported: true, items: [approval], launched: [] }, b: { supported: true, items: [], launched: [{ approval, at: '2026-11-01T00:00:00Z', job: { id: 41, status: 'success' } }] } };
  function App() {
    const [target, setTarget] = useState('a');
    const [shown, setShown] = useState(null);
    now = target;
    return <>
      <nav>{['a', 'b'].map((x) => <button key={x} onClick={() => { now = x; setShown(null); setTarget(x); }}>{'テスト先 ' + x}</button>)}<button onClick={() => setShown(null)}>戻る</button></nav>
      {shown === null ? <ChangeList key={target} selected={null} approvals={<ApprovalBox view={views[target]} onOpen={(id) => setShown(APPROVAL_SHOWN + id)} />} onSelect={setShown} onAdd={() => {}} onOpened={() => {}} onError={() => {}} onTriggers={() => {}} />
        : shown.startsWith(APPROVAL_SHOWN) ? <ApprovalOverview id={41} view={views[target]} onChanged={() => {}} onError={() => {}} /> : <p>{'開いた ' + shown}</p>}
    </>;
  }
  createRoot(document.body.appendChild(document.createElement('div'))).render(<App />);
`;

test('「変更」を開くと、左の数字で知らせていた承認待ちと確認が終わった変更が一番上に出る', async (t) => {
  const { outputFiles } = await build({
    stdin: { resolveDir: fileURLToPath(new URL('../src/renderer/src/', import.meta.url)), loader: 'jsx', contents: SOURCE },
    bundle: true, write: false, outdir: 'out', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  const file = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  /** まっさらなページ（覚えている通知も最初から） */
  const open = async () => {
    const page = await browser.newPage();
    await page.addStyleTag({ content: ':root { --accent: rgb(10, 20, 200); --line: rgb(90, 90, 90); --panel: #fff; --fg: #000; --on-fill: #fff }' + file('.css') });
    await page.addScriptTag({ content: file('.js') });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const fresh = page.getByRole('group', { name: '確認が終わった変更', exact: true });
    return { page, button, fresh, approvals: page.getByRole('group', { name: '承認待ち', exact: true }), count: fresh.locator('.chs-notice-count'), rows: fresh.locator('.chs-row') };
  };
  const border = (box) => box.evaluate((el) => getComputedStyle(el).borderTopColor);

  await t.test('承認待ちは件数つきで強調され、「内容を見て承認」で詳細が開く。待っていなければ強調しない', async () => {
    const { page, button, approvals } = await open();
    await approvals.waitFor();
    assert.equal(await approvals.locator('.chs-notice-count').innerText(), '1');
    assert.equal(await border(approvals), 'rgb(10, 20, 200)');
    await button('内容を見て承認').click();
    await page.getByText('module.app.service').waitFor();
    await button('承認').waitFor();
    await button('テスト先 b').click();
    await approvals.waitFor();
    assert.equal(await approvals.locator('.chs-notice-count').count(), 0);
    assert.equal(await border(approvals), 'rgb(90, 90, 90)');
  });

  await t.test('確認が終わった変更は、絞り込みに関係なく 5 件まで出て、残りも開ける。開き直しても残る', async () => {
    const { page, button, count, rows } = await open();
    await rows.nth(4).waitFor();
    assert.equal(await count.innerText(), '7');
    assert.equal(await rows.count(), 5);
    const merged = page.locator('.chs-row', { hasText: 'a の取り込み済み' });
    assert.equal(await merged.count(), 1, '「マージ前」の一覧には出ず、上の枠にだけ出る');
    await page.getByRole('searchbox').fill('どれにも当たらない言葉');
    await page.getByText('条件に合う変更がありません').waitFor();
    assert.equal(await rows.count(), 5);
    await button('ほか 2 件').click();
    await rows.nth(6).waitFor();
    assert.equal(await rows.count(), 7);
    await button('テスト先 b').click();
    await button('テスト先 a').click();
    await rows.nth(4).waitFor();
    assert.equal(await count.innerText(), '7', '印が消えた後に開き直しても残る');
  });

  await t.test('開いた行は枠から外れ、「すべて見た」は今のテスト先の分だけを消す', async () => {
    const { page, button, fresh, count, rows } = await open();
    await rows.nth(4).waitFor();
    await rows.filter({ hasText: 'a の変更 6' }).getByRole('button', { name: 'a の変更 6', exact: true }).click();
    await page.getByText('開いた a6').waitFor();
    await button('戻る').click();
    await rows.nth(4).waitFor();
    assert.equal(await count.innerText(), '6');
    assert.equal(await rows.filter({ hasText: 'a の変更 6' }).count(), 0);
    await button('テスト先 b').click();
    await rows.filter({ hasText: 'b の変更 1' }).waitFor();
    await button('すべて見た').click();
    await fresh.waitFor({ state: 'detached' });
    await button('テスト先 a').click();
    await rows.nth(4).waitFor();
    assert.equal(await count.innerText(), '6', 'ほかのテスト先の分は残る');
    await button('すべて見た').click();
    await fresh.waitFor({ state: 'detached' });
    await page.locator('.chs-row', { hasText: 'a の変更 8' }).waitFor();
  });
});
