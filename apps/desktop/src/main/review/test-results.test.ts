import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, type CaseResult, type RunManifest } from '@gnosis-echo/core';
import { reviewTestResults } from './test-results.ts';

const tests = [{ id: 'persist', title: 'Preferences persist', reason: 'Changed persistence' }];
const execution = { runId: 'run-1', testIds: ['persist'], cases: [{ caseId: 'persist', testId: 'persist' }, { caseId: 'persist@iPhone 15', testId: 'persist' }] };
const at = '2026-01-01T00:00:00.000Z';
const passed = (caseId: string): CaseResult => ({ caseId, title: 'Preferences', status: 'passed', startedAt: at, finishedAt: at, steps: [] });

test('review reads device results, including failures before an individual step was recorded', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-review-results-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  const manifest: RunManifest = { runId: execution.runId, startedAt: at, finishedAt: at, baseUrl: 'https://example.test', trigger: 'manual', cases: execution.cases.map((c) => ({ caseId: c.caseId, status: 'passed' })) };
  const write = (result: CaseResult) => { const dir = project.caseResultDir(execution.runId, result.caseId); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result)); };
  const summarize = () => reviewTestResults(project, tests, execution)[0];
  project.writeManifest(manifest);
  for (const c of execution.cases) write(passed(c.caseId));
  assert.equal(summarize().state, 'passed');
  manifest.cases[0].status = 'failed'; project.writeManifest(manifest);
  write({ ...passed('persist'), status: 'failed', units: [{ key: 'open', title: 'Open application', kind: 'op', account: 'admin', status: 'failed', error: 'page.goto: net::ERR_ABORTED' }] });
  assert.equal(summarize().state, 'failed');
  assert.match(summarize().detail!, /persist: Open application: page.goto: net::ERR_ABORTED/);
  assert.equal(summarize().runId, execution.runId);

  // A failed device and a missing device both remain visible; the latter is never inferred to pass.
  fs.unlinkSync(path.join(project.caseResultDir(execution.runId, execution.cases[1].caseId), 'result.json'));
  assert.equal(summarize().state, 'blocked');
  assert.match(summarize().detail!, /ERR_ABORTED/);
  assert.match(summarize().detail!, /persist@iPhone 15/);
});

test('cancelled, missing, unfinished and unreadable records never pass; missing errors have an explanation', async (t) => {
  for (const condition of ['missing detail', 'missing manifest case', 'unfinished queue', 'unfinished case', 'cancelled', 'no cases', 'failed without reason', 'invalid definition']) {
    await t.test(condition, () => {
      const manifest: RunManifest = { runId: execution.runId, startedAt: at, finishedAt: at, baseUrl: '', trigger: 'manual', cases: execution.cases.map((c) => ({ caseId: c.caseId, status: 'passed' })) };
      if (condition === 'missing manifest case') manifest.cases.pop();
      if (condition === 'unfinished queue') delete manifest.finishedAt;
      if (condition === 'cancelled') manifest.cases[0].cancelled = true;
      if (condition === 'failed without reason') manifest.cases[0].status = 'failed';
      const project = { listRuns: () => [manifest], readCaseResult: (_runId: string, caseId: string) => condition === 'missing detail' ? null : { ...passed(caseId), ...(condition === 'unfinished case' ? { finishedAt: '' } : {}) } };
      const selected = condition === 'invalid definition' ? [{ ...tests[0], problems: ['Missing screen'] }] : tests;
      const result = reviewTestResults(project, selected, { ...execution, ...(condition === 'no cases' ? { cases: [] } : {}) })[0];
      assert.equal(result.state, condition === 'failed without reason' ? 'failed' : 'blocked');
      assert.ok(result.detail);
    });
  }
});
