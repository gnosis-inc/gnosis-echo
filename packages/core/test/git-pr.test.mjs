// PR / MR を API で作るところ（リモートの見分け・作る・既にあるとき・失敗）のテスト。通信は偽の fetch で受ける。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrViaApi, prHostOf } from '../dist/index.js';

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const key = `${init.method ?? 'GET'} ${url}`;
    const r = routes[key];
    if (!r) return { status: 404, ok: false, json: async () => ({ message: 'Not Found' }) };
    return { status: r[0], ok: r[0] < 300, json: async () => r[1] };
  };
  return { f, calls };
}

test('prHostOf: GitHub・GHE・GitLab の API の先を決める', () => {
  assert.deepEqual(prHostOf('git@github.com:o/r.git'), { kind: 'github', host: 'github.com', repo: 'o/r', api: 'https://api.github.com' });
  assert.deepEqual(prHostOf('https://github.example.co.jp/o/r'), { kind: 'github', host: 'github.example.co.jp', repo: 'o/r', api: 'https://github.example.co.jp/api/v3' });
  assert.deepEqual(prHostOf('ssh://git@gitlab.example.com:2222/g/sub/r.git'), { kind: 'gitlab', host: 'gitlab.example.com', repo: 'g/sub/r', api: 'https://gitlab.example.com/api/v4' });
  assert.equal(prHostOf('/tmp/remote.git'), null);
  assert.equal(prHostOf('git@bitbucket.org:o/r.git'), null);
});

test('createPrViaApi: GitHub で PR を作る（トークンは同じホストの API にだけ）', async () => {
  const h = prHostOf('git@github.com:o/r.git');
  const { f, calls } = fakeFetch({ 'POST https://api.github.com/repos/o/r/pulls': [201, { html_url: 'https://github.com/o/r/pull/7' }] });
  const r = await createPrViaApi(h, 'tok', { branch: 'echo/x', base: 'main', title: '題', body: '本文' }, f);
  assert.deepEqual(r, { state: 'created', url: 'https://github.com/o/r/pull/7' });
  assert.equal(calls[0].headers.Authorization, 'Bearer tok');
  assert.deepEqual(calls[0].body, { title: '題', body: '本文', head: 'echo/x', base: 'main', draft: false });
});

test('createPrViaApi: GitHub で既にあればそれを返す・base が無ければ既定のブランチを引く', async () => {
  const h = prHostOf('git@github.com:o/r.git');
  const { f, calls } = fakeFetch({
    'GET https://api.github.com/repos/o/r': [200, { default_branch: 'develop' }],
    'POST https://api.github.com/repos/o/r/pulls': [422, { message: 'Validation Failed', errors: [{ message: 'A pull request already exists for o:echo/x.' }] }],
    'GET https://api.github.com/repos/o/r/pulls?state=open&head=o%3Aecho%2Fx': [200, [{ html_url: 'https://github.com/o/r/pull/3' }]],
  });
  const r = await createPrViaApi(h, 'tok', { branch: 'echo/x', base: null, title: '題', body: '' }, f);
  assert.deepEqual(r, { state: 'exists', url: 'https://github.com/o/r/pull/3' });
  assert.equal(calls[1].body.base, 'develop');
});

test('createPrViaApi: 失敗は理由つきで投げる', async () => {
  const h = prHostOf('git@github.com:o/r.git');
  const { f } = fakeFetch({
    'POST https://api.github.com/repos/o/r/pulls': [422, { message: 'Validation Failed', errors: [{ message: 'No commits between main and echo/x' }] }],
  });
  await assert.rejects(createPrViaApi(h, 'tok', { branch: 'echo/x', base: 'main', title: '題', body: '' }, f), /No commits between/);
  const { f: f401 } = fakeFetch({ 'POST https://api.github.com/repos/o/r/pulls': [401, { message: 'Bad credentials' }] });
  await assert.rejects(createPrViaApi(h, 'tok', { branch: 'echo/x', base: 'main', title: '題', body: '' }, f401), /ログインが通りませんでした/);
});

test('createPrViaApi: GitLab で MR を作る（下書きは Draft: を付ける）・既にあればそれ', async () => {
  const h = prHostOf('git@gitlab.example.com:g/sub/r.git');
  const proj = 'https://gitlab.example.com/api/v4/projects/g%2Fsub%2Fr';
  const { f, calls } = fakeFetch({ [`POST ${proj}/merge_requests`]: [201, { web_url: 'https://gitlab.example.com/g/sub/r/-/merge_requests/5' }] });
  const r = await createPrViaApi(h, 'tok', { branch: 'feat', base: 'main', title: '題', body: '本文', draft: true }, f);
  assert.deepEqual(r, { state: 'created', url: 'https://gitlab.example.com/g/sub/r/-/merge_requests/5' });
  assert.deepEqual(calls[0].body, { source_branch: 'feat', target_branch: 'main', title: 'Draft: 題', description: '本文' });

  const { f: f2 } = fakeFetch({
    [`POST ${proj}/merge_requests`]: [409, { message: ['Another open merge request already exists for this source branch'] }],
    [`GET ${proj}/merge_requests?state=opened&source_branch=feat`]: [200, [{ web_url: 'https://gitlab.example.com/g/sub/r/-/merge_requests/2' }]],
  });
  assert.deepEqual(await createPrViaApi(h, 'tok', { branch: 'feat', base: 'main', title: '題', body: '' }, f2), {
    state: 'exists',
    url: 'https://gitlab.example.com/g/sub/r/-/merge_requests/2',
  });
});
