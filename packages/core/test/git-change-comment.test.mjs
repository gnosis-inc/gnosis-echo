// PR / MR にコメントを付けるところ（デグレの書き出し #1497）。通信は偽の fetch で受ける。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { changeRequestOf, createChangeCommentViaApi, gitCommentOnChange, issueImagePath, prHostOf } from '../dist/index.js';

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

test('changeRequestOf: GitHub の PR と GitLab の MR を読み、それ以外は null', () => {
  assert.deepEqual(changeRequestOf('https://github.com/o/r/pull/12'), { host: 'github.com', repo: 'o/r', number: 12, kind: 'github' });
  assert.deepEqual(changeRequestOf('https://gitlab.example.com/g/sub/r/-/merge_requests/7'), { host: 'gitlab.example.com', repo: 'g/sub/r', number: 7, kind: 'gitlab' });
  assert.equal(changeRequestOf('echo-change:' + 'a'.repeat(40)), null);
  assert.equal(changeRequestOf('http://github.com/o/r/pull/1'), null);
  assert.equal(changeRequestOf('https://github.com/o/r/issues/1'), null);
});

test('createChangeCommentViaApi: GitHub は Issue のコメント、GitLab は MR の notes', async () => {
  const gh = fakeFetch({ 'POST https://api.github.com/repos/o/r/issues/12/comments': [201, { html_url: 'https://github.com/o/r/pull/12#issuecomment-1' }] });
  assert.deepEqual(await createChangeCommentViaApi(prHostOf('git@github.com:o/r.git'), 'tok', { number: 12, url: 'https://github.com/o/r/pull/12' }, '本文', gh.f), { url: 'https://github.com/o/r/pull/12#issuecomment-1' });
  assert.deepEqual(gh.calls[0].body, { body: '本文' });
  assert.equal(gh.calls[0].headers.Authorization, 'Bearer tok');
  const gl = fakeFetch({ 'POST https://gitlab.example.com/api/v4/projects/g%2Fr/merge_requests/7/notes': [201, { id: 55 }] });
  const url = 'https://gitlab.example.com/g/r/-/merge_requests/7';
  assert.deepEqual(await createChangeCommentViaApi(prHostOf('git@gitlab.example.com:g/r.git'), 'tok', { number: 7, url }, '本文', gl.f), { url: `${url}#note_55` });
});

test('createChangeCommentViaApi: 失敗は理由つきで投げる', async () => {
  const h = prHostOf('git@github.com:o/r.git');
  const { f } = fakeFetch({ 'POST https://api.github.com/repos/o/r/issues/1/comments': [401, { message: 'Bad credentials' }] });
  await assert.rejects(createChangeCommentViaApi(h, 'tok', { number: 1, url: 'https://github.com/o/r/pull/1' }, 'x', f), /ログインが通りませんでした/);
  await assert.rejects(createChangeCommentViaApi(h, 'tok', { number: 2, url: 'https://github.com/o/r/pull/2' }, 'x', fakeFetch({}).f), /権限が無いか/);
});

function repoWithRemote(remote) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-comment-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=a@example.com', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'init');
  if (remote) git('remote', 'add', 'origin', remote);
  return dir;
}

test('gitCommentOnChange: PR / MR でない URL・空の本文は断る', async () => {
  const dir = repoWithRemote('https://github.com/o/r.git');
  await assert.rejects(gitCommentOnChange(dir, { url: 'echo-change:' + 'a'.repeat(40), body: 'x' }), /PR \/ MR の URL ではありません/);
  await assert.rejects(gitCommentOnChange(dir, { url: 'https://github.com/o/r/pull/1', body: '  ' }), /本文が空/);
});

test('gitCommentOnChange: push 先と別のリポジトリの PR には付けず、その PR の URL を返す', async () => {
  const dir = repoWithRemote('https://github.com/o/r.git');
  const { f, calls } = fakeFetch({});
  const r = await gitCommentOnChange(dir, { url: 'https://github.com/other/r/pull/3', body: '本文' }, f);
  assert.equal(r.state, 'manual');
  assert.equal(r.url, 'https://github.com/other/r/pull/3');
  assert.match(r.reason, /別のリポジトリ/);
  assert.equal(calls.length, 0);
});

test('gitCommentOnChange: 秘密らしい値は伏せた数を返す', async () => {
  const dir = repoWithRemote('https://github.com/other/r.git');
  const r = await gitCommentOnChange(dir, { url: 'https://github.com/o/r/pull/3', body: `token=ghp_${'q'.repeat(36)}` }, fakeFetch({}).f);
  assert.equal(r.masked, 1);
});

test('issueImagePath: JPEG は .jpg', () => {
  assert.match(issueImagePath(new Date(Date.UTC(2026, 11, 22)), 'ab', 'jpg'), /^2026-12\/2026-12-22-000000-ab\.jpg$/);
});
