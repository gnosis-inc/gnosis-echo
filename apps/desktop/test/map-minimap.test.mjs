import { test } from 'node:test';
import assert from 'node:assert/strict';
import { minimapBounds, centerCamera } from '../out-test/map-minimap.js';

test('図の外へパンしても全体図に現在の範囲を含める', () => {
  const content = { width: 1000, height: 600 };
  const box = { w: 500, h: 400 };
  assert.deepEqual(minimapBounds(content, box, { x: 100, y: 200, k: 0.5 }), { x: -200, y: -400, w: 1200, h: 1000 });
  assert.deepEqual(minimapBounds(content, box, { x: -900, y: -500, k: 1 }), { x: 0, y: 0, w: 1400, h: 900 });
});

test('全体図で押した場所が図の中央になり、倍率は変えない', () => {
  const box = { w: 800, h: 500 };
  const point = { x: 900, y: 200 };
  const next = centerCamera({ x: 100, y: -70, k: 0.7 }, box, point);
  assert.equal(next.k, 0.7);
  assert.equal(point.x * next.k + next.x, box.w / 2);
  assert.equal(point.y * next.k + next.y, box.h / 2);
});
