// アプリ内の時刻のきっかけの時刻: cron の 5 つの欄の読み取りと、次に来る時刻（この PC の時間帯）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cronPreview, nextCronTime, parseCron } from '../dist/index.js';

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const next = (expr, after) => nextCronTime(parseCron(expr), after);

test('毎日 9 時は、9 時より前ならその日、過ぎていれば次の日', () => {
  assert.deepEqual(next('0 9 * * *', at(2026, 10, 26, 8, 59)), at(2026, 10, 26, 9, 0));
  assert.deepEqual(next('0 9 * * *', at(2026, 10, 26, 9, 0)), at(2026, 10, 27, 9, 0));
});

test('平日だけ（1-5）は金曜の次が月曜。曜日の 7 は日曜', () => {
  // 2026-10-30 は金曜
  assert.deepEqual(next('30 2 * * 1-5', at(2026, 10, 30, 3)), at(2026, 11, 2, 2, 30));
  assert.deepEqual(next('0 0 * * 7', at(2026, 10, 26)), at(2026, 11, 1, 0, 0));
});

test('間隔・範囲・列挙', () => {
  assert.deepEqual(next('*/15 * * * *', at(2026, 10, 26, 10, 7)), at(2026, 10, 26, 10, 15));
  assert.deepEqual(next('0 9-18/3 * * *', at(2026, 10, 26, 13)), at(2026, 10, 26, 15, 0));
  assert.deepEqual(next('0 8,20 * * *', at(2026, 10, 26, 9)), at(2026, 10, 26, 20, 0));
  assert.deepEqual(next('5/20 * * * *', at(2026, 10, 26, 10, 26)), at(2026, 10, 26, 10, 45));
});

test('日と曜日を両方絞ると、どちらかに合えば走る', () => {
  // 1 日か月曜。2026-10-26 は月曜
  assert.deepEqual(next('0 0 1 * 1', at(2026, 10, 26, 1)), at(2026, 11, 1, 0, 0));
  assert.deepEqual(next('0 0 1 * 1', at(2026, 10, 25, 1)), at(2026, 10, 26, 0, 0));
});

test('月末をまたぐ・来ない日付は null', () => {
  assert.deepEqual(next('0 0 31 * *', at(2026, 11, 1)), at(2026, 12, 31, 0, 0));
  assert.equal(next('0 0 30 2 *', at(2026, 1, 1)), null);
});

test('読めない書き方は理由つきで返す', () => {
  assert.match(cronPreview('0 9 * *').error, /5 つ/);
  assert.match(cronPreview('60 9 * * *').error, /分「60」/);
  assert.match(cronPreview('0 9 * * mon').error, /曜日/);
  assert.equal(cronPreview('0 9 * * *', at(2026, 10, 26)).error, undefined);
});
