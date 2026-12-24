import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameSizeWatch, contentFrame, jpegSize } from '../dist/drivers/video-size.js';

const VIDEO = { width: 1280, height: 720 };
/** SOI → APP0（中身 2 バイト）→ SOF0（高さ・幅） */
const jpeg = (width, height) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0x01, 0x22, 0x00]);

test('jpegSize: JPEG の頭（SOF）から幅と高さを読む・JPEG でなければ undefined', () => {
  assert.deepEqual(jpegSize(jpeg(800, 450)), { width: 800, height: 450 });
  assert.equal(jpegSize(Buffer.from('not a jpeg at all, really not')), undefined);
});

test('contentFrame: 枠より小さい絵（echo のタブの実寸）はその大きさ', () => {
  assert.deepEqual(contentFrame({ width: 800, height: 450 }, VIDEO), { width: 800, height: 450 });
});

test('contentFrame: 枠いっぱい・偶数への丸めの差・見ていないときは切り出さない', () => {
  assert.equal(contentFrame({ width: 1280, height: 720 }, VIDEO), undefined);
  assert.equal(contentFrame({ width: 1279, height: 719 }, VIDEO), undefined);
  assert.equal(contentFrame({ width: 0, height: 0 }, VIDEO), undefined);
});

test('FrameSizeWatch: タブの大きさが途中で変わっても、絵の入りうる範囲を全部含める', () => {
  const w = new FrameSizeWatch();
  w.onFrame({ data: jpeg(800, 450) });
  w.onFrame({ data: jpeg(700, 500) });
  w.onFrame({ data: Buffer.from('broken') });
  assert.deepEqual(w.frameIn(VIDEO), { width: 800, height: 500 });
});
