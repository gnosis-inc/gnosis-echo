// ほかのブランチで足されたテストを拾う（#1468）のテスト。手元の bare リポジトリをリモートに見立てて、実際の git で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { otherBranchTests } from '../dist/index.js';

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** リモート（bare）と手元（me）。テスト先は echo-test/。other でブランチを作って push する */
function withRepos(fn) {
  return async () => {
    const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-branch-tests-'));
    try {
      const remote = path.join(base, 'remote.git');
      git(base, 'init', '-q', '--bare', '-b', 'main', remote);
      const other = path.join(base, 'other');
      write(path.join(other, 'echo-test', 'project.yaml'), 'name: svc\n');
      write(path.join(other, 'echo-test', 'tests', 'login.yaml'), 'id: login\ntitle: ログイン\n');
      git(other, 'init', '-q', '-b', 'main');
      git(other, 'add', '.');
      git(other, 'commit', '-q', '-m', 'init');
      git(other, 'remote', 'add', 'origin', remote);
      git(other, 'push', '-q', '-u', 'origin', 'main');
      const me = path.join(base, 'me');
      git(base, 'clone', '-q', remote, me);
      /** other で main から枝を切り、files を書いて push する */
      const branch = (name, files) => {
        git(other, 'checkout', '-q', '-B', name, 'origin/main');
        for (const [f, body] of Object.entries(files)) write(path.join(other, 'echo-test', f), body);
        git(other, 'add', '.');
        git(other, 'commit', '-q', '-m', name);
        git(other, 'push', '-q', 'origin', name);
      };
      await fn({ me, proj: path.join(me, 'echo-test'), other, branch });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  };
}

test('ほかのブランチで足されたテストを、題名・目的・ブランチの名前つきで返す', withRepos(async ({ me, proj, branch }) => {
  branch('feature/try', { 'tests/try.yaml': 'id: try\ntitle: 試しのテスト\npurpose: 試す\n', 'tests/sub/deep.yaml': 'id: deep\n', 'notes.md': 'x\n' });
  git(me, 'fetch', '-q');
  const got = await otherBranchTests(proj);
  assert.deepEqual(got, [{ id: 'try', title: '試しのテスト', purpose: '試す', branches: ['origin/feature/try'] }]);
}));

test('同じテストを足した複数のブランチは 1 つにまとめる。今のフォルダにあるテスト・直しただけのテストは出さない', withRepos(async ({ me, proj, branch }) => {
  branch('a', { 'tests/same.yaml': 'id: same\ntitle: 同じ\n', 'tests/login.yaml': 'id: login\ntitle: ログイン 2\n' });
  branch('b', { 'tests/same.yaml': 'id: same\ntitle: 同じ\n' });
  branch('c', { 'tests/here.yaml': 'id: here\ntitle: 手元にもある\n' });
  git(me, 'fetch', '-q');
  write(path.join(proj, 'tests', 'here.yaml'), 'id: here\n');
  const got = await otherBranchTests(proj);
  assert.equal(got.length, 1);
  assert.equal(got[0].id, 'same');
  assert.deepEqual([...got[0].branches].sort(), ['origin/a', 'origin/b']);
}));

test('今のブランチ・追うブランチ（exclude）・古いブランチは見ない。手元のブランチも見る', withRepos(async ({ me, proj, branch }) => {
  branch('develop', { 'tests/dev.yaml': 'id: dev\n' });
  branch('old', { 'tests/old.yaml': 'id: old\n' });
  git(me, 'fetch', '-q');
  git(me, 'checkout', '-q', '-b', 'mine');
  write(path.join(proj, 'tests', 'mine.yaml'), 'id: mine\n');
  git(me, 'add', '.');
  git(me, 'commit', '-q', '-m', 'mine');
  git(me, 'checkout', '-q', 'main');
  const all = await otherBranchTests(proj);
  assert.deepEqual(all.map((x) => x.id).sort(), ['dev', 'mine', 'old']);
  const some = await otherBranchTests(proj, { exclude: ['origin/develop'] });
  assert.deepEqual(some.map((x) => x.id).sort(), ['mine', 'old']);
  // 30 日より前のブランチは見ない
  const later = await otherBranchTests(proj, { now: Date.now() + 40 * 86_400_000 });
  assert.deepEqual(later, []);
}));

test('git 管理外・コミットが無ければ空', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-branch-tests-none-'));
  try {
    assert.deepEqual(await otherBranchTests(dir), []);
    git(dir, 'init', '-q');
    assert.deepEqual(await otherBranchTests(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
