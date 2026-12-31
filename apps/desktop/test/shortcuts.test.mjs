// ショートカット定義のテスト。lib/ を tsc で out-test/ に出してから読む（npm test が先にビルドする）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SHORTCUTS,
  bindingOf,
  browserTabKey,
  SHORTCUT_GROUPS,
  detectOs,
  formatBinding,
  formatShortcut,
  isSubmitKey,
  isTextInputTarget,
  matchShortcut,
} from '../out-test/shortcuts.js';

const key = (k, mods = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

test('定義: id とキーの組み合わせが重複しない・分類が既知のもの', () => {
  const ids = SHORTCUTS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const os of ['mac', 'win']) {
    const keys = SHORTCUTS.map((s) => formatBinding(s.binding, os));
    assert.equal(new Set(keys).size, keys.length, `${os} でキーが重複`);
  }
  for (const s of SHORTCUTS) assert.ok(SHORTCUT_GROUPS.includes(s.group), s.id);
});

test('表示: mac は記号、Windows は Ctrl+ 表記', () => {
  assert.equal(formatShortcut('palette', 'mac'), '⌘K');
  assert.equal(formatShortcut('palette', 'win'), 'Ctrl+K');
  assert.equal(formatShortcut('run-all', 'mac'), '⇧⌘⏎');
  assert.equal(formatShortcut('run-all', 'win'), 'Ctrl+Shift+Enter');
  assert.equal(formatShortcut('close-project', 'mac'), '⇧⌘W');
  assert.equal(formatShortcut('close', 'win'), 'Esc');
});

test('判定: mac は ⌘、Windows は Ctrl。逆の修飾キーでは効かない', () => {
  assert.equal(matchShortcut(key('k', { metaKey: true }), 'mac'), 'palette');
  assert.equal(matchShortcut(key('k', { ctrlKey: true }), 'mac'), null);
  assert.equal(matchShortcut(key('k', { ctrlKey: true }), 'win'), 'palette');
  assert.equal(matchShortcut(key('K', { metaKey: true, shiftKey: true }), 'mac'), null);
  assert.equal(matchShortcut(key('Enter', { metaKey: true }), 'mac'), 'run-open');
  assert.equal(matchShortcut(key('Enter', { metaKey: true, shiftKey: true }), 'mac'), 'run-all');
  assert.equal(matchShortcut(key('Enter'), 'mac'), null);
  assert.equal(matchShortcut(key('1', { metaKey: true }), 'mac'), 'dock-accounts');
  assert.equal(matchShortcut(key('Escape'), 'mac'), 'close');
});

test('判定: メニューが処理するキー（⌘, ⌘N ⌘O ⇧⌘W）は renderer では拾わない', () => {
  assert.equal(matchShortcut(key(',', { metaKey: true }), 'mac'), null);
  assert.equal(matchShortcut(key('n', { metaKey: true }), 'mac'), null);
  assert.equal(matchShortcut(key('w', { metaKey: true, shiftKey: true }), 'mac'), null);
});

test('Issue を書く: ⇧⌘S（Windows は Ctrl+Shift+S）。入力欄でも効き、表記も同じ', () => {
  assert.equal(matchShortcut(key('S', { metaKey: true, shiftKey: true }), 'mac', true), 'issue');
  assert.equal(matchShortcut(key('S', { ctrlKey: true, shiftKey: true }), 'win'), 'issue');
  assert.equal(formatShortcut('issue', 'mac'), '⇧⌘S');
  assert.equal(formatShortcut('issue', 'win'), 'Ctrl+Shift+S');
});

test('判定: 入力欄では ⌘K・⌘/・⇧⌘S だけ効く', () => {
  assert.equal(matchShortcut(key('k', { metaKey: true }), 'mac', true), 'palette');
  assert.equal(matchShortcut(key('/', { metaKey: true }), 'mac', true), 'shortcuts');
  assert.equal(matchShortcut(key('f', { metaKey: true }), 'mac', true), null);
  assert.equal(matchShortcut(key('Escape'), 'mac', true), null);
  assert.equal(isTextInputTarget({ tagName: 'input' }), true);
  assert.equal(isTextInputTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextInputTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isTextInputTarget(null), false);
});

test('OS 判定', () => {
  assert.equal(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'mac');
  assert.equal(detectOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'win');
  assert.equal(detectOs('Linux x86_64'), 'win');
});

test('ブラウザのタブ: 隣のタブも ⌘1〜9 も焦点がどこでも（ブラウザが見えていなければ呼ぶ側がパネルに回す）', () => {
  assert.deepEqual(browserTabKey(key('}', { metaKey: true, shiftKey: true }), 'mac'), { type: 'step', delta: 1 });
  assert.deepEqual(browserTabKey(key('[', { metaKey: true, shiftKey: true }), 'mac'), { type: 'step', delta: -1 });
  assert.deepEqual(browserTabKey(key('ArrowRight', { metaKey: true, altKey: true }), 'mac'), { type: 'step', delta: 1 });
  assert.deepEqual(browserTabKey(key('ArrowDown', { metaKey: true, altKey: true }), 'mac'), { type: 'step', delta: 1 });
  assert.deepEqual(browserTabKey(key('ArrowUp', { metaKey: true, altKey: true }), 'mac'), { type: 'step', delta: -1 });
  assert.equal(browserTabKey(key('ArrowUp', { metaKey: true }), 'mac'), null);
  assert.deepEqual(browserTabKey(key('PageUp', { ctrlKey: true }), 'win'), { type: 'step', delta: -1 });
  assert.deepEqual(browserTabKey(key('PageDown', { ctrlKey: true }), 'mac'), { type: 'step', delta: 1 });
  assert.deepEqual(browserTabKey(key('3', { metaKey: true }), 'mac'), { type: 'nth', n: 3 });
  assert.deepEqual(browserTabKey(key('9', { ctrlKey: true }), 'win'), { type: 'nth', n: 9 });
  // ブラウザが見えていないときのパネル（⌘1 アカウント・⌘3 会話）は matchShortcut が返す
  assert.equal(matchShortcut(key('3', { metaKey: true }), 'mac'), 'dock-chat');
  // 戻る・進む（⌘[ ⌘]）や Windows の Ctrl+Shift+] はタブにしない
  assert.equal(browserTabKey(key('[', { metaKey: true }), 'mac'), null);
  assert.equal(browserTabKey(key(']', { ctrlKey: true, shiftKey: true }), 'win'), null);
  assert.equal(browserTabKey(key('3', { ctrlKey: true }), 'mac'), null);
  assert.equal(browserTabKey(key('ArrowRight', { metaKey: true }), 'mac'), null);
});

test('ブラウザのタブのキーは matchShortcut が返さない（一覧に出すだけ）・Windows は PageUp/PageDown で出す', () => {
  assert.equal(matchShortcut(key('}', { metaKey: true, shiftKey: true }), 'mac'), null);
  assert.equal(matchShortcut(key(']', { metaKey: true, shiftKey: true }), 'mac'), null);
  const next = SHORTCUTS.find((s) => s.id === 'tab-next');
  assert.equal(formatBinding(bindingOf(next, 'mac'), 'mac'), '⌥⌘↓');
  assert.equal(formatShortcut('tab-prev', 'mac'), '⌥⌘↑');
  assert.equal(formatShortcut('tab-next', 'win'), 'Ctrl+PageDown');
  assert.equal(formatShortcut('tab-nth', 'mac'), '⌘1–9');
});

test('送るキー: ⌘⏎ と Ctrl+Enter のどちらでも。変換の確定・ほかの組み合わせでは送らない', () => {
  assert.equal(isSubmitKey(key('Enter', { metaKey: true })), true);
  assert.equal(isSubmitKey(key('Enter', { ctrlKey: true })), true);
  assert.equal(isSubmitKey(key('Enter')), false);
  assert.equal(isSubmitKey(key('Enter', { metaKey: true, shiftKey: true })), false);
  assert.equal(isSubmitKey(key('Enter', { ctrlKey: true, altKey: true })), false);
  assert.equal(isSubmitKey(key('Enter', { metaKey: true, isComposing: true })), false);
  assert.equal(isSubmitKey(key('s', { metaKey: true })), false);
});
