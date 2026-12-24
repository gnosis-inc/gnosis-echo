import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { glabRepos, importableRepoUrl, listRemoteRepos, repoDirFor } from '../dist/index.js';

test('取り込める URL は https・ssh の git だけ', () => {
  assert.equal(importableRepoUrl('https://github.com/a/b.git'), true);
  assert.equal(importableRepoUrl('git@github.com:a/b.git'), true);
  assert.equal(importableRepoUrl('ssh://git@gitlab.example.com/g/s/r.git'), true);
  assert.equal(importableRepoUrl('file:///etc'), false);
  assert.equal(importableRepoUrl('ext::sh -c id'), false);
  assert.equal(importableRepoUrl('http://github.com/a/b'), false);
  assert.equal(importableRepoUrl('https://github.com/'), false);
});

test('置き場はホストとパスから決まり、外へ出ない', () => {
  assert.equal(repoDirFor('/base', 'https://github.com/a/b.git'), path.join('/base', 'github.com', 'a', 'b'));
  assert.equal(repoDirFor('/base', 'git@gitlab.com:g/sub/r.git'), path.join('/base', 'gitlab.com', 'g', 'sub', 'r'));
  assert.equal(repoDirFor('/base', 'https://github.com/a/../../x'), path.join('/base', 'github.com', 'x'));
});

test('GitLab の一覧はトークンを付けた先からのリダイレクトを断り、そのホストにだけ送る', async (t) => {
  const saved = { token: process.env.GNOSIS_ECHO_GITLAB_TOKEN, host: process.env.GNOSIS_ECHO_GITLAB_HOST };
  t.after(() => {
    for (const [k, v] of [['GNOSIS_ECHO_GITLAB_TOKEN', saved.token], ['GNOSIS_ECHO_GITLAB_HOST', saved.host]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.GNOSIS_ECHO_GITLAB_TOKEN = 'test-token-value';
  process.env.GNOSIS_ECHO_GITLAB_HOST = 'git.example.test';
  const calls = [];
  const list = await listRemoteRepos('gitlab', async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => [{ path_with_namespace: 'g/r', http_url_to_repo: 'https://git.example.test/g/r.git', visibility: 'private', last_activity_at: '2026-11-06' }] };
  });
  assert.equal(list.connected, true);
  assert.deepEqual(list.repos.map((r) => [r.host, r.fullName]), [['git.example.test', 'g/r']]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.proxy, undefined);
  assert.equal(new URL(calls[0].url).host, 'git.example.test');
  assert.equal(calls[0].init.redirect, 'error');
});

test('glab の一覧はホストごとのトークンとプロキシで読み、読めないホストがあっても他のホストの一覧を残す', async () => {
  const calls = [];
  const project = (host, name, at) => ({ path_with_namespace: name, http_url_to_repo: `https://${host}/${name}.git`, visibility: 'private', last_activity_at: at });
  const result = await glabRepos(
    ['a.example.test', 'b.example.test', 'down.example.test', 'no-token.example.test', 'bad-proxy.example.test'],
    async (url, init) => {
      const host = new URL(url).host;
      calls.push({ host, token: init.headers['PRIVATE-TOKEN'], proxy: init.proxy, redirect: init.redirect });
      if (host === 'down.example.test') return { ok: false, status: 503, json: async () => null };
      return { ok: true, status: 200, json: async () => [project(host, 'g/app', host === 'a.example.test' ? '2026-11-05' : '2026-11-06')] };
    },
    {
      token: async (host) => (host === 'no-token.example.test' ? null : `token-for-${host}`),
      proxy: async (host) => {
        if (host === 'bad-proxy.example.test') throw new Error('unsupported proxy');
        return host === 'b.example.test' ? 'http://proxy.example.test:8080' : null;
      },
    },
  );
  // 同じ名前でもホストで見分けられ、新しい順に並ぶ
  assert.deepEqual(result.repos.map((r) => [r.host, r.fullName]), [['b.example.test', 'g/app'], ['a.example.test', 'g/app']]);
  assert.deepEqual(result.failedHosts, ['down.example.test', 'no-token.example.test', 'bad-proxy.example.test']);
  // トークンはそのホストにだけ、プロキシは設定したホストにだけ。プロキシが読めないホストには直接つながない
  assert.deepEqual(calls, [
    { host: 'a.example.test', token: 'token-for-a.example.test', proxy: undefined, redirect: 'error' },
    { host: 'b.example.test', token: 'token-for-b.example.test', proxy: 'http://proxy.example.test:8080', redirect: 'error' },
    { host: 'down.example.test', token: 'token-for-down.example.test', proxy: undefined, redirect: 'error' },
  ]);
});

test('glab の一覧が全部読めたときは failedHosts を付けない', async () => {
  const result = await glabRepos(['a.example.test'], async () => ({ ok: true, status: 200, json: async () => [] }), { token: async () => 'test-token-value', proxy: async () => null });
  assert.deepEqual(result, { repos: [] });
});

test('GitHub の一覧は 100 件で切らず、続きのページも読む', async (t) => {
  const saved = process.env.GNOSIS_ECHO_GITHUB_TOKEN;
  t.after(() => (saved === undefined ? delete process.env.GNOSIS_ECHO_GITHUB_TOKEN : (process.env.GNOSIS_ECHO_GITHUB_TOKEN = saved)));
  process.env.GNOSIS_ECHO_GITHUB_TOKEN = 'test-token-value';
  const all = Array.from({ length: 130 }, (_, i) => ({ full_name: `o/r${i}`, clone_url: `https://github.com/o/r${i}.git`, private: true, pushed_at: null }));
  const pages = [];
  const list = await listRemoteRepos('github', async (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    pages.push(page);
    return { ok: true, status: 200, json: async () => all.slice((page - 1) * 100, page * 100) };
  });
  assert.deepEqual(pages, [1, 2]);
  assert.equal(list.repos.length, 130);
  assert.equal(list.repos[129].fullName, 'o/r129');
});
