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
  await assert.rejects(gitCreateIssue(dir, { title: '題' }), /リポジトリが決まっていません/);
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

// gh・git の資格情報が何も無い PC にする（キーチェーンはメモリ。開発者の PC のログインには触らない）
async function onBarePc(run) {
  const { useMemoryKeyring } = await import('../dist/index.js');
  useMemoryKeyring();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bare-pc-'));
  // gh は設定フォルダが空でもキーチェーンのログインを返すので、ログインしていない gh・glab を PATH の先頭に置く（Windows は GH_CONFIG_DIR だけ）
  for (const cli of ['gh', 'glab']) fs.writeFileSync(path.join(empty, cli), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = { PATH: `${empty}${path.delimiter}${process.env.PATH}`, GH_CONFIG_DIR: empty, GLAB_CONFIG_DIR: empty, GIT_CONFIG_GLOBAL: path.join(empty, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_ASKPASS: '', SSH_ASKPASS: '',
    // git に組み込みの設定（mac の osxkeychain など）の credential helper も外す
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' };
  const drop = ['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'GNOSIS_ECHO_GITHUB_TOKEN', 'GNOSIS_ECHO_GITLAB_TOKEN', 'GNOSIS_ECHO_GITLAB_HOST'];
  const before = Object.fromEntries([...Object.keys(env), ...drop].map((k) => [k, process.env[k]]));
  for (const k of drop) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('gitCreateIssue: echo の「接続」のトークンだけでも、写しつきの Issue を作る (#1665)', async () => {
  const { setConnectionToken, clearConnectionToken } = await import('../dist/index.js');
  await onBarePc(async () => {
    setConnectionToken('github', 'saved-token');
    try {
      const calls = [];
      const f = async (url, init) => {
        calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
        return { status: 201, ok: true, json: async () => ({ html_url: 'https://github.com/o/r/issues/9', number: 9 }) };
      };
      const r = await gitCreateIssue(repoWithRemote('https://github.com/o/r.git'), { title: '題', body: '本文', image: { png: new Uint8Array([1]), name: '画面の写し' } }, f, f);
      assert.equal(r.state, 'created');
      assert.deepEqual(calls.map((c) => c.method), ['PUT', 'POST']);
      assert.ok(calls.every((c) => c.headers.Authorization === 'Bearer saved-token'));
      assert.match(calls[1].body.body, /^本文\n\n!\[画面の写し\]\(https:\/\/github\.com\/o\/r\/blob\/echo-issue-images\//);
    } finally {
      clearConnectionToken('github');
    }
  });
});

test('gitCreateIssue: 「接続」のトークンは、名前に github・gitlab を含むだけの別のホストへは送らない', async () => {
  const { setConnectionToken, clearConnectionToken } = await import('../dist/index.js');
  await onBarePc(async () => {
    setConnectionToken('github', 'saved-token');
    setConnectionToken('gitlab', 'saved-token');
    try {
      for (const host of ['github.evil.example', 'gitlab.evil.example']) {
        const { f, calls } = fakeFetch({});
        const r = await gitCreateIssue(repoWithRemote(`https://${host}/o/r.git`), { title: '題' }, f, f);
        assert.equal(r.state, 'manual');
        assert.equal(calls.length, 0);
        assert.doesNotMatch(r.reason, /設定 → GitHub・GitLab/);
      }
    } finally {
      clearConnectionToken('github');
      clearConnectionToken('gitlab');
    }
  });
});

test('gitCreateIssue: ログインが無いときの作成画面には、写しを貼る場所を残す（写しが無ければ足さない）', async () => {
  await onBarePc(async () => {
    const dir = repoWithRemote('https://github.com/o/r.git');
    const bodyOf = (r) => new URL(r.url).searchParams.get('body');
    const image = { png: new Uint8Array([1]) };
    const { f, calls } = fakeFetch({});
    const withShot = await gitCreateIssue(dir, { title: '題', body: '本文', image }, f, f);
    assert.equal(withShot.state, 'manual');
    assert.match(withShot.reason, /設定 → GitHub・GitLab/);
    assert.equal(bodyOf(withShot), '本文\n\n（ここに画面の写しを貼り付けてください）');
    assert.equal(bodyOf(await gitCreateIssue(dir, { title: '題', body: '本文' }, f, f)), '本文');
    // 本文が URL に入り切らなくても、入る所までの本文と貼る場所が残る
    const long = await gitCreateIssue(dir, { title: '題', body: 'あ'.repeat(3000), image }, f, f);
    assert.ok(long.url.length <= 7000);
    assert.match(bodyOf(long), /^あ{100,}\n\n（入り切らないため、ここから先を省きました）\n\n（ここに画面の写しを貼り付けてください）$/);
    assert.equal(long.fullBody, `${'あ'.repeat(3000)}\n\n（ここに画面の写しを貼り付けてください）`);
    assert.equal(calls.length, 0);
  });
});

test('chooseIssueRepo: リモートの無いテスト先は、選んだリポジトリに Issue を出し、次も覚えている (#1769)', async () => {
  const { chooseIssueRepo, canChooseIssueRepo, gitIssueRemoteUrl } = await import('../dist/index.js');
  await onBarePc(async () => {
    const dir = repoWithRemote(null);
    assert.equal(await gitIssueRemoteUrl(dir), null);
    assert.equal(await canChooseIssueRepo(dir), true);
    // 画面からコピーした URL でもよい。URL の中の認証情報は残さない
    assert.equal(await chooseIssueRepo(dir, 'https://user:kiwi-tree@github.com/o/r.git'), 'https://github.com/o/r');
    assert.equal(await chooseIssueRepo(dir, 'https://gitlab.com/g/sub/r/-/issues'), 'https://gitlab.com/g/sub/r');
    assert.equal(await chooseIssueRepo(dir, 'https://github.com/o/r/issues'), 'https://github.com/o/r');
    assert.equal(await gitIssueRemoteUrl(dir), 'https://github.com/o/r');
    assert.doesNotMatch(fs.readFileSync(path.join(dir, '_local', 'issue-repo.json'), 'utf8'), /kiwi-tree/);
    assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^_local\/$/m);
    // ログインが無ければ、選んだリポジトリの作成画面を返す
    const r = await gitCreateIssue(dir, { title: '題' }, fakeFetch({}).f);
    assert.equal(r.state, 'manual');
    assert.match(r.url, /^https:\/\/github\.com\/o\/r\/issues\/new\?/);
  });
});

test('chooseIssueRepo: git 管理外のテスト先でも選んで出せる', async () => {
  const { chooseIssueRepo } = await import('../dist/index.js');
  await onBarePc(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-nogit-'));
    await chooseIssueRepo(dir, 'https://github.com/o/r');
    assert.match((await gitCreateIssue(dir, { title: '題' }, fakeFetch({}).f)).url, /^https:\/\/github\.com\/o\/r\/issues\/new/);
  });
});

test('chooseIssueRepo: リモートがあれば選べず、前に選んだものよりリモートを使う', async () => {
  const { chooseIssueRepo, canChooseIssueRepo, gitIssueRemoteUrl } = await import('../dist/index.js');
  const dir = repoWithRemote(null);
  await chooseIssueRepo(dir, 'https://github.com/o/chosen');
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/o/r.git'], { stdio: 'pipe' });
  assert.equal(await gitIssueRemoteUrl(dir), 'https://github.com/o/r.git');
  assert.equal(await canChooseIssueRepo(dir), false);
  await assert.rejects(chooseIssueRepo(dir, 'https://github.com/o/other'), /git のリモート/);
});

test('chooseIssueRepo: GitHub・GitLab のリポジトリでない URL は断る', async () => {
  const { chooseIssueRepo } = await import('../dist/index.js');
  const dir = repoWithRemote(null);
  for (const url of ['', 'foo', 'https://github.com/o', 'https://git.example.org/o/r', 'file:///tmp/r']) await assert.rejects(chooseIssueRepo(dir, url), /GitHub か GitLab/);
});
