// 道具の窓（#1580）の出る位置と大きさ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resizeTool, toolRect } from '../out-test/tool-place.js';

const area = { width: 1000, height: 700 };
const size = { width: 400, height: 560 };

test('動かしていなければ右上に出る', () => {
  assert.deepEqual(toolRect(null, size, area, null), { x: 590, y: 78, width: 400, height: 560, corner: 'left' });
});

test('会話の窓と重なるときは、その左に出る', () => {
  const chat = { x: 590, y: 66, width: 400, height: 560 };
  assert.equal(toolRect(null, size, area, chat).x, 590 - 8 - 400);
  // 左に入らないときと、重ならないときは右上のまま
  assert.equal(toolRect(null, size, { width: 700, height: 700 }, { ...chat, x: 290 }).x, 290);
  assert.equal(toolRect(null, size, area, { x: 10, y: 66, width: 400, height: 560 }).x, 590);
});

test('人が動かした場所は、会話の窓があっても動かさない', () => {
  const chat = { x: 590, y: 66, width: 400, height: 560 };
  assert.equal(toolRect({ right: 10, top: 40 }, size, area, chat).x, 590);
});

test('はみ出さない・場所より大きい窓は縮める', () => {
  const r = toolRect({ right: -500, top: 9999 }, size, area, null);
  assert.deepEqual([r.x, r.y], [592, 132]);
  const small = toolRect(null, { width: 2000, height: 2000 }, { width: 500, height: 400 }, null);
  assert.deepEqual([small.x, small.y, small.width, small.height], [8, 8, 484, 384]);
});

test('大きさを変えても、つまみと反対の角は動かない', () => {
  const from = toolRect(null, size, area, null);
  const r = resizeTool(from, -100, 50, area);
  assert.deepEqual(r, { width: 500, height: 610, spot: { right: 10, top: 78 } });
  const left = toolRect({ right: 592, top: 8 }, size, area, null);
  assert.equal(left.corner, 'right');
  assert.deepEqual(resizeTool(left, 60, 0, area), { width: 460, height: 560, spot: { right: 532, top: 8 } });
  // 下限・はみ出し
  assert.equal(resizeTool(from, 900, -900, area).width, 320);
  assert.equal(resizeTool(from, 900, -900, area).height, 220);
  assert.equal(resizeTool(from, -9000, 9000, area).width, 982);
});
