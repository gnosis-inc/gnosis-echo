// agent send の確かめの記録の決まり（全体の結果・テストの実行との見分け）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentCheckId, isAgentCheckId, latestTestRun, overallCheck, toA2aTask } from '../dist/index.js';

const r = (...xs) => overallCheck(xs.map((result) => ({ result })));

test('全体の結果: 全部通ったときだけ passed。結果の無い項目・項目が無いときは unverified', () => {
  assert.equal(r('passed', 'passed'), 'passed');
  assert.equal(r('passed', undefined), 'unverified');
  assert.equal(r('unverified', 'failed'), 'failed');
  assert.equal(r(), 'unverified');
});

test('最新のテストの実行: 確かめの記録を飛ばす。似た名前のテストは飛ばさない', () => {
  const id = agentCheckId('0123456789ab');
  assert.ok(isAgentCheckId(id));
  assert.ok(!isAgentCheckId('agent-check-login'));
  const runs = [{ cases: [{ caseId: id }] }, { cases: [{ caseId: 'agent-check-login' }] }];
  assert.equal(latestTestRun(runs), runs[1]);
  assert.equal(latestTestRun([runs[0]]), undefined);
});

test('A2A: 確かめは metadata.echo.check に。前の版のアプリの答えには足さない', () => {
  const base = { id: 'c', title: 't', state: 'completed', message: '', entries: [], project: null, updatedAt: '' };
  assert.ok(!('check' in toA2aTask(base).metadata.echo));
  assert.equal(toA2aTask({ ...base, check: null }).metadata.echo.check, null);
});
