// タスクの節の人向けの要約（run・show）。保存は成功 / 失敗のまま、札だけ 3 つで見せる
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.GNOSIS_ECHO_LANG = 'ja';
const { taskLabel, taskReport } = await import('../dist/task-report.js');

const base = { actions: 23, looks: 25, ms: 240_000, ai: { calls: 1, input: 1, output: 1 }, path: [], stuck: [] };

test('できた回も、手数・時間・前との差・感想が出る', () => {
  const lines = taskReport({ ...base, result: 'done', impression: '分かりやすかった。\n探した。', stuck: [{ hand: 2, kind: 'not-found', note: 'ボタンを探した' }], compared: { runs: [], median: { actions: 15, ms: 1 }, slower: true, newStuck: [], past: { done: 4, total: 5 } } });
  assert.deepEqual(lines, ['できた 23 手 4 分・できた回の真ん中より +8 手（前より詰まった）・前 5 回中 4 回できた', '詰まった所（3 手目）: ボタンを探した', '感想: 分かりやすかった。 探した。']);
});

test('できなかった・判断できなかったを見分け、理由を添える', () => {
  assert.equal(taskLabel('not-done'), 'できなかった');
  assert.deepEqual(taskReport({ ...base, actions: 0, ms: 3000, result: 'not-judged', note: 'AI につながらない' }), ['判断できなかった 0 手 3 秒', '理由: AI につながらない']);
});
