import test from 'node:test';
import assert from 'node:assert/strict';
import { startRunner, resultOf, heartbeatOf, serverClient } from './src/runner/runner.mjs';
import { codexWindows, claudeWindows, windowOf, measureAll } from './src/runner/quota.mjs';

const target = { forge: 'github', host: 'github.com', project: 'example/widget' };
const head = 'a'.repeat(40);
const measured = (used) => ({ state: 'measured', usedPercent: used, windowDurationMins: 10080, resetsAt: '2030-01-01T00:00:00.000Z' });

/** 中継所の代わり。札 1 枚と受け手を覚え、呼ばれた順を残す */
function fakeServer({ jobs = [], leaseStatus = 200, failResult = false } = {}) {
  const calls = [];
  const state = { jobs: jobs.map((j) => ({ id: j, state: 'queued', requiredAI: ['claude'], ...target, number: 7, head })) };
  const call = async (method, path, body) => {
    calls.push([method, path.replace(/[0-9a-f-]{8,}/g, ':id'), body]);
    if (method === 'POST' && path === '/runners') return { id: 'r1', owner: 'me', hostId: body.hostId };
    if (path.endsWith('/heartbeat')) return { id: 'r1', owner: 'me', heartbeat: body, receivedAt: new Date().toISOString() };
    if (method === 'GET' && path === '/jobs') return { items: state.jobs };
    const job = state.jobs.find((j) => path.startsWith(`/jobs/${j.id}`));
    if (path.endsWith('/lease')) {
      if (leaseStatus !== 200) throw Object.assign(new Error('x'), { status: leaseStatus });
      job.state = 'leased';
      return { id: 'L1', runnerId: body.runnerId, expiresAt: new Date(Date.now() + 1_200_000).toISOString() };
    }
    if (path.endsWith('/start')) { job.state = 'running'; return job; }
    if (path.endsWith('/result')) { if (failResult) throw Object.assign(new Error('x'), { status: 412 }); job.state = 'done'; job.result = body.result; return job; }
    if (path.endsWith('/lease/return')) { job.state = body.reason === 'failed' ? 'queued' : 'queued'; job.returned = body.reason; return job; }
    if (path.endsWith('/lease/renew')) return { id: 'L1' };
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { call, calls, state };
}

const measure = async (ais) => ais.map((ai) => ({ ai, measuredAt: new Date().toISOString(), short: { state: 'unmeasurable' }, long: measured(20) }));
const settings = { targets: [target], ai: ['claude'], minRemainingPercent: 30, concurrency: 1, schedule: null };
/** 1 回目の待ちで止める（心拍 1 回分だけ回す） */
const once = (stop) => async () => { await new Promise((r) => setImmediate(r)); stop(); };

test('受け手は登録 → 心拍 → 自分に来る札を借りて回し、要約だけを返す', async () => {
  const server = fakeServer({ jobs: ['j1'] });
  const reviewed = [];
  let r;
  r = startRunner({ call: server.call, hostId: 'host-1', settings, measure, sleep: once(() => r.stop()),
    review: async (job, { renew }) => { reviewed.push(job.id); await renew(); return { level: 1, mustFix: ['x'], merged: false, called: ['security', 'ux'], skipped: ['billing'], calls: [{ ai: 'claude', turns: 2, inputTokens: 9, outputTokens: 1, durationMs: 5, costUsd: null }, { ai: 'openai', turns: 1, inputTokens: 1, outputTokens: 1, durationMs: 1, costUsd: null }] }; } });
  await new Promise((res) => setTimeout(res, 50));
  await r.stop();
  assert.deepEqual(reviewed, ['j1']);
  const job = server.state.jobs[0];
  assert.equal(job.state, 'done');
  assert.deepEqual(job.result, { risk: 1, mustFix: 1, merged: false, called: ['security', 'ux'], notCalled: ['billing'], calls: [{ ai: 'claude', turns: 2, inputTokens: 9, outputTokens: 1, durationMs: 5, costUsd: null }] });
  const order = server.calls.map(([m, p]) => `${m} ${p}`);
  assert.deepEqual(order.slice(0, 3), ['POST /runners', 'POST /runners/r1/heartbeat', 'GET /jobs']);
  assert.ok(order.includes('POST /jobs/j1/lease/renew'), 'コメント・マージの前に延長する');
  // 最後は参加 OFF の心拍（手持ちの札を返す）
  assert.equal(server.calls.at(-1)[2].enabled, false);
  // 中継所に送ったものに、本文・差分・トークンの欄は無い
  for (const [, , body] of server.calls) assert.ok(!/"(token|diff|prompt|body|comment|answer)"\s*:/i.test(JSON.stringify(body ?? {})));
});

test('選ばれていない（412）札は回さない。要る AI を持たない・届かない先の札は借りに行かない', async () => {
  for (const [server, patch] of [
    [fakeServer({ jobs: ['j1'], leaseStatus: 412 }), {}],
    [fakeServer({ jobs: ['j1'] }), { ai: [] }],
    [fakeServer({ jobs: ['j1'] }), { targets: [{ ...target, project: 'other/repo' }] }],
  ]) {
    let r;
    const reviewed = [];
    r = startRunner({ call: server.call, hostId: 'h', settings: { ...settings, ...patch }, measure, sleep: once(() => r.stop()), review: async (j) => { reviewed.push(j.id); return { level: 0 }; } });
    await new Promise((res) => setTimeout(res, 30));
    await r.stop();
    assert.deepEqual(reviewed, []);
  }
});

test('回せなかった札は failed で返す（中継所が 2 回で failed にする）', async () => {
  const server = fakeServer({ jobs: ['j1'] });
  let r;
  r = startRunner({ call: server.call, hostId: 'h', settings, measure, sleep: once(() => r.stop()), review: async () => { throw new Error('forge 401'); } });
  await new Promise((res) => setTimeout(res, 30));
  await r.stop();
  assert.equal(server.state.jobs[0].returned, 'failed');
});

test('心拍の形と結果の要約は protocol の検査を通る', async () => {
  const { codeReviewRequestProblem } = await import('../protocol/dist/index.js').catch(() => ({}));
  if (!codeReviewRequestProblem) return;
  const hb = heartbeatOf(settings, await measure(['claude', 'codex']));
  assert.equal(codeReviewRequestProblem('heartbeat', hb), null);
  assert.equal(codeReviewRequestProblem('result', { leaseId: 'L1', result: resultOf({ level: 2, mustFix: [], merged: false, called: ['a'], skipped: ['a', 'b'], calls: [] }) }), null);
});

test('枠: 期間で短い・長いを見分け、窓 1 つなら短い窓は測れない。過ぎたリセット・範囲外・欠けは測れない', () => {
  const now = Date.parse('2026-11-09T00:00:00Z');
  const future = now / 1000 + 3600;
  assert.deepEqual(codexWindows({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: future }, secondary: { usedPercent: 90, windowDurationMins: 300, resetsAt: future } } }, now).short.usedPercent, 90);
  assert.equal(codexWindows({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: future }, secondary: null } }, now).short.state, 'unmeasurable');
  assert.equal(codexWindows({ rateLimitsByLimitId: { codex: { primary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: future } }, other: { primary: { usedPercent: 99, windowDurationMins: 10080, resetsAt: future } } } }, now).long.usedPercent, 1);
  assert.equal(codexWindows(null, now).long.state, 'unmeasurable');
  for (const w of [{ usedPercent: 10, windowDurationMins: 300, resetsAtMs: now - 1 }, { usedPercent: 101, windowDurationMins: 300, resetsAtMs: now + 1 }, { usedPercent: null, windowDurationMins: 300, resetsAtMs: now + 1 }]) assert.equal(windowOf(w, now).state, 'unmeasurable');
  const c = claudeWindows({ rate_limits: { limits: [{ kind: 'weekly_all', group: 'weekly', percent: 70, resets_at: '2026-11-12T00:00:00Z' }, { kind: 'weekly_scoped', group: 'weekly', percent: 95, resets_at: '2026-11-12T00:00:00Z' }] } }, now);
  assert.equal(c.long.usedPercent, 95, '週の窓は一番余裕の少ないもの');
  assert.equal(c.short.state, 'unmeasurable', 'session の行が無ければ測れない');
});

test('拒否されている AI は心拍に載せない', async () => {
  const ai = await measureAll(['claude', 'codex'], { measure: { claude: async () => ({ rejected: true }), codex: async () => ({ short: { state: 'unmeasurable' }, long: measured(10) }) } });
  assert.deepEqual(ai.map((a) => a.ai), ['codex']);
});

test('中継所の口は決めた origin にだけ、リダイレクトせずに送る', async () => {
  const seen = [];
  const call = serverClient({ base: 'https://api.example.com', workspace: 'w/1', token: async () => 't', fetchFn: async (url, init) => { seen.push([String(url), init.redirect, init.headers.authorization]); return new Response('{"items":[]}', { status: 200 }); } });
  await call('GET', '/jobs');
  assert.deepEqual(seen, [['https://api.example.com/v1/workspaces/w%2F1/code-review/jobs', 'error', 'Bearer t']]);
  const bad = serverClient({ base: 'https://api.example.com', workspace: 'w', token: async () => 't', fetchFn: async () => new Response('{"error":"conflict"}', { status: 412 }) });
  await assert.rejects(bad('POST', '/jobs/x/lease', {}), (e) => e.status === 412 && e.code === 'conflict');
});

test('心拍の間隔は protocol と同じ', async () => {
  const p = await import('../protocol/dist/index.js').catch(() => null);
  if (!p) return;
  const src = (await import('node:fs')).readFileSync(new URL('./src/runner/runner.mjs', import.meta.url), 'utf8');
  assert.match(src, new RegExp(`CODE_REVIEW_HEARTBEAT_MS = ${p.CODE_REVIEW_HEARTBEAT_MS.toLocaleString('en-US').replace(/,/g, '_')}`));
});

test('受け手の設定: 中継所は https・repo は手元の絶対パス・codex は明示したときだけ・知らない項目は断る', async () => {
  const { parseSettings } = await import('./src/runner/settings.mjs');
  const ok = { server: 'https://api.example.com/x', workspace: 'w1', repos: [{ forge: 'github', host: 'github.com', project: 'example/widget', path: '/work/widget' }] };
  const s = parseSettings(ok);
  assert.equal(s.server, 'https://api.example.com');
  assert.deepEqual(s.ai, ['claude']);
  assert.deepEqual(s.targets, [{ forge: 'github', host: 'github.com', project: 'example/widget' }]);
  for (const bad of [
    { ...ok, server: 'http://api.example.com' },
    { ...ok, server: 'https://u:p@api.example.com' },
    { ...ok, repos: [{ ...ok.repos[0], path: 'relative' }] },
    { ...ok, ai: ['codex'] },
    { ...ok, concurrency: 2 },
    { ...ok, token: 'x' },
    { ...ok, repos: [] },
  ]) assert.throws(() => parseSettings(bad), /runner.json/);
  assert.deepEqual(parseSettings({ ...ok, ai: ['claude', 'codex'], allowCodexForOthers: true }).ai, ['claude', 'codex']);
});

test('札の MR の URL', async () => {
  const { refOf, launchdPlist } = await import('./src/runner/cli.mjs');
  assert.equal(refOf({ forge: 'github', host: 'github.com', project: 'a/b', number: 7 }), 'https://github.com/a/b/pull/7');
  assert.equal(refOf({ forge: 'gitlab', host: 'gitlab.example.com', project: 'g/s/p', number: 3 }), 'https://gitlab.example.com/g/s/p/-/merge_requests/3');
  assert.match(launchdPlist({ bin: '/usr/local/bin/gnosis-echo', logDir: '/tmp/x' }), /<string>runner<\/string><string>start<\/string>/);
});

test('--wait は札（forge・番号・head・要る AI だけ）を出し、受け手が回し終えるまで待つ', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const path = await import('node:path');
  const { waitForReview, describe } = await import('./src/runner/wait.mjs');
  const root = mkdtempSync(path.join(os.tmpdir(), 'echo-wait-'));
  const dir = mkdtempSync(path.join(os.tmpdir(), 'echo-wait-home-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); });
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/example/widget.git'], { cwd: root });
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'runner.json'), JSON.stringify({ server: 'https://relay.example', workspace: 'w', repos: [{ forge: 'github', host: 'github.com', project: 'example/widget', path: root }] }));
  const sent = [];
  let polls = 0;
  const call = async (method, p, body) => {
    sent.push([method, p, body]);
    if (method === 'POST') return { id: 'j1', state: 'queued', failures: 0 };
    polls++;
    return polls < 2 ? { id: 'j1', state: 'running', failures: 0 } : { id: 'j1', state: 'done', failures: 0, result: { risk: 1, mustFix: 0, merged: false, called: ['security'], notCalled: [], calls: [{ ai: 'claude', turns: 1, inputTokens: 100, outputTokens: 20, durationMs: 1, costUsd: null }] } };
  };
  t.mock.method(console, 'error', () => {});
  const logs = [];
  t.mock.method(console, 'log', (l) => logs.push(l));
  const job = await waitForReview(['https://github.com/example/widget/pull/7'], { root, dir, call, head: 'c'.repeat(40), sleep: async () => {} });
  assert.equal(job.state, 'done');
  assert.deepEqual(sent[0], ['POST', '/jobs', { forge: 'github', host: 'github.com', project: 'example/widget', number: 7, head: 'c'.repeat(40), requiredAI: ['claude'] }]);
  assert.match(logs[0], /リスク 1・必ず直すもの 0 件・マージしていない.*120 トークン/);
  assert.match(describe({ state: 'failed', failures: 2 }), /failed/);
  await assert.rejects(waitForReview(['https://github.com/other/repo/pull/7'], { root, dir, call, head: 'c'.repeat(40), sleep: async () => {} }), /一致しません/);
  process.exitCode = 0;
});
