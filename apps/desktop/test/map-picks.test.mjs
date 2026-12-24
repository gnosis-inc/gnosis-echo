// 遷移図の複数選択（⌘/Ctrl で足す・外す）と、会話に添える一文のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPicks, grabbed, idsInRect, moveGrabbed, pickPreface, rectOf, togglePick } from '../out-test/map-picks.js';

const a = { kind: 'screen', id: 's1', title: 'トップ' };
const b = { kind: 'op', id: 'h2', title: '保存する' };
const c = { kind: 'screen', id: 'h2', title: '同じ id の画面' };

test('ふつうに押すとそれ 1 つになる', () => {
  assert.deepEqual(togglePick([a, b], c, false), [c]);
});

test('⌘/Ctrl で足す・もう一度で外す（画面と操作は id が同じでも別物）', () => {
  const two = togglePick([a], b, true);
  assert.deepEqual(two, [a, b]);
  assert.deepEqual(togglePick(two, c, true), [a, b, c]);
  assert.deepEqual(togglePick(two, a, true), [b]);
});

test('会話に添える一文', () => {
  assert.equal(pickPreface([]), '');
  assert.equal(pickPreface([a]), '（遷移図の画面 s1「トップ」について）\n');
  assert.equal(pickPreface([a, b]), '（遷移図の画面 s1「トップ」・操作 h2「保存する」について）\n');
});

test('囲み: どちら向きに引いても同じ矩形、少しでも掛かった箱を拾う', () => {
  assert.deepEqual(rectOf(50, 40, 10, 0), { x: 10, y: 0, w: 40, h: 40 });
  const pos = new Map([
    ['s1', { x: 0, y: 0 }],
    ['s2', { x: 200, y: 0 }],
    ['s3', { x: 0, y: 200 }],
  ]);
  const size = { w: 100, h: 100 };
  assert.deepEqual(idsInRect(pos, size, rectOf(90, 90, 210, 10)), ['s1', 's2']);
  assert.deepEqual(idsInRect(pos, size, rectOf(120, 120, 180, 180)), []);
  assert.deepEqual(idsInRect(pos, size, rectOf(100, 0, 200, 50)), [], '辺が触れただけは拾わない');
});

test('囲んだものは前の選択に足す（重なりは 1 つ）', () => {
  assert.deepEqual(addPicks([a, b], [c, a]), [a, b, c]);
  assert.deepEqual(addPicks([], [a]), [a]);
});

test('grabbed / moveGrabbed: 選んだ箱を掴めば選んだ画面を全部、選んでいない箱なら 1 つだけ、同じ分だけ動かす', () => {
  const pos = new Map([['s1', { x: 0, y: 0 }], ['s2', { x: 200, y: 40 }], ['s3', { x: 400, y: 0 }]]);
  const picks = [{ kind: 'screen', id: 's1', title: 'A' }, { kind: 'op', id: 'h9', title: '操作' }, { kind: 'screen', id: 's2', title: 'B' }, { kind: 'screen', id: 'gone', title: '消えた' }];
  const both = grabbed(picks, 's2', pos);
  assert.deepEqual([...both.keys()], ['s1', 's2']);
  assert.deepEqual([...grabbed(picks, 's3', pos).keys()], ['s3']);
  const moved = moveGrabbed(both, 50, -20, 0.5);
  assert.deepEqual(moved.get('s1'), { x: 100, y: -40 });
  assert.deepEqual(moved.get('s2'), { x: 300, y: 0 });
  // 掴んだ時の位置は書き換えない
  assert.deepEqual(both.get('s1'), { x: 0, y: 0 });
});
