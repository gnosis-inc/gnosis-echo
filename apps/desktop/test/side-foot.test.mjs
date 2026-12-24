// 左の欄の一番下（#1265）: テスト先を足す入口と、裏のテスト先の AI の印
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sideFoot } from '../out-test/side-foot.js';

test('テスト先が 1 つも無いときだけ「＋ テスト先を足す」を出す', () => {
  assert.equal(sideFoot([]).addTarget, true);
  assert.equal(sideFoot([{ current: true }]).addTarget, false);
  assert.equal(sideFoot([{ current: false }]).addTarget, false);
});

test('いま開いていないテスト先で AI が動いている数を数え、いま開いているテスト先は数えない', () => {
  assert.equal(sideFoot([{ current: true, working: true }, { current: false }]).busy, 0);
  assert.equal(sideFoot([{ current: true }, { current: false, working: true }, { current: false, working: true }]).busy, 2);
  // テスト先を開いていない（共通のブラウザだけ）ときも出す
  assert.equal(sideFoot([{ current: false, working: true }]).busy, 1);
});

test('1 つでも返事を待っていれば待ちの色（作業中が混ざっていても）', () => {
  assert.equal(sideFoot([{ current: false, working: true }, { current: false, working: true, waiting: true }]).waiting, true);
  assert.equal(sideFoot([{ current: false, working: true }]).waiting, false);
  assert.equal(sideFoot([{ current: true, working: true, waiting: true }]).waiting, false);
});

// 左上のテスト先のタイル（#1433）: ドラッグで並べ替えた並び
import { moveTarget } from '../out-test/side-foot.js';

test('タイルを落とした先の前・後ろへ動かす（ほかの並びは変えない）', () => {
  assert.deepEqual(moveTarget(['a', 'b', 'c', 'd'], 'a', 'c', false), ['b', 'a', 'c', 'd']);
  assert.deepEqual(moveTarget(['a', 'b', 'c', 'd'], 'a', 'c', true), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveTarget(['a', 'b', 'c', 'd'], 'd', 'a', false), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveTarget(['a', 'b', 'c', 'd'], 'b', 'b', true), ['a', 'b', 'c', 'd']);
  // 知らない先には動かさない
  assert.deepEqual(moveTarget(['a', 'b'], 'a', 'x', false), ['a', 'b']);
});
