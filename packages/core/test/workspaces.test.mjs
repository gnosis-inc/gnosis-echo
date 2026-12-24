// ワークスペース（会話 1 つ分の worktree）のテスト。実際に git リポジトリを作って確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createWorkspace, ensureGitRepo, listBranches, removeWorkspace, sessionKeys } from '../dist/index.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tmp = (name) => fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), `echo-ws-${name}-`));

/** URL だけで作ったテスト先と同じ形のフォルダ（project.yaml がルートに直置き、git 管理外） */
function makeTarget() {
  const dir = path.join(tmp('target'), 'example.com');
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.yaml'), 'name: example.com\nbaseUrl: https://example.com\n');
  // 古い版で作ったテスト先は .gitignore が無いことがある。手元だけのもの（クッキー）は git に入れない
  fs.mkdirSync(path.join(dir, '_local', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, '_local', 'sessions', 'cookie.json'), '{}');
  return dir;
}

test('ensureGitRepo: git 管理外のフォルダを git にし、鍵は git にする前のまま', async () => {
  const dir = makeTarget();
  const before = sessionKeys(dir).key;
  assert.equal(await ensureGitRepo(dir, before), true);
  // git は Windows でも / 区切りで返すので、OS の表記にそろえて比べる
  assert.equal(path.resolve(git(dir, 'rev-parse', '--show-toplevel')), dir);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.ok(git(dir, 'ls-files').includes('project.yaml'));
  assert.ok(!git(dir, 'ls-files').includes('_local/'));
  // 2 回目は何もしない
  assert.equal(await ensureGitRepo(dir, before), false);
  // sessionKeys の答えは 10 秒覚えているので、git にした後の答えは別のパス表記（末尾 /）で聞く
  assert.equal(sessionKeys(`${dir}/`).key, before);
});

test('createWorkspace / removeWorkspace: 会話ごとに worktree とブランチを切り、外してもブランチは残る', async () => {
  const dir = makeTarget();
  await ensureGitRepo(dir, sessionKeys(dir).key);
  const base = tmp('base');
  const ws = await createWorkspace(dir, { base, id: 'abc123', name: 'ログインの確認 abc123' });
  assert.equal(ws.worktree, path.join(base, 'abc123'));
  assert.equal(ws.dir, ws.worktree);
  assert.match(ws.branch, /^echo\/[a-z0-9-]+$/);
  assert.ok(fs.existsSync(path.join(ws.dir, 'project.yaml')));
  // ワークスペースからも同じ鍵（ログイン状態・会話を共有）
  assert.equal(sessionKeys(ws.dir).key, sessionKeys(dir).key);
  // ブランチの一覧に並ぶ
  const list = await listBranches(dir);
  assert.ok(list.branches.some((b) => b.branch === ws.branch && b.hasProject));

  // 同じ名前でも別のブランチになる
  const ws2 = await createWorkspace(dir, { base, id: 'def456', name: 'ログインの確認 abc123' });
  assert.notEqual(ws2.branch, ws.branch);

  // 未コミットの変更は、そのブランチにコミットしてから外す
  // （空の tests/ は git に入らないので、ワークスペースには無い）
  fs.mkdirSync(path.join(ws.dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(ws.dir, 'tests', 'login.yaml'), 'title: login\n');
  const removed = await removeWorkspace(ws.worktree);
  assert.deepEqual(removed, { branch: ws.branch, saved: true });
  assert.equal(fs.existsSync(ws.worktree), false);
  assert.ok(git(dir, 'show', `${ws.branch}:tests/login.yaml`).includes('login'));

  // 変更が無ければそのまま外す
  assert.deepEqual(await removeWorkspace(ws2.worktree), { branch: ws2.branch, saved: false });
});

test('createWorkspace: リポジトリの中の echo-test/ は、ワークスペースでも同じ位置を開く', async () => {
  const repo = path.join(tmp('repo'), 'service');
  fs.mkdirSync(path.join(repo, 'echo-test', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'echo-test', 'project.yaml'), 'name: svc\nbaseUrl: https://example.com\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const ws = await createWorkspace(path.join(repo, 'echo-test'), { base: tmp('base'), id: 'x1', name: 'x' });
  assert.equal(ws.dir, path.join(ws.worktree, 'echo-test'));
  assert.ok(fs.existsSync(path.join(ws.dir, 'project.yaml')));
  assert.equal(sessionKeys(ws.dir).key, sessionKeys(path.join(repo, 'echo-test')).key);
});

test('createWorkspace: git 管理外・不正な id は断る', async () => {
  await assert.rejects(createWorkspace(makeTarget(), { base: tmp('base'), id: 'a1', name: 'x' }));
  const dir = makeTarget();
  await ensureGitRepo(dir, sessionKeys(dir).key);
  await assert.rejects(createWorkspace(dir, { base: tmp('base'), id: '../x', name: 'x' }));
});
