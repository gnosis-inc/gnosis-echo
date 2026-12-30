// 設定を開いたとき、接続の確認を待たずにほかの設定を出す（#1660）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readLater } from '../out-test/read-later.js';

test('接続の確認が返らなくても、後に続く設定の読み込みは進み、返ったところで接続の状態を出す', async () => {
  const shown = [];
  let answer;
  const loadSettings = async () => {
    readLater(() => new Promise((resolve) => (answer = resolve)), (v) => shown.push(v));
    shown.push(await Promise.resolve('名前'));
  };
  await loadSettings();
  assert.deepEqual(shown, ['名前']);
  answer('接続');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(shown, ['名前', '接続']);
});

test('接続の確認に失敗しても、ほかの設定の読み込みを落とさない', async () => {
  const shown = [];
  readLater(() => Promise.reject(new Error('読めない')), (v) => shown.push(v));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(shown, []);
});
