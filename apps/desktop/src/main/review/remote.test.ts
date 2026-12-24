import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import { readReviewRange } from './range.ts';
import { findProjectRepository } from './remote.ts';
import { listProjectTasks, listRecentChanges, listReviewCandidates, withProjectGitlab } from './source.ts';

const LAB = 'https://git.example.test/group/app';

function repo(t: TestContext, remotes: Record<string, string>, tracks?: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-remote-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  for (const [name, url] of Object.entries(remotes)) git('remote', 'add', name, url);
  if (tracks) git('config', 'branch.main.remote', tracks);
  return root;
}

const found = async (root: string) => {
  const choice = await findProjectRepository(root);
  assert.equal(choice.kind, 'found', JSON.stringify(choice));
  return choice.kind === 'found' ? [choice.remote, choice.repository.url] : [];
};

test('origin があれば、追跡先やほかの remote に関係なく origin', async (t) => {
  assert.deepEqual(await found(repo(t, { direct: `${LAB}.git`, origin: 'git@github.com:example/app.git' }, 'direct')), ['origin', 'https://github.com/example/app']);
});

test('origin が手元のパスなら、ほかの remote に替えずに今までどおり断る', async (t) => {
  const root = repo(t, { origin: '/tmp/relay.git', direct: `${LAB}.git` });
  assert.equal((await findProjectRepository(root)).kind, 'invalid');
  await assert.rejects(listProjectTasks(root), /origin を確認/);
  await assert.rejects(listRecentChanges(root), /origin を確認/);
});

test('origin が無ければ、いまのブランチの追跡先', async (t) => {
  assert.deepEqual(await found(repo(t, { fork: 'https://github.com/me/app', direct: `${LAB}.git` }, 'direct')), ['direct', LAB]);
});

test('origin が無く GitHub / GitLab が 1 つだけならそれ（追跡先が手元のパスでも）', async (t) => {
  assert.deepEqual(await found(repo(t, { relay: '/tmp/relay.git', direct: 'ssh://git@git.example.test:2222/group/app.git' }, 'relay')), ['direct', LAB]);
});

test('同じリポジトリを指す 2 つの remote は 1 つと数える', async (t) => {
  assert.equal((await found(repo(t, { a: `${LAB}.git`, b: 'git@git.example.test:group/app.git' })))[1], LAB);
});

test('複数で決められないときは選ばず、見た remote を出す。URL の中の鍵は出さない', async (t) => {
  const root = repo(t, { direct: `https://sekret-token@git.example.test/group/app.git`, fork: 'git@github.com:me/app.git' });
  const choice = await findProjectRepository(root);
  assert.equal(choice.kind, 'ambiguous');
  // 関数のまま渡して 1 つずつ始める（先に全部始めると、待つ前に断られたものが unhandledRejection になる）
  for (const read of [() => listProjectTasks(root), () => listReviewCandidates(root), () => listRecentChanges(root), () => withProjectGitlab(root, async () => 1)]) {
    await assert.rejects(read, (e: Error) => {
      assert.match(e.message, /direct \(https:\/\/git\.example\.test\/group\/app\), fork \(https:\/\/github\.com\/me\/app\)/);
      assert.doesNotMatch(e.message, /sekret/);
      return true;
    });
  }
  // GitLab が候補に無ければ、承認待ちは関係が無いので出さない
  assert.equal(await withProjectGitlab(repo(t, { a: 'https://github.com/a/app', b: 'https://github.com/b/app' }), async () => 1), null);
});

test('手元のパスだけ・remote なしは候補なし。変更の一覧は空、タスクは理由を出す', async (t) => {
  const local = repo(t, { relay: '/tmp/relay.git', bare: 'file:///tmp/bare.git' });
  assert.equal((await findProjectRepository(local)).kind, 'none');
  await assert.rejects(listProjectTasks(local), /見た remote: bare, relay/);
  const empty = repo(t, {});
  await assert.rejects(listProjectTasks(empty), /remote が無い/);
  for (const root of [local, empty]) {
    assert.deepEqual(await listRecentChanges(root), []);
    assert.equal(await withProjectGitlab(root, async () => 1), null);
  }
});

test('版の比較も同じ決め方でリポジトリを読む', async (t) => {
  const root = repo(t, { relay: '/tmp/relay.git', direct: `${LAB}.git` });
  execFileSync('git', ['-C', root, '-c', 'user.name=echo', '-c', 'user.email=echo@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'x'], { stdio: 'pipe' });
  assert.equal((await readReviewRange(root, 'main', 'main')).repository?.url, LAB);
});

// 偽の glab は sh のスクリプトなので Windows では動かない
test('origin が無く GitLab の remote が 1 つなら、タスクが Issue と MR を読む', { skip: process.platform === 'win32' }, async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-glab-'));
  const status = JSON.stringify({ hosts: [{ host: 'git.example.test', state: 'success', api_protocol: 'https', api_endpoint: 'https://git.example.test/api/v4/' }] });
  fs.writeFileSync(path.join(bin, 'glab'), `#!/bin/sh\ncase "$*" in\n  *--show-token*) echo 'Token found: fake-token' ;;\n  *json*) echo '${status}' ;;\nesac\n`, { mode: 0o755 });
  const before = { path: process.env.PATH, dispatcher: getGlobalDispatcher() };
  const agent = new MockAgent();
  agent.disableNetConnect();
  process.env.PATH = `${bin}${path.delimiter}${before.path}`;
  setGlobalDispatcher(agent);
  t.after(async () => {
    process.env.PATH = before.path;
    setGlobalDispatcher(before.dispatcher);
    await agent.close();
    fs.rmSync(bin, { recursive: true, force: true });
  });
  const lab = agent.get('https://git.example.test');
  const row = (iid: number, title: string) => [{ iid, title, updated_at: '2026-12-01T00:00:00Z', author: { username: 'carol' }, assignees: [], labels: [] }];
  const reply = (kind: string, body: unknown) => lab.intercept({ path: (p) => p.startsWith(`/api/v4/projects/group%2Fapp/${kind}?`), headers: { 'private-token': 'fake-token' } }).reply(200, JSON.stringify(body));
  reply('issues', row(7, '画面を足す'));
  reply('merge_requests', row(9, '画面'));
  const list = await listProjectTasks(repo(t, { relay: '/tmp/relay.git', direct: `${LAB}.git` }));
  assert.deepEqual(list.items.map((x) => x.url).sort(), [`${LAB}/-/issues/7`, `${LAB}/-/merge_requests/9`]);
});
