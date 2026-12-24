// Issue の写しへの書き込み（#1434）の計算と描き方のテスト。lib/ を out-test/ に出してから読む（npm test が先にビルドする）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrowHead, boxOf, drawIssueMarks, exportScale, pageRectOnShot } from '../out-test/issue-marks.js';

function fakeCtx() {
  const calls = [];
  const ctx = { strokeStyle: '', fillStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter', font: '', textBaseline: 'alphabetic' };
  for (const k of ['save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'fillRect', 'strokeRect', 'fillText', 'closePath']) {
    ctx[k] = (...a) => calls.push([k, ...a, { fillStyle: ctx.fillStyle, lineWidth: ctx.lineWidth, font: ctx.font }]);
  }
  return { ctx, calls };
}

test('boxOf はどちらへ引いても正の幅・高さ', () => {
  assert.deepEqual(boxOf({ x: 10, y: 20 }, { x: 4, y: 5 }), { x: 4, y: 5, w: 6, h: 15 });
});

test('arrowHead の羽は先端から size の距離で、線の両側に開く', () => {
  const [l, r] = arrowHead({ x: 0, y: 0 }, { x: 10, y: 0 }, 5);
  assert.ok(Math.abs(Math.hypot(l.x - 10, l.y) - 5) < 1e-9);
  assert.ok(l.x < 10 && r.x < 10);
  assert.ok(Math.sign(l.y) === -Math.sign(r.y));
});

test('隠すは選んだ色に関わらず黒で塗る', () => {
  const { ctx, calls } = fakeCtx();
  drawIssueMarks(ctx, [{ kind: 'hide', color: '#e5484d', a: { x: 5, y: 5 }, b: { x: 1, y: 2 } }], 1);
  const fill = calls.find((c) => c[0] === 'fillRect');
  assert.deepEqual(fill.slice(1, 5), [1, 2, 4, 3]);
  assert.equal(fill[5].fillStyle, '#000');
});

test('線の太さと文字の大きさは scale 倍（Retina でも見た目が同じ）', () => {
  const { ctx, calls } = fakeCtx();
  drawIssueMarks(
    ctx,
    [
      { kind: 'rect', color: 'red', a: { x: 0, y: 0 }, b: { x: 3, y: 3 } },
      { kind: 'text', color: 'red', at: { x: 1, y: 1 }, text: 'ここ' },
    ],
    2,
  );
  assert.equal(calls.find((c) => c[0] === 'strokeRect')[5].lineWidth, 6);
  const text = calls.find((c) => c[0] === 'fillText');
  assert.equal(text[1], 'ここ');
  assert.match(text[4].font, /36px/);
});

test('exportScale は上限を超えるときだけ縮める', () => {
  assert.equal(exportScale(1000, 2000), 1);
  assert.equal(exportScale(4000, 2000), 0.5);
});

test('pageRectOnShot は CSS px の枠を写しの画素に直す', () => {
  assert.deepEqual(pageRectOnShot({ x: 10, y: 20, width: 300, height: 200 }, 2000, 1000), { x: 20, y: 40, w: 600, h: 400 });
});
