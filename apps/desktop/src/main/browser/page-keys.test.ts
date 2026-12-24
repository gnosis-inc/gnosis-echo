// `npm test -w @gnosis-echo/desktop`。ページに焦点があるときのキーと拡大の段
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextZoom, pageKey } from './page-keys.ts';

const key = (k: string, code: string, m: Partial<{ meta: boolean; control: boolean; shift: boolean; alt: boolean }> = {}) => ({ type: 'keyDown', key: k, code, meta: false, control: false, shift: false, alt: false, ...m });

test('⌘F と ⌘1〜9（mac は ⌘、Windows は Ctrl）', () => {
  assert.deepEqual(pageKey(key('f', 'KeyF', { meta: true }), true), { type: 'find' });
  assert.deepEqual(pageKey(key('f', 'KeyF', { control: true }), false), { type: 'find' });
  assert.equal(pageKey(key('f', 'KeyF', { control: true }), true), null);
  assert.deepEqual(pageKey(key('3', 'Digit3', { meta: true }), true), { type: 'tab', n: 3 });
  assert.deepEqual(pageKey(key('9', 'Digit9', { control: true }), false), { type: 'tab', n: 9 });
  assert.equal(pageKey({ ...key('f', 'KeyF', { meta: true }), type: 'keyUp' }, true), null);
  assert.equal(pageKey(key('f', 'KeyF'), true), null);
});

test('隣のタブ: ⌘⇧[ ]・⌥⌘← →・Ctrl+PageUp/PageDown', () => {
  assert.deepEqual(pageKey(key('{', 'BracketLeft', { meta: true, shift: true }), true), { type: 'tab-step', delta: -1 });
  assert.deepEqual(pageKey(key('}', 'BracketRight', { meta: true, shift: true }), true), { type: 'tab-step', delta: 1 });
  assert.deepEqual(pageKey(key('ArrowRight', 'ArrowRight', { meta: true, alt: true }), true), { type: 'tab-step', delta: 1 });
  assert.deepEqual(pageKey(key('ArrowDown', 'ArrowDown', { meta: true, alt: true }), true), { type: 'tab-step', delta: 1 });
  assert.deepEqual(pageKey(key('ArrowUp', 'ArrowUp', { meta: true, alt: true }), true), { type: 'tab-step', delta: -1 });
  assert.equal(pageKey(key('ArrowDown', 'ArrowDown', { meta: true }), true), null);
  assert.deepEqual(pageKey(key('PageDown', 'PageDown', { control: true }), false), { type: 'tab-step', delta: 1 });
  assert.deepEqual(pageKey(key('PageUp', 'PageUp', { control: true }), true), { type: 'tab-step', delta: -1 });
  assert.equal(pageKey(key('[', 'BracketLeft', { meta: true }), true), null);
  // JIS: [ のキーは US の ] の場所
  assert.deepEqual(pageKey(key('[', 'BracketRight', { meta: true, shift: true }), true), { type: 'tab-step', delta: -1 });
});

test('拡大: ⌘+ ⌘= ⌘;（JIS の + のキー）・⌘-・⌘0', () => {
  assert.deepEqual(pageKey(key(';', 'Semicolon', { meta: true, shift: true }), true), { type: 'zoom', dir: 1 });
  assert.deepEqual(pageKey(key(';', 'Semicolon', { meta: true }), true), { type: 'zoom', dir: 1 });
  assert.deepEqual(pageKey(key('=', 'Equal', { meta: true }), true), { type: 'zoom', dir: 1 });
  assert.deepEqual(pageKey(key('+', 'Equal', { control: true, shift: true }), false), { type: 'zoom', dir: 1 });
  assert.deepEqual(pageKey(key('-', 'Minus', { meta: true }), true), { type: 'zoom', dir: -1 });
  assert.deepEqual(pageKey(key('0', 'Digit0', { meta: true }), true), { type: 'zoom', dir: 0 });
  assert.equal(pageKey(key('-', 'Minus'), true), null);
});

test('拡大の段', () => {
  assert.equal(nextZoom(1, 1), 1.1);
  assert.equal(nextZoom(1, -1), 0.9);
  assert.equal(nextZoom(1.2, 1), 1.25);
  assert.equal(nextZoom(1.2, -1), 1.1);
  assert.equal(nextZoom(5, 1), 5);
  assert.equal(nextZoom(0.25, -1), 0.25);
});
