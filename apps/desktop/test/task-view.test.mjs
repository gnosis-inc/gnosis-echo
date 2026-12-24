// タスクの節の結果の見せ方（lib/task-view）のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskComparedLines, taskDuration, TASK_RESULT_LABEL } from '../out-test/task-view.js';

const base = { result: 'done', actions: 5, looks: 2, ms: 1000, ai: { calls: 3, input: 1, output: 1 }, path: [], stuck: [] };

test('時間は 1 分を超えたら分と秒で出す', () => {
  assert.equal(taskDuration(35_000), '35 秒');
  assert.equal(taskDuration(130_000), '2 分 10 秒');
});

test('札は 3 つ。判断できなかったを、できなかったと混ぜない', () => {
  const l = TASK_RESULT_LABEL();
  assert.deepEqual([l.done, l['not-done'], l['not-judged']], ['できた', 'できなかった', '判断できなかった']);
});

test('比べる過去が無ければ何も出さない。あれば前より詰まった・成績・手数の幅・新しい詰まりを出す', () => {
  assert.deepEqual(taskComparedLines(base), []);
  assert.deepEqual(taskComparedLines({ ...base, compared: { runs: [], slower: false, newStuck: [], past: { done: 0, total: 0 } } }), []);
  const lines = taskComparedLines({
    ...base,
    compared: { runs: [{ runId: 'r1', at: 'x' }], slower: true, newStuck: ['設定'], past: { done: 4, total: 5 }, range: [8, 12] },
  });
  assert.deepEqual(lines, ['前より詰まった', '前の 5 回中 4 回できた', '前の手数: 8〜12 手', '前の回には無かった詰まった所: 設定']);
});
