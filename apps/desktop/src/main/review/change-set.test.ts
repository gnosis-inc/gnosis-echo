import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mergeFiles, readSetReview } from './change-set.ts';
import { newChange, saveChange, readChange, validateChange } from './changes.ts';
import { changeUrl, isReviewChange, parseReviewPr, SET_MAX, setChangeUrl } from './github.ts';
import { fetchChangeSource, fetchReviewSource } from './source.ts';
import { reviewLabel } from './state.ts';
import { readReview, startReview } from './store.ts';
import type { ReviewPr } from './types.ts';

const A = changeUrl('a'.repeat(40)), B = changeUrl('b'.repeat(40)), PR = 'https://github.com/o/r/pull/12';

/** 使い捨てのリポジトリ（git の設定・フック・署名は読まない） */
function repo(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-set-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-global-config'), GIT_AUTHOR_NAME: 'echo', GIT_AUTHOR_EMAIL: 'echo@example.invalid', GIT_COMMITTER_NAME: 'echo', GIT_COMMITTER_EMAIL: 'echo@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (message: string, files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, name), body);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit };
}

test('まとめた変更の参照は、読み戻すと同じ形になり、重なり・入れ子は 1 つにそろう', () => {
  const url = setChangeUrl([A, PR]);
  assert.deepEqual(parseReviewPr(url), { repo: '', number: 0, url, set: [A, PR] });
  assert.ok(isReviewChange(url));
  assert.equal(reviewLabel({ url, number: 0, head: 'c'.repeat(40) }), '×2');
  assert.deepEqual(parseReviewPr(setChangeUrl([url, B, A])).set, [A, PR, B]);
});

test('1 件だけ・多すぎる・変更でないものが混ざった参照は断る', () => {
  assert.throws(() => setChangeUrl([A]), /2 件以上/);
  assert.throws(() => setChangeUrl([A, A]), /2 件以上/);
  assert.throws(() => setChangeUrl(Array.from({ length: SET_MAX + 1 }, (_, i) => changeUrl(String(i).padStart(40, '0')))), /20 件まで/);
  assert.equal(parseReviewPr(setChangeUrl(Array.from({ length: SET_MAX }, (_, i) => changeUrl(String(i).padStart(40, '0'))))).set?.length, SET_MAX);
  for (const bad of ['echo-set:', `echo-set:${encodeURIComponent(A)}`, `echo-set:${encodeURIComponent(A)},https%3A%2F%2Fevil.example%2Fx`, `echo-set:%,%`]) assert.throws(() => parseReviewPr(bad));
});

test('同じファイルの差分は順につなぎ、大きい 1 件が差分の枠を使い切らない', () => {
  const big = Array.from({ length: 30 }, (_, i) => ({ path: `big${i}`, status: 'modified', patch: 'x'.repeat(10_000) }));
  const files = mergeFiles([
    [...big, { path: 'a', status: 'added' }],
    [{ path: 'a', status: 'modified', patch: '@@ -1 +1 @@\n+2' }, { path: 'b', status: 'removed' }],
    [{ path: 'c', previous: 'a', status: 'renamed', patch: '@@ -2 +2 @@\n+3' }, { path: 'b', status: 'added' }],
  ]);
  const by = new Map(files.map((f) => [f.path, f]));
  assert.equal(by.has('a'), false);
  assert.deepEqual(by.get('c'), { path: 'c', status: 'added', patch: '@@ -1 +1 @@\n+2\n@@ -2 +2 @@\n+3' });
  assert.equal(by.get('b')!.status, 'modified');
  assert.ok(files.reduce((n, f) => n + (f.patch?.length ?? 0), 0) <= 100_000);
  assert.ok(files.every((f) => (f.patch?.length ?? 0) <= 10_000));
});

test('選んだコミットだけをまとめ、間のコミット・同じブランチの前のコミットは入れない。保存した変更・確認も読み戻せる', async (t) => {
  const r = repo(t);
  r.commit('base', { 'app.ts': '1\n' });
  r.git('checkout', '-q', '-b', 'feat');
  const first = r.commit('一覧を直す (#7)', { 'list.ts': 'l\n' });
  r.commit('選ばない', { 'skip.ts': 's\n' });
  const last = r.commit('設定を直す', { 'app.ts': '2\n' });
  const pr = await fetchChangeSource(`${first},${last}`, r.root);
  assert.equal(pr.title, '一覧を直す ほか 1 件');
  assert.deepEqual(pr.files.map((f) => f.path).sort(), ['app.ts', 'list.ts']);
  assert.deepEqual(pr.members?.map((m) => m.title), ['一覧を直す (#7)', '設定を直す']);
  assert.equal((await fetchReviewSource(pr.url, r.root)).head, pr.head, '同じ中身なら同じ版');
  const change = saveChange(r.root, newChange(pr, r.root, 'http://localhost:3000', 'ui'));
  assert.deepEqual(readChange(r.root, change.id).members, pr.members);
  assert.throws(() => validateChange({ ...change, members: [{ ...change.members![0]!, url: PR }, change.members![1]] }));
  const run = startReview(r.root, pr, { after: 'http://localhost:3000', afterSha: '', role: 'default', data: '', screens: [] }, false);
  assert.equal(readReview(r.root, run.id).pr.url, pr.url);
});

test('中の PR が進むと、まとめた変更の版も変わる', async () => {
  const pr = (url: string, head: string): ReviewPr => ({ url, repo: 'o/r', number: 12, title: '題', head, base: 'd'.repeat(40), ancestor: 'd'.repeat(40), files: [] });
  const url = setChangeUrl([A, PR]);
  const at = (head: string) => readSetReview(url, [A, PR], async (u) => pr(u, u === PR ? head : 'a'.repeat(40)));
  assert.notEqual((await at('1'.repeat(40))).head, (await at('2'.repeat(40))).head);
});
