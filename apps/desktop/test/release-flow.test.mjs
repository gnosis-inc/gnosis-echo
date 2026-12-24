// 左の欄の「変更の流れ」の日ごとの束（lib/release-flow.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, groupByDay } from '../out-test/release-flow.js';

// 日付の区切りは端末の現地時間。JST の固定値を UTC 環境に当てない。
const now = new Date(2026, 10, 8, 12);
const at = (day, hour) => ({ at: new Date(2026, 10, day, hour).toISOString() });

test('groupByDay: 新しい順の変更を今日・昨日・日付の束にし、束の中の順は保つ', () => {
  const groups = groupByDay([at(8, 10), at(8, 9), at(7, 23), at(5, 1), { at: '' }], now);
  assert.deepEqual(groups.map((g) => [g.key, g.date, g.items.length]), [['today', '2026-11-08', 2], ['yesterday', '2026-11-07', 1], ['date', '2026-11-05', 1], ['date', '', 1]]);
  assert.deepEqual(groupByDay([], now), []);
});

test('dayLabel: 今日・昨日は渡した語、それより前は月/日。読めない日付は空', () => {
  const labels = { today: '今日', yesterday: '昨日' };
  const [today, yesterday, date, none] = groupByDay([at(8, 10), at(7, 10), at(5, 10), { at: 'x' }], now);
  assert.equal(dayLabel(today, labels, 'ja'), '今日');
  assert.equal(dayLabel(yesterday, labels, 'ja'), '昨日');
  assert.equal(dayLabel(date, labels, 'ja'), '11/5');
  assert.equal(dayLabel(none, labels, 'ja'), '');
});
