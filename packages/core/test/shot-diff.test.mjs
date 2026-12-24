import test from 'node:test';
import assert from 'node:assert/strict';
import { diffBitmaps, screenForPath, pathnameWithin } from '../dist/index.js';

const bmp = (w, h, fill) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = fill; data[i * 4 + 1] = fill; data[i * 4 + 2] = fill; data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
};
const paint = (b, x0, y0, w, h, v) => {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const i = (y * b.width + x) * 4; b.data[i] = v; b.data[i + 1] = v; b.data[i + 2] = v; }
};

test('同じ写しは違う升 0。塗り替えた所だけ升になる（横につなぐ）', () => {
  const a = bmp(96, 48, 255);
  const b = bmp(96, 48, 255);
  assert.equal(diffBitmaps(a, b).count, 0);
  paint(b, 24, 0, 48, 24, 0); // 2 升分（x 24〜72, y 0〜24）
  const d = diffBitmaps(a, b);
  assert.equal(d.count, 2);
  assert.deepEqual(d.cells, [{ x: 24, y: 0, w: 48, h: 24 }]);
});

test('大きさが違えば共通部分だけ。小さなノイズ（数画素）は違いにしない', () => {
  const a = bmp(100, 60, 200);
  const b = bmp(80, 90, 200);
  paint(b, 0, 0, 2, 2, 0);
  const d = diffBitmaps(a, b);
  assert.equal(d.width, 80);
  assert.equal(d.height, 60);
  assert.equal(d.count, 0);
});

test('パスの画面: 開始画面 → 画面 → メニューの順。対象の外は null', () => {
  const model = { screens: [
    { id: 'm', title: 'メニュー', path: '/settings', kind: 'menu', hands: [] },
    { id: 'p', title: '設定', path: '/settings/', hands: [] },
    { id: 'h', title: 'ホーム', path: '/', start: true, hands: [] },
  ] };
  assert.equal(screenForPath(model, '/settings').id, 'p');
  assert.equal(screenForPath(model, '/').id, 'h');
  assert.equal(screenForPath(model, '/none'), null);
  assert.equal(pathnameWithin('https://a.example.test/settings/?x=1', 'https://a.example.test'), '/settings');
  assert.equal(pathnameWithin('https://other.example.test/', 'https://a.example.test'), null);
});
