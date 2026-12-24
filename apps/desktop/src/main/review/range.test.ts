import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { listRangeRefs, parseChangeReference, readReviewRange, resolveRangeRef, validateRangeRef } from './range.ts';
import { listReviewRanges, listReviews, readReviewRange as readSavedRange, startReviewRange, validateReviewRange } from './store.ts';

/** A throwaway repository with a fixed identity and no user/system git config (no hooks, no signing). */
function repo(t: TestContext, origin: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-range-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-global-config'), GIT_AUTHOR_NAME: 'echo', GIT_AUTHOR_EMAIL: 'echo@example.invalid', GIT_COMMITTER_NAME: 'echo', GIT_COMMITTER_EMAIL: 'echo@example.invalid', GIT_AUTHOR_DATE: '2026-11-01T00:00:00+09:00', GIT_COMMITTER_DATE: '2026-11-01T00:00:00+09:00' };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'develop');
  git('remote', 'add', 'origin', origin);
  const write = (name: string, body: string) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), body); };
  const commit = (message: string, files: Record<string, string> = {}, extra: string[] = []) => {
    for (const [name, body] of Object.entries(files)) write(name, body);
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message, ...extra);
    return git('rev-parse', 'HEAD');
  };
  const merge = (branch: string, message: string) => { git('merge', '-q', '--no-ff', '--no-edit', '-m', message, branch); return git('rev-parse', 'HEAD'); };
  return { root, git, commit, merge, write };
}

test('range: changes between a tag and a branch keep MRs, commits without MRs, reverts and empty commits', async (t) => {
  const r = repo(t, 'https://gitlab.example.com/group/app.git');
  r.commit('base', { 'src/app.ts': 'a\n' });
  r.git('tag', 'v1.0.0');
  r.git('checkout', '-q', '-b', 'feature-1');
  const inner = r.commit('feat: one', { 'src/one.ts': 'one\n' });
  r.git('checkout', '-q', 'develop');
  const mr12 = r.merge('feature-1', "Merge branch 'feature-1' into 'develop'\n\nfeat: one\n\nSee merge request group/app!12");
  const direct = r.commit('chore: bump version', { 'package.json': '{"version":"2"}\n' });
  r.git('checkout', '-q', '-b', 'revert-1');
  r.commit('Revert "feat: one"', { 'src/one.ts': '' }, ['-m', `This reverts commit ${inner}.`]);
  fs.rmSync(path.join(r.root, 'src/one.ts')); r.git('add', '-A'); r.git('commit', '-q', '--amend', '--no-edit');
  r.git('checkout', '-q', 'develop');
  const mr13 = r.merge('revert-1', "Merge branch 'revert-1' into 'develop'\n\nRevert \"feat: one\"\n\nSee merge request group/app!13");
  const empty = r.commit('ci: retrigger');
  const head = r.commit('feat: two (!14)', { 'src/two.ts': 'two\n' });

  const range = await readReviewRange(r.root, 'v1.0.0', 'develop');
  assert.equal(range.from.kind, 'tag');
  assert.deepEqual(range.to, { input: 'develop', sha: head, kind: 'branch' });
  assert.equal(range.ancestor, range.from.sha);
  assert.equal(range.repository?.provider, 'gitlab');
  assert.deepEqual(range.changes.map((c) => c.sha), [head, empty, mr13, direct, mr12]);
  const byNumber = Object.fromEntries(range.changes.map((c) => [c.sha, c.pr?.number]));
  assert.deepEqual(byNumber, { [head]: 14, [empty]: undefined, [mr13]: 13, [direct]: undefined, [mr12]: 12 });
  assert.equal(range.changes.find((c) => c.sha === mr12)?.pr?.url, 'https://gitlab.example.com/group/app/-/merge_requests/12');
  assert.equal(range.changes.find((c) => c.sha === direct)?.subject, 'chore: bump version');
  assert.deepEqual(range.changes.find((c) => c.sha === direct)?.files.map((f) => [f.path, f.status]), [['package.json', 'added']]);
  assert.match(range.changes.find((c) => c.sha === direct)?.files[0].patch ?? '', /\+\{"version":"2"\}/);
  assert.equal(range.changes.find((c) => c.sha === empty)?.empty, true);
  assert.equal(range.changes.find((c) => c.sha === mr12)?.revertedBy, mr13);
  assert.equal(range.changes.find((c) => c.sha === mr13)?.reverts, inner);
  assert.deepEqual(range.changes.find((c) => c.sha === mr13)?.files.map((f) => f.status), ['removed']);
  assert.deepEqual(range.files.map((f) => f.path).sort(), ['package.json', 'src/two.ts']);

  const same = await readReviewRange(r.root, 'develop', 'develop');
  assert.deepEqual([same.changes, same.files], [[], []]);
  const bySha = await readReviewRange(r.root, direct, 'v1.0.0');
  assert.equal(bySha.from.kind, 'commit');
  assert.equal(bySha.ancestor, range.from.sha);
  assert.equal(bySha.changes.length, 0);
  const refs = await listRangeRefs(r.root);
  assert.deepEqual(refs.tags, ['v1.0.0']);
  assert.ok(refs.branches.includes('develop') && refs.branches.includes('feature-1'));
  await assert.rejects(readReviewRange(r.root, 'v1.0.0', 'nope'), /「nope」/);
});

test('range: GitHub merge and squash commits resolve to pull requests', async (t) => {
  const r = repo(t, 'git@github.com:owner/app.git');
  r.commit('base', { 'a.txt': '1\n' });
  r.git('tag', 'v1');
  r.git('checkout', '-q', '-b', 'f');
  r.commit('work', { 'b.txt': '2\n' });
  r.git('checkout', '-q', 'develop');
  const merged = r.merge('f', 'Merge pull request #7 from owner/f\n\nwork');
  const squashed = r.commit('feat: squashed (#9)', { 'c.txt': '3\n' });
  const range = await readReviewRange(r.root, 'v1', 'develop');
  assert.deepEqual(range.changes.map((c) => [c.sha, c.pr?.number, c.pr?.url]), [[squashed, 9, 'https://github.com/owner/app/pull/9'], [merged, 7, 'https://github.com/owner/app/pull/7']]);
  assert.equal(parseChangeReference('github', "Merge branch 'x' into 'y'", 'See merge request group/app!12'), undefined);
  assert.equal(parseChangeReference('gitlab', 'feat: squashed (#9)', ''), undefined);
  assert.equal(parseChangeReference(undefined, 'Merge pull request #7 from owner/f', ''), undefined);
});

test('range: ref names never reach git as options or ranges', () => {
  for (const bad of ['', '-v', '--output=x', 'a..b', 'a...b', 'HEAD@{1}', 'x/', 'x.lock', 'a b', 'x~1', 'x^', 'a'.repeat(201)]) assert.throws(() => validateRangeRef(bad), bad || '(empty)');
  for (const ok of ['v1.0.0', 'release/2026-11', 'origin/develop', 'a'.repeat(40), 'HEAD']) assert.equal(validateRangeRef(` ${ok} `), ok);
});

test('range: a saved range is kept, superseded when the branch moves, and never listed as a PR review', async (t) => {
  const r = repo(t, 'https://gitlab.example.com/group/app.git');
  r.commit('base');
  r.git('tag', 'v1');
  r.commit('one', { 'one.txt': '1\n' });
  const first = startReviewRange(r.root, await readReviewRange(r.root, 'v1', 'develop'));
  assert.deepEqual(readSavedRange(r.root, first.id), first);
  assert.deepEqual(listReviews(r.root), []);
  assert.equal(listReviewRanges(r.root).length, 1);
  const again = startReviewRange(r.root, await readReviewRange(r.root, 'v1', 'develop'));
  assert.equal(readSavedRange(r.root, first.id).superseded, undefined, 'same versions: nothing superseded');
  r.commit('two', { 'two.txt': '2\n' });
  const moved = startReviewRange(r.root, await readReviewRange(r.root, 'v1', 'develop'));
  assert.notEqual(moved.to.sha, first.to.sha);
  for (const id of [first.id, again.id]) assert.deepEqual(readSavedRange(r.root, id).superseded, { sha: moved.to.sha, at: moved.at });
  assert.equal(readSavedRange(r.root, moved.id).superseded, undefined);
  const other = startReviewRange(r.root, await readReviewRange(r.root, (await resolveRangeRef(r.root, 'v1')).sha, 'develop'));
  assert.equal(readSavedRange(r.root, moved.id).superseded, undefined, 'a different "from" input is another range');
  assert.equal(listReviewRanges(r.root).map((s) => s.id)[0], other.id);
  assert.equal(fs.readFileSync(path.join(r.root, '.gitignore'), 'utf8').includes('_local/'), true);

  const tampered = { ...moved, changes: [{ ...moved.changes[0], pr: { provider: 'gitlab' as const, number: 3, url: 'https://evil.example.com/x/y/-/merge_requests/3' } }] };
  assert.throws(() => validateReviewRange(tampered), /正しくありません/);
  assert.throws(() => validateReviewRange({ ...moved, to: { ...moved.to, input: '--upload-pack=x' } }));
  assert.throws(() => readSavedRange(r.root, '../x'));
});

test('range: 日付の期間は、その間に今のブランチへ入った変更（始めと終わりの日を含む）', async (t) => {
  const r = repo(t, 'https://github.com/acme/app.git');
  const at = (day: string) => ({ ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(r.root, 'no-global-config'), GIT_AUTHOR_NAME: 'echo', GIT_AUTHOR_EMAIL: 'echo@example.invalid', GIT_COMMITTER_NAME: 'echo', GIT_COMMITTER_EMAIL: 'echo@example.invalid', GIT_AUTHOR_DATE: `${day}T12:00:00`, GIT_COMMITTER_DATE: `${day}T12:00:00` });
  const commit = (day: string, message: string) => {
    fs.writeFileSync(path.join(r.root, `${day}.txt`), day);
    execFileSync('git', ['-C', r.root, 'add', '-A'], { env: at(day) });
    execFileSync('git', ['-C', r.root, 'commit', '-q', '-m', message], { env: at(day) });
    return r.git('rev-parse', 'HEAD');
  };
  const d1 = commit('2026-10-30', 'before');
  const d2 = commit('2026-11-02', 'feat: start day (#2)');
  const d3 = commit('2026-11-04', 'feat: middle (#3)');
  const d4 = commit('2026-11-06', 'feat: end day (#4)');
  const d5 = commit('2026-11-08', 'feat: after');

  const range = await readReviewRange(r.root, '2026-11-02', '2026-11-06');
  assert.deepEqual(range.from, { input: '2026-11-02', sha: d1, kind: 'date' });
  assert.deepEqual(range.to, { input: '2026-11-06', sha: d4, kind: 'date' });
  assert.deepEqual(range.changes.map((c) => c.sha), [d4, d3, d2]);
  assert.deepEqual(range.changes.map((c) => c.pr?.number), [4, 3, 2]);

  // 終わりを省くと今のブランチの先端まで。保存して読み直しても日付の端のまま
  const untilNow = await readReviewRange(r.root, '2026-11-03', 'HEAD');
  assert.deepEqual(untilNow.changes.map((c) => c.sha), [d5, d4, d3]);
  const saved = startReviewRange(r.root, untilNow);
  assert.equal(readSavedRange(r.root, saved.id).from.kind, 'date');
  assert.equal(listReviewRanges(r.root).find((s) => s.id === saved.id)?.from.input, '2026-11-03');

  // 履歴より前の日から: いちばん古いコミットから先
  assert.deepEqual((await readReviewRange(r.root, '2020-01-01', '2026-11-02')).changes.map((c) => c.sha), [d2]);
  await assert.rejects(readReviewRange(r.root, '2026-11-06', '2026-11-02'), /始めが終わりより後/);
  // 同じ名前のタグがあればタグ
  r.git('tag', '2026-11-04', d2);
  assert.equal((await readReviewRange(r.root, '2026-11-04', 'HEAD')).from.kind, 'tag');
});
