// run の終了コード（#1002）。3 は、失敗がタスクの節の「判断できなかった」だけのときに限る
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exitCodeOf } from '../dist/run.js';

const task = (result, status = 'failed') => ({ key: 't1', title: 't', kind: 'task', account: 'a', status, task: { result } });
const op = (status) => ({ key: 'o1', title: 'o', kind: 'op', account: 'a', status });
const one = (c, extra = {}) => ({ failed: c.status === 'failed' ? 1 : 0, errored: c.status === 'error' ? 1 : 0, cases: [c], ...extra });

test('全部通れば 0、失敗がタスクの判断できなかっただけなら 3', () => {
  assert.equal(exitCodeOf({ failed: 0, errored: 0, cases: [{ status: 'passed' }] }), 0);
  assert.equal(exitCodeOf(one({ status: 'failed', units: [task('not-judged'), op('notRun')] })), 3);
});

test('できなかった・ほかの節の失敗・後始末の失敗・異常が混ざれば 1', () => {
  assert.equal(exitCodeOf(one({ status: 'failed', units: [task('not-done')] })), 1);
  assert.equal(exitCodeOf(one({ status: 'failed', units: [task('not-judged'), op('failed')] })), 1);
  assert.equal(exitCodeOf(one({ status: 'failed', units: [task('not-judged')], finallyFailed: true })), 1);
  assert.equal(exitCodeOf(one({ status: 'failed', units: [op('passed')], finallyFailed: true })), 1);
  assert.equal(exitCodeOf({ failed: 1, errored: 1, cases: [{ status: 'failed', units: [task('not-judged')] }, { status: 'error' }] }), 1);
});
