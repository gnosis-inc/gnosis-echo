// 遷移図の視点（パン・ズーム）の計算のテスト。lib/ を out-test/ に出してから読む（npm test が先にビルドする）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZOOM_MAX, ZOOM_MIN, fitCamera, revealRect, wheelCamera, zoomAt } from '../out-test/camera.js';

const wheel = (o) => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...o });
const toScreen = (c, x, y) => [x * c.k + c.x, y * c.k + c.y];

test('fitCamera は図全体を枠の真ん中に収め、等倍より大きくしない', () => {
  const c = fitCamera({ w: 1000, h: 200 }, { w: 4000, h: 800 }, 0);
  assert.equal(c.k, 0.25);
  assert.deepEqual(toScreen(c, 0, 0), [0, 0]);
  assert.deepEqual(toScreen(c, 4000, 800), [1000, 200]);
  const small = fitCamera({ w: 1000, h: 600 }, { w: 200, h: 100 }, 0);
  assert.equal(small.k, 1);
  assert.deepEqual(toScreen(small, 100, 50), [500, 300]);
});

test('fitCamera は大きな図でも下限より小さくしない', () => {
  assert.equal(fitCamera({ w: 100, h: 100 }, { w: 1e6, h: 1e6 }).k, ZOOM_MIN);
});

test('zoomAt は指した点を動かさない', () => {
  const c = { x: 30, y: -40, k: 0.5 };
  const before = [(200 - c.x) / c.k, (100 - c.y) / c.k];
  const z = zoomAt(c, 200, 100, 1.2);
  assert.equal(z.k, 1.2);
  const after = toScreen(z, ...before);
  assert.ok(Math.abs(after[0] - 200) < 1e-9 && Math.abs(after[1] - 100) < 1e-9);
  assert.equal(zoomAt(c, 0, 0, 100).k, ZOOM_MAX);
});

test('wheelCamera: ふつうのホイールは動かす、ピンチ・⌘ は拡大縮小、Shift は横', () => {
  const c = { x: 0, y: 0, k: 1 };
  assert.deepEqual(wheelCamera(c, wheel({ deltaX: 10, deltaY: 20 }), 0, 0), { x: -10, y: -20, k: 1 });
  assert.ok(wheelCamera(c, wheel({ deltaY: -50, ctrlKey: true }), 0, 0).k > 1);
  assert.ok(wheelCamera(c, wheel({ deltaY: 50, metaKey: true }), 0, 0).k < 1);
  assert.deepEqual(wheelCamera(c, wheel({ deltaY: 30, shiftKey: true }), 0, 0), { x: -30, y: 0, k: 1 });
  // 行単位のホイールはピクセルに直す
  assert.deepEqual(wheelCamera(c, wheel({ deltaY: 3, deltaMode: 1 }), 0, 0), { x: 0, y: -48, k: 1 });
});

test('revealRect は見えていれば同じ視点、外なら倍率そのままで真ん中へ', () => {
  const c = { x: 0, y: 0, k: 0.5 };
  assert.equal(revealRect(c, { w: 800, h: 600 }, { x: 100, y: 100, w: 100, h: 100 }), c);
  const r = revealRect(c, { w: 800, h: 600 }, { x: 4000, y: 100, w: 100, h: 100 });
  assert.equal(r.k, 0.5);
  assert.deepEqual(toScreen(r, 4050, 150), [400, 300]);
});


test('revealRect は左の詳細パネルを避け、見えている範囲に箱を収める', () => {
  const c = { x: 0, y: 0, k: 1 };
  const viewport = { w: 500, h: 600, left: 300 };
  assert.equal(revealRect(c, viewport, { x: 350, y: 100, w: 100, h: 100 }), c);
  const next = revealRect(c, viewport, { x: 100, y: 100, w: 100, h: 100 });
  assert.equal(next.k, 1);
  assert.equal(100 + next.x + 50, 550);
});
