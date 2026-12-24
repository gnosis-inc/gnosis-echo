import test from 'node:test';
import assert from 'node:assert/strict';
import { checkServer, codeReviewRequestProblem, CODE_REVIEW_LEASE_MS, FEATURES } from '../dist/index.js';

const target = { forge: 'gitlab', host: 'forge.example', project: 'team/project', number: 42, head: 'a'.repeat(40), requiredAI: ['claude', 'codex'] };
const summary = { risk: 2, mustFix: 0, merged: false, called: ['security'], notCalled: ['ux'], calls: [{ ai: 'claude', turns: null, inputTokens: 1, outputTokens: 2, durationMs: 3, costUsd: null }] };
test('code-review の入力は未知の項目・秘密・範囲外の値をネストも含めて拒否する', () => {
  assert.ok(FEATURES.includes('code-review'));
  assert.equal(codeReviewRequestProblem('job', target), null);
  assert.equal(codeReviewRequestProblem('result', { leaseId: 'l1', result: summary }), null);
  for (const change of [{ token: 'forbidden' }, { host: 'https://forge.example/path' }, { head: 'abc123' }, { requiredAI: [] }, { requiredAI: ['claude', 'claude'] }, { number: -1 }, { submittedBy: 'other' }]) {
    assert.ok(codeReviewRequestProblem('job', { ...target, ...change }));
  }
  for (const change of [{ prompt: 'forbidden' }, { risk: 4 }, { mustFix: -1 }, { notCalled: ['security'] }, { called: ['security', 'security'] }, { calls: [{ ...summary.calls[0], inputTokens: 'full text' }] }, { calls: [{ ...summary.calls[0], answer: 'forbidden' }] }]) {
    assert.ok(codeReviewRequestProblem('result', { leaseId: 'l1', result: { ...summary, ...change } }));
  }
  for (const v of [null, [], '', { hostId: 'x', owner: 'other' }, { hostId: '' }]) assert.ok(codeReviewRequestProblem('runner', v));
});

test('心拍は測れない窓を残率0と区別し、時刻・枠・時間帯の範囲を検査する', () => {
  const q = { ai: 'codex', measuredAt: '2026-11-09T00:00:00.000Z', short: { state: 'unmeasurable' }, long: { state: 'measured', usedPercent: 12.5, windowDurationMins: 10080, resetsAt: '2026-11-10T00:00:00.000Z' } };
  const h = { ai: [q], targets: [{ forge: target.forge, host: target.host, project: target.project }], enabled: true, minRemainingPercent: 30, concurrency: 1, schedule: [{ day: 1, startMinute: 540, endMinute: 1080 }] };
  assert.equal(codeReviewRequestProblem('heartbeat', h), null);
  for (const patch of [{ ai: [q, q] }, { ai: [{ ...q, measuredAt: '2026-02-30T00:00:00.000Z' }] }, { ai: [{ ...q, short: { state: 'unmeasurable', usedPercent: 0 } }] }, { ai: [{ ...q, long: { ...q.long, usedPercent: 101 } }] }, { minRemainingPercent: NaN }, { concurrency: 0 }, { schedule: [{ day: 7, startMinute: 0, endMinute: 1440 }] }, { schedule: [{ day: 0, startMinute: 120, endMinute: 60 }] }]) {
    assert.ok(codeReviewRequestProblem('heartbeat', { ...h, ...patch }));
  }
});

// メモリ上の独立した HTTP モデル。時計を進めて20分待たずに貸し出し切れを確かめる。
function server(breaks = '') {
  let now = Date.now(), serial = 0;
  const jobs = new Map(), runners = new Map();
  const users = { owner: 'user-a', member: 'user-b', outsider: 'user-c' };
  const iso = () => new Date(now).toISOString();
  const send = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const error = (s) => send(s, { error: ({ 400: 'bad_request', 401: 'unauthorized', 404: 'not_found', 412: 'conflict' })[s] });
  const finish = (j, failed) => { j.failures += Number(failed); j.state = j.failures >= 2 && breaks !== 'failures' ? 'failed' : 'queued'; delete j.lease; };
  const score = (r, j) => {
    const h = r.heartbeat;
    if (!h || !h.enabled || now - Date.parse(r.receivedAt) >= 180000 || h.schedule?.length === 0 || !h.targets.some((t) => ['forge', 'host', 'project'].every((k) => t[k] === j[k]))) return null;
    if ([...jobs.values()].filter((x) => x.lease?.runnerId === r.id).length >= h.concurrency) return null;
    const quotas = j.requiredAI.map((a) => h.ai.find((q) => q.ai === a));
    if (quotas.some((q) => !q)) return null;
    if (quotas.some((q) => q.short.state === 'measured' && q.short.usedPercent === 100 || q.long.state === 'measured' && 100 - q.long.usedPercent < h.minRemainingPercent)) return quotas.every((q) => q.long.state === 'measured') && quotas.every((q) => 100 - q.long.usedPercent >= h.minRemainingPercent) ? -2 : null;
    // 順位は長い窓だけで付ける。短い窓が測れないだけでは「測れない人」にしない
    return quotas.some((q) => q.long.state === 'unmeasurable') ? -1 : Math.min(...quotas.map((q) => 100 - q.long.usedPercent));
  };
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const method = init.method ?? 'GET';
    if (path === '/.well-known/gnosis-echo') return send(200, { protocol: 1, features: breaks === 'feature' ? [] : ['code-review'] });
    if (path === '/health') return send(200, {});
    const sub = users[new Headers(init.headers).get('authorization')?.replace('Bearer ', '')];
    if (!sub && breaks !== 'auth') return error(401);
    if (path === '/v1/me') return send(200, { sub: sub ?? 'user-a' });
    if (sub === 'user-c' && breaks !== 'membership') return error(404);
    for (const j of jobs.values()) if (j.lease && Date.parse(j.lease.expiresAt) <= now && breaks !== 'expiry') finish(j, true);
    const [kind, id, op, action] = path.replace('/v1/workspaces/check/code-review/', '').split('/');
    const body = init.body ? JSON.parse(init.body) : undefined;
    const requestKind = kind === 'runners' ? (id ? 'heartbeat' : 'runner') : !id ? 'job' : op === 'result' ? 'result' : op === 'lease' && !action ? 'lease' : action === 'return' ? 'return' : 'action';
    if (method === 'POST' && codeReviewRequestProblem(requestKind, body) && breaks !== 'fields') return error(400);
    const collection = kind === 'jobs' ? jobs : runners;
    if (!id && method === 'GET') return send(200, { items: [...collection.values()] });
    if (!id && method === 'POST') {
      if (kind === 'runners') {
        const r = { id: `r${++serial}`, hostId: body.hostId, owner: sub };
        runners.set(r.id, r); return send(201, r);
      }
      const related = [...jobs.values()].filter((j) => ['forge', 'host', 'project', 'number'].every((k) => j[k] === body[k]));
      const duplicate = related.find((j) => j.head === body.head);
      if (duplicate && breaks !== 'duplicate') return JSON.stringify([...duplicate.requiredAI].sort()) !== JSON.stringify([...body.requiredAI].sort()) ? error(412) : send(200, duplicate);
      if (breaks !== 'cancel') for (const j of related) if (['queued', 'leased', 'running'].includes(j.state)) { j.state = 'canceled'; delete j.lease; }
      const j = { ...body, id: `j${++serial}`, state: 'queued', submittedBy: sub, failures: 0, createdAt: iso() };
      jobs.set(j.id, j); return send(201, j);
    }
    const item = collection.get(id);
    if (!item) return error(404);
    if (kind === 'runners' && item.owner !== sub && breaks !== 'owner') return error(404);
    if (method === 'DELETE') {
      if (kind === 'runners') {
        for (const j of jobs.values()) if (j.lease?.runnerId === id) finish(j, false);
        runners.delete(id);
      } else if (['queued', 'leased', 'running'].includes(item.state)) { item.state = 'canceled'; delete item.lease; }
      return send(204);
    }
    if (method === 'GET') return send(200, item);
    if (kind === 'runners') { Object.assign(item, { heartbeat: body, receivedAt: iso() }); return send(200, item); }
    if (op === 'lease' && !action) {
      if (item.state !== 'queued') return error(412);
      const runner = runners.get(body.runnerId);
      if (!runner || runner.owner !== sub) return error(404);
      const eligible = [...runners.values()].map((r) => ({ r, n: score(r, item) })).filter((x) => x.n !== null && (breaks !== 'unknown' || x.n !== -2)).sort((a, b) => b.n - a.n || (a.r.lastAssignedAt ?? '').localeCompare(b.r.lastAssignedAt ?? '') || a.r.id.localeCompare(b.r.id));
      if ((eligible[0]?.r.id !== runner.id || eligible[0]?.n < 0 && eligible.some((x) => x.n === -2)) && breaks !== 'selection') return error(412);
      const lease = { id: `l${++serial}`, runnerId: runner.id, expiresAt: new Date(now + CODE_REVIEW_LEASE_MS).toISOString() };
      Object.assign(item, { state: 'leased', lease }); runner.lastAssignedAt = iso(); return send(200, lease);
    }
    if (item.lease && runners.get(item.lease.runnerId)?.owner !== sub && breaks !== 'owner') return error(404);
    if ((!item.lease || item.lease.id !== body.leaseId) && breaks !== 'fencing') return error(412);
    if (op === 'start') { item.state = 'running'; return send(200, item); }
    if (action === 'renew') { if (!item.lease) return error(412); item.lease.expiresAt = new Date(now + CODE_REVIEW_LEASE_MS).toISOString(); return send(200, item.lease); }
    if (action === 'return') { finish(item, body.reason === 'failed'); return send(200, item); }
    if (op === 'result') {
      if (item.state !== 'running' && breaks !== 'result-state') return error(412);
      Object.assign(item, { state: 'done', result: body.result }); delete item.lease; return send(200, item);
    }
    return error(404);
  };
  return { fetch, jobs, runners, advanceTime: async (ms) => { now += ms; } };
}
const options = (s) => ({ url: 'https://server.example', token: 'owner', fetch: s.fetch, codeReview: { workspace: 'check', target, outsiderToken: 'outsider', memberToken: 'member', advanceTime: s.advanceTime } });
test('code-review の適合検査が正常系を通し、受け手を片付ける', async () => {
  const s = server();
  const checks = await checkServer(options(s));
  assert.deepEqual(checks.filter((x) => !x.ok), []);
  assert.equal(checks.some((x) => x.id === 'code-review.lease.expired' && !x.skipped), true);
  assert.equal(s.runners.size, 0);
  assert.ok([...s.jobs.values()].every((j) => ['done', 'failed', 'canceled'].includes(j.state)));
});
for (const fault of ['auth', 'membership', 'fields', 'duplicate', 'cancel', 'selection', 'owner', 'fencing', 'result-state', 'expiry', 'failures', 'unknown']) {
  test(`code-review の適合検査が ${fault} の違反を検出する`, async () => {
    const s = server(fault);
    const checks = await checkServer(options(s));
    const expected = { auth: 'auth.missing', membership: 'code-review.membership.create', fields: 'code-review.job.secret', duplicate: 'code-review.job.duplicate', cancel: 'code-review.job.canceled', selection: 'code-review.lease.select', owner: 'code-review.runner.owner', fencing: 'code-review.lease.stale', 'result-state': 'code-review.result.before-start', expiry: 'code-review.lease.expired', failures: 'code-review.failure.return', unknown: 'code-review.lease.select' };
    assert.ok(checks.some((c) => c.id === expected[fault] && !c.ok), fault);
    assert.equal(s.runners.size, 0);
  });
}
test('未申告・未設定なら書き込まず skip、任意の検査条件は省略を明記', async () => {
  for (const fault of ['feature', 'options']) {
    const s = server(fault); const o = options(s);
    if (fault === 'options') delete o.codeReview;
    const checks = await checkServer(o);
    assert.ok(checks.some((c) => c.id === 'code-review' && c.skipped));
    assert.equal(s.jobs.size, 0);
  }
  const s = server(); const o = options(s);
  delete o.codeReview.outsiderToken; delete o.codeReview.memberToken; delete o.codeReview.advanceTime;
  const checks = await checkServer(o);
  assert.deepEqual(checks.filter((x) => !x.ok), []);
  for (const id of ['membership', 'runner.owner', 'lease.expired']) assert.ok(checks.some((x) => x.id === `code-review.${id}` && x.skipped));
});

test('作った札の返事が不正でも後片付けする', async () => {
  const s = server(); const o = options(s); const original = o.fetch;
  o.fetch = async (url, init) => {
    const r = await original(url, init);
    return url.endsWith('/jobs') && init?.method === 'POST' && r.status === 201 ? new Response(await r.text(), { status: 200 }) : r;
  };
  const checks = await checkServer(o);
  assert.ok(checks.some((x) => !x.ok));
  assert.equal(s.runners.size, 0);
  assert.ok([...s.jobs.values()].every((j) => ['done', 'failed', 'canceled'].includes(j.state)));
});
