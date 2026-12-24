// 「タスク」のボードの純粋な部分（lib/tasks.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchTask, personHue, taskBoard, taskColumn } from '../out-test/tasks.js';

const item = (over) => ({ kind: 'issue', number: 1, title: '一覧が遅い', author: 'alice', assignees: [], labels: [], draft: false, ...over });

test('列: Issue は担当の有無、PR / MR は下書きか', () => {
  assert.equal(taskColumn(item({})), 'todo');
  assert.equal(taskColumn(item({ assignees: ['bob'] })), 'doing');
  assert.equal(taskColumn(item({ kind: 'change', draft: true })), 'draft');
  assert.equal(taskColumn(item({ kind: 'change' })), 'review');
  const board = taskBoard([item({ number: 1 }), item({ number: 2, kind: 'change' }), item({ number: 3 })]);
  assert.deepEqual(board.todo.map((x) => x.number), [1, 3]);
  assert.deepEqual(board.review.map((x) => x.number), [2]);
  assert.deepEqual(board.doing, []);
});

test('探す: 題・番号・人・ラベルを、空白で区切った語すべてで', () => {
  const x = item({ number: 12, assignees: ['Bob'], labels: ['bug'] });
  assert.equal(matchTask(x, ''), true);
  assert.equal(matchTask(x, '#12'), true);
  assert.equal(matchTask(x, 'bob bug'), true);
  assert.equal(matchTask(x, '遅い 画面'), false);
});

test('人の印の色: 同じ名前は同じ色で、0〜359 に収まる', () => {
  assert.equal(personHue('alice'), personHue('alice'));
  assert.notEqual(personHue('alice'), personHue('bob'));
  for (const n of ['alice', '山田', '😀']) assert.ok(personHue(n) >= 0 && personHue(n) < 360);
});

test('動かせる先: Issue は未着手 ⇄ 着手中、PR / MR は下書き ⇄ レビュー待ちだけ（#1489）', async () => {
  const { taskMoves } = await import('../out-test/tasks.js');
  assert.deepEqual(taskMoves(item({})), ['doing']);
  assert.deepEqual(taskMoves(item({ assignees: ['bob'] })), ['todo']);
  assert.deepEqual(taskMoves(item({ kind: 'change', draft: true })), ['review']);
  assert.deepEqual(taskMoves(item({ kind: 'change' })), ['draft']);
});

test('担当・ラベルの入力: 読点・カンマで区切り、空白を含むラベルは 1 つのまま', async () => {
  const { splitNames } = await import('../out-test/tasks.js');
  assert.deepEqual(splitNames('@alice, bob、good first issue ,'), ['alice', 'bob', 'good first issue']);
  assert.deepEqual(splitNames(''), []);
});
