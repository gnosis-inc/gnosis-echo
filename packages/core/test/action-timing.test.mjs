import test from 'node:test';
import assert from 'node:assert/strict';
import { ActionTimer, formatDuration, timingMs } from '../dist/index.js';

test('押してから流れてくる返事の最後まで。押す前に出た要求も数える', () => {
  const t = new ActionTimer();
  t.requestStart('a', 990); // 押した知らせより先に届いた要求
  t.begin('「送信」をクリックする', 1000);
  t.requestFirstByte('a', 1800);
  t.requestStart('b', 1200);
  assert.equal(t.tick(2500), false); // まだ流れている
  t.requestEnd('b', 1300);
  t.requestEnd('a', 5200);
  assert.equal(t.tick(5300), false); // 静かになるのを待つ
  assert.equal(t.tick(5800), true);
  const [m] = t.list();
  assert.equal(m.running, false);
  assert.equal(m.start, 990);
  assert.equal(m.end, 5200);
  assert.equal(m.firstByte, 1800);
  assert.equal(m.requests, 2);
  assert.equal(timingMs(m, 9999), 4210);
});

test('通信の無い操作は残さない・次を押したら前を閉じる', () => {
  const t = new ActionTimer();
  t.begin('x', 0);
  assert.equal(t.tick(3000), true);
  assert.deepEqual(t.list(), []);
  t.begin('y', 5000);
  t.requestStart('c', 5100);
  assert.equal(t.list()[0].running, true);
  t.begin('z', 6000); // c は終わっていないまま
  assert.equal(t.list()[0].label, 'y');
  assert.equal(t.list()[0].end, 6000);
});

test('古い要求は数えない', () => {
  const t = new ActionTimer();
  t.requestStart('old', 0);
  t.requestEnd('old', 100);
  t.begin('x', 5000);
  t.tick(7000);
  assert.deepEqual(t.list(), []);
});

test('formatDuration', () => {
  assert.equal(formatDuration(120.4), '120 ms');
  assert.equal(formatDuration(4210), '4.2 秒');
  assert.equal(formatDuration(12_400), '12 秒');
  assert.equal(formatDuration(65_000), '1 分 5 秒');
});
