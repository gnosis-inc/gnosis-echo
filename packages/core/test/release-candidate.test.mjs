// リリース候補から要確認のテストを計算する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeReleaseCandidate } from '../dist/index.js';

const changes = [
  { id: 'pr-1', screens: ['members', 'bulk-edit'] },
  { id: 'pr-2', screens: ['dashboard'] },
  { id: 'c-3', screens: [] },
];
const rows = [
  { id: '14', screens: ['members'] },
  { id: '16', screens: ['members', 'bulk-edit'] },
  { id: '20', screens: ['chat-list'] },
  { id: '31', screens: ['dashboard'], isNew: true },
  { id: '40', screens: [], isNew: true },
  { id: '50', screens: ['settings'], added: true },
  { id: '90', screens: [] },
];

const stateOf = (result) => Object.fromEntries(result.rows.map((r) => [r.row, `${r.state}:${r.reason}`]));

test('computeReleaseCandidate: 変わった画面を通る行・新機能・人が足した行が要確認、変わっていない画面だけの行は変更なし', () => {
  const result = computeReleaseCandidate(changes, rows);
  assert.deepEqual(stateOf(result), {
    14: 'required:changed-screen',
    16: 'required:changed-screen',
    20: 'unchanged:unchanged',
    31: 'required:changed-screen',
    40: 'required:new',
    50: 'required:added',
    90: 'required:unmapped',
  });
  assert.deepEqual(result.rows.find((r) => r.row === '16').changes, ['pr-1']);
  assert.deepEqual(result.rows.find((r) => r.row === '16').changedScreens, ['members', 'bulk-edit']);
  assert.deepEqual(result.changedScreens, ['members', 'bulk-edit', 'dashboard']);
  assert.deepEqual(result.screensWithoutRows, []);
  assert.deepEqual(result.summary, { rows: 7, required: 6, unchanged: 1, isNew: 2 });
  assert.deepEqual(result.changes, [
    { change: 'pr-1', related: 2 },
    { change: 'pr-2', related: 1 },
    { change: 'c-3', related: 0 },
  ]);
});

test('computeReleaseCandidate: 通る行が無い変わった画面を挙げる。行も変更も無ければ空', () => {
  const result = computeReleaseCandidate([{ id: 'pr-1', screens: ['members', 'tenant-add'] }], [{ id: '14', screens: ['members'] }]);
  assert.deepEqual(result.screensWithoutRows, ['tenant-add']);
  const empty = computeReleaseCandidate([], []);
  assert.deepEqual(empty, { rows: [], changes: [], changedScreens: [], screensWithoutRows: [], summary: { rows: 0, required: 0, unchanged: 0, isNew: 0 } });
});
