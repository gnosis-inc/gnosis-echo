// watch（変更の前・最中・後に要求を送り続けて合否を出す）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRecord, classify, expandEnv, judge, parsePhaseOutput, parseWatchPlan, percentile, PhaseTracker, renderRecord, summarize, summarizeE2e, verdictExitCode } from '../dist/watch.js';
import { buildHeaders, runWatch } from '../dist/watch-run.js';

const PLAN = `
name: deploy
baseUrl: https://app.example.test
rate: 2
headers:
  User-Agent: echo-watch/1
  Cookie: { valueFrom: WATCH_COOKIE }
requests:
  - { name: top, path: /login, expect: [200, 302], auth: false }
  - { name: list, method: post, path: /api/list, body: { limit: 5 } }
phase:
  command: [node, state.js]
  done: [current]
  failed: [failed, rolled_back]
stop: { afterSeconds: 10, waitStartSeconds: 100, maxChangeSeconds: 100 }
criteria:
  maxErrors: { before: 0, during: 1, after: 0 }
  minRequests: 1
  duringP95MsMax: 1000
  afterP95: { ratioMax: 1.5, slackMs: 100, baselineMinRequests: 3, fallbackMsMax: 800 }
  e2e: { minTests: 1 }
`;

test('parseWatchPlan: 既定値を埋め、形の違いは送る前に止める', () => {
  const p = parseWatchPlan(PLAN, 'x');
  assert.equal(p.name, 'deploy');
  assert.equal(p.rate, 2);
  assert.deepEqual(p.requests[1], { name: 'list', method: 'POST', path: '/api/list', expect: [200], body: { limit: 5 }, auth: true });
  assert.equal(p.requests[0].auth, false);
  assert.deepEqual(p.criteria.maxErrors, { before: 0, during: 1, after: 0 });
  assert.deepEqual(p.criteria.minRequests, { before: 1, during: 1, after: 1 });
  assert.deepEqual(p.headers.Cookie, { valueFrom: 'WATCH_COOKIE' });
  assert.equal(p.phase.everySeconds, 5);
  // 別のサイトは指せない（秘密のヘッダーが出ていかないように）
  assert.throws(() => parseWatchPlan(PLAN.replace('path: /api/list', 'path: //evil.test/x'), 'x'), /path/);
  assert.throws(() => parseWatchPlan(PLAN.replace('path: /api/list', 'path: https://evil.test/x'), 'x'), /path/);
  assert.throws(() => parseWatchPlan(PLAN.replace('done: [current]', 'done: []'), 'x'), /phase.done/);
  assert.throws(() => parseWatchPlan(PLAN.replace('command: [node, state.js]', 'command: "node state.js"'), 'x'), /phase.command/);
  assert.throws(() => parseWatchPlan(PLAN.replace('name: list,', 'name: top,'), 'x'), /重なって|duplicate/i);
  assert.throws(() => parseWatchPlan(PLAN.replace('rate: 2', 'rate: 0'), 'x'), /rate/);
});

test('expandEnv: GNOSIS_ECHO_ENV_ の値だけを差し込む', () => {
  assert.equal(expandEnv('a-{{env.X}}-b', { GNOSIS_ECHO_ENV_X: '1' }), 'a-1-b');
  assert.throws(() => expandEnv('{{env.HOME}}', { HOME: '/root' }), /GNOSIS_ECHO_ENV_HOME/);
});

test('parsePhaseOutput: state は必須、null は「まだ何も無い」', () => {
  assert.deepEqual(parsePhaseOutput('{"state":"deploying","at":"2026-12-14T00:00:00Z","id":"abc","detail":{"m":1}}'), { state: 'deploying', at: '2026-12-14T00:00:00Z', id: 'abc', detail: { m: 1 } });
  assert.deepEqual(parsePhaseOutput('null'), { state: '' });
  assert.throws(() => parsePhaseOutput('{"at":"x"}'), /state/);
  assert.throws(() => parsePhaseOutput('not json'), /JSON/);
});

test('PhaseTracker: 変化で始まり、done・failed で終わる。途中から見始めたらその時刻を始まりに', () => {
  const ends = { done: ['current'], failed: ['failed'] };
  const a = new PhaseTracker(ends);
  a.observe({ state: 'current', at: '2026-12-14T00:00:00Z', id: 'old' }, 100);
  a.observe({ state: 'current', at: '2026-12-14T00:00:00Z', id: 'old' }, 105);
  assert.equal(a.startedAt, null);
  a.observe({ state: 'deploying', at: new Date(110_000).toISOString(), id: 'new' }, 111);
  assert.equal(a.startedAt, 110);
  a.observe({ state: 'current', at: new Date(150_000).toISOString(), id: 'new' }, 151);
  assert.equal(a.finishedAt, 150);
  assert.equal(a.final.id, 'new');
  assert.equal(a.events.length, 3);

  // 途中を見逃すほど速かった: 始まりは最後に変わっていなかった時刻
  const b = new PhaseTracker(ends);
  b.observe({ state: 'current', id: 'old' }, 100);
  b.observe({ state: 'current', id: 'old' }, 105);
  b.observe({ state: 'current', id: 'new' }, 110);
  assert.equal(b.startedAt, 105);
  assert.equal(b.finishedAt, 110);

  // 見始めたときに途中
  const c = new PhaseTracker(ends);
  c.observe({ state: 'deploying', at: new Date(90_000).toISOString() }, 100);
  assert.equal(c.startedAt, 90);
  c.observe({ state: 'failed' }, 120);
  assert.equal(c.finishedAt, 120);
});

test('classify・percentile・summarize: 区間ごとに数え、エラーの内訳を出す', () => {
  assert.equal(classify(302, [200, 302]), 'ok');
  assert.equal(classify(503, [200]), 'server_error');
  assert.equal(classify(429, [200]), 'rate_limited');
  assert.equal(classify(401, [200]), 'auth_error');
  assert.equal(classify(404, [200]), 'unexpected_status');
  assert.equal(classify(0, [200], 'timeout'), 'timeout');
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  const s = (sched, latencyMs, outcome = 'ok', status = 200, name = 'a') => ({ name, sched, latencyMs, status, outcome });
  const sum = summarize([s(1, 100), s(2, 200), s(10, 300), s(11, 0, 'server_error', 502), s(20, 150), s(21, null, 'rejected', 0, 'b')], 10, 15);
  assert.equal(sum.before.requests, 2);
  assert.equal(sum.during.requests, 2);
  assert.equal(sum.during.errors, 1);
  assert.deepEqual(sum.during.errorsByRequest, { 'a:502': 1 });
  assert.equal(sum.during.seconds, 5);
  assert.deepEqual(sum.after.errorsByKind, { rejected: 1 });
  assert.deepEqual(sum.after.errorsByRequest, { 'b:rejected': 1 });
  assert.equal(sum.afterVsBeforeP95, 0.75);
  // 始まりが取れていなければ全部「前」
  assert.equal(summarize([s(1, 1), s(100, 1)], null, null).before.requests, 2);
});

const watchResult = (over = {}) => ({
  plan: 'deploy', baseUrl: 'https://app.example.test', watchStartedAt: 0, watchStoppedAt: 100, stopReason: 'after_window_done',
  changeStartedAt: 10, changeFinishedAt: 20, initial: { state: 'current', id: 'old' }, final: { state: 'current', id: 'new' },
  events: [], phaseErrors: 0, authenticated: true, ratePerSecond: 2, timeoutSeconds: 10, requests: ['top', 'list'], sent: 10, ...over,
});
const e2eOk = summarizeE2e({ passed: 2, failed: 0, errored: 0, flaky: 0, cases: [{ caseId: 'a', status: 'passed' }, { caseId: 'b', status: 'passed' }] });
const okSamples = [1, 2, 3, 12, 25, 26].map((sched) => ({ name: 'top', sched, latencyMs: 100, status: 200, outcome: 'ok' }));

test('judge: 全部満たせば pass、どれか欠ければ fail、測れなければ inconclusive', () => {
  const plan = parseWatchPlan(PLAN, 'x');
  const load = summarize(okSamples, 10, 20);
  assert.equal(judge(plan, watchResult(), load, e2eOk).verdict, 'pass');
  // 後が遅い（前の p95 100 × 1.5 + 100 = 250 を超える）
  const slow = summarize([...okSamples.slice(0, 4), { ...okSamples[4], latencyMs: 400 }], 10, 20);
  const r = judge(plan, watchResult(), slow, e2eOk);
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.failedChecks, ['after_p95']);
  // 変更の終わりが取れない
  assert.equal(judge(plan, watchResult({ changeFinishedAt: null, final: null, stopReason: 'change_not_finished' }), load, e2eOk).verdict, 'inconclusive');
  // E2E が流れていない
  const noE2e = judge(plan, watchResult(), load, summarizeE2e(null, 'ログインできない'));
  assert.equal(noE2e.verdict, 'inconclusive');
  assert.match(noE2e.blockers.join(), /ログインできない/);
  // 秘密のヘッダーを付けられなかった
  assert.equal(judge(plan, watchResult({ authenticated: false }), load, e2eOk).verdict, 'inconclusive');
  // 変更そのものの失敗は、ほかが測れていなくても fail
  assert.equal(judge(plan, watchResult({ final: { state: 'rolled_back' } }), load, null).verdict, 'fail');
  // E2E の落ち
  const e2eBad = summarizeE2e({ passed: 1, failed: 1, errored: 0, flaky: 0, cases: [{ caseId: 'b', title: 'フォルダ', status: 'failed' }] });
  assert.deepEqual(e2eBad.failedTests, ['b フォルダ']);
  assert.equal(judge(plan, watchResult(), load, e2eBad).verdict, 'fail');
  assert.deepEqual([verdictExitCode('pass'), verdictExitCode('fail'), verdictExitCode('inconclusive')], [0, 1, 3]);
});

test('buildRecord・renderRecord: 区間の表・基準・meta を記録に残す', () => {
  const plan = parseWatchPlan(PLAN, 'x');
  const rec = buildRecord({ plan, watch: watchResult(), samples: okSamples, e2e: e2eOk, meta: { env: 'dev' }, now: new Date('2026-12-14T00:00:00Z') });
  assert.equal(rec.verdict, 'pass');
  assert.equal(rec.change.id, 'new');
  assert.equal(rec.change.previousId, 'old');
  assert.equal(rec.change.startedAt, '1970-01-01T00:00:10Z');
  assert.equal(rec.load.before.requests, 3);
  assert.deepEqual(rec.meta, { env: 'dev' });
  assert.deepEqual(rec.criteria, plan.criteria);
  const md = renderRecord(rec);
  assert.match(md, /\| p50 \(ms\)/);
  assert.match(md, /\[OK\]/);
});

test('buildHeaders: 秘密は使えるページの baseUrl にだけ付く。auth: false の要求には付けない', () => {
  const plan = parseWatchPlan(PLAN, 'x');
  const keys = ['GNOSIS_ECHO_SECRET_WATCH_COOKIE', 'GNOSIS_ECHO_ORIGINS_WATCH_COOKIE'];
  const before = keys.map((k) => process.env[k]);
  try {
    process.env.GNOSIS_ECHO_SECRET_WATCH_COOKIE = 'sid=s3cret';
    process.env.GNOSIS_ECHO_ORIGINS_WATCH_COOKIE = 'https://app.example.test';
    const h = buildHeaders(plan, 'https://app.example.test/');
    assert.equal(h.authenticated, true);
    assert.equal(h.secret.Cookie, 'sid=s3cret');
    assert.equal(h.plain.Cookie, undefined);
    assert.equal(h.plain['User-Agent'], 'echo-watch/1');
    assert.throws(() => buildHeaders(plan, 'https://other.example.test/'), /WATCH_COOKIE/);
    delete process.env.GNOSIS_ECHO_SECRET_WATCH_COOKIE;
    assert.equal(buildHeaders(plan, 'https://app.example.test/').authenticated, false);
  } finally {
    keys.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
  }
});

test('runWatch: 決まった速さで送り、変更が終わって afterSeconds 経ったら止まる（時計は偽物）', async () => {
  const plan = parseWatchPlan(PLAN.replace('  Cookie: { valueFrom: WATCH_COOKIE }\n', ''), 'x');
  let clock = 1000;
  const sent = [];
  // 送ってから 0.1 秒で 200 が返る
  const probe = async (url, init) => {
    sent.push({ url, init });
    clock += 0.1;
    return { status: url.endsWith('/login') ? 302 : 200 };
  };
  // 1010 秒に始まり 1020 秒に終わる
  const phase = async () => (clock < 1010 ? { state: 'current', id: 'old' } : clock < 1020 ? { state: 'deploying', id: 'new', at: new Date(1010_000).toISOString() } : { state: 'current', id: 'new', at: new Date(1020_000).toISOString() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-watch-'));
  const r = await runWatch({ plan, baseUrl: 'https://app.example.test/', outDir: dir, cwd: dir, probe, phase, now: () => clock, sleep: async (ms) => { clock += ms / 1000; } });
  assert.equal(r.stopReason, 'after_window_done');
  assert.equal(r.changeStartedAt, 1010);
  assert.equal(r.changeFinishedAt, 1020);
  // 1000〜1030 秒を 2 件/秒で
  assert.ok(r.sent >= 58 && r.sent <= 62, String(r.sent));
  const lines = fs.readFileSync(path.join(dir, 'samples.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, r.sent);
  assert.ok(lines.every((l) => l.outcome === 'ok'));
  assert.equal(sent[0].url, 'https://app.example.test/login');
  assert.equal(sent[1].init.method, 'POST');
  assert.equal(sent[1].init.body, '{"limit":5}');
  assert.equal(sent[1].init.headers['Content-Type'], 'application/json');
  assert.ok(sent[0].init.headers['x-request-id']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'watch.json'), 'utf8')).requests, ['top', 'list']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runWatch: 変更が見つからなければ waitStartSeconds で止まり、段階の読みの失敗は数えて続ける', async () => {
  const plan = parseWatchPlan(PLAN.replace('  Cookie: { valueFrom: WATCH_COOKIE }\n', ''), 'x');
  let clock = 0;
  let calls = 0;
  const phase = async () => {
    calls++;
    if (calls === 2) throw new Error('boom');
    return { state: 'current', id: 'old' };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-watch-'));
  const r = await runWatch({ plan, baseUrl: 'https://app.example.test', outDir: dir, cwd: dir, probe: async () => ({ error: 'timeout' }), phase, now: () => clock, sleep: async (ms) => { clock += ms / 1000; } });
  assert.equal(r.stopReason, 'change_not_found');
  assert.equal(r.changeStartedAt, null);
  assert.equal(r.phaseErrors, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('watch: 速さと同時に待つ数に上限がある（負荷をかける道具にしない）', async () => {
  const { WATCH_MAX_RATE } = await import('../dist/watch.js');
  const plan = (extra) => `baseUrl: https://example.test\nrequests:\n  - name: top\n    path: /\nphase:\n  command: ["true"]\n  done: [ok]\n${extra}\n`;
  assert.doesNotThrow(() => parseWatchPlan(plan(`rate: ${WATCH_MAX_RATE}`), 'p'));
  assert.throws(() => parseWatchPlan(plan(`rate: ${WATCH_MAX_RATE + 1}`), 'p'), /rate/);
  assert.throws(() => parseWatchPlan(plan('maxInFlight: 10000'), 'p'), /maxInFlight/);
});
