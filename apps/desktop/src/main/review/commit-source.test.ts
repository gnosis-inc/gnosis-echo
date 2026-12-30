import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { commitTitle, continuesCommit, readCommitReview } from './commit-source.ts';
import { fetchReviewSource } from './source.ts';
import { changeUrl, isReviewChange, parseReviewPr } from './github.ts';
import { reviewLabel } from './state.ts';
import { readReview, startReview } from './store.ts';

/** 使い捨てのリポジトリ（git の設定・フック・署名は読まない） */
function repo(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-commit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-global-config'), GIT_AUTHOR_NAME: 'echo', GIT_AUTHOR_EMAIL: 'echo@example.invalid', GIT_COMMITTER_NAME: 'echo', GIT_COMMITTER_EMAIL: 'echo@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (message: string, files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), body); }
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit };
}

test('echo-change:<sha> は PR の URL と同じ所に渡せ、40 桁の sha 以外は断る', () => {
  const sha = 'c'.repeat(40);
  assert.deepEqual(parseReviewPr(changeUrl(sha)), { repo: '', number: 0, url: `echo-change:${sha}`, sha });
  assert.ok(isReviewChange(changeUrl(sha)));
  for (const bad of ['echo-change:abc', `echo-change:${'c'.repeat(40)}?x=1`, `echo-change://${'c'.repeat(40)}`, `echo-change:${'C'.repeat(40)}`]) assert.throws(() => parseReviewPr(bad));
  assert.equal(reviewLabel({ url: changeUrl(sha), number: 0, head: sha }), 'ccccccc');
  assert.equal(reviewLabel({ url: 'https://github.com/o/r/pull/12', number: 12, head: sha }), '#12');
  assert.equal(reviewLabel({ url: 'https://gitlab.example.com/g/r/-/merge_requests/3', number: 3, head: sha }), '!3');
});

test('ブランチのコミットは既定のブランチとの共通祖先から差分を取り、ブランチ名と件名を持つ', async (t) => {
  const r = repo(t);
  r.commit('base', { 'src/app.ts': 'a\n', 'README.md': 'hi\n' });
  r.git('checkout', '-q', '-b', 'feat/settings');
  r.commit('feat: settings page\n\nAdds a settings screen.', { 'src/settings.tsx': 'export const x = 1;\n' });
  const sha = r.commit('fix: typo', { 'src/settings.tsx': 'export const x = 2;\n', 'src/app.ts': 'b\n' });
  const pr = await readCommitReview(r.root, 'HEAD');
  assert.equal(pr.url, `echo-change:${sha}`);
  assert.equal(pr.head, sha);
  assert.equal(pr.title, 'fix: typo');
  assert.equal(pr.change?.branch, 'feat/settings');
  assert.equal(pr.base, r.git('rev-parse', 'main'));
  assert.equal(pr.ancestor, r.git('rev-parse', 'main'));
  assert.deepEqual(pr.files.map((f) => `${f.status} ${f.path}`).sort(), ['added src/settings.tsx', 'modified src/app.ts']);
  assert.match(pr.files.find((f) => f.path === 'src/settings.tsx')!.patch ?? '', /\+export const x = 2;/);
  assert.equal(pr.merged, false);
  // 同じものが fetchReviewSource からも読め、マージ済みでなくても通る（手元の worktree にあるそのもの）
  const same = await fetchReviewSource(pr.url, r.root);
  assert.equal(same.head, sha);
  // 保存した確認を読み戻せる（PR の番号・repo が無くても）
  const run = startReview(r.root, pr, { after: 'http://localhost:3000', afterSha: '', role: 'default', data: '', screens: [] }, false);
  assert.equal(readReview(r.root, run.id).pr.change?.branch, 'feat/settings');
});

test('既定のブランチの上のコミットは親と比べる。最初のコミットは空の木と比べる', async (t) => {
  const r = repo(t);
  const first = await readCommitReview(r.root, r.commit('first', { 'a.txt': '1\n' }));
  assert.equal(first.files.length, 1);
  assert.equal(first.ancestor, '4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  const second = r.commit('second', { 'b.txt': '2\n' });
  const pr = await readCommitReview(r.root, second);
  assert.equal(pr.ancestor, first.head);
  assert.deepEqual(pr.files.map((f) => f.path), ['b.txt']);
  assert.equal(pr.change?.branch, 'main');
  await assert.rejects(readCommitReview(r.root, 'no-such-ref'), /見つかりません|not found/);
  await assert.rejects(readCommitReview(r.root, '--output=/tmp/x'));
});

test('HEAD・sha・ブランチ名は手元の git として、PR / MR の URL はそのまま読む。未マージの PR 用に allowOpen で読む', async (t) => {
  const { fetchChangeSource } = await import('./source.ts');
  const r = repo(t);
  r.commit('base', { 'a.txt': '1\n' });
  r.git('checkout', '-q', '-b', 'feat/y');
  const sha = r.commit('feat: y', { 'b.txt': '2\n' });
  for (const ref of ['HEAD', sha, 'feat/y']) assert.equal((await fetchChangeSource(ref, r.root)).head, sha, ref);
  await assert.rejects(fetchChangeSource('nope', r.root));
  // PR の URL は URL として扱う（手元の git には聞かない。ここでは取りに行けないので失敗する）
  await assert.rejects(fetchChangeSource('https://github.com/example/app/pull/1', r.root), (e: Error) => !/見つかりません|not found/.test(e.message));
});

test('コミットを読むだけで、プロジェクトの設定にある外部の差分コマンド・フックは動かない', async (t) => {
  const r = repo(t);
  r.commit('base', { 'a.txt': '1\n' });
  const marker = path.join(r.root, 'ran-external');
  const script = path.join(r.root, 'ext.sh');
  fs.writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\ncat "$2"\n`);
  fs.chmodSync(script, 0o755);
  r.git('config', 'diff.external', script);
  r.git('config', 'diff.marker.textconv', script);
  fs.writeFileSync(path.join(r.root, '.gitattributes'), '*.txt diff=marker\n');
  r.git('add', '-A'); r.git('commit', '-q', '-m', 'attrs');
  const sha = r.commit('change', { 'a.txt': '2\n' });
  const pr = await readCommitReview(r.root, sha);
  assert.match(pr.files.find((f) => f.path === 'a.txt')!.patch ?? '', /\+2/);
  assert.equal(fs.existsSync(marker), false);
});

test('echo-range:<from>..<to> は範囲まるごとを 1 つの変更として読む（PR ごとに分けない）', async (t) => {
  const { root, commit } = repo(t);
  const from = commit('first', { 'a.txt': 'a\n' });
  commit('Merge pull request #1 from x/y', { 'b.txt': 'b\n' });
  const to = commit('Merge pull request #2 from x/z', { 'c.txt': 'c\n' });
  const url = `echo-range:${from}..${to}`;
  const parsed = parseReviewPr(url);
  assert.deepEqual(parsed.range, { from, to });
  assert.equal(parsed.sha, to);
  assert.ok(isReviewChange(url));
  assert.throws(() => parseReviewPr(`echo-range:${from}`));
  const pr = await fetchReviewSource(url, root);
  assert.equal(pr.url, url);
  assert.equal(pr.head, to);
  assert.equal(pr.ancestor, from);
  assert.deepEqual(pr.files.map((f) => f.path).sort(), ['b.txt', 'c.txt']);
  assert.match(pr.body ?? '', /#1/);
  assert.match(pr.body ?? '', /#2/);
  assert.equal(reviewLabel(pr).length <= 40, true);
});

test('remote のブランチから長く開発した枝は、分岐点からの全体を見る（親だけに縮めない）', async (t) => {
  const r = repo(t);
  r.commit('base', { 'a.txt': '0' });
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.git('checkout', '-q', '-b', 'feat/long');
  r.commit('first', { 'first.ts': '1' });
  for (let i = 1; i <= 3; i++) r.commit(`c${i}`, { 'a.txt': String(i) });
  const pr = await readCommitReview(r.root, 'HEAD');
  assert.ok(pr.files.some((f) => f.path === 'first.ts'));
});

test('origin 以外の remote の既定のブランチも取り込み先の候補にする', async (t) => {
  const r = repo(t);
  const base = r.commit('base', { 'a.txt': '0' });
  r.git('update-ref', 'refs/remotes/upstream/main', 'HEAD');
  r.git('remote', 'add', 'upstream', 'https://example.invalid/x.git');
  r.git('checkout', '-q', '-b', 'feat/z');
  const sha = r.commit('feat: z', { 'z.ts': 'z' });
  const pr = await readCommitReview(r.root, sha);
  assert.equal(pr.ancestor, base);
});

test('マージコミットの題は PR / MR の題に番号を添える。ふつうのコミットは件名のまま', () => {
  assert.equal(commitTitle('Merge pull request #1795 from org/fix/1794-release', '本番リリースの手順を直す\n'), '本番リリースの手順を直す (#1795)');
  // 本文が無ければ件名のまま
  assert.equal(commitTitle('Merge pull request #12 from org/x', ''), 'Merge pull request #12 from org/x');
  assert.equal(commitTitle("Merge branch 'feat/a' into 'main'", '一覧を速くする\n\nSee merge request group/app!34'), '一覧を速くする (!34)');
  assert.equal(commitTitle("Merge branch 'feat/a' into 'main'", 'See merge request group/app!34'), "Merge branch 'feat/a' into 'main'");
  assert.equal(commitTitle('設定の保存で確認を出す (#40)', '詳しく'), '設定の保存で確認を出す (#40)');
});

test('取り込んだ PR / MR の番号を短い名前にする。GitLab の題の (#12) は Issue の番号なので使わない', async (t) => {
  for (const [remote, message, label, name = 'origin'] of [
    ['https://gitlab.example.com/group/app.git', "Merge branch 'fix/a' into 'develop'\n\n保存を直す (#510)\n\nSee merge request group/app!3943", '!3943'],
    ['https://gitlab.example.com/group/app.git', '保存を直す (#510)', null],
    ['https://github.com/example/app.git', 'Merge pull request #12 from example/fix\n\n保存を直す', '#12'],
    ['https://github.com/example/app.git', '保存を直す (#13)', '#13'],
    ['https://github.com/example/app.git', '保存を直す', null],
    [null, 'Merge pull request #12 from example/fix', null],
    // origin が無くても、ほかの remote から決まれば番号を付ける（#1526）
    ['https://gitlab.example.com/group/app.git', "Merge branch 'fix/a' into 'develop'\n\n保存を直す (#510)\n\nSee merge request group/app!3943", '!3943', 'gitlab'],
  ] as const) {
    const r = repo(t);
    if (remote) r.git('remote', 'add', name, remote);
    const sha = r.commit(message, { 'a.txt': '1' });
    const pr = await readCommitReview(r.root, sha);
    assert.equal(reviewLabel(pr), label ?? sha.slice(0, 7), message);
    // 保存した確認を読み戻しても同じ名前
    const run = startReview(r.root, pr, { after: 'http://localhost:3000', afterSha: '', role: 'default', data: '', screens: [] }, false);
    assert.equal(reviewLabel(readReview(r.root, run.id).pr), label ?? sha.slice(0, 7), message);
  }
});

test('既定でないブランチに取り込んだ PR / MR は、溜まっているほかの分を混ぜず、その分だけを見る（#1683）', async (t) => {
  const r = repo(t);
  r.git('remote', 'add', 'origin', 'https://gitlab.example.com/group/app.git');
  r.commit('base', { 'a.txt': '0' });
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  r.git('checkout', '-q', '-b', 'develop');
  r.commit('ほかの MR の分', { 'other.ts': '1' });
  r.git('checkout', '-q', '-b', 'fix/ci');
  r.commit('ci', { 'ci.yml': '1' });
  r.git('checkout', '-q', 'develop');
  const before = r.commit('さらにほかの分', { 'more.ts': '1' });
  r.git('merge', '-q', '--no-ff', 'fix/ci', '-m', "Merge branch 'fix/ci' into 'develop'\n\nCI を速くする\n\nSee merge request group/app!12");
  const pr = await readCommitReview(r.root, 'HEAD');
  assert.equal(pr.change?.ref, '!12');
  assert.equal(pr.ancestor, before);
  assert.deepEqual(pr.files.map((f) => f.path), ['ci.yml']);
  // 作業ブランチに取り込み先を取り込んだだけのマージは、今までどおり分岐点からの全体
  r.git('checkout', '-q', '-b', 'feat/x', 'refs/remotes/origin/main');
  r.commit('x', { 'x.ts': '1' });
  r.git('merge', '-q', '--no-ff', 'develop', '-m', "Merge branch 'develop' into 'feat/x'");
  assert.ok((await readCommitReview(r.root, 'HEAD')).files.some((f) => f.path === 'x.ts'));
});

test('続きのコミットか: 積んだコミット・マージは続き、書き直し（amend）と無い版は続きではない（#1683）', async (t) => {
  const r = repo(t);
  const a = r.commit('a', { 'a.txt': '0' }), b = r.commit('b', { 'a.txt': '1' });
  assert.equal(await continuesCommit(r.root, a, b), true);
  assert.equal(await continuesCommit(r.root, b, a), false);
  r.git('commit', '-q', '--amend', '-m', 'b2');
  assert.equal(await continuesCommit(r.root, b, r.git('rev-parse', 'HEAD')), false);
  assert.equal(await continuesCommit(r.root, 'f'.repeat(40), b), false);
});
