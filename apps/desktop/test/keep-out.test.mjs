// ページの下端を、重なる浮きもの（実行中の小窓）の上で切る。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageRectAvoiding } from '../out-test/keep-out.js';

const page = { x: 200, y: 60, width: 1180, height: 780 };

test('右下で重なる小窓の上でページを切る', () => {
  assert.deepEqual(pageRectAvoiding(page, [{ x: 1060, y: 700, width: 356, height: 150 }]), { ...page, height: 700 - 8 - 60 });
});

test('横に重ならない・無い浮きものでは切らない', () => {
  assert.deepEqual(pageRectAvoiding(page, [{ x: 1400, y: 700, width: 356, height: 150 }]), page);
  assert.deepEqual(pageRectAvoiding(page, [{ x: 0, y: 0, width: 0, height: 0 }]), page);
  assert.deepEqual(pageRectAvoiding(page, []), page);
});

test('いくつか重なっても、どの浮きものにも重ならない', () => {
  const ks = [
    { x: 1060, y: 700, width: 356, height: 150 },
    { x: 1060, y: 500, width: 340, height: 190 },
  ];
  const r = pageRectAvoiding(page, ks);
  for (const k of ks) {
    const hit = k.x < r.x + r.width && k.x + k.width > r.x && k.y < r.y + r.height && k.y + k.height > r.y;
    assert.equal(hit, false);
  }
});

test('背の高い小窓は、下を横幅いっぱい切るより右を切る方が削れが小さい', () => {
  const big = { x: 320, y: 115, width: 1630, height: 950 };
  const r = pageRectAvoiding(big, [{ x: 1580, y: 755, width: 410, height: 330 }]);
  assert.deepEqual(r, { x: 320, y: 115, width: 1580 - 8 - 320, height: 950 });
});
