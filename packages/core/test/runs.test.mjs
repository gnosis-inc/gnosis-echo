// 実行履歴からの導出（最新結果・新しく失敗・内訳）のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestStatusByCase, newlyFailedCases, summarizeRun } from '../dist/index.js';

const run = (runId, cases) => ({
  runId,
  startedAt: '2026-09-25T00:00:00.000Z',
  baseUrl: 'https://example.com',
  trigger: 'manual',
  cases,
});

test('latestStatusByCase: 新しい順の先頭を採り、載っていないテストは前の実行から補う', () => {
  const runs = [
    run('r2', [{ caseId: 'a', status: 'failed' }]),
    run('r1', [
      { caseId: 'a', status: 'passed' },
      { caseId: 'b', status: 'passed' },
    ]),
  ];
  const m = latestStatusByCase(runs);
  assert.deepEqual(m.get('a'), { status: 'failed', runId: 'r2', cancelled: undefined });
  assert.deepEqual(m.get('b'), { status: 'passed', runId: 'r1', cancelled: undefined });
  assert.equal(m.has('c'), false);
});

test('newlyFailedCases: 前回成功→今回失敗だけ。初回の失敗・中止・失敗の継続は含めない', () => {
  const prev = latestStatusByCase([
    run('r1', [
      { caseId: 'ok-then-ng', status: 'passed' },
      { caseId: 'ng-then-ng', status: 'failed' },
      { caseId: 'ok-then-stop', status: 'passed' },
    ]),
  ]);
  const now = run('r2', [
    { caseId: 'ok-then-ng', status: 'failed' },
    { caseId: 'ng-then-ng', status: 'failed' },
    { caseId: 'ok-then-stop', status: 'failed', cancelled: true },
    { caseId: 'first-ng', status: 'failed' },
  ]);
  assert.deepEqual(newlyFailedCases(prev, now), ['ok-then-ng']);
});

test('summarizeRun: 中止は失敗に数えない', () => {
  const m = run('r', [
    { caseId: 'a', status: 'passed' },
    { caseId: 'b', status: 'failed' },
    { caseId: 'c', status: 'failed', cancelled: true },
  ]);
  assert.deepEqual(summarizeRun(m), { passed: 1, failed: 1, cancelled: 1 });
});
