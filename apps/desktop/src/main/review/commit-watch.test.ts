import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CommitWatch } from './commit-watch.ts';

function repo(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-watch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-global-config'), GIT_AUTHOR_NAME: 'echo', GIT_AUTHOR_EMAIL: 'echo@example.invalid', GIT_COMMITTER_NAME: 'echo', GIT_COMMITTER_EMAIL: 'echo@example.invalid' };
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (name: string) => { fs.writeFileSync(path.join(root, name), name); git('add', '-A'); git('commit', '-q', '-m', name); return git('rev-parse', 'HEAD'); };
  return { root, git, commit };
}

test('コミットすると HEAD の sha を 1 回知らせ、同じ sha は知らせない。閉じたら知らせない', async (t) => {
  const r = repo(t);
  r.commit('first');
  const seen: string[] = [];
  const watch = new CommitWatch((_root, sha) => seen.push(sha), 200);
  t.after(() => watch.close());
  await watch.watch(r.root);
  assert.equal(watch.head, r.git('rev-parse', 'HEAD'));
  const second = r.commit('second');
  for (let i = 0; i < 100 && seen.length === 0; i++) await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual(seen, [second]);
  // 何も変わらなければ知らせない
  await new Promise((res) => setTimeout(res, 500));
  assert.deepEqual(seen, [second]);
  watch.close();
  r.commit('third');
  await new Promise((res) => setTimeout(res, 500));
  assert.deepEqual(seen, [second]);
  // 走っている git が終わってから、後片付けでフォルダを消す（Windows では掴まれていると消せない）
  await watch.settled();
});

test('git 管理外のフォルダは見ない', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-nogit-'));
  const watch = new CommitWatch(() => assert.fail('知らせない'), 200);
  // Windows では、見張りが動かした git が走っている間はフォルダを掴んでいて消せない（EBUSY）。閉じて、走っている git が終わってから消す
  t.after(async () => {
    watch.close();
    await watch.settled();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await watch.watch(dir);
  assert.equal(watch.head, null);
  await new Promise((res) => setTimeout(res, 300));
  watch.close();
});
