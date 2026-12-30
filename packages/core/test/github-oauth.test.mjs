// GitHub でログイン（デバイスフロー）のテスト。実際の GitHub には繋がず、キーチェーンにも書かない。
import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cancelGithubSignIn, GithubAuthCancelled, githubClientId, isGithubLoginToken, signInGithub } from '../dist/index.js';

const realFetch = globalThis.fetch;
beforeEach(() => { process.env.ECHO_GITHUB_CLIENT_ID = 'cid'; });
afterEach(() => { globalThis.fetch = realFetch; delete process.env.ECHO_GITHUB_CLIENT_ID; });

const CODE = { device_code: 'dev', user_code: 'ABCD-1234', expires_in: 900, interval: 5 };
/** 1 回目はコード、2 回目からは replies を順に返す。送った中身と待った長さを覚える */
function fake(replies, code = CODE) {
  const seen = { posts: [], waits: [], codes: [] };
  globalThis.fetch = async (url, init) => {
    seen.posts.push({ url: String(url), body: Object.fromEntries(new URLSearchParams(init.body)) });
    const r = seen.posts.length === 1 ? code : replies.shift();
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r), { status: 200 });
  };
  const run = (wait = async (ms) => void seen.waits.push(ms)) => signInGithub({ show: (c) => void seen.codes.push(c), wait });
  return { seen, run };
}

test('コードを見せ、許可されるまで待ってトークンを返す。client secret は送らない', async () => {
  const { seen, run } = fake([{ error: 'authorization_pending' }, { access_token: 'gho_x' }]);
  assert.equal(await run(), 'gho_x');
  assert.deepEqual(seen.codes, ['ABCD-1234']);
  assert.deepEqual(seen.posts[0], { url: 'https://github.com/login/device/code', body: { client_id: 'cid', scope: 'repo' } });
  assert.deepEqual(seen.posts[2], {
    url: 'https://github.com/login/oauth/access_token',
    body: { client_id: 'cid', device_code: 'dev', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' },
  });
});

test('slow_down なら間を空け、通信が一度切れても待ち続ける', async () => {
  const { seen, run } = fake([{ error: 'slow_down', interval: 10 }, new TypeError('fetch failed'), { access_token: 'gho_x' }]);
  assert.equal(await run(), 'gho_x');
  assert.deepEqual(seen.waits, [5000, 10000, 10000]);
});

test('断られた・期限切れ・設定の誤りを見分ける', async () => {
  await assert.rejects(fake([{ error: 'access_denied' }]).run(), GithubAuthCancelled);
  await assert.rejects(fake([{ error: 'expired_token' }]).run(), /期限が切れました/);
  await assert.rejects(fake([], { error: 'device_flow_disabled' }).run(), /device_flow_disabled/);
});

test('やめたら、待っている間でもトークンの問い合わせ中でも GithubAuthCancelled で終わる', async () => {
  const waiting = fake([]);
  const p = signInGithub({ show: () => setImmediate(cancelGithubSignIn) });
  await assert.rejects(p, GithubAuthCancelled);
  assert.equal(waiting.seen.posts.length, 1);

  const { run } = fake([{ access_token: 'gho_late' }]);
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/access_token')) cancelGithubSignIn();
    return inner(url, init);
  };
  await assert.rejects(run(), GithubAuthCancelled);
});

test('環境変数が無くても、組み込みの Client ID でログインできる。環境変数があればそちらを使う', () => {
  assert.equal(githubClientId(), 'cid');
  delete process.env.ECHO_GITHUB_CLIENT_ID;
  assert.match(githubClientId() ?? '', /^Ov23li\w{14}$/);
});

test('ログインのトークンは頭で見分ける', () => {
  assert.equal(isGithubLoginToken('gho_x'), true);
  assert.equal(isGithubLoginToken('ghp_x'), false);
});
