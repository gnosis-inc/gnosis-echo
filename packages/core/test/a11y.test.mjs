import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCssColor, contrastRatio, blend, requiredContrast } from '../dist/index.js';

test('色を読む', () => {
  assert.deepEqual(parseCssColor('rgb(255, 255, 255)'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseCssColor('rgba(0, 0, 0, 0.5)'), { r: 0, g: 0, b: 0, a: 0.5 });
  assert.deepEqual(parseCssColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseCssColor('#3451d1'), { r: 52, g: 81, b: 209, a: 1 });
  assert.equal(parseCssColor('transparent').a, 0);
  assert.equal(parseCssColor('rgba(0, 0, 0, 0)').a, 0);
  assert.equal(parseCssColor('oklch(0.5 0.1 200)'), null);
});

test('コントラスト比と必要な比', () => {
  const white = parseCssColor('#fff');
  const black = parseCssColor('#000');
  assert.equal(Math.round(contrastRatio(black, white)), 21);
  assert.equal(Math.round(contrastRatio(white, white) * 10) / 10, 1);
  const grey = parseCssColor('#767676');
  assert.ok(contrastRatio(grey, white) >= 4.5 && contrastRatio(grey, white) < 4.6);
  const light = parseCssColor('#aaa');
  assert.ok(contrastRatio(light, white) < 4.5);
  assert.equal(requiredContrast(16, false), 4.5);
  assert.equal(requiredContrast(24, false), 3);
  assert.equal(requiredContrast(19, true), 3);
  const half = blend({ r: 0, g: 0, b: 0, a: 0.5 }, white);
  assert.ok(Math.abs(half.r - 127.5) < 0.01 && half.a === 1);
});
