import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { AheadShots } from './ahead-shots.ts';

/** 焦点が外れるとメニューを閉じるページ */
function menuPage() {
  const p = { focus: true, url: '/a', secret: false, delay: 0, shots: 0 };
  const page = {
    key: () => p.url,
    focused: () => p.focus,
    shoot: async () => {
      p.shots++;
      if (p.delay) await sleep(p.delay);
      if (p.secret) throw new Error('secret');
      return p.focus ? 'menu open' : 'menu closed';
    },
  };
  return { p, page };
}

test('押して焦点が外れても、重ねている間に撮った写しを使う', async () => {
  const { p, page } = menuPage();
  const s = new AheadShots(() => page, 5);
  s.start();
  await sleep(20);
  p.focus = false;
  await sleep(20);
  assert.equal((await s.take())?.shot, 'menu open');
  assert.equal(await s.take(), null, '一度使ったら残さない');
});

test('撮っている途中で押したら、前の写しを上書きしない', async () => {
  const { p, page } = menuPage();
  const s = new AheadShots(() => page, 1);
  s.start();
  await sleep(10);
  p.delay = 20;
  await sleep(10);
  p.focus = false;
  await sleep(40);
  assert.equal((await s.take())?.shot, 'menu open');
});

test('最初の 1 枚を撮り終える前に押したら、撮り終わるのを待つ', async () => {
  const { p, page } = menuPage();
  p.delay = 20;
  const s = new AheadShots(() => page);
  s.start();
  assert.ok(await s.take());
});

test('画面が変わった・離れた・鍵が出たときは使わない', async () => {
  const { p, page } = menuPage();
  const s = new AheadShots(() => page, 5);
  s.start();
  await sleep(10);
  p.url = '/b';
  assert.equal(await s.take(), null);

  s.start();
  await sleep(10);
  s.stop();
  assert.equal(await s.take(), null);

  s.start();
  await sleep(10);
  p.secret = true;
  await sleep(20);
  assert.equal(await s.take(), null);
});

test('焦点の無いページは先に撮らない', async () => {
  const { p, page } = menuPage();
  p.focus = false;
  const s = new AheadShots(() => page, 5);
  s.start();
  await sleep(20);
  assert.equal(p.shots, 0);
  assert.equal(await s.take(), null);
});
