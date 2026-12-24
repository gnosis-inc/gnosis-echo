// ブラウザが固まったときの保険（guard.ts）。本物のブラウザは使わず、返事をしない偽のタブで確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserStuckError, isStuck, openResponsive, responds, stepCeilingMs, withDeadline } from '../dist/drivers/guard.js';

const never = () => new Promise(() => {});
const alive = { isClosed: () => false, evaluate: async () => 1 };
const frozen = { isClosed: () => false, evaluate: never };

test('withDeadline: 上限を過ぎたら BrowserStuckError、間に合えば値をそのまま返す', async () => {
  assert.equal(await withDeadline(Promise.resolve('ok'), 100, () => 'x'), 'ok');
  await assert.rejects(withDeadline(never(), 50, () => '終わらない'), (e) => isStuck(e) && e.message === '終わらない');
  // 元の待ちが後で落ちても unhandled にならない
  let reject;
  const p = new Promise((_, r) => (reject = r));
  await assert.rejects(withDeadline(p, 20, () => 'late'));
  reject(new Error('after deadline'));
  await new Promise((r) => setTimeout(r, 20));
});

test('responds: 返事をするタブは生きている、返事をしない・閉じたタブは死んでいる', async () => {
  assert.equal(await responds(alive, 100), true);
  assert.equal(await responds(frozen, 100), false);
  assert.equal(await responds({ isClosed: () => true, evaluate: async () => 1 }, 100), false);
});

test('stepCeilingMs: 手が timeout を使う回数 + 余裕（download は転送の分を多めに）', () => {
  assert.equal(stepCeilingMs('goto', 15_000), 25_000);
  assert.equal(stepCeilingMs('click', 15_000), 40_000);
  assert.equal(stepCeilingMs('upload', 15_000), 55_000);
  assert.equal(stepCeilingMs('download', 15_000), 105_000);
  // expectDownload は PDF のページを描き、points なら AI の答えも待つ（expectAi と同じ余裕。#1183）
  assert.equal(stepCeilingMs('expectDownload', 15_000), 210_000);
});

test('openResponsive: 返事の無いタブは閉じて開き直し、何回目かを open に渡す', async () => {
  const log = [];
  const discarded = [];
  const attempts = [];
  const got = await openResponsive(
    async (attempt) => {
      attempts.push(attempt);
      return attempt < 3 ? { id: attempt, page: frozen } : { id: attempt, page: alive };
    },
    (t) => t.page,
    async (t) => discarded.push(t.id),
    { what: 'ブラウザ', log: (m) => log.push(m), openMs: 1000, respondMs: 100 },
  );
  assert.equal(got.id, 3);
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(discarded, [1, 2]);
  assert.equal(log.length, 2);
  assert.match(log[0], /返事をしません。開き直します（2 回目）/);
});

test('openResponsive: 開く処理が戻ってこない・失敗するときも開き直し、尽きたら理由つきで落とす', async () => {
  const log = [];
  await assert.rejects(
    openResponsive(
      async (attempt) => (attempt === 1 ? never() : Promise.reject(new Error('Executable doesn\'t exist\nat ...'))),
      (t) => t,
      async () => {},
      { what: 'ブラウザ', attempts: 2, openMs: 50, log: (m) => log.push(m) },
    ),
    (e) => e instanceof BrowserStuckError && /2 回試しました.*Executable doesn't exist$/.test(e.message),
  );
  assert.equal(log.length, 1);
  assert.match(log[0], /開く処理が 0 秒たっても終わりません。開き直します（2 回目）/);
});
