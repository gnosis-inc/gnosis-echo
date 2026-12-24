import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHIP_HEIGHT, placeCursor } from './ai-cursor-place.ts';

const page = { x: 200, y: 100, width: 800, height: 600 };
const inside = (r: { x: number; y: number; width: number; height: number }) =>
  r.x >= page.x && r.y >= page.y && r.x + r.width <= page.x + page.width && r.y + r.height <= page.y + page.height;

test('カーソルの先端は触った点に重なり、吹き出しは右下に出る', () => {
  const p = placeCursor(page, { x: 100, y: 50 }, 120)!;
  assert.deepEqual([p.bounds.x + p.tip!.x, p.bounds.y + p.tip!.y], [300, 150]);
  assert.ok(p.chip!.x > p.tip!.x && p.chip!.y > p.tip!.y);
  assert.ok(inside(p.bounds));
});

test('四隅でも先端はずれず、view はページの外に出ない', () => {
  for (const [x, y] of [[0, 0], [800, 0], [0, 600], [800, 600], [795, 300]]) {
    const p = placeCursor(page, { x, y }, 200)!;
    assert.deepEqual([p.bounds.x + p.tip!.x, p.bounds.y + p.tip!.y], [200 + x, 100 + y]);
    assert.ok(inside(p.bounds), `${x},${y}`);
    assert.ok(p.chip!.x >= 0 && p.chip!.x + 200 <= p.bounds.width && p.chip!.y >= 0 && p.chip!.y + CHIP_HEIGHT <= p.bounds.height, `${x},${y}`);
  }
});

test('触る点の無い手は、カーソルを描かず吹き出しだけをページの下の真ん中に出す', () => {
  const p = placeCursor(page, null, 100)!;
  assert.equal(p.tip, null);
  assert.equal(p.bounds.x + p.bounds.width / 2, 600);
  assert.ok(inside(p.bounds));
});

test('ページの外の点・隠れたページ・描くものが無いときは出さない', () => {
  assert.equal(placeCursor(page, { x: 900, y: 10 }, 100), null);
  assert.equal(placeCursor({ ...page, width: 0 }, { x: 1, y: 1 }, 100), null);
  assert.equal(placeCursor(page, null, 0), null);
});
