import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uiZoomKey } from '../../renderer/src/lib/ui-zoom.ts';
import { scaleRect } from './over-name.ts';
import { displayKey, stepUiZoom, withZoom, zoomFor } from './ui-zoom.ts';

const ipad = displayKey({ label: 'Sidecar Display', bounds: { width: 1180, height: 820 } });
const desk = displayKey({ label: 'DELL', bounds: { width: 2560, height: 1440 } });

test('ディスプレイごとに覚え、覚えていないディスプレイは元の大きさ', () => {
  const saved = withZoom(undefined, ipad, 0.75);
  assert.equal(zoomFor(saved, ipad), 0.75);
  assert.equal(zoomFor(saved, desk), 1);
  assert.deepEqual(withZoom(saved, ipad, 1), {});
});

test('壊れた値・範囲の外は元の大きさ', () => {
  for (const v of ['0.5', Number.NaN, 0, 0.1, 9, null]) assert.equal(zoomFor({ [ipad]: v }, ipad), 1);
  assert.equal(zoomFor(null, ipad), 1);
});

test('50%〜200% の間で 1 段ずつ変わる', () => {
  assert.equal(stepUiZoom(1, -1), 0.9);
  assert.equal(stepUiZoom(1, 1), 1.1);
  assert.equal(stepUiZoom(0.5, -1), 0.5);
  assert.equal(stepUiZoom(2, 1), 2);
  assert.equal(stepUiZoom(0.67, 0), 1);
});

const key = (k: string, code: string, mod: object = {}) => ({ key: k, code, meta: false, control: false, shift: false, alt: true, ...mod });

test('⌥⌘ のキー。⌘ だけ（ページの拡大）は拾わない', () => {
  assert.equal(uiZoomKey(key('–', 'Minus', { meta: true }), true), -1);
  assert.equal(uiZoomKey(key('≠', 'Equal', { meta: true }), true), 1);
  assert.equal(uiZoomKey(key('…', 'Semicolon', { meta: true, shift: true }), true), 1);
  assert.equal(uiZoomKey(key('º', 'Digit0', { meta: true }), true), 0);
  assert.equal(uiZoomKey(key('-', 'Minus', { meta: true, alt: false }), true), null);
});

test('Windows は Ctrl+Alt。AltGr で打った文字は奪わない', () => {
  assert.equal(uiZoomKey(key('-', 'Minus', { control: true }), false), -1);
  assert.equal(uiZoomKey(key('0', 'Digit0', { control: true }), false), 0);
  assert.equal(uiZoomKey(key('}', 'Digit0', { control: true }), false), null);
});

test('ページの上に重ねる部品は、縮めた画面の同じ場所に端を欠かさず置く', () => {
  assert.deepEqual(scaleRect({ x: 100, y: 40, width: 400, height: 200 }, 0.75), { x: 75, y: 30, width: 300, height: 150 });
  assert.deepEqual(scaleRect({ x: 223, y: 110, width: 673, height: 421 }, 0.9), { x: 200, y: 99, width: 607, height: 379 });
});
