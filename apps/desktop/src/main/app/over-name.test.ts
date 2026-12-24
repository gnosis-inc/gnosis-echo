import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOverKind, isOverWindow, overKindOf, readOverRect, scaleRect, stackOrder } from './over-name.ts';

test('overKindOf: 決めた 6 つの about:blank だけ重ねてよい', () => {
  assert.equal(overKindOf('about:blank#echo-chat'), 'chat');
  assert.equal(overKindOf('about:blank#echo-pet'), 'pet');
  assert.equal(overKindOf('about:blank#echo-tools'), 'tools');
  assert.equal(overKindOf('about:blank#echo-menu'), 'menu');
  assert.equal(overKindOf('about:blank#echo-notice'), 'notice');
  assert.equal(overKindOf('about:blank#echo-pip'), 'pip');
  assert.equal(overKindOf('about:blank#echo-ops'), 'ops');
  for (const url of ['about:blank', 'about:blank#echo-chat2', 'about:blank#', 'https://example.com/#echo-chat', 'about:blank?x#echo-chat', '']) assert.equal(overKindOf(url), null, url);
});

test('isOverKind: ほかの名前は受けない', () => {
  assert.equal(isOverKind('chat'), true);
  for (const v of ['side', '', null, 1]) assert.equal(isOverKind(v), false);
});

test('isOverWindow: 前に出し合うのは会話と道具だけ（ペット・通知・実況の小窓・メニューはいつも上）', () => {
  assert.equal(isOverWindow('chat'), true);
  assert.equal(isOverWindow('tools'), true);
  for (const v of ['pet', '', null]) assert.equal(isOverWindow(v), false);
});

test('stackOrder: 作った順によらず、操作の一覧がいちばん奥で、メニューがいちばん手前', () => {
  assert.deepEqual(stackOrder(['menu', 'pip', 'notice', 'pet', 'tools', 'chat', 'ops']), ['ops', 'chat', 'tools', 'pet', 'notice', 'pip', 'menu']);
  assert.deepEqual(stackOrder(['menu', 'chat']), ['chat', 'menu']);
});

test('scaleRect: 拡大率を掛け、端が欠けないよう外側へ丸める', () => {
  assert.deepEqual(scaleRect({ x: 10, y: 20, width: 100, height: 50 }, 1), { x: 10, y: 20, width: 100, height: 50 });
  assert.deepEqual(scaleRect({ x: 10.4, y: 20.6, width: 100, height: 50 }, 1), { x: 10, y: 20, width: 101, height: 51 });
  assert.deepEqual(scaleRect({ x: 10, y: 20, width: 100, height: 50 }, 1.5), { x: 15, y: 30, width: 150, height: 75 });
});

test('readOverRect: 数がそろったものだけ', () => {
  assert.deepEqual(readOverRect({ x: 1, y: 2, width: 3, height: 4, z: 5 }), { x: 1, y: 2, width: 3, height: 4 });
  for (const v of [null, undefined, 'x', {}, { x: 1, y: 2, width: 3 }, { x: 1, y: 2, width: 3, height: Number.NaN }]) assert.equal(readOverRect(v), null);
});
