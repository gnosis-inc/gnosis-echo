import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BUDGET, compare, median, runsFrom, table } from './perf.mjs';

test('真ん中の値（ばらつくので平均でなく真ん中）', () => {
  assert.equal(median([3046, 2056, 1922]), 2056);
  assert.equal(median([1, 2, 3, 100]), 2);
  assert.ok(Number.isNaN(median([])));
});

test('予算と比べ、超えたものに印を付ける', () => {
  const budget = { metrics: { startupMs: { budget: 4000, label: '起動' }, memoryMB: { budget: 800, label: 'メモリ' } } };
  const rows = compare([{ startupMs: 5000, memoryMB: 500 }, { startupMs: 4500, memoryMB: 510 }, { startupMs: 3000, memoryMB: 520 }], budget);
  assert.deepEqual(rows.map((r) => [r.key, r.value, r.worst, r.over]), [['startupMs', 4500, 5000, true], ['memoryMB', 510, 520, false]]);
  assert.match(table(rows), /\| 起動 \| 4500 \| 5000 \| 4000 \| ⚠ 超えた \|/);
});

test('境目: 測れなかった値は「超えていない」にしない・予算ちょうどは超えていない・--runs は 1 以上の整数', () => {
  const budget = { metrics: { mainLagMs: { budget: 1500, label: '詰まり' } } };
  const missing = compare([{ mainLagMs: NaN }, {}], budget)[0];
  assert.equal(missing.missing, true);
  assert.match(table([missing]), /測れなかった/);
  assert.equal(compare([{ mainLagMs: 1500 }], budget)[0].over, false);
  assert.equal(runsFrom(['node', 'perf.mjs']), 3);
  assert.equal(runsFrom(['--runs', '5']), 5);
  assert.throws(() => runsFrom(['--runs', '0']), /1 以上の整数/);
  assert.throws(() => runsFrom(['--runs', 'x']), /1 以上の整数/);
});

test('リポジトリの予算は、止めずに知らせる形で、どれも数と説明がある', () => {
  const b = JSON.parse(readFileSync(BUDGET, 'utf8'));
  assert.equal(b.mode, 'advisory');
  for (const [k, m] of Object.entries(b.metrics)) assert.ok(m.budget > 0 && m.label, k);
});
