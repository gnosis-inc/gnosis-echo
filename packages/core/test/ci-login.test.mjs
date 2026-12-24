// CI でのログイン（ci-login.ts、#1073）: アカウントの環境変数・Clerk の Testing Token と sign-in ticket
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountEnvName, bypassCaptcha, clerkFrontendApi, clerkSignInTicket, clerkTestingFromEnv, envLoginFor, isClerkFapiRequest, prepareClerkTesting, withTestingToken } from '../dist/index.js';

const pk = (host) => 'pk_test_' + Buffer.from(host + '$').toString('base64');

test('accountEnvName: アカウントの id を大文字にし、英数字以外は _', () => {
  assert.equal(accountEnvName('admin', 'PASSWORD'), 'GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD');
  assert.equal(accountEnvName('sales-lead', 'ORIGIN'), 'GNOSIS_ECHO_ACCOUNT_SALES_LEAD_ORIGIN');
  assert.equal(accountEnvName('default', 'USERNAME'), 'GNOSIS_ECHO_ACCOUNT_DEFAULT_USERNAME');
});

test('envLoginFor: 値と入れてよいページ（origin にそろえる・http(s) だけ）。ID もパスワードも無ければ null', () => {
  const env = {
    GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: ' a@example.test ',
    GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: 'pw',
    GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: 'https://app.example.test/sign-in, https://accounts.example.test ftp://x imap://mail.example.test',
  };
  assert.deepEqual(envLoginFor('admin', env), { username: 'a@example.test', password: 'pw', origins: ['https://app.example.test', 'https://accounts.example.test'] });
  assert.deepEqual(envLoginFor('viewer', { GNOSIS_ECHO_ACCOUNT_VIEWER_USERNAME: 'v@example.test' }), { username: 'v@example.test', origins: [] });
  assert.equal(envLoginFor('viewer', { GNOSIS_ECHO_ACCOUNT_VIEWER_ORIGIN: 'https://a.example.test' }), null);
});

test('clerkFrontendApi: publishable key から Frontend API のホストを読む。形が違えば null', () => {
  assert.equal(clerkFrontendApi(pk('happy-cat-12.clerk.accounts.dev')), 'happy-cat-12.clerk.accounts.dev');
  assert.equal(clerkFrontendApi('pk_live_' + Buffer.from('clerk.example.com$').toString('base64')), 'clerk.example.com');
  assert.equal(clerkFrontendApi('pk_test_' + Buffer.from('no-dollar').toString('base64')), null);
  assert.equal(clerkFrontendApi('sk_test_abc'), null);
  assert.equal(clerkFrontendApi('pk_test_' + Buffer.from('a/b$').toString('base64')), null);
});

test('isClerkFapiRequest / withTestingToken: Frontend API の /v1/ だけに Testing Token を付ける', () => {
  const fapi = 'happy-cat-12.clerk.accounts.dev';
  assert.equal(isClerkFapiRequest(`https://${fapi}/v1/client?_clerk_js_version=5`, fapi), true);
  assert.equal(isClerkFapiRequest(`https://${fapi}/npm/@clerk/clerk-js@5/dist/clerk.browser.js`, fapi), false);
  assert.equal(isClerkFapiRequest(`http://${fapi}/v1/client`, fapi), false);
  assert.equal(isClerkFapiRequest(`https://evil.example.test/v1/client?h=${fapi}`, fapi), false);
  assert.equal(withTestingToken(`https://${fapi}/v1/client?a=1`, 'tok'), `https://${fapi}/v1/client?a=1&__clerk_testing_token=tok`);
});

test('bypassCaptcha: response・client の captcha_bypass が false なら true にする', () => {
  const a = { response: { captcha_bypass: false }, client: { captcha_bypass: false } };
  assert.equal(bypassCaptcha(a), true);
  assert.deepEqual(a, { response: { captcha_bypass: true }, client: { captcha_bypass: true } });
  assert.equal(bypassCaptcha({ response: { id: 'x' } }), false);
  assert.equal(bypassCaptcha(null), false);
});

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, method: init?.method, auth: init?.headers?.Authorization, body: init?.body });
    const hit = routes.find(([re]) => re.test(url));
    const [status, body] = hit ? hit[1](url, init) : [404, {}];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { f, calls };
}

test('prepareClerkTesting: 秘密の鍵で Testing Token をもらい、publishable key から Frontend API を読む', async () => {
  const { f, calls } = fakeFetch([[/\/v1\/testing_tokens$/, () => [200, { token: 'tt-1', expires_at: 1 }]]]);
  const r = await prepareClerkTesting({ NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: pk('happy-cat-12.clerk.accounts.dev'), CLERK_SECRET_KEY: 'sk_test_x' }, f);
  assert.deepEqual(r, { fapi: 'happy-cat-12.clerk.accounts.dev', token: 'tt-1' });
  assert.deepEqual(calls.map((c) => [c.url, c.method, c.auth]), [['https://api.clerk.com/v1/testing_tokens', 'POST', 'Bearer sk_test_x']]);
  // ランナーへは JSON で渡る
  assert.deepEqual(clerkTestingFromEnv({ GNOSIS_ECHO_CLERK: JSON.stringify(r) }), r);
  assert.equal(clerkTestingFromEnv({ GNOSIS_ECHO_CLERK: '{"fapi":""}' }), null);
});

test('prepareClerkTesting: CLERK_TESTING_TOKEN・CLERK_FAPI があればそのまま（問い合わせない）。足りなければ理由つきで投げる', async () => {
  const { f, calls } = fakeFetch([]);
  assert.deepEqual(await prepareClerkTesting({ CLERK_FAPI: 'x.clerk.accounts.dev', CLERK_TESTING_TOKEN: 'given' }, f), { fapi: 'x.clerk.accounts.dev', token: 'given' });
  assert.equal(calls.length, 0);
  await assert.rejects(() => prepareClerkTesting({ CLERK_SECRET_KEY: 'sk' }, f), /publishable key/);
  await assert.rejects(() => prepareClerkTesting({ CLERK_PUBLISHABLE_KEY: pk('x.clerk.accounts.dev') }, f), /CLERK_SECRET_KEY/);
});

test('prepareClerkTesting: Backend API が断ったら、状態と中身の頭を出す（秘密の鍵は出さない）', async () => {
  const { f } = fakeFetch([[/testing_tokens/, () => [403, { errors: [{ message: 'Testing tokens are disabled' }] }]]]);
  await assert.rejects(
    () => prepareClerkTesting({ CLERK_PUBLISHABLE_KEY: pk('x.clerk.accounts.dev'), CLERK_SECRET_KEY: 'sk_test_secret_value' }, f),
    (e) => /403/.test(e.message) && /disabled/.test(e.message) && !e.message.includes('sk_test_secret_value'),
  );
});

test('clerkSignInTicket: メールアドレスのユーザーを探して、5 分の sign-in ticket を作る。いなければ投げる', async () => {
  const { f, calls } = fakeFetch([
    [/\/v1\/users\?/, (url) => [200, new URL(url).searchParams.get('email_address') === 'a@example.test' ? [{ id: 'user_1' }] : []]],
    [/\/v1\/sign_in_tokens$/, () => [200, { token: 'tkt' }]],
  ]);
  assert.equal(await clerkSignInTicket('a@example.test', { CLERK_SECRET_KEY: 'sk' }, f), 'tkt');
  assert.deepEqual(JSON.parse(calls[1].body), { user_id: 'user_1', expires_in_seconds: 300 });
  await assert.rejects(() => clerkSignInTicket('nobody@example.test', { CLERK_SECRET_KEY: 'sk' }, f), /ユーザーがいません|no user/i);
});

test('envLoginFor: パスワードの前後の空白は削らない', () => {
  assert.equal(envLoginFor('admin', { GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: ' pw ' }).password, ' pw ');
});

test('prepareClerkTesting: 開かせないサイト（金融機関など）を Frontend API・Backend API にしない', async () => {
  const { f, calls } = fakeFetch([]);
  await assert.rejects(() => prepareClerkTesting({ CLERK_FAPI: 'www.paypal.com', CLERK_TESTING_TOKEN: 't' }, f), /PayPal/);
  await assert.rejects(() => prepareClerkTesting({ CLERK_FAPI: 'x.clerk.accounts.dev', CLERK_SECRET_KEY: 'sk', CLERK_API_URL: 'https://www.paypal.com' }, f), /PayPal/);
  await assert.rejects(() => prepareClerkTesting({ CLERK_FAPI: 'a/b', CLERK_TESTING_TOKEN: 't' }, f), /a\/b/);
  assert.equal(calls.length, 0);
});

test('clerkTestingFromEnv: signIn: false（--no-login）を持ち回す', () => {
  assert.deepEqual(clerkTestingFromEnv({ GNOSIS_ECHO_CLERK: JSON.stringify({ fapi: 'x', token: 't', signIn: false }) }), { fapi: 'x', token: 't', signIn: false });
});

test('envLoginFor: _LOGIN_URL はパスか http(s) の URL だけ', () => {
  const base = { GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: 'pw' };
  assert.equal(envLoginFor('admin', { ...base, GNOSIS_ECHO_ACCOUNT_ADMIN_LOGIN_URL: '/sign-in' }).loginUrl, '/sign-in');
  assert.equal(envLoginFor('admin', { ...base, GNOSIS_ECHO_ACCOUNT_ADMIN_LOGIN_URL: 'https://a.example.test/login' }).loginUrl, 'https://a.example.test/login');
  assert.equal(envLoginFor('admin', { ...base, GNOSIS_ECHO_ACCOUNT_ADMIN_LOGIN_URL: '//evil.test/x' }).loginUrl, undefined);
  assert.equal(envLoginFor('admin', { ...base, GNOSIS_ECHO_ACCOUNT_ADMIN_LOGIN_URL: 'javascript:alert(1)' }).loginUrl, undefined);
});

test('envLoginFor: _COOKIES は「名前=値; 名前=値」で読み、名前に使えない文字・= の無いものは捨てる', async () => {
  const { parseEnvCookies } = await import('../dist/index.js');
  assert.deepEqual(parseEnvCookies('tenant=acme; wd_device_id=abc=1;bad name=x; noeq; tenant=dup'), [
    { name: 'tenant', value: 'acme' },
    { name: 'wd_device_id', value: 'abc=1' },
  ]);
  assert.deepEqual(parseEnvCookies(undefined), []);
  const env = {
    GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: 'a@example.test',
    GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD: 'pw',
    GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: 'https://app.example.test',
    GNOSIS_ECHO_ACCOUNT_ADMIN_COOKIES: 'tenant=acme',
  };
  assert.deepEqual(envLoginFor('admin', env).cookies, [{ name: 'tenant', value: 'acme' }]);
  // Cookie だけではログインの値にならない
  assert.equal(envLoginFor('viewer', { GNOSIS_ECHO_ACCOUNT_VIEWER_COOKIES: 'a=1' }), null);
});
