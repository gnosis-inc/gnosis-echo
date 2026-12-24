// 組み立ての look / read の文（#1096）: 長い画面でも、前に開いたメニューの項目が AI に渡る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExploreView } from '@gnosis-echo/core';
import { clipAria, describeView } from './agent-screen.ts';

const view = (aria: string): ExploreView => ({ url: 'http://x/', title: 'x', tabs: [{ url: 'http://x/', title: 'x', current: true }], aria, viewport: { width: 1280, height: 720 } }) as ExploreView;

const buttons = (n: number) => Array.from({ length: n }, (_, i) => `  - button "本文 ${i}" [ref=b${i}] [box=0,${i},10,10]`).join('\n');
const menu = '  - menu "アカウント" [active] [ref=m0] [box=0,400,200,200]:\n    - menuitem "管理の画面を開く" [ref=m1] [box=0,420,200,30]';

test('look: 押せる要素が上限を超えても、開いたメニューの項目を先に並べる', () => {
  const text = describeView(view(`- generic:\n${buttons(200)}\n${menu}`), { limit: 150 });
  assert.match(text, /m1 menuitem「管理の画面を開く」/);
  assert.ok(text.indexOf('m1 menuitem') < text.indexOf('b0 button'));
});

test('look: 上限内なら並びは画面の順のまま', () => {
  const text = describeView(view(`- generic:\n${buttons(3)}\n${menu}`), { limit: 150 });
  assert.ok(text.indexOf('b0 button') < text.indexOf('m1 menuitem'));
});

test('look: 飾りの小さな隠れた部分と、いつも出ている案内のメニューでは、本文のボタンを先に数えたまま', () => {
  const nav = Array.from({ length: 160 }, (_, i) => `      - menuitem "案内 ${i}" [ref=n${i + 1}] [box=0,${i},10,10]`).join('\n');
  const text = describeView(view(`- generic:\n  - button "保存" [ref=s1] [box=0,0,10,10]\n  - img [aria-hidden]\n  - navigation:\n    - menu "案内" [ref=n0]:\n${nav}`), { limit: 150 });
  assert.match(text, /s1 button「保存」/);
});

test('read: 上限を超えても開いたメニューは残り、縮めたことを添える', () => {
  const aria = `- generic:\n${buttons(2000)}\n${menu}`;
  const text = clipAria(aria, 30_000);
  assert.match(text, /menuitem "管理の画面を開く" \[ref=m1\]/);
  assert.match(text, /字に縮めた/);
  assert.equal(clipAria('- button "a" [ref=e1]', 30_000), '- button "a" [ref=e1]');
});
