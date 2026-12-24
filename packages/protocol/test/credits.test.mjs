// credits の本文の検査（GET /v1/workspaces/<id>/credits）と、適合テストの credits の検査
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkServer, creditsProblem, FEATURES, NO_CREDITS } from '../dist/index.js';

const ok = {
  available: 820.5,
  overdraft: 0,
  grants: [
    { source: 'trial', amount: 900, remaining: 120.5, grantedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', note: 'お試し' },
    { source: 'campaign', amount: 700, remaining: 700, grantedAt: '2026-12-02T00:00:00Z' },
  ],
  usage: { month: '2026-12', features: { ai: 779.5 } },
};

test('サーバーの返す形を受ける', () => {
  assert.ok(FEATURES.includes('credits'));
  assert.equal(NO_CREDITS, 'no_credits');
  assert.equal(creditsProblem(ok), null);
  assert.equal(creditsProblem({ available: -12, overdraft: 12, grants: [], usage: { month: '2026-12', features: {} } }), null);
  // 出どころが増えても読める
  assert.equal(creditsProblem({ ...ok, grants: [{ ...ok.grants[1], source: 'referral' }] }), null);
});

test('形の違う本文は何が違うかを返す', () => {
  for (const bad of [
    null,
    [],
    { ...ok, available: '820' },
    { ...ok, overdraft: -1 },
    { ...ok, grants: null },
    { ...ok, grants: [{ ...ok.grants[0], source: '' }] },
    { ...ok, grants: [{ ...ok.grants[0], remaining: -1 }] },
    { ...ok, grants: [{ ...ok.grants[0], grantedAt: 'someday' }] },
    { ...ok, grants: [{ ...ok.grants[0], expiresAt: 'later' }] },
    { ...ok, usage: { month: '2026-1', features: {} } },
    { ...ok, usage: { month: '2026-12', features: null } },
    { ...ok, usage: { month: '2026-12', features: { ai: '1' } } },
  ]) {
    assert.notEqual(creditsProblem(bad), null, JSON.stringify(bad));
  }
});

function server(body = ok) {
  const users = { owner: 'user-a', outsider: 'user-c' };
  const send = (status, b) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  return async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === '/.well-known/gnosis-echo') return send(200, { protocol: 1, features: ['credits'] });
    if (path === '/health') return send(200, {});
    const sub = users[new Headers(init.headers).get('authorization')?.replace('Bearer ', '')];
    if (!sub) return send(401, { error: 'unauthorized' });
    if (path === '/v1/me') return send(200, { sub });
    if (path === '/v1/workspaces/org_check/credits' && sub === 'user-a') return send(200, body);
    return send(404, { error: 'not_found' });
  };
}

const credits = (results) => results.filter((r) => r.id.startsWith('credits'));

test('適合テスト: 申告していて workspace があれば、読めることと所属していない人に 404 を確かめる', async () => {
  const good = credits(await checkServer({ url: 'https://s.test', token: 'owner', otherToken: 'outsider', workspace: 'org_check', fetch: server() }));
  assert.deepEqual(good.map((r) => [r.id, r.ok]), [['credits.get', true], ['credits.isolation', true]]);
  const bad = credits(await checkServer({ url: 'https://s.test', token: 'owner', workspace: 'org_check', fetch: server({ ...ok, usage: null }) }));
  assert.equal(bad.find((r) => r.id === 'credits.get')?.ok, false);
  const none = credits(await checkServer({ url: 'https://s.test', token: 'owner', fetch: server() }));
  assert.deepEqual(none.map((r) => [r.id, r.skipped]), [['credits', true]]);
});
