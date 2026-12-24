// ログイン用ブラウザを映す枠に合わせるときの大きさ（clampLoginViewport）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOGIN_VIEWPORT_MAX, LOGIN_VIEWPORT_MIN, clampLoginViewport } from '../dist/index.js';

test('枠の大きさは整数にして、そのまま使う', () => {
  assert.deepEqual(clampLoginViewport(1600.6, 899.2), { width: 1601, height: 899 });
});

test('狭すぎ・広すぎる枠は範囲に収める', () => {
  assert.deepEqual(clampLoginViewport(100, 99999), { width: LOGIN_VIEWPORT_MIN.width, height: LOGIN_VIEWPORT_MAX.height });
  assert.deepEqual(clampLoginViewport(99999, 10), { width: LOGIN_VIEWPORT_MAX.width, height: LOGIN_VIEWPORT_MIN.height });
});

test('数でないものは最小の大きさにする', () => {
  assert.deepEqual(clampLoginViewport(Number.NaN, Infinity), { ...LOGIN_VIEWPORT_MIN });
});
