// Issue を API で作るところ（GitHub・GitLab・失敗）と、作れないときに作成画面を返すところのテスト。通信は偽の fetch で受ける。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createIssueViaApi, gitCreateIssue, prHostOf } from '../dist/index.js';

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const r = routes[`${init.method ?? 'GET'} ${url}`];
    if (!r) return { status: 404, ok: false, json: async () => ({ message: 'Not Found' }) };
    return { status: r[0], ok: r[0] < 300, json: async () => r[1] };
  };
  return { f, calls };
}

test('createIssueViaApi: GitHub に Issue を作る', async () => {
  const h = prHostOf('git@github.com:o/r.git');
  const { f, calls } = fakeFetch({ 'POST https://api.github.com/repos/o/r/issues': [201, { html_url: 'https://github.com/o/r/issues/9', number: 9 }] });
  const r = await createIssueViaApi(h, 'tok', { title: '題', body: '本文' }, f);
  assert.deepEqual(r, { url: 'https://github.com/o/r/issues/9', number: 9 });
  assert.equal(calls[0].headers.Authorization, 'Bearer tok');
  assert.deepEqual(calls[0].body, { title: '題', body: '本文' });
});

test('createIssueViaApi: GitLab は description に本文・番号は iid', async () => {
  const h = prHostOf('git@gitlab.example.com:g/sub/r.git');
  const { f, calls } = fakeFetch({
    'POST https://gitlab.example.com/api/v4/projects/g%2Fsub%2Fr/issues': [201, { web_url: 'https://gitlab.example.com/g/sub/r/-/issues/4', iid: 4, id: 999 }],
  });
  const r = await createIssueViaApi(h, 'tok', { title: '題', body: '本文' }, f);
  assert.deepEqual(r, { url: 'https://gitlab.example.com/g/sub/r/-/issues/4', number: 4 });
  assert.deepEqual(calls[0].body, { title: '題', description: '本文' });
});

test('createIssueViaApi: 失敗は理由つきで投げる', async () => {
  const h = prHostOf('git@github.com:o/r.git');
  const { f: f401 } = fakeFetch({ 'POST https://api.github.com/repos/o/r/issues': [401, { message: 'Bad credentials' }] });
  await assert.rejects(createIssueViaApi(h, 'tok', { title: '題', body: '' }, f401), /ログインが通りませんでした/);
  const { f: f410 } = fakeFetch({ 'POST https://api.github.com/repos/o/r/issues': [410, { message: 'Issues are disabled for this repo' }] });
  await assert.rejects(createIssueViaApi(h, 'tok', { title: '題', body: '' }, f410), /Issues are disabled/);
});

function repoWithRemote(remote) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-issue-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=a@example.com', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'init');
  if (remote) git('remote', 'add', 'origin', remote);
  return dir;
}

test('gitCreateIssue: 題が空・リモートが無いときは断る', async () => {
  const dir = repoWithRemote(null);
  await assert.rejects(gitCreateIssue(dir, { title: '  ' }), /題が空/);
  await assert.rejects(gitCreateIssue(dir, { title: '題' }), /リモートがありません/);
});

test('gitCreateIssue: GitHub・GitLab 以外のリモートは作らずに理由を返す', async () => {
  const dir = repoWithRemote('https://git.example.org/o/r.git');
  const { f, calls } = fakeFetch({});
  const r = await gitCreateIssue(dir, { title: '題', body: '本文' }, f);
  assert.equal(r.state, 'manual');
  assert.match(r.reason, /GitHub・GitLab 以外/);
  assert.equal(calls.length, 0);
});

test('gitCreateIssue: 出す前に秘密らしい値を伏せ、作成画面の URL にも伏せた方を入れる', async () => {
  const dir = repoWithRemote('https://git.example.org/o/r.git');
  const secret = 'ghp_' + 'q'.repeat(36);
  const r = await gitCreateIssue(dir, { title: `token=${secret}`, body: `console: Authorization: Bearer ${'w'.repeat(24)}` }, fakeFetch({}).f);
  assert.equal(r.masked, 2);
  assert.equal(r.state, 'manual');
});

test('uploadIssueImage: GitHub は写しの枝に置く（枝があれば 1 回で済む）', async () => {
  const { uploadIssueImage, ISSUE_IMAGE_BRANCH } = await import('../dist/index.js');
  const h = prHostOf('git@github.com:o/r.git');
  const { f, calls } = fakeFetch({ 'PUT https://api.github.com/repos/o/r/contents/2026-12/a.png': [201, {}] });
  const r = await uploadIssueImage(h, 'tok', { png: new Uint8Array([1, 2, 3]), name: '画面' }, f, '2026-12/a.png');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.branch, ISSUE_IMAGE_BRANCH);
  assert.equal(calls[0].body.content, Buffer.from([1, 2, 3]).toString('base64'));
  assert.equal(r.url, `https://github.com/o/r/blob/${ISSUE_IMAGE_BRANCH}/2026-12/a.png?raw=true`);
  assert.equal(r.markdown, `![画面](${r.url})`);
});

test('uploadIssueImage: GitHub で枝が無ければ親の無いコミットから枝を作る', async () => {
  const { uploadIssueImage, ISSUE_IMAGE_BRANCH } = await import('../dist/index.js');
  const h = prHostOf('https://github.com/o/r');
  const { f, calls } = fakeFetch({
    'PUT https://api.github.com/repos/o/r/contents/x/a.png': [404, { message: 'Branch not found' }],
    'POST https://api.github.com/repos/o/r/git/blobs': [201, { sha: 'b1' }],
    'POST https://api.github.com/repos/o/r/git/trees': [201, { sha: 't1' }],
    'POST https://api.github.com/repos/o/r/git/commits': [201, { sha: 'c1' }],
    'POST https://api.github.com/repos/o/r/git/refs': [201, {}],
  });
  await uploadIssueImage(h, 'tok', { png: new Uint8Array([9]) }, f, 'x/a.png');
  assert.deepEqual(calls.map((c) => c.method), ['PUT', 'POST', 'POST', 'POST', 'POST']);
  assert.deepEqual(calls[2].body.tree, [{ path: 'x/a.png', mode: '100644', type: 'blob', sha: 'b1' }]);
  assert.deepEqual(calls[3].body.parents, []);
  assert.deepEqual(calls[4].body, { ref: `refs/heads/${ISSUE_IMAGE_BRANCH}`, sha: 'c1' });
});

test('uploadIssueImage: 権限が無ければ枝を作らずに投げる', async () => {
  const { uploadIssueImage } = await import('../dist/index.js');
  const h = prHostOf('git@github.com:o/r.git');
  const { f, calls } = fakeFetch({ 'PUT https://api.github.com/repos/o/r/contents/x/a.png': [403, { message: 'Resource not accessible' }] });
  await assert.rejects(uploadIssueImage(h, 'tok', { png: new Uint8Array([9]) }, f, 'x/a.png'), /写しを上げられませんでした.*403/);
  assert.equal(calls.length, 1);
});

test('uploadIssueImage: GitLab はアップロード API の相対 URL を貼る', async () => {
  const { uploadIssueImage } = await import('../dist/index.js');
  const h = prHostOf('git@gitlab.example.com:g/r.git');
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return { status: 201, ok: true, json: async () => ({ url: '/uploads/abc/a.png' }) };
  };
  const r = await uploadIssueImage(h, 'tok', { png: new Uint8Array([1]), name: '画面' }, f, 'x/a.png');
  assert.equal(calls[0].url, 'https://gitlab.example.com/api/v4/projects/g%2Fr/uploads');
  assert.ok(calls[0].init.body instanceof FormData);
  assert.equal(calls[0].init.body.get('file').name, 'a.png');
  assert.deepEqual(r, { url: '/uploads/abc/a.png', markdown: '![画面](/uploads/abc/a.png)' });
});

test('issueImagePath: 年月のフォルダの下に時刻つきの名前', async () => {
  const { issueImagePath } = await import('../dist/index.js');
  assert.equal(issueImagePath(new Date(Date.UTC(2026, 11, 20, 3, 4, 5)), 'ab/c'), '2026-12/2026-12-20-030405-abc.png');
});

test('自前ホストの GitLab: GNOSIS_ECHO_GITLAB_HOST で指したホストは GitLab として Issue の作成画面の URL を作る', async () => {
  const { forgeKindOf, issueUrl } = await import('../dist/index.js');
  const remote = 'https://code.example.test/group/repo.git';
  const before = process.env.GNOSIS_ECHO_GITLAB_HOST;
  process.env.GNOSIS_ECHO_GITLAB_HOST = 'code.example.test';
  try {
    assert.equal(await forgeKindOf(remote), 'gitlab');
    assert.equal(issueUrl(remote, '題', '本文', 'gitlab'), 'https://code.example.test/group/repo/-/issues/new?issue%5Btitle%5D=%E9%A1%8C&issue%5Bdescription%5D=%E6%9C%AC%E6%96%87');
    assert.equal(prHostOf(remote, 'gitlab').api, 'https://code.example.test/api/v4');
  } finally {
    if (before === undefined) delete process.env.GNOSIS_ECHO_GITLAB_HOST;
    else process.env.GNOSIS_ECHO_GITLAB_HOST = before;
  }
  // 名前で分からず、指してもいない（glab もログインしていない）ホストは決めない
  assert.equal(issueUrl(remote, '題', '本文'), null);
  assert.equal(prHostOf(remote), null);
});

test('gitIssueRemoteUrl: 追っているリモートが手元の中継（GitHub・GitLab でない）なら、origin の GitHub・GitLab を出す先にする', async () => {
  const { gitIssueRemoteUrl } = await import('../dist/index.js');
  const dir = repoWithRemote('https://github.com/o/r.git');
  const relay = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-relay-'));
  execFileSync('git', ['init', '-q', '--bare', relay]);
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  git('remote', 'add', 'relay', relay);
  git('push', '-q', '-u', 'relay', 'main');
  assert.equal(await gitIssueRemoteUrl(dir), 'https://github.com/o/r.git');
  // GitHub・GitLab のリモートが一つも無ければ、追っているリモートのまま（作成は manual で断る）
  git('remote', 'remove', 'origin');
  assert.equal(await gitIssueRemoteUrl(dir), relay);
  const r = await gitCreateIssue(dir, { title: '題' }, fakeFetch({}).f);
  assert.equal(r.state, 'manual');
  assert.match(r.reason, /GitHub・GitLab 以外/);
});

test('gitIssueRemoteUrl: 追っているリモートが GitHub・GitLab ならそれを使う', async () => {
  const { gitIssueRemoteUrl } = await import('../dist/index.js');
  const dir = repoWithRemote('https://github.com/o/r.git');
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-up-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  git('remote', 'add', 'up', bare);
  git('push', '-q', 'up', 'main');
  git('remote', 'set-url', 'up', 'https://gitlab.com/g/r.git');
  git('config', 'branch.main.remote', 'up');
  git('config', 'branch.main.merge', 'refs/heads/main');
  git('update-ref', 'refs/remotes/up/main', 'HEAD');
  assert.equal(await gitIssueRemoteUrl(dir), 'https://gitlab.com/g/r.git');
});
