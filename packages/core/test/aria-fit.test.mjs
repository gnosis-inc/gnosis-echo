// 画面の読み取りを AI に渡す上限に収める（#1096）。先に `npm run build -w @gnosis-echo/core` で dist を作っておく
import test from 'node:test';
import assert from 'node:assert/strict';
import { fitAria, popupRefs } from '../dist/index.js';

/** 裏の画面が n 行（ref なし）、末尾に開いたメニュー。メニューが開くと裏に aria-hidden が付く（実際の業務アプリの形） */
const menuOpen = (n, { hidden = true } = {}) =>
  [
    '- generic [box=0,0,1280,720]:',
    `  - generic${hidden ? ' [aria-hidden]' : ''} [box=0,0,1280,720]:`,
    ...Array.from({ length: n }, (_, i) => `    - generic [box=0,${i},256,40]: 裏の画面の行 ${i}`),
    '  - menu "アカウント" [active] [ref=e90] [box=0,428,224,224]:',
    '    - separator [ref=e91] [box=1,489,222,1]',
    '    - menuitem "管理の画面を開く" [ref=e92] [cursor=pointer] [box=5,494,214,36]',
    '    - menuitem "ログアウト" [ref=e93] [cursor=pointer] [box=5,611,214,36]',
  ].join('\n');

test('上限に収まる読み取りは 1 字も変えない', () => {
  const aria = menuOpen(10);
  assert.deepEqual(fitAria(aria, 14_000), { text: aria, omitted: false });
});

test('隠れた裏の画面で上限を超えても、末尾に開いたメニューの項目は ref つきで残る', () => {
  const aria = menuOpen(600);
  assert.ok(aria.length > 14_000);
  // 先頭から切ると、メニューは丸ごと落ちる（直す前の切り方）
  assert.ok(!aria.slice(0, 14_000).includes('menuitem'));
  const f = fitAria(aria, 14_000);
  assert.equal(f.omitted, true);
  assert.ok(f.text.length <= 14_000);
  assert.match(f.text, /menuitem "管理の画面を開く" \[ref=e92\]/);
  assert.match(f.text, /menuitem "ログアウト" \[ref=e93\]/);
  // 隠れた部分は 1 行にまとまり、見出しの行は残る
  assert.match(f.text, /generic \[aria-hidden\]/);
  assert.match(f.text, /隠れた部分 600 行を省略/);
  assert.ok(!f.text.includes('裏の画面の行 0'));
});

test('隠れた裏が無くても、開いたメニューを残し、残りに先頭から入るだけ入れる', () => {
  const aria = menuOpen(600, { hidden: false });
  const f = fitAria(aria, 14_000);
  assert.ok(f.text.length <= 14_000);
  assert.match(f.text, /menuitem "管理の画面を開く" \[ref=e92\]/);
  assert.match(f.text, /^- generic \[box=0,0,1280,720\]:/);
  assert.match(f.text, /裏の画面の行 0/);
  assert.match(f.text, /以下は開いているメニュー・ダイアログ/);
  // 行の途中では切らない
  for (const l of f.text.split('\n')) assert.match(l, /^\s*- /);
});

test('メニューもダイアログも無い長いページは、今までどおり行の切れ目で先頭から', () => {
  const aria = Array.from({ length: 2000 }, (_, i) => `- button "ボタン ${i}" [ref=e${i}]`).join('\n');
  const f = fitAria(aria, 1000);
  assert.equal(f.omitted, true);
  assert.ok(f.text.length <= 1000);
  assert.ok(aria.startsWith(f.text));
  assert.ok(f.text.endsWith(']'));
});

test('メニューそのものが上限より大きければ、メニューを先頭から', () => {
  const big = ['- menu "大きい" [active] [ref=m0]:', ...Array.from({ length: 500 }, (_, i) => `  - menuitem "項目 ${i}" [ref=m${i + 1}]`)].join('\n');
  const aria = `- generic:\n${Array.from({ length: 100 }, (_, i) => `  - text: 本文 ${i}`).join('\n')}\n${big}`;
  const f = fitAria(aria, 2000);
  assert.ok(f.text.length <= 2000);
  assert.ok(f.text.startsWith('- menu "大きい"'));
});

test('いつも出ている案内のメニュー（焦点が無く、裏も隠れていない）は前に出さない', () => {
  const aria = ['- menu "案内" [ref=n0]:', ...Array.from({ length: 300 }, (_, i) => `  - menuitem "案内 ${i}" [ref=n${i + 1}]`), ...Array.from({ length: 300 }, (_, i) => `- button "本文 ${i}" [ref=b${i}]`)].join('\n');
  const f = fitAria(aria, 3000);
  assert.ok(aria.startsWith(f.text));
  assert.deepEqual([...popupRefs(aria)], []);
});

// 飾りのアイコンなどに付く小さな aria-hidden ＋ いつも出ている案内のメニュー（レビューの指摘）
const decoratedNav = ['- generic:', '  - button "保存" [ref=s1]', '  - img [aria-hidden]', '  - navigation:', '    - menu "案内" [ref=n0]:', ...Array.from({ length: 160 }, (_, i) => `      - menuitem "案内 ${i}" [ref=n${i + 1}]`)].join('\n');

test('飾りの小さな隠れた部分があっても、いつも出ている案内のメニューは前に出さない', () => {
  assert.deepEqual([...popupRefs(decoratedNav)], []);
  const f = fitAria(decoratedNav, 2000);
  assert.match(f.text, /button "保存" \[ref=s1\]/);
  assert.ok(decoratedNav.startsWith(f.text));
});

test('焦点が無くても、隣の大きな裏の画面が隠れていれば前に開いたもの', () => {
  const aria = ['- generic:', '  - generic [aria-hidden]:', ...Array.from({ length: 50 }, (_, i) => `    - text: 裏 ${i}`), '  - listbox "候補" [ref=l0]:', '    - option "東京" [ref=l1]'].join('\n');
  assert.deepEqual([...popupRefs(aria)].sort(), ['l0', 'l1']);
});

test('隣の大きな隠れた部分で見分けたメニューは、隠れた部分をまとめた後も残す（2 回目のレビューの指摘）', () => {
  const aria = [
    '- generic:',
    '  - generic [aria-hidden]:',
    ...Array.from({ length: 100 }, (_, i) => `    - text: 隠れた本文 ${i}`),
    ...Array.from({ length: 600 }, (_, i) => `  - button "表示中のボタン ${i}" [ref=b${i}]`),
    '  - menu "アカウント" [ref=m0]:',
    '    - menuitem "管理の画面を開く" [ref=m1]',
    '    - menuitem "ログアウト" [ref=m2]',
  ].join('\n');
  assert.deepEqual([...popupRefs(aria)].sort(), ['m0', 'm1', 'm2']);
  const f = fitAria(aria, 14_000);
  assert.ok(f.text.length <= 14_000);
  assert.match(f.text, /menuitem "管理の画面を開く" \[ref=m1\]/);
  assert.match(f.text, /menuitem "ログアウト" \[ref=m2\]/);
});

test('ダイアログの中に隠れた部分があっても、残す範囲が後ろの本文にはみ出さない（3 回目のレビューの指摘）', () => {
  const aria = [
    '- generic:',
    '  - dialog "設定" [ref=d0]:',
    '    - generic [aria-hidden]:',
    ...Array.from({ length: 600 }, (_, i) => `      - text: ダイアログの中の隠れた行 ${i}`),
    '    - button "保存" [ref=d1]',
    ...Array.from({ length: 700 }, (_, i) => `  - button "外のボタン ${i}" [ref=b${i}]`),
    '  - menu "アカウント" [active] [ref=m0]:',
    '    - menuitem "管理の画面を開く" [ref=m1]',
  ].join('\n');
  const f = fitAria(aria, 14_000);
  assert.ok(f.text.length <= 14_000);
  assert.match(f.text, /button "保存" \[ref=d1\]/);
  assert.match(f.text, /menuitem "管理の画面を開く" \[ref=m1\]/);
  // 開いたものの後ろに、外のボタンが紛れ込まない
  const tail = f.text.slice(f.text.indexOf('以下は開いているメニュー・ダイアログ'));
  assert.ok(!tail.includes('外のボタン'));
});

test('開いたものが無ければ、隠れた部分もまとめない（読める所までは文言を残す）', () => {
  const aria = ['- generic:', '  - generic [aria-hidden]:', ...Array.from({ length: 600 }, (_, i) => `    - text: 隠れた文言 ${i}`), '  - button "次へ" [ref=e1]'].join('\n');
  const f = fitAria(aria, 3000);
  assert.ok(aria.startsWith(f.text));
  assert.match(f.text, /隠れた文言 0/);
});

test('隠れた部分の中のメニューは数えない', () => {
  const aria = ['- generic [aria-hidden]:', '  - menu "裏" [active] [ref=h1]:', '    - menuitem "裏の項目" [ref=h2]', '- dialog "確認" [ref=d1]:', '  - button "はい" [ref=d2]'].join('\n');
  assert.deepEqual([...popupRefs(aria)].sort(), ['d1', 'd2']);
});

test('popupRefs: 開いているメニュー・ダイアログの中の ref だけ', () => {
  const refs = popupRefs(`- button "外" [ref=e1]\n${menuOpen(2)}`);
  assert.deepEqual([...refs].sort(), ['e90', 'e91', 'e92', 'e93']);
});
