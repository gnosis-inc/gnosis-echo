import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fetchReviewPr, parseReviewPr } from './github.ts';
import { listReviews, readReviewBranch, saveReviewBranch, markReviewVersions, readReview, recordReviewResult, reviewFile, reviewsDir, reviewTargets, saveReview, startReview, validateReviewSettings } from './store.ts';
import type { ReviewEvidence, ReviewPr, ReviewSettings } from './types.ts';
import { generateHypotheses, validateHypotheses } from './hypotheses.ts';
import { unresolvedReviewCount } from './state.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);
const pr = (): ReviewPr => ({ url: 'https://github.com/example/app/pull/12', repo: 'example/app', number: 12, title: 'Save settings', head: B, base: C, ancestor: A, files: [{ path: 'src/settings.tsx', status: 'modified' }, { path: 'src/common/api.ts', status: 'modified' }, { path: 'README.md', status: 'modified' }] });
const settings = (): ReviewSettings => ({ after: 'http://localhost:3001', afterSha: B, role: 'member', data: 'default settings', screens: [{ id: 'settings', name: 'Settings', path: '/settings', sources: ['src/settings.tsx', 'src/common/'], steps: 'Save and reload', expected: 'The saved setting remains' }, { id: 'dashboard', name: 'Dashboard', path: '/', sources: ['src/common/'], steps: 'Reload dashboard', expected: 'Saved setting is shown' }] });
const evidence = (side: 'before' | 'after', sha: string): ReviewEvidence => ({ id: randomUUID(), at: new Date().toISOString(), side, sha, versionSource: sha ? 'user' : 'unknown', url: `http://localhost:${side === 'before' ? 3000 : 3001}/settings`, image: 'data:image/jpeg;base64,YQ==', width: 800, height: 600, conditions: '{}', history: [] });
function temp(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('PR URLs cannot change the API host, scheme or command arguments', () => {
  assert.deepEqual(parseReviewPr('https://github.com/example/app/pull/12/files'.replace('/files', '')), { repo: 'example/app', number: 12, url: 'https://github.com/example/app/pull/12' });
  for (const bad of ['http://github.com/a/b/pull/1', 'https://github.com.evil.test/a/b/pull/1', 'https://user:secret@github.com/a/b/pull/1', 'https://github.com:444/a/b/pull/1', 'file:///tmp/review', 'https://github.com/a/b/issues/1', 'https://github.com/a/b/pull/0']) assert.throws(() => parseReviewPr(bad));
});

test('PR acquisition pins the merge base and fetches every file without redirects', async () => {
  const routes: string[] = [];
  const meta = { merged: true, title: 'PR', body: 'Save then reload', head: { sha: B }, base: { sha: C }, changed_files: 101 };
  const request: typeof fetch = async (input, init) => {
    const url = String(input); routes.push(url);
    assert.equal(new URL(url).origin, 'https://api.github.com'); assert.equal(init?.redirect, 'error');
    const value = url.includes('/compare/') ? { merge_base_commit: { sha: A } } : new URL(url).searchParams.get('page') === '1' ? Array.from({ length: 100 }, (_, i) => ({ filename: `src/${i}.ts`, status: 'modified' })) : new URL(url).searchParams.get('page') === '2' ? [{ filename: 'src/100.ts', status: 'added' }] : meta;
    return new Response(JSON.stringify(value));
  };
  const result = await fetchReviewPr(pr().url, null, request);
  assert.equal(result.body, 'Save then reload'); assert.equal(result.merged, true); assert.equal(result.ancestor, A); assert.equal(result.head, B); assert.equal(result.files.length, 101);
  assert.ok(routes.some((r) => r.endsWith(`compare/${C}...${B}`)));
});

test('a commit added during retrieval never produces a mixed review', async () => {
  let reads = 0;
  const request: typeof fetch = async (input) => new Response(JSON.stringify(String(input).includes('/compare/') ? { merge_base_commit: { sha: A } } : String(input).includes('/files?') ? [{ filename: 'src/a.ts', status: 'modified' }] : { title: 'PR', head: { sha: ++reads === 1 ? B : D }, base: { sha: C }, changed_files: 1 }));
  await assert.rejects(fetchReviewPr(pr().url, null, request), /更新|changed/);
});

test('shared changes select all registered consumers; API-only and unmapped changes remain visible', () => {
  const selected = reviewTargets(pr(), settings());
  assert.deepEqual(selected.targets.map((x) => x.name), ['Settings', 'Dashboard']);
  assert.deepEqual(selected.targets[1].reasons, ['src/common/api.ts']);
  assert.deepEqual(selected.unmapped, ['README.md']);
  assert.ok(selected.targets.every((x) => x.results.length === 0 && x.evidence.length === 0));
  const renamed = { ...pr(), files: [{ path: 'src/new.tsx', previous: 'src/settings.tsx', status: 'renamed' }] };
  assert.equal(reviewTargets(renamed, settings()).targets.length, 1);
});

test('same-origin paths cannot impersonate another environment or escape the registered origin', () => {
  for (const patch of [{ after: 'file:///etc/passwd' }, { after: 'https://user:password@example.com/' }]) assert.throws(() => validateReviewSettings({ ...settings(), ...patch }));
  for (const invalid of ['//evil.test/', '/\\evil.test/']) {
    const config = settings(); config.screens[0].path = invalid;
    assert.throws(() => validateReviewSettings(config));
  }
  const config = settings(); config.screens[0].sources = ['../outside'];
  assert.throws(() => validateReviewSettings(config));
});

test('screenshots, missing versions and failed preparation cannot become successful checks', (t) => {
  const run = startReview(temp(t), pr(), settings());
  assert.throws(() => recordReviewResult(run, 'settings', { state: 'expected', actual: 'No error visible' }));
  run.targets[0].evidence.push(evidence('after', ''));
  assert.throws(() => recordReviewResult(run, 'settings', { state: 'expected', actual: 'Looks fine' }));
  recordReviewResult(run, 'settings', { state: 'blocked', actual: 'Login expired' });
  assert.equal(run.targets[0].results[0].state, 'blocked');
  assert.equal(run.targets[0].results[0].versionSource, 'unknown');
});

test('manual results preserve the expected behaviour, actual defect and immutable evidence references', (t) => {
  const root = temp(t), run = startReview(root, pr(), settings());
  const shot = evidence('after', B); run.targets[0].evidence.push(shot);
  recordReviewResult(run, 'settings', { state: 'different', actual: 'After reload the saved setting reverted' }, { id: 'reviewer-1', name: 'Reviewer' });
  const original = structuredClone(run.targets[0].results[0]);
  run.targets[0].evidence.push(evidence('after', B));
  saveReview(root, run);
  const saved = readReview(root, run.id);
  assert.equal(saved.targets[0].expected, settings().screens[0].expected);
  assert.deepEqual(saved.targets[0].results[0], original);
  assert.equal(saved.targets[0].results[0].actor?.name, 'Reviewer');
  assert.deepEqual(original.evidence, [shot.id]);
});

test('a new PR version keeps old evidence and expectations but starts with no results', (t) => {
  const root = temp(t), original = startReview(root, pr(), settings());
  original.targets[0].evidence.push(evidence('after', B)); recordReviewResult(original, 'settings', { state: 'expected', actual: 'Saved setting survived reload' }); saveReview(root, original);
  const next = startReview(root, { ...pr(), head: D }, { ...settings(), afterSha: D });
  const old = readReview(root, original.id);
  assert.equal(old.superseded?.head, D); assert.equal(old.targets[0].results[0].state, 'expected');
  assert.equal(next.targets[0].expected, original.targets[0].expected); assert.deepEqual(next.targets[0].results, []); assert.deepEqual(next.targets[0].evidence, []);
  assert.throws(() => recordReviewResult(old, 'settings', { state: 'expected', actual: 'Reuse old result' }));
  assert.equal(listReviews(root).length, 2);
});

test('checking for updates marks the old result even before starting the next review', (t) => {
  const root = temp(t), run = startReview(root, pr(), settings());
  markReviewVersions(root, { ...pr(), head: D });
  assert.equal(readReview(root, run.id).superseded?.head, D);
});

test('local files cannot inject an external URL or redirect evidence writes through links', (t) => {
  const root = temp(t), run = startReview(root, pr(), settings());
  const file = reviewFile(root, run.id);
  fs.writeFileSync(file, JSON.stringify({ ...run, pr: { ...run.pr, url: 'file:///tmp/evil' } }));
  assert.throws(() => readReview(root, run.id));
  fs.rmSync(reviewsDir(root), { recursive: true });
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-review-outside-')); t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(root, '_local/reviews'), 'dir');
  assert.throws(() => startReview(root, pr(), settings()), /リンク|link/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('AI hypotheses need an exact quote from a changed file related to this screen', (t) => {
  const source = pr(); source.files[0].patch = '-await save(value);\n+save(value);';
  const run = startReview(temp(t), source, settings());
  const note = { title: 'Reload may lose the preference', file: 'src/settings.tsx', quote: '+save(value);', impact: 'high', check: 'Save and immediately reload', expected: 'The value remains' };
  assert.equal(validateHypotheses({ hypotheses: [note] }, run, run.targets[0]).length, 1);
  assert.throws(() => validateHypotheses({ hypotheses: [{ ...note, quote: 'invented code' }] }, run, run.targets[0]));
  assert.throws(() => validateHypotheses({ hypotheses: [note] }, run, run.targets[1]));
  assert.deepEqual(validateHypotheses({ hypotheses: [] }, run, run.targets[0]), []);
});

test('AI requests contain bounded code excerpts and cannot change expectations or call tools', async (t) => {
  const source = pr(); source.files[0].patch = '-await save(value);\n+save(value);';
  const run = startReview(temp(t), source, settings()), expected = run.targets[0].expected;
  const ai = { label: 'Test AI', model: 'test', turn: async () => { throw new Error('No agent'); }, structured: async (request: { system: string; text: string }) => {
    assert.match(request.system, /untrusted data/);
    assert.ok(!request.text.includes('data:image/'));
    return { refused: false as const, text: '{"hypotheses":[]}' };
  } } as Parameters<typeof generateHypotheses>[0];
  assert.deepEqual(await generateHypotheses(ai, run, run.targets[0], 'ja'), []);
  assert.equal(run.targets[0].expected, expected);
});

test('unverified, reproduced and inconclusive hypotheses remain unresolved even if the main check passes', (t) => {
  const run = startReview(temp(t), pr(), settings());
  run.unmapped = []; run.targets = [run.targets[0]];
  run.targets[0].evidence.push(evidence('after', B));
  recordReviewResult(run, 'settings', { state: 'expected', actual: 'Saved value survived reload' });
  const note = { id: randomUUID(), title: 'Boundary case', impact: 'medium' as const, file: 'src/settings.tsx', quote: '+save(value)', check: 'Check boundary', expected: 'Boundary is accepted' };
  run.targets[0].hypotheses = [note];
  assert.equal(unresolvedReviewCount(run), 1);
  for (const state of ['reproduced', 'inconclusive', 'not-reproduced'] as const) {
    run.targets[0].hypotheses[0].verdict = { state, reason: 'Manual observation', at: new Date().toISOString(), evidence: [] };
    assert.equal(unresolvedReviewCount(run), state === 'not-reproduced' ? 0 : 1);
  }
});

test('a linked ignore file cannot cause a write outside the project', (t) => {
  const root = temp(t), outside = temp(t), file = path.join(outside, 'keep.txt');
  fs.writeFileSync(file, 'keep this content');
  fs.symlinkSync(file, path.join(root, '.gitignore'));
  assert.throws(() => startReview(root, pr(), settings()));
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep this content');
});

test('self-hosted GitLab supports nested projects and complete changes on older servers', async () => {
  const { fetchGitlabReview } = await import('./source.ts');
  const url = 'https://gitlab.example.test/group/nested/app/-/merge_requests/42';
  assert.equal(parseReviewPr(url).repo, 'group/nested/app');
  const meta = { state: 'merged', title: 'MR', description: 'Save then reload', target_branch: 'release/test', diff_refs: { base_sha: A, head_sha: B, start_sha: D }, changes_count: '1' };
  const routes: string[] = [];
  const get = async (route: string) => {
    routes.push(route);
    if (route.includes('/repository/branches/')) return { commit: { id: C } };
    return route.endsWith('/changes') ? { ...meta, overflow: false, changes: [{ old_path: 'old.ts', new_path: 'new.ts', renamed_file: true, diff: '+ change' }] } : meta;
  };
  const result = await fetchGitlabReview(url, get);
  assert.equal(result.body, 'Save then reload'); assert.equal(result.merged, true); assert.equal(result.ancestor, A); assert.equal(result.head, B); assert.equal(result.base, C);
  assert.equal(result.files[0].previous, 'old.ts');
  assert.ok(routes.every((r) => r.startsWith('projects/group%2Fnested%2Fapp/')));
  assert.ok(routes.some((r) => r.endsWith('release%2Ftest')));
  assert.ok(routes.every((r) => !r.includes('/diffs')));
  await assert.rejects(fetchGitlabReview(url, async (r) => r.endsWith('/changes') ? { ...await get(r) as object, overflow: true } : get(r)), /すべて|all/);
  let reads = 0;
  await assert.rejects(fetchGitlabReview(url, async (r) => r.endsWith('/42') && ++reads === 2 ? { ...meta, diff_refs: { ...meta.diff_refs, head_sha: D } } : get(r)), /更新|changed/);
  let branchReads = 0;
  await assert.rejects(fetchGitlabReview(url, async (r) => r.includes('/repository/branches/') ? { commit: { id: ++branchReads === 1 ? C : D } } : get(r)), /更新|changed/);
});

test('GitLab MRs with collapsed files still open, filling the diff from raw_diffs when available', async () => {
  const { fetchGitlabReview, splitRawDiff } = await import('./source.ts');
  const url = 'https://gitlab.example.test/group/app/-/merge_requests/7';
  const meta = { state: 'merged', title: 'MR', target_branch: 'develop', diff_refs: { base_sha: A, head_sha: B, start_sha: D }, changes_count: '3' };
  const changes = [
    { old_path: 'a.ts', new_path: 'a.ts', renamed_file: false, new_file: false, deleted_file: false, diff: '@@ -1 +1 @@\n-a\n+b\n' },
    { old_path: 'big.tsx', new_path: 'big.tsx', renamed_file: false, new_file: false, deleted_file: false, diff: '', collapsed: true },
    { old_path: 'gone.ts', new_path: 'gone.ts', renamed_file: false, new_file: false, deleted_file: true, diff: '', too_large: true },
  ];
  const raw = 'diff --git a/a.ts b/a.ts\nindex 1..2 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n'
    + 'diff --git a/big.tsx b/big.tsx\nindex 3..4 100644\n--- a/big.tsx\n+++ b/big.tsx\n@@ -1,2 +1,2 @@\n x\n-old\n+new\n'
    + 'diff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n';
  assert.deepEqual([...splitRawDiff(raw).keys()], ['a.ts', 'big.tsx', 'gone.ts']);
  const get = (rawDiffs: () => unknown) => async (route: string) => {
    if (route.includes('/repository/branches/')) return { commit: { id: C } };
    if (route.endsWith('/raw_diffs')) return rawDiffs();
    return route.endsWith('/changes') ? { ...meta, overflow: false, changes } : meta;
  };
  const filled = await fetchGitlabReview(url, get(() => raw));
  assert.equal(filled.files.find((f) => f.path === 'big.tsx')?.patch, '@@ -1,2 +1,2 @@\n x\n-old\n+new');
  assert.equal(filled.files.find((f) => f.path === 'gone.ts')?.status, 'removed');
  assert.equal(filled.files.find((f) => f.path === 'gone.ts')?.patch, '@@ -1 +0,0 @@\n-bye');
  // Older GitLab without raw_diffs: the MR still opens, folded files just have no patch
  const older = await fetchGitlabReview(url, get(() => { throw new Error('HTTP 404'); }));
  assert.equal(older.files.length, 3);
  assert.equal(older.files.find((f) => f.path === 'big.tsx')?.patch, undefined);
  assert.ok(older.files.find((f) => f.path === 'a.ts')?.patch);
});

test('branch preference persists per project and origin without following links', (t) => {
  const root = temp(t), other = temp(t), repo = 'https://github.com/example/app';
  fs.mkdirSync(path.join(root, 'echo-test'));
  saveReviewBranch(root, repo, 'release/2026');
  assert.equal(readReviewBranch(root, repo), 'release/2026');
  assert.equal(readReviewBranch(root, 'https://other.test/example/app'), undefined);
  assert.equal(readReviewBranch(other, repo), undefined);
  assert.throws(() => saveReviewBranch(root, repo, '../invalid'));
  const file = path.join(reviewsDir(root), 'branch.json');
  fs.writeFileSync(file, JSON.stringify({ repository: repo, targetBranch: '../invalid' }));
  assert.throws(() => readReviewBranch(root, repo));
  fs.rmSync(file);
  fs.symlinkSync(path.join(root, 'echo-test', '.gitignore'), file);
  assert.throws(() => readReviewBranch(root, repo));
});
