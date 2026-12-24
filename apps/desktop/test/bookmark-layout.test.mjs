// お気に入りの列の並びとドラッグ＆ドロップの行き先
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropPlace, moveTarget, topLevel } from '../out-test/bookmark-layout.js';

// 列: A F B（F の中に C D）
const l = {
  bookmarks: [{ id: 'A' }, { id: 'C', folder: 'F' }, { id: 'B' }, { id: 'D', folder: 'F' }, { id: 'X', folder: 'gone' }],
  folders: [{ id: 'F' }],
  order: ['A', 'F', 'C', 'B', 'D', 'X'],
};

test('列に並ぶのはフォルダに入っていないものとフォルダ（無いフォルダを指すものは列に）', () => {
  assert.deepEqual(topLevel(l).map((x) => (x.kind === 'folder' ? `[${x.folder.id}]` : x.bookmark.id)), ['A', '[F]', 'B', 'X']);
});

test('落とす場所: フォルダの真ん中は中、端は前後。フォルダをフォルダには入れない', () => {
  assert.equal(dropPlace({ vertical: false, ratio: 0.5, targetIsFolder: true, dragIsFolder: false }), 'into');
  assert.equal(dropPlace({ vertical: false, ratio: 0.1, targetIsFolder: true, dragIsFolder: false }), 'before');
  assert.equal(dropPlace({ vertical: false, ratio: 0.9, targetIsFolder: true, dragIsFolder: false }), 'after');
  assert.equal(dropPlace({ vertical: false, ratio: 0.4, targetIsFolder: true, dragIsFolder: true }), 'before');
  assert.equal(dropPlace({ vertical: true, ratio: 0.6, targetIsFolder: false, dragIsFolder: false }), 'after');
});

test('行き先: 前・後ろ・中・最後', () => {
  // B を A の前へ
  assert.deepEqual(moveTarget(l, 'B', { place: 'before', within: null, id: 'A' }), { folder: null, before: 'A' });
  // A を F の後ろへ = B の前
  assert.deepEqual(moveTarget(l, 'A', { place: 'after', within: null, id: 'F' }), { folder: null, before: 'B' });
  // A を X の後ろへ = 最後
  assert.deepEqual(moveTarget(l, 'A', { place: 'after', within: null, id: 'X' }), { folder: null, before: null });
  // B を F の中へ
  assert.deepEqual(moveTarget(l, 'B', { place: 'into', within: null, id: 'F' }), { folder: 'F', before: null });
  // D をフォルダの中で C の前へ
  assert.deepEqual(moveTarget(l, 'D', { place: 'before', within: 'F', id: 'C' }), { folder: 'F', before: 'C' });
  // C を列の A の前へ（フォルダから出す）
  assert.deepEqual(moveTarget(l, 'C', { place: 'before', within: null, id: 'A' }), { folder: null, before: 'A' });
  // A をフォルダの中の最後へ
  assert.deepEqual(moveTarget(l, 'A', { place: 'end', within: 'F', id: null }), { folder: 'F', before: null });
  // F を最後へ
  assert.deepEqual(moveTarget(l, 'F', { place: 'end', within: null, id: null }), { folder: null, before: null });
});

test('行き先: 動かないとき・できないときは null', () => {
  assert.equal(moveTarget(l, 'A', { place: 'before', within: null, id: 'A' }), null);
  // A のすぐ後ろ（= F の前）に A
  assert.equal(moveTarget(l, 'A', { place: 'before', within: null, id: 'F' }), null);
  assert.equal(moveTarget(l, 'B', { place: 'after', within: null, id: 'F' }), null);
  // 最後のものを最後へ
  assert.equal(moveTarget(l, 'X', { place: 'end', within: null, id: null }), null);
  // フォルダは中に入れない・フォルダの中に並べない
  assert.equal(moveTarget(l, 'F', { place: 'into', within: null, id: 'F' }), null);
  assert.equal(moveTarget(l, 'F', { place: 'before', within: 'F', id: 'C' }), null);
  // もう入っているフォルダの最後へ（D は最後）
  assert.equal(moveTarget(l, 'D', { place: 'end', within: 'F', id: null }), null);
  assert.equal(moveTarget(l, 'A', { place: 'into', within: null, id: 'B' }), null);
});
