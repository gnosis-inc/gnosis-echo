import test from 'node:test';
import assert from 'node:assert/strict';
import { checkServer, FEATURES, mailInboxProblem, mailMessageListProblem } from '../dist/index.js';

const inbox = { address: 'abcdefgh2345@mail.example.test', code: 'abcdefgh2345', domain: 'mail.example.test', retentionDays: 7, limits: { messages: 1000, bytes: 0 }, usage: { month: '2026-12', messages: 2, bytes: 4096, dropped: 0 } };
const msg = (id, receivedAt) => ({ id, to: 'abcdefgh2345+signup@mail.example.test', from: 'no-reply@app.example', subject: '招待', text: 'コード 123456', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, size: 2048, receivedAt, expiresAt: '2026-12-17T00:00:00.000Z' });

test('受信箱の形: アドレスは <code>@<domain>、保存は 1〜7 日、量は数', () => {
  assert.ok(FEATURES.includes('mail'));
  assert.equal(mailInboxProblem(inbox), null);
  for (const patch of [{ address: 'other@mail.example.test' }, { code: 'ABC' }, { domain: 'localhost' }, { retentionDays: 8 }, { retentionDays: 0 }, { limits: { messages: -1, bytes: 0 } }, { usage: { ...inbox.usage, month: '2026-12-01' } }]) {
    assert.ok(mailInboxProblem({ ...inbox, ...patch }), JSON.stringify(patch));
  }
});

test('一覧の形: 古い順（同じ時刻は id 順）、形の崩れた 1 通は拒否', () => {
  const a = msg('a1', '2026-12-10T00:00:00.000001Z'), b = msg('b2', '2026-12-10T00:00:00.000001Z'), c = msg('c3', '2026-12-10T00:00:01Z');
  assert.equal(mailMessageListProblem({ items: [a, b, c], dropped: 0 }), null);
  assert.ok(mailMessageListProblem({ items: [b, a], dropped: 0 }));
  assert.ok(mailMessageListProblem({ items: [c, a], dropped: 0 }));
  assert.ok(mailMessageListProblem({ items: [a], dropped: -1 }));
  assert.ok(mailMessageListProblem({ items: [{ ...a, auth: {} }], dropped: 0 }));
  assert.ok(mailMessageListProblem({ items: [{ ...a, receivedAt: 'yesterday' }], dropped: 0 }));
  assert.ok(mailMessageListProblem({ items: [a, b], dropped: 0 }, 1));
});

// メモリ上の小さなサーバー。breaks で 1 か所ずつ約束を破らせ、適合テストが見つけることを確かめる
function server(breaks = '') {
  const items = [msg('m1', '2026-12-10T00:00:00Z')];
  const send = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return async (url, init = {}) => {
    const u = new URL(url), auth = new Headers(init.headers).get('authorization');
    const user = auth === 'Bearer member' ? 'member' : auth === 'Bearer other' ? 'other' : null;
    if (u.pathname === '/.well-known/gnosis-echo') return send(200, { protocol: 1, features: ['mail'] });
    if (u.pathname === '/health') return send(200, { ok: true });
    if (!user) return send(401, { error: 'unauthorized' });
    if (u.pathname === '/v1/me') return send(200, { sub: user });
    const m = /^\/v1\/workspaces\/([^/]+)\/mail\/(inbox|messages)(?:\/([^/]+))?$/.exec(u.pathname);
    if (!m || user !== 'member' || !['org_paid', 'org_free'].includes(m[1])) return send(404, { error: 'not_found' });
    if (init.method === 'DELETE') return send(404, { error: 'not_found' });
    if (m[1] === 'org_free' && breaks !== 'contract') return send(403, { error: 'not_available', detail: 'no_contract' });
    if (m[2] === 'inbox') return send(200, breaks === 'inbox' ? { ...inbox, address: 'x@y.test' } : inbox);
    const since = u.searchParams.get('since'), limit = u.searchParams.get('limit');
    if ((since && !Number.isFinite(Date.parse(since))) || (limit && !(Number(limit) >= 1 && Number(limit) <= 200))) return send(400, { error: 'bad_request' });
    const after = since ? items.filter((x) => Date.parse(x.receivedAt) > Date.parse(since) || breaks === 'since') : items;
    return send(200, { items: after, dropped: 0 });
  };
}
const run = (breaks) => checkServer({ url: 'http://echo.test', token: 'member', otherToken: 'other', mail: { workspace: 'org_paid', unsubscribedWorkspace: 'org_free' }, fetch: server(breaks) });

test('約束どおりのサーバーは mail の検査を全部通る', async () => {
  const mail = (await run('')).filter((r) => r.id.startsWith('mail.'));
  assert.ok(mail.length >= 9);
  assert.deepEqual(mail.filter((r) => !r.ok).map((r) => r.id), []);
  assert.ok(!mail.some((r) => r.skipped));
});

test('受信箱の形・since・契約の確かめを破ると、その検査が落ちる', async () => {
  for (const [breaks, id] of [['inbox', 'mail.inbox'], ['since', 'mail.messages.since'], ['contract', 'mail.no-contract.inbox']]) {
    const failed = (await run(breaks)).filter((r) => !r.ok).map((r) => r.id);
    assert.ok(failed.includes(id), `${breaks}: ${failed.join(', ')}`);
  }
});

test('mail を申告していない・mail を渡していないときは飛ばす', async () => {
  const r = await checkServer({ url: 'http://echo.test', token: 'member', fetch: server('') });
  assert.ok(r.find((x) => x.id === 'mail')?.skipped);
});
