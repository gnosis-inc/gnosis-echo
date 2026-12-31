// URL だけで始めたテスト先に、後からリポジトリをつける（#1570）。実際に git リポジトリを作って確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { attachRepo, ensureGitRepo, initProject, sessionKeys } from '../dist/index.js';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

/** URL だけで始めたテスト先と、つけるサービスのリポジトリ */
async function setup(t) {
  const base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'echo-attach-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, 'targets', 'example.test');
  initProject(target, { name: 'example.test', baseUrl: 'https://example.test', headed: true });
  await ensureGitRepo(target, sessionKeys(target).legacy);
  fs.mkdirSync(path.join(target, '_local'), { recursive: true });
  fs.writeFileSync(path.join(target, '_local', 'memo.json'), '{}');
  fs.writeFileSync(path.join(target, 'tests', 'mine.yaml'), 'id: mine\n');
  const repo = path.join(base, 'service');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), '# service\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  return { base, target, repo };
}

test('テストと手元のものを echo-test/ に写し、鍵（ログイン・会話・記録の置き場）は変わらない', async (t) => {
  const { base, target, repo } = await setup(t);
  const { key } = sessionKeys(target);
  const head = git(repo, 'rev-parse', 'HEAD');
  const dir = await attachRepo(target, repo);
  assert.equal(dir, path.join(repo, 'echo-test'));
  assert.equal(fs.readFileSync(path.join(dir, 'tests', 'mine.yaml'), 'utf8'), 'id: mine\n');
  assert.ok(fs.existsSync(path.join(dir, '_local', 'memo.json')));
  assert.ok(!fs.existsSync(path.join(dir, '.git')), 'テスト先だけの git の履歴は持ち込まない');
  assert.equal(sessionKeys(dir).key, key);
  // コミットはしない。手元だけのもの（_local/）は変更に出ない
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
  const status = git(repo, 'status', '--porcelain', '--untracked-files=all');
  assert.match(status, /echo-test\/tests\/mine\.yaml/);
  assert.doesNotMatch(status, /_local/);
  assert.ok(fs.existsSync(path.join(target, 'project.yaml')), '元のフォルダは残す');
  // 別の作業ツリーの同じ場所も同じ鍵
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'tests');
  git(repo, 'worktree', 'add', '-q', '-b', 'x', path.join(base, 'wt'));
  assert.equal(sessionKeys(path.join(base, 'wt', 'echo-test')).key, key);
});

test('ほかのテスト先が echo-test/<名前>/ に並んでいれば、その隣に置く。ほかの鍵は変わらない', async (t) => {
  const { target, repo } = await setup(t);
  const other = path.join(repo, 'echo-test', 'web');
  initProject(other, { name: 'web', baseUrl: 'https://web.test', headed: true });
  const otherKey = sessionKeys(other).key;
  const dir = await attachRepo(target, repo);
  assert.equal(dir, path.join(repo, 'echo-test', 'example-test'));
  assert.equal(sessionKeys(dir).key, sessionKeys(target).key);
  assert.equal(sessionKeys(other).key, otherKey);
});

test('echo-test/ が既にテスト先・リンク・自分自身のときは断り、何も書かない', async (t) => {
  const { base, target, repo } = await setup(t);
  await assert.rejects(attachRepo(target, target), /テスト先そのもの/);
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(repo, 'echo-test'), 'junction');
  await assert.rejects(attachRepo(target, repo), /フォルダではない/);
  assert.deepEqual(fs.readdirSync(outside), []);
  fs.unlinkSync(path.join(repo, 'echo-test'));
  initProject(path.join(repo, 'echo-test'), { name: 'svc', baseUrl: 'https://svc.test', headed: true });
  await assert.rejects(attachRepo(target, repo), /既にテスト先があります/);
  assert.ok(!fs.existsSync(path.join(repo, 'echo-test', 'tests', 'mine.yaml')));
});

test('echo-test/ に隠しファイルだけがあるときは子のフォルダに置き、写せなくても元のファイルを消さない', async (t) => {
  const { target, repo } = await setup(t);
  const base = path.join(repo, 'echo-test');
  fs.mkdirSync(base);
  fs.writeFileSync(path.join(base, '.gitignore'), 'mine\n');
  // 鍵を書けなくする（.git/gnosis-echo-keys.json がフォルダ）
  fs.mkdirSync(path.join(repo, '.git', 'gnosis-echo-keys.json'));
  await assert.rejects(attachRepo(target, repo));
  assert.deepEqual(fs.readdirSync(base), ['.gitignore']);
  fs.rmdirSync(path.join(repo, '.git', 'gnosis-echo-keys.json'));
  assert.equal(await attachRepo(target, repo), path.join(base, 'example-test'));
  assert.equal(fs.readFileSync(path.join(base, '.gitignore'), 'utf8'), 'mine\n');
});

test('付け替え: リポジトリにあるテスト先を別のリポジトリへ写し、鍵は変わらず、前のリポジトリのファイルは残す', async (t) => {
  const { base, target, repo } = await setup(t);
  const first = await attachRepo(target, repo);
  const { key } = sessionKeys(first);
  const other = path.join(base, 'other');
  fs.mkdirSync(other);
  git(other, 'init', '-q', '-b', 'main');
  const dir = await attachRepo(first, other);
  assert.equal(dir, path.join(other, 'echo-test'));
  assert.equal(fs.readFileSync(path.join(dir, 'tests', 'mine.yaml'), 'utf8'), 'id: mine\n');
  assert.equal(sessionKeys(dir).key, key);
  assert.ok(fs.existsSync(path.join(first, 'tests', 'mine.yaml')), '前のリポジトリのテストは消さない');
});

test('付け替え: いまのリポジトリ（別の作業ツリーも）を選んだら断り、何も書かない', async (t) => {
  const { base, target, repo } = await setup(t);
  const first = await attachRepo(target, repo);
  await assert.rejects(attachRepo(first, repo), /入っているリポジトリ/);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'tests');
  const wt = path.join(base, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'x', wt);
  await assert.rejects(attachRepo(path.join(wt, 'echo-test'), repo), /入っているリポジトリ/);
  await assert.rejects(attachRepo(first, wt), /入っているリポジトリ/);
  assert.deepEqual(fs.readdirSync(path.join(repo, 'echo-test')).sort(), fs.readdirSync(first).sort());
  assert.ok(!fs.existsSync(path.join(repo, 'echo-test', 'echo-test')));
});
