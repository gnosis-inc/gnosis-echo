// 設定 → プラン（#1191）。サーバーは偽物の fetch
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BillingService, stripePageUrl, type BillingDeps } from './billing.ts';

const STATUS = {
  plan: null,
  status: 'none',
  active: false,
  customer: false,
  canManage: true,
  plans: [{ id: 'team', name: 'Team', features: ['storage', 'mail'], price: { amount: 5000, currency: 'jpy', interval: 'month' } }],
};

function setup(o: { token?: string | null; workspace?: string | null; reply?: (url: string, method: string, body?: string) => { status: number; body: unknown } } = {}) {
  const calls: Array<{ url: string; method: string; auth?: string; body?: string }> = [];
  const opened: string[] = [];
  const deps: BillingDeps = {
    server: () => 'https://server.example.test/',
    token: async () => (o.token === undefined ? 'tok' : o.token),
    workspaces: async () =>
      o.workspace === null ? { items: [], current: null } : { items: [{ id: 'org_a', name: 'A' }, { id: 'org_b', name: 'B' }], current: o.workspace ?? 'org_a' },
    fetch: async (url, init) => {
      calls.push({ url, method: init.method ?? 'GET', auth: init.headers.Authorization, body: init.body });
      const r = o.reply?.(url, init.method ?? 'GET', init.body) ?? { status: 200, body: STATUS };
      return { ok: r.status < 400, status: r.status, json: async () => r.body };
    },
    openExternal: async (url) => {
      opened.push(url);
    },
  };
  return { svc: new BillingService(deps), calls, opened };
}

test('今のワークスペースのプランをサーバーで読む', async () => {
  const { svc, calls } = setup();
  const v = await svc.status();
  assert.equal(v.workspace, 'org_a');
  assert.deepEqual(v.workspaces, [{ id: 'org_a', name: 'A' }, { id: 'org_b', name: 'B' }]);
  assert.deepEqual(v.billing, STATUS);
  assert.equal(calls[0].url, 'https://server.example.test/v1/workspaces/org_a/billing');
  assert.equal(calls[0].auth, 'Bearer tok');
});

test('サインインしていない・ワークスペースが無い・サーバーが対応していない', async () => {
  assert.deepEqual(await setup({ token: null }).svc.status(), { signedIn: false, workspace: null, workspaces: [], billing: null, credits: null });
  assert.deepEqual(await setup({ workspace: null }).svc.status(), { signedIn: true, workspace: null, workspaces: [], billing: null, credits: null });
  const none = await setup({ reply: () => ({ status: 404, body: { error: 'not_found' } }) }).svc.status();
  assert.equal(none.billing, null);
  assert.equal(none.error, undefined);
  const broken = await setup({ reply: () => ({ status: 200, body: { plan: 1 } }) }).svc.status();
  assert.equal(broken.billing, null);
  assert.ok(broken.error);
});

test('プランを変える: サーバーが返した Stripe の画面を既定のブラウザで開く', async () => {
  const { svc, calls, opened } = setup({ reply: () => ({ status: 200, body: { kind: 'checkout', url: 'https://checkout.stripe.com/c/pay/cs_test_1' } }) });
  assert.equal(await svc.checkout('org_a', 'team'), 'checkout');
  assert.deepEqual(opened, ['https://checkout.stripe.com/c/pay/cs_test_1']);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://server.example.test/v1/workspaces/org_a/billing/checkout');
  assert.deepEqual(JSON.parse(calls[0].body ?? ''), { plan: 'team' });
});

test('Stripe の画面でない URL は開かない', async () => {
  for (const url of ['http://checkout.stripe.com/x', 'https://checkout.stripe.com.evil.test/x', 'https://evil.test/', 'javascript:alert(1)', 'https://u:p@billing.stripe.com/']) {
    const { svc, opened } = setup({ reply: () => ({ status: 200, body: { kind: 'portal', url } }) });
    await assert.rejects(svc.checkout('org_a', 'team'));
    assert.deepEqual(opened, [], url);
  }
  assert.equal(stripePageUrl('https://billing.stripe.com/p/session/test_1'), 'https://billing.stripe.com/p/session/test_1');
});

test('管理者でない・支払いを始めていないは、次にできることが分かる文にする', async () => {
  const notAdmin = setup({ reply: () => ({ status: 403, body: { error: 'forbidden', detail: 'not_admin' } }) });
  await assert.rejects(notAdmin.svc.checkout('org_a', 'team'), /管理者/);
  assert.deepEqual(notAdmin.opened, []);
  await assert.rejects(setup({ reply: () => ({ status: 403, body: { error: 'not_available', detail: 'no_customer' } }) }).svc.portal('org_a'), /支払いを始めていません/);
  await assert.rejects(setup().svc.checkout('org_a', '../x'));
  await assert.rejects(setup({ token: null }).svc.portal('org_a'), /サインイン/);
});

test('画面で見ていたワークスペースを対象にする（メールの受信口から来たときなど）。所属していなければ操作しない', async () => {
  const { svc, calls, opened } = setup({ reply: (url) => (url.endsWith('/billing') ? { status: 200, body: STATUS } : { status: 200, body: { kind: 'checkout', url: 'https://checkout.stripe.com/c/pay/cs_test_1' } }) });
  assert.equal((await svc.status('org_b')).workspace, 'org_b');
  assert.equal((await svc.status('org_gone')).workspace, 'org_a');
  await svc.checkout('org_b', 'team');
  assert.equal(calls.at(-1)?.url, 'https://server.example.test/v1/workspaces/org_b/billing/checkout');
  await assert.rejects(svc.checkout('org_gone', 'team'), /ワークスペースに入っていません/);
  await assert.rejects(svc.portal(undefined), /ワークスペースに入っていません/);
  assert.equal(opened.length, 1);
});

const CREDITS = {
  available: 820,
  overdraft: 0,
  grants: [{ source: 'trial', amount: 900, remaining: 820, grantedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z' }],
  usage: { month: '2026-12', features: { ai: 80 } },
};

/** credits を申告するサーバー。credits の返事は reply で差し替える */
const creditsServer = (credits: (url: string) => { status: number; body: unknown } = () => ({ status: 200, body: CREDITS }), features = ['workspaces', 'billing', 'credits']) => (url: string) =>
  url.endsWith('/.well-known/gnosis-echo') ? { status: 200, body: { protocol: 1, features } } : url.endsWith('/credits') ? credits(url) : { status: 200, body: STATUS };

test('クレジット: サーバーが credits を申告していれば、見ているワークスペースの残りと内訳を読む', async () => {
  const { svc, calls } = setup({ reply: creditsServer() });
  const v = await svc.status('org_b');
  assert.deepEqual(v.credits, CREDITS);
  assert.deepEqual(v.billing, STATUS);
  const read = calls.find((c) => c.url.endsWith('/credits'));
  assert.equal(read?.url, 'https://server.example.test/v1/workspaces/org_b/credits');
  assert.equal(read?.auth, 'Bearer tok');
  // 申告にはトークンを付けない。続けて読んでも申告は読み直さない
  assert.equal(calls.find((c) => c.url.endsWith('/.well-known/gnosis-echo'))?.auth, undefined);
  await svc.status('org_b');
  assert.equal(calls.filter((c) => c.url.endsWith('/.well-known/gnosis-echo')).length, 1);
});

test('クレジット: 申告の無いサーバー（自前のサーバー）では読まず、欄を出さない', async () => {
  const { svc, calls } = setup({ reply: creditsServer(undefined, ['workspaces', 'billing']) });
  const v = await svc.status();
  assert.equal(v.credits, null);
  assert.equal(v.creditsError, undefined);
  assert.ok(!calls.some((c) => c.url.endsWith('/credits')));
  const broken = await setup({ reply: (url) => (url.endsWith('/.well-known/gnosis-echo') ? { status: 500, body: null } : { status: 200, body: STATUS }) }).svc.status();
  assert.equal(broken.credits, null);
  assert.equal(broken.creditsError, undefined);
});

test('クレジット: 読めない・形が違うときはプランの表示を壊さずに理由を返す', async () => {
  const bad = await setup({ reply: creditsServer(() => ({ status: 200, body: { available: '820' } })) }).svc.status();
  assert.equal(bad.credits, null);
  assert.ok(bad.creditsError);
  assert.deepEqual(bad.billing, STATUS);
  const down = await setup({ reply: creditsServer(() => ({ status: 500, body: { error: 'internal' } })) }).svc.status();
  assert.match(down.creditsError ?? '', /500/);
  assert.deepEqual(down.billing, STATUS);
});
