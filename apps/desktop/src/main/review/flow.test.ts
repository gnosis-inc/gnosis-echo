import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readReviewRange } from './range.ts';
import { RANGE_LIST_MAX, listReviewRanges, saveReview, startReview, startReviewRange } from './store.ts';
import { describeReview, matchesChangeVersion, readCheckRows, readReleaseFlow, readReleaseSelection, selectReleaseCandidate } from './flow.ts';
import { Project, ProjectConfig, writeTestGraph } from '@gnosis-echo/core';
import type { ReviewRun } from './types.ts';
import type { ReviewPr, ReviewSettings } from './types.ts';

const A = 'a'.repeat(40);
/** A throwaway repository: one tag, one merged PR, one commit without a PR. */
function repo(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-flow-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-global-config'), GIT_AUTHOR_NAME: 'echo', GIT_AUTHOR_EMAIL: 'echo@example.invalid', GIT_COMMITTER_NAME: 'echo', GIT_COMMITTER_EMAIL: 'echo@example.invalid', GIT_AUTHOR_DATE: '2026-11-01T00:00:00+09:00', GIT_COMMITTER_DATE: '2026-11-01T00:00:00+09:00' };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/example/app.git');
  const commit = (message: string, files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), body); }
    git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  commit('base', { 'src/app.ts': 'a\n' });
  git('tag', 'v1.0.0');
  git('checkout', '-q', '-b', 'feature');
  const head = commit('feat: settings', { 'src/settings.tsx': 'x\n' });
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge pull request #12 from example/feature', 'feature');
  const merged = git('rev-parse', 'HEAD');
  const direct = commit('chore: bump', { 'package.json': '{}\n' });
  return { root, head, merged, direct };
}
const pr = (head: string): ReviewPr => ({ url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Settings', head, base: A, ancestor: A, files: [{ path: 'src/settings.tsx', status: 'modified' }] });
const settings = (): ReviewSettings => ({ after: 'http://localhost:3001', afterSha: '', role: '', data: '', screens: [
  { id: 'settings', name: 'Settings', path: '/settings', sources: ['src/settings.tsx'], steps: 's', expected: 'e', screenId: 'scr-settings' },
  { id: 'dashboard', name: 'Dashboard', path: '/', sources: ['src/settings.tsx'], steps: 's', expected: 'e', screenId: 'scr-dashboard' },
  { id: 'mail', name: 'Mail', path: '/mail', sources: ['src/settings.tsx'], steps: 's', expected: 'e' },
] });

test('flow: without a chosen candidate only the saved ranges are listed; choosing one lists its changes newest first', async (t) => {
  const r = repo(t);
  assert.deepEqual(readReleaseFlow(r.root), { candidates: [], selected: null });
  const range = startReviewRange(r.root, await readReviewRange(r.root, 'v1.0.0', 'main'));
  const before = readReleaseFlow(r.root);
  assert.equal(before.candidates.length, 1);
  assert.equal(before.selected, null);
  assert.equal(readReleaseSelection(r.root), null);
  selectReleaseCandidate(r.root, range.id);
  const flow = readReleaseFlow(r.root);
  assert.equal(flow.selected?.id, range.id);
  assert.deepEqual(flow.selected?.changes.map((c) => c.id), [r.direct, r.merged]);
  // No PR check saved on this machine: unverified, no screens, and the rows source does not exist yet (null, not 0)
  assert.deepEqual(flow.selected?.changes.map((c) => [c.state, c.screens.length, c.rows]), [['unverified', 0, null], ['unverified', 0, null]]);
  assert.equal(flow.selected?.changes[1].pr?.number, 12);
  assert.equal(flow.selected?.changes[0].pr, undefined);
  assert.equal(flow.selected?.rows, null);
  assert.deepEqual(flow.selected?.changedScreens, []);
  // Deselecting and an unknown id
  selectReleaseCandidate(r.root, null);
  assert.equal(readReleaseFlow(r.root).selected, null);
  assert.throws(() => selectReleaseCandidate(r.root, '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12)));
  assert.throws(() => selectReleaseCandidate(r.root, '../x'));
});

test('flow: a saved PR check gives the change its screens, state and counts; checks of another revision or superseded are skipped', async (t) => {
  const r = repo(t);
  const range = startReviewRange(r.root, await readReviewRange(r.root, 'v1.0.0', 'main'));
  selectReleaseCandidate(r.root, range.id);
  const at = '2026-11-02T00:00:00.000Z';
  // An older check of the same PR at another revision: not the merged head, so never used (and superseded once the newer one starts)
  const old = startReview(r.root, pr('c'.repeat(40)), settings());
  old.targets.forEach((target) => target.results.push({ state: 'different', actual: 'broken', at, evidence: [], method: 'manual', versionSource: 'unknown' }));
  saveReview(r.root, old);
  // A check of the merged revision (the merge commit's second parent is the PR head)
  const run = startReview(r.root, pr(r.head), settings());
  run.targets[0].results.push({ state: 'expected', actual: 'ok', at, evidence: [], method: 'ai', versionSource: 'unknown' });
  run.targets[1].results.push({ state: 'blocked', actual: 'login', at, evidence: [], method: 'ai', versionSource: 'unknown' });
  saveReview(r.root, run);

  const flow = readReleaseFlow(r.root);
  const change = flow.selected!.changes.find((c) => c.id === r.merged)!;
  assert.deepEqual(change.screens, ['scr-settings', 'scr-dashboard']);
  assert.equal(change.unmapped, 1);
  assert.equal(change.state, 'blocked');
  assert.deepEqual(change.targets, { total: 3, confirmed: 1, attention: 0, blocked: 1 });
  assert.deepEqual(change.review, { id: run.id, at: run.at, by: 'ai' });
  assert.equal(change.rows, null);
  // Changed screens come from the checks; without rows every changed screen lacks a row
  assert.deepEqual(flow.selected!.changedScreens.map((s) => s.id), ['scr-settings', 'scr-dashboard']);
  assert.deepEqual(flow.selected!.screensWithoutRows.map((s) => s.id), ['scr-settings', 'scr-dashboard']);
  // Another check of the same PR at a revision the range does not contain is not used, even when it is the newest
  const other = startReview(r.root, pr('d'.repeat(40)), settings());
  other.targets.forEach((target) => target.results.push({ state: 'expected', actual: 'ok', at, evidence: [], method: 'ai', versionSource: 'unknown' }));
  saveReview(r.root, other);
  const again = readReleaseFlow(r.root).selected!.changes.find((c) => c.id === r.merged)!;
  assert.equal(again.state, 'unverified');
  assert.equal(again.review, undefined);
});

test('flow: the range listing reads only the small summaries, writes one for an older save, and caps how many files it looks at', async (t) => {
  const r = repo(t);
  const range = startReviewRange(r.root, await readReviewRange(r.root, 'v1.0.0', 'main'));
  const dir = path.join(r.root, '_local', 'reviews');
  const summary = path.join(dir, `range-${range.id}.summary.json`);
  assert.ok(fs.existsSync(summary));
  assert.ok(fs.statSync(summary).size < 2000);
  // An older save without a summary is listed once from the full file, and gets a summary for next time
  fs.rmSync(summary);
  assert.equal(listReviewRanges(r.root).length, 1);
  assert.ok(fs.existsSync(summary));
  // Many planted files: the listing only looks at the newest RANGE_LIST_MAX and never parses the body of an unreadable one
  for (let i = 0; i < RANGE_LIST_MAX + 20; i++) fs.writeFileSync(path.join(dir, `range-${String(i).padStart(8, '0')}-0000-4000-8000-000000000000.json`), '{');
  const listed = listReviewRanges(r.root);
  assert.ok(listed.length <= RANGE_LIST_MAX);
  assert.equal(readReleaseFlow(r.root).candidates.length, listed.length);
});

test('flow: the revision of a check must be the change itself or a merge parent other than the first', () => {
  const change = { sha: 'm'.repeat(40), parents: ['p'.repeat(40), 'h'.repeat(40)] };
  assert.equal(matchesChangeVersion(change, 'h'.repeat(40)), true);
  assert.equal(matchesChangeVersion(change, 'm'.repeat(40)), true);
  assert.equal(matchesChangeVersion(change, 'p'.repeat(40)), false);
  assert.equal(matchesChangeVersion({ sha: 'm'.repeat(40) }, 'h'.repeat(40)), false);
});

test('flow: tests, waiting automation and unmapped files keep a change from being done', () => {
  const base = (): ReviewRun => ({ id: 'r', at: '2026-11-02T00:00:00.000Z', pr: pr('b'.repeat(40)), settings: settings(), unmapped: [], targets: [
    { ...settings().screens[0], reasons: ['src/settings.tsx'], evidence: [], results: [{ state: 'expected', actual: 'ok', at: '2026-11-02T00:00:00.000Z', evidence: [], method: 'ai', versionSource: 'unknown' }] },
  ] });
  const auto = (status: 'running' | 'waiting' | 'done' | 'stopped', tests: Array<'passed' | 'failed' | 'blocked' | 'pending'> = []): ReviewRun['automation'] => ({ status, message: '', model: 'm', account: 'a', skipped: [], log: [], tests: tests.map((state, i) => ({ id: `t${i}`, title: 't', reason: 'r', state })) });
  assert.equal(describeReview(base()).state, 'done');
  assert.equal(describeReview({ ...base(), unmapped: ['src/mail.ts'] }).state, 'partial');
  assert.equal(describeReview({ ...base(), automation: auto('done', ['passed', 'failed']) }).state, 'attention');
  assert.equal(describeReview({ ...base(), automation: auto('done', ['blocked']) }).state, 'blocked');
  assert.equal(describeReview({ ...base(), automation: auto('done', ['pending']) }).state, 'open');
  assert.equal(describeReview({ ...base(), automation: auto('waiting') }).state, 'blocked');
  assert.equal(describeReview({ ...base(), automation: auto('running') }).state, 'checking');
  assert.equal(describeReview({ ...base(), automation: auto('stopped') }).state, 'open');
  assert.deepEqual(describeReview({ ...base(), unmapped: ['a', 'b'], automation: auto('done', ['passed', 'failed']) }).tests, { total: 2, failed: 1, blocked: 0, pending: 0 });
  assert.equal(describeReview({ ...base(), unmapped: ['a', 'b'] }).unmappedFiles, 2);
  assert.equal(describeReview(null).state, 'unverified');
});

test('flow: a selection file that is not a regular file is ignored without blocking (named pipe, symlink, too large)', { skip: process.platform === 'win32' }, async (t) => {
  const r = repo(t);
  const range = startReviewRange(r.root, await readReviewRange(r.root, 'v1.0.0', 'main'));
  const dir = path.dirname(path.join(r.root, '_local', 'reviews', 'x'));
  const file = path.join(dir, 'release-candidate.json');
  execFileSync('mkfifo', [file]);
  assert.equal(readReleaseSelection(r.root), null); // 名前付きパイプ: 書き手を待たずに「無い」
  fs.rmSync(file);
  fs.writeFileSync(path.join(dir, 'elsewhere.json'), JSON.stringify({ version: 1, range: range.id }));
  fs.symlinkSync(path.join(dir, 'elsewhere.json'), file);
  assert.equal(readReleaseSelection(r.root), null); // リンクはたどらない
  fs.rmSync(file);
  fs.writeFileSync(file, JSON.stringify({ version: 1, range: range.id, pad: 'x'.repeat(5000) }));
  assert.equal(readReleaseSelection(r.root), null); // 上限を超える
  selectReleaseCandidate(r.root, range.id);
  assert.equal(readReleaseSelection(r.root), range.id);
});

test('flow: rows are the tests (manual = no nodes, isNew = tag new, screens = confirmed screens)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-flow-rows-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  project.writeConfig(ProjectConfig.parse({ name: 'Example', baseUrl: 'https://app.test' }));
  assert.equal(readCheckRows(root), null, 'no tests yet → null, not 0 rows');
  writeTestGraph(project, { id: 't0001', title: 'Settings open', purpose: 'x', features: ['settings'], number: 1, nodes: [{ id: 'n1', after: [], steps: [{ action: 'goto', path: '/', describe: 'open' }] }], screens: ['scr-settings'], tags: ['new'] });
  writeTestGraph(project, { id: 'auto', title: 'Auto', purpose: 'x', features: ['auto'], nodes: [{ id: 'n1', after: [], steps: [{ action: 'goto', path: '/', describe: 'open' }] }] });
  assert.deepEqual(readCheckRows(root), [{ id: 'auto', screens: [] }, { id: 't0001', screens: ['scr-settings'], isNew: true }]);
});
