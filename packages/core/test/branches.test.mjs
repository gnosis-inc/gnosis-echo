// ブランチ（git worktree）の列挙のテスト。実際に git リポジトリと worktree を作って確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { definitionSnapshotSync, listBranches, parseWorktreeList, repoIdentitySync, sessionKeys } from '../dist/index.js';

const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** worktree の git ディレクトリ（HEAD・index・reflog）の更新時刻を秒で揃える */
function touch(worktree, sec) {
  const gitDir = path.resolve(worktree, fs.readFileSync(path.join(worktree, '.git'), 'utf8').replace(/^gitdir:\s*/, '').trim());
  for (const f of ['HEAD', 'index', path.join('logs', 'HEAD')]) {
    const p = path.join(gitDir, f);
    if (fs.existsSync(p)) fs.utimesSync(p, sec, sec);
  }
}

/** サービスのリポジトリ（main）の中に echo-test/ を置き、worktree を 2 つ切る。 */
function makeRepo() {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-branches-'));
  const repo = path.join(base, 'service');
  fs.mkdirSync(path.join(repo, 'echo-test', 'cases'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'echo-test', 'project.yaml'), 'name: svc\nbaseUrl: https://example.com\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  // echo-test が入る前のブランチ（テスト無し）
  git(repo, 'branch', 'old', 'HEAD');
  const wtFeat = path.join(base, 'wt-feat');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/x', wtFeat);
  const wtOld = path.join(base, 'wt-old');
  git(repo, 'worktree', 'add', '-q', wtOld, 'old');
  fs.rmSync(path.join(wtOld, 'echo-test'), { recursive: true, force: true });
  // 触られた順を決めておく（feat/x が新しく、old が古い）
  touch(wtFeat, 2_000_000_000);
  touch(wtOld, 1_000_000_000);
  return { base, repo, wtFeat, wtOld };
}

test('parseWorktreeList: porcelain 出力を読む', () => {
  const out = [
    'worktree /r/main',
    'HEAD 0123456789abcdef',
    'branch refs/heads/main',
    '',
    'worktree /r/wt',
    'HEAD fedcba9876543210',
    'detached',
    '',
    'worktree /r/gone',
    'HEAD 1111111111111111',
    'branch refs/heads/gone',
    'prunable gitdir file points to non-existent location',
    '',
  ].join('\n');
  const list = parseWorktreeList(out);
  assert.equal(list.length, 3);
  assert.deepEqual(list[0], { path: '/r/main', head: '0123456789abcdef', branch: 'main', bare: false, prunable: false });
  assert.equal(list[1].branch, null);
  assert.equal(list[2].prunable, true);
});

test('listBranches: 本線を先頭に全 worktree の同じ相対位置を返す', async () => {
  const { base, repo, wtFeat, wtOld } = makeRepo();
  try {
    const list = await listBranches(path.join(repo, 'echo-test'));
    assert.ok(list);
    assert.equal(list.relative, 'echo-test');
    assert.equal(list.repoDir, path.join(repo, '.git'));
    assert.deepEqual(
      list.branches.map((b) => [b.label, b.isMain, b.hasProject, b.current]),
      [
        ['main', true, true, true],
        ['feat/x', false, true, false],
        ['old', false, false, false],
      ],
    );
    assert.equal(list.branches[1].dir, path.join(wtFeat, 'echo-test'));
    assert.equal(list.branches[2].dir, path.join(wtOld, 'echo-test'));

    // worktree 側から開いても同じ一覧になり、current だけが移る。repoDir は本体を指す
    const fromFeat = await listBranches(path.join(wtFeat, 'echo-test'));
    assert.ok(fromFeat);
    assert.equal(fromFeat.repoDir, list.repoDir);
    assert.deepEqual(
      fromFeat.branches.map((b) => b.current),
      [false, true, false],
    );

    // 本線のあとは最近触られた順。old を触ると feat/x より上に来る
    touch(wtOld, 3_000_000_000);
    const reordered = await listBranches(path.join(repo, 'echo-test'));
    assert.deepEqual(
      reordered?.branches.map((b) => b.label),
      ['main', 'old', 'feat/x'],
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('listBranches / repoIdentitySync: git 管理外は null', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-nogit-'));
  try {
    fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: x\nbaseUrl: https://example.com\n');
    assert.equal(await listBranches(dir), null);
    assert.equal(repoIdentitySync(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repoIdentitySync: worktree の中からでも本体の .git を返す', () => {
  const { base, repo, wtFeat } = makeRepo();
  try {
    const main = repoIdentitySync(path.join(repo, 'echo-test'));
    const feat = repoIdentitySync(path.join(wtFeat, 'echo-test'));
    assert.deepEqual(main, { repoDir: path.join(repo, '.git'), relative: 'echo-test' });
    assert.deepEqual(feat, main);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('sessionKeys: ブランチ（worktree）をまたいで同じキー、git 管理外は旧キーと同じ', () => {
  const { base, repo, wtFeat } = makeRepo();
  try {
    const main = sessionKeys(path.join(repo, 'echo-test'));
    const feat = sessionKeys(path.join(wtFeat, 'echo-test'));
    assert.equal(main.key, feat.key);
    assert.notEqual(main.legacy, feat.legacy);
    assert.notEqual(main.key, main.legacy);
    // 同じリポジトリでも別の場所のプロジェクトは別キー
    fs.mkdirSync(path.join(repo, 'other'), { recursive: true });
    assert.notEqual(sessionKeys(path.join(repo, 'other')).key, main.key);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-nogit-'));
  try {
    const k = sessionKeys(dir);
    assert.equal(k.key, k.legacy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('definitionSnapshotSync: commit・ブランチ・未コミットの有無。git 管理外は空', () => {
  const { base, repo, wtFeat } = makeRepo();
  try {
    const main = definitionSnapshotSync(path.join(repo, 'echo-test'));
    assert.equal(main.commit, git(repo, 'rev-parse', 'HEAD').trim());
    assert.equal(main.branch, 'main');
    assert.equal(main.dirty, false);
    // プロジェクトのフォルダに変更を足すと dirty。リポジトリの他の場所の変更は見ない
    fs.writeFileSync(path.join(repo, 'README.md'), 'x');
    assert.equal(definitionSnapshotSync(path.join(repo, 'echo-test')).dirty, false);
    fs.writeFileSync(path.join(repo, 'echo-test', 'cases', 'new.yaml'), 'id: new\ntitle: t\n');
    assert.equal(definitionSnapshotSync(path.join(repo, 'echo-test')).dirty, true);
    assert.equal(definitionSnapshotSync(path.join(wtFeat, 'echo-test')).branch, 'feat/x');
    const plain = fs.mkdtempSync(path.join(base, 'plain-'));
    assert.deepEqual(definitionSnapshotSync(plain), {});
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

