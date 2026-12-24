// echo のペット（#1436）の置き場と、会話の窓の出る位置
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampPetPlace, petCardRect } from '../out-test/pet-place.js';

const area = { width: 1000, height: 700 };

test('置き場は住んでいる場所からはみ出さない', () => {
  assert.deepEqual(clampPetPlace({ right: -20, bottom: 9999 }, area, 34), { right: 0, bottom: 666 });
  assert.deepEqual(clampPetPlace({ right: 10, bottom: 2 }, area, 34), { right: 10, bottom: 2 });
});

test('右下のペットの窓は、ペットの上に右端をそろえて出る', () => {
  const r = petCardRect({ right: 10, bottom: 2 }, { width: 400, height: 560 }, area, 34);
  assert.equal(r.side, 'right');
  assert.equal(r.below, false);
  assert.equal(r.x + r.width, 1000 - 10);
  assert.equal(r.y + r.height, 700 - 2 - 34 - 8);
});

test('左上のペットの窓は、ペットの下に左端をそろえて出る', () => {
  const r = petCardRect({ right: 900, bottom: 600 }, { width: 400, height: 560 }, area, 34);
  assert.equal(r.side, 'left');
  assert.equal(r.below, true);
  assert.equal(r.x, 1000 - 900 - 34);
  assert.equal(r.y, 700 - 600 - 34 + 34 + 8);
  assert.ok(r.y + r.height <= 700 - 8);
});

test('場所より大きい窓は縮める', () => {
  const r = petCardRect({ right: 10, bottom: 2 }, { width: 2000, height: 2000 }, { width: 500, height: 400 }, 34);
  assert.equal(r.width, 500 - 16);
  assert.ok(r.y >= 8);
  assert.ok(r.x >= 8);
});
