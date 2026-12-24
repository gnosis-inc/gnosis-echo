import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameNotResolved, warmupTarget } from '../dist/index.js';

const nodeNameError = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND x.invalid'), { code: 'ENOTFOUND' }) });

test('名前が引けない失敗を見分ける（Node の fetch と Chromium の net.fetch）', () => {
  assert.equal(nameNotResolved(nodeNameError()), true);
  assert.equal(nameNotResolved(new Error('net::ERR_NAME_NOT_RESOLVED')), true);
  assert.equal(nameNotResolved(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })), false);
  assert.equal(nameNotResolved(new Error('net::ERR_CONNECTION_REFUSED')), false);
  assert.equal(nameNotResolved(undefined), false);
});

test('名前が引けないときは、上限まで待たずに短く待ち直してから返す（プロキシや VPN の先は、待っても変わらない）', async () => {
  const logs = [];
  let calls = 0;
  const started = Date.now();
  const r = await warmupTarget('http://x.invalid/', { deadlineMs: 60_000, nameGraceMs: 2_500, onLog: (m) => logs.push(m), fetch: async () => { calls++; throw nodeNameError(); } });
  assert.equal(r.ok, false);
  assert.equal(calls, 2);
  assert.ok(Date.now() - started < 5_000);
  assert.match(logs.at(-1), /x\.invalid/);
  assert.doesNotMatch(logs.at(-1), /秒待っても|did not respond/);
});

test('名前が遅れて引けるようになれば、そのまま起こせる（作りたてのプレビュー環境）', async () => {
  let calls = 0;
  const r = await warmupTarget('http://preview.test/', { nameGraceMs: 10_000, fetch: async () => { calls++; if (calls === 1) throw nodeNameError(); return { status: 200, body: null }; } });
  assert.equal(r.ok, true);
  assert.equal(calls, 2);
});

test('名前の失敗の数え方は、応答が返ったら一から数え直す（起動中に名前が一時的に引けなくなっても切り上げない）', async () => {
  const replies = ['name', 503, 'name', 200];
  let calls = 0;
  const r = await warmupTarget('http://booting.test/', { nameGraceMs: 3_000, fetch: async () => {
    const next = replies[calls++];
    if (next === 'name') throw nodeNameError();
    return { status: next, body: null };
  } });
  assert.equal(r.ok, true);
  assert.equal(calls, 4);
});

test('つながらないだけなら今までどおり待つ（寝ている検証環境）', async () => {
  const logs = [];
  let calls = 0;
  const r = await warmupTarget('http://127.0.0.1:9/', { deadlineMs: 2_500, onLog: (m) => logs.push(m), fetch: async () => { calls++; throw new Error('net::ERR_CONNECTION_REFUSED'); } });
  assert.equal(r.ok, false);
  assert.equal(calls, 2);
  assert.equal(logs.length, 2);
});

test('渡された送り方で応答を確かめる', async () => {
  const sent = [];
  const r = await warmupTarget('http://target.test/', { fetch: async (url, init) => { sent.push([url, init.redirect]); return { status: 401, body: null }; } });
  assert.equal(r.ok, true);
  assert.deepEqual(sent, [['http://target.test/', 'follow']]);
});

test('Node の fetch の、名前が引けない失敗も見分ける', { timeout: 30_000 }, async () => {
  const logs = [];
  const r = await warmupTarget('http://echo-warmup-check.invalid/', { deadlineMs: 25_000, nameGraceMs: 1, onLog: (m) => logs.push(m) });
  assert.equal(r.ok, false);
  assert.ok(r.waitedMs < 20_000, `${r.waitedMs}ms`);
  assert.equal(logs.length, 1);
});
