// PNG を読む・見た目を比べる（expectLooks）。ブラウザで撮った写しで確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { compareLooks, decodePng } from '../dist/index.js';

const shot = async (html) => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ viewport: { width: 200, height: 120 } });
    await p.setContent(`<body style="margin:0">${html}</body>`);
    return await p.locator('#c').screenshot({ scale: 'css' });
  } finally {
    await b.close();
  }
};
const canvas = (draw) => `<canvas id="c" width="160" height="100"></canvas><script>const x=document.getElementById('c').getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,160,100);${draw}</script>`;

test('PNG を読める（大きさと色）', async () => {
  const png = await shot(canvas("x.fillStyle='#ff0000';x.fillRect(0,0,80,100);"));
  const bm = decodePng(png);
  assert.deepEqual([bm.width, bm.height], [160, 100]);
  assert.deepEqual([...bm.data.slice(0, 4)], [255, 0, 0, 255]);
  const right = (50 * 160 + 120) * 4;
  assert.deepEqual([...bm.data.slice(right, right + 4)], [255, 255, 255, 255]);
});

test('見た目: 同じ絵は通り、線が 1 本増えると落ち、大きさが違えば比べずに落ちる', async () => {
  const line = "x.lineWidth=4;x.beginPath();x.moveTo(10,10);x.lineTo(150,90);x.stroke();";
  const base = await shot(canvas(line));
  assert.equal(compareLooks(await shot(canvas(line)), base).ok, true);
  const more = await shot(canvas(line + "x.beginPath();x.moveTo(10,90);x.lineTo(150,10);x.stroke();"));
  const r = compareLooks(more, base);
  assert.equal(r.ok, false);
  assert.ok(r.ratio > 0.02, String(r.ratio));
  const bigger = await shot(`<canvas id="c" width="180" height="100"></canvas>`);
  assert.deepEqual(compareLooks(bigger, base).size, { baseline: [160, 100], current: [180, 100] });
});
