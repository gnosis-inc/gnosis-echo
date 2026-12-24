// `npm test -w @gnosis-echo/desktop`。テスト先の一覧に同じテスト先が何行も出ないように（#1445）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collapseSameRepo, inTempDir, originFromGitConfig, sameRepoKey, tempRoots } from './target-list.ts';

test('一時フォルダー: macOS の /var/folders・/tmp と、その /private 版を一時とみなす', () => {
  const roots = tempRoots('/var/folders/rw/abc/T', 'darwin');
  assert.equal(inTempDir('/private/var/folders/rw/abc/T/tmp.mmoWozOgMO', roots), true);
  assert.equal(inTempDir('/var/folders/rw/abc/T/echo-cli-run-x', roots), true);
  assert.equal(inTempDir('/tmp/echo-1948/proj', roots), true);
  assert.equal(inTempDir('/private/tmp/406-formula', roots), true);
  assert.equal(inTempDir('/Users/me/projects/site/echo-test', roots), false);
  // 名前が前で一致するだけのフォルダは別物
  assert.equal(inTempDir('/tmpfiles/site', roots), false);
});

test('同じリポジトリ: https と ssh、.git の有無、ホストの大文字小文字が違っても同じ鍵', () => {
  const a = sameRepoKey('https://github.com/gnosis-inc/homepage.git', 'echo-test');
  assert.ok(a);
  assert.equal(sameRepoKey('git@github.com:gnosis-inc/homepage.git', 'echo-test'), a);
  assert.equal(sameRepoKey('https://GitHub.com/gnosis-inc/homepage', 'echo-test'), a);
  assert.notEqual(sameRepoKey('https://github.com/gnosis-inc/homepage.git', 'echo-test/site'), a);
  assert.notEqual(sameRepoKey('https://github.com/other/homepage.git', 'echo-test'), a);
  assert.equal(sameRepoKey('ssh://git@github.com/gnosis-inc/homepage.git/', 'echo-test'), a);
  // ポート・パスの大文字小文字・記号が違えば別のリポジトリ
  assert.notEqual(sameRepoKey('https://git.example.com:8443/team/app.git', 'echo-test'), sameRepoKey('https://git.example.com/team/app.git', 'echo-test'));
  assert.notEqual(sameRepoKey('https://github.com/o/App', 'x'), sameRepoKey('https://github.com/o/app', 'x'));
  assert.notEqual(sameRepoKey('https://github.com/o/a-b', 'x'), sameRepoKey('https://github.com/o/a_b', 'x'));
  assert.equal(sameRepoKey(null, 'echo-test'), null);
  assert.equal(sameRepoKey('not a url', 'echo-test'), null);
});

test('まとめる: 並びは先の行の位置、中身は開いている行。鍵の無い行は残す', () => {
  const rows = [
    { path: '/a', current: false, k: 'x' },
    { path: '/b', current: false, k: null },
    { path: '/c', current: true, k: 'x' },
    { path: '/d', current: false, k: 'x' },
    { path: '/e', current: false, k: null },
  ];
  assert.deepEqual(
    collapseSameRepo(rows, (r) => r.k).map((r) => r.path),
    ['/c', '/b', '/e'],
  );
  assert.deepEqual(
    collapseSameRepo([rows[0]!, rows[3]!], (r) => r.k).map((r) => r.path),
    ['/a'],
  );
});

test('まとめる: 隠す行の印は merge で残す行に寄せる', () => {
  const rows = [
    { path: '/a', current: false, waiting: false },
    { path: '/b', current: false, waiting: true },
  ];
  const out = collapseSameRepo(rows, () => 'x', (keep, hidden) => ({ ...keep, waiting: keep.waiting || hidden.waiting }));
  assert.deepEqual(out, [{ path: '/a', current: false, waiting: true }]);
});

test('git の config から origin の URL を読む', () => {
  const text = '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://x/u.git\n[remote "origin"]\n\turl = git@github.com:o/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';
  assert.equal(originFromGitConfig(text), 'git@github.com:o/r.git');
  assert.equal(originFromGitConfig('[core]\n\tbare = false\n'), null);
});
