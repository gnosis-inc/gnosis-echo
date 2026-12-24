import { randomUUID } from 'node:crypto';
import { CODE_REVIEW_LEASE_MS, type CodeReviewHeartbeat, type CodeReviewJobInput } from './code-review';
import type { CheckResult } from './check';

export type CodeReviewCheckOptions = {
  /** 他の受け手のいない検査専用 workspace / MR。requiredAI は両方を指定する。 */
  workspace: string; target: CodeReviewJobInput;
  outsiderToken?: string; memberToken?: string;
  /** 検査用サーバーの時計を進める。実サーバーでは省略し、期限の検査は skipped。 */
  advanceTime?: (ms: number) => Promise<void>;
};
type Call = (path: string, init?: RequestInit & { token?: string | null }) => Promise<Response>;

export async function checkCodeReview(o: CodeReviewCheckOptions, call: Call, owner: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const base = `/v1/workspaces/${encodeURIComponent(o.workspace)}/code-review`;
  const jobs = new Set<string>(), runners = new Set<string>();
  const skip = (id: string) => results.push({ id: `code-review.${id}`, ok: true, skipped: true, detail: '検査用のトークン・時計が未指定' });
  const check = async (id: string, path: string, method: string, body: unknown, status: number, test: (b: any) => boolean = () => true, token?: string | null) => {
    const r = await call(base + path, { method, token, signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const b: any = await r.json().catch(() => null);
    // 返事の status が違っても作られた資源は回収する。
    if (path === '/jobs' && method === 'POST' && typeof b?.id === 'string') jobs.add(b.id);
    if (path === '/runners' && method === 'POST' && typeof b?.id === 'string') runners.add(b.id);
    results.push({ id: `code-review.${id}`, ok: r.status === status && test(b), detail: `${method} ${path.split('/').filter(Boolean).map((p, i) => i === 1 ? ':id' : p).join('/')} → ${r.status}（${status}）` });
    return b;
  };
  const enc = encodeURIComponent;
  const jobPath = (id: string) => `/jobs/${enc(id)}`;
  const beat = (id: string, body: CodeReviewHeartbeat) => check('heartbeat', `/runners/${enc(id)}/heartbeat`, 'POST', body, 200, (b) => b?.owner === owner && typeof b?.receivedAt === 'string');
  const heartbeat = (usedPercent = 10): CodeReviewHeartbeat => {
    const now = new Date().toISOString(), resetsAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    return { ai: ['claude', 'codex'].map((ai) => ({ ai: ai as 'claude' | 'codex', measuredAt: now, short: { state: 'measured', usedPercent: 10, windowDurationMins: 300, resetsAt }, long: { state: 'measured', usedPercent, windowDurationMins: 10080, resetsAt } })), targets: [{ forge: o.target.forge, host: o.target.host, project: o.target.project }], enabled: true, minRemainingPercent: 30, schedule: null, concurrency: 1 };
  };
  try {
    if (o.target.requiredAI.length !== 2 || new Set(o.target.requiredAI).size !== 2) throw new Error('検査 target.requiredAI は claude と codex が必要');
    await check('auth', '/jobs', 'POST', o.target, 401, (b) => b?.error === 'unauthorized', null);
    if (o.outsiderToken) {
      await check('membership.create', '/jobs', 'POST', o.target, 404, undefined, o.outsiderToken);
      await check('membership.list', '/jobs', 'GET', undefined, 404, undefined, o.outsiderToken);
    } else skip('membership');
    await check('job.secret', '/jobs', 'POST', { ...o.target, token: 'forbidden' }, 400);
    await check('job.author', '/jobs', 'POST', { ...o.target, submittedBy: 'someone-else' }, 400);
    const j = await check('job.create', '/jobs', 'POST', o.target, 201, (b) => b?.state === 'queued' && b?.submittedBy === owner && b?.failures === 0);
    if (typeof j?.id !== 'string') throw new Error('札の id がない');
    const p = jobPath(j.id);
    await check('job.duplicate', '/jobs', 'POST', { ...o.target, requiredAI: [...o.target.requiredAI].reverse() }, 200, (b) => b?.id === j.id);
    await check('job.ai-conflict', '/jobs', 'POST', { ...o.target, requiredAI: ['claude'] }, 412);
    const r = await check('runner.create', '/runners', 'POST', { hostId: `echo-check-${randomUUID()}` }, 201, (b) => b?.owner === owner);
    const r2 = await check('runner.create', '/runners', 'POST', { hostId: `echo-check-${randomUUID()}` }, 201);
    if (typeof r?.id !== 'string' || typeof r2?.id !== 'string') throw new Error('受け手の id がない');
    const lease = (rid: string, status = 412) => check('lease.select', `${p}/lease`, 'POST', { runnerId: rid }, status, status === 200 ? (b) => b?.runnerId === rid && typeof b?.id === 'string' && Number.isFinite(Date.parse(b?.expiresAt)) : undefined);
    await lease(r.id); // 心拍なし
    for (const h of [
      { ...heartbeat(), enabled: false }, { ...heartbeat(), targets: [] }, { ...heartbeat(), schedule: [] },
      { ...heartbeat(), ai: heartbeat().ai.slice(0, 1) }, heartbeat(90),
      { ...heartbeat(), ai: heartbeat().ai.map((a) => ({ ...a, short: { ...a.short, state: 'measured' as const, usedPercent: 100, windowDurationMins: 300, resetsAt: new Date(Date.now() + 86400_000).toISOString() } })) },
    ]) { await beat(r.id, h); await lease(r.id); }
    const unknown = { ...heartbeat(), ai: heartbeat().ai.map((a) => ({ ...a, short: { state: 'unmeasurable' as const }, long: { state: 'unmeasurable' as const } })) };
    await beat(r.id, unknown); await beat(r2.id, heartbeat());
    await lease(r.id); // 測れる候補を優先
    await beat(r2.id, { ...heartbeat(), ai: heartbeat().ai.map((a) => ({ ...a, short: { state: 'measured' as const, usedPercent: 100, windowDurationMins: 300, resetsAt: new Date(Date.now() + 86400_000).toISOString() } })) });
    await lease(r.id); // 短い窓が尽きただけでは不明な人に配らない
    await beat(r2.id, heartbeat(90));
    const fallback = await lease(r.id, 200); // 測れる候補が全員下限未満
    await check('lease.unknown-return', `${p}/lease/return`, 'POST', { leaseId: fallback?.id, reason: 'released' }, 200);
    await beat(r.id, heartbeat(30));
    await beat(r2.id, heartbeat(60));
    await lease(r2.id); // 長い窓の残りが多い方を選ぶ
    const noShort = (used: number): CodeReviewHeartbeat => ({ ...heartbeat(used), ai: heartbeat(used).ai.map((a) => ({ ...a, short: { state: 'unmeasurable' as const } })) });
    await beat(r.id, noShort(30));
    await lease(r2.id); // 短い窓が測れないだけでは順位を下げない（長い窓の残り 70 の r を選ぶ）
    await check('heartbeat.secret', `/runners/${enc(r.id)}/heartbeat`, 'POST', { ...heartbeat(), ai: [{ ...heartbeat().ai[0], token: 'forbidden' }] }, 400);
    if (o.memberToken) await check('runner.owner', `/runners/${enc(r.id)}/heartbeat`, 'POST', heartbeat(), 404, undefined, o.memberToken);
    else skip('runner.owner');
    const l = await lease(r.id, 200);
    if (typeof l?.id !== 'string') throw new Error('貸し出しの id がない');
    const action = { leaseId: l.id };
    await lease(r.id); // 二重貸し出し
    await check('lease.stale', `${p}/start`, 'POST', { leaseId: 'stale' }, 412);
    if (o.memberToken) for (const route of ['start', 'lease/renew', 'lease/return', 'result']) {
      const body = route === 'lease/return' ? { ...action, reason: 'released' } : route === 'result' ? { ...action, result: { risk: 1, mustFix: 0, merged: false, called: [], notCalled: [], calls: [] } } : action;
      await check('lease.owner', `${p}/${route}`, 'POST', body, 404, undefined, o.memberToken);
    }
    if (o.outsiderToken) await check('membership.result', `${p}/lease/renew`, 'POST', action, 404, undefined, o.outsiderToken);
    await check('lease.renew', `${p}/lease/renew`, 'POST', action, 200, (b) => b?.id === l.id && Date.parse(b.expiresAt) >= Date.parse(l.expiresAt));
    await check('lease.start', `${p}/start`, 'POST', action, 200, (b) => b?.state === 'running');
    const f = await check('failure.create', '/jobs', 'POST', { ...o.target, number: o.target.number + 1 }, 201);
    if (typeof f?.id !== 'string') throw new Error('失敗検査用の札の id がない');
    const fp = jobPath(f.id);
    await check('lease.capacity', `${fp}/lease`, 'POST', { runnerId: r.id }, 412);
    const newer = { ...o.target, head: (o.target.head[0] === 'a' ? 'b' : 'a') + o.target.head.slice(1) };
    const next = await check('job.replace', '/jobs', 'POST', newer, 201, (b) => b?.id !== j.id && b?.state === 'queued');
    await check('job.canceled', p, 'GET', undefined, 200, (b) => b?.state === 'canceled');
    await check('lease.canceled', `${p}/lease/renew`, 'POST', action, 412);
    const summary = { risk: 1, mustFix: 0, merged: false, called: ['security'], notCalled: ['ux'], calls: [{ ai: 'codex', turns: null, inputTokens: 42, outputTokens: 10, durationMs: 100, costUsd: null }] };
    await check('result.canceled', `${p}/result`, 'POST', { ...action, result: summary }, 412);
    if (typeof next?.id !== 'string') throw new Error('新しい札の id がない');
    const np = jobPath(next.id);
    await beat(r.id, heartbeat()); await beat(r2.id, { ...heartbeat(), enabled: false });
    let nl = await check('lease.new', `${np}/lease`, 'POST', { runnerId: r.id }, 200);
    await check('lease.return', `${np}/lease/return`, 'POST', { leaseId: nl?.id, reason: 'released' }, 200, (b) => b?.state === 'queued' && b?.failures === 0);
    const old = nl?.id;
    nl = await check('lease.reassign', `${np}/lease`, 'POST', { runnerId: r.id }, 200, (b) => b?.id !== old);
    await check('result.stale', `${np}/result`, 'POST', { leaseId: old, result: summary }, 412);
    await check('result.before-start', `${np}/result`, 'POST', { leaseId: nl?.id, result: summary }, 412);
    await check('start.new', `${np}/start`, 'POST', { leaseId: nl?.id }, 200);
    for (const result of [{ ...summary, diff: 'forbidden' }, { ...summary, calls: [{ ...summary.calls[0], prompt: 'forbidden' }] }]) {
      await check('result.secret', `${np}/result`, 'POST', { leaseId: nl?.id, result }, 400);
    }
    await check('result.finish', `${np}/result`, 'POST', { leaseId: nl?.id, result: summary }, 200, (b) => b?.state === 'done' && b?.result?.calls?.[0]?.inputTokens === 42);
    await check('result.replay', `${np}/result`, 'POST', { leaseId: nl?.id, result: summary }, 412);
    // 別の番号の札で失敗回数と期限を検査する。
    for (let attempt = 1; attempt <= 2; attempt++) {
      const fl = await check('failure.lease', `${fp}/lease`, 'POST', { runnerId: r.id }, 200);
      if (attempt === 1 && o.advanceTime) {
        await o.advanceTime(CODE_REVIEW_LEASE_MS - 1);
        await check('lease.before-expiry', fp, 'GET', undefined, 200, (b) => b?.state === 'leased' && b?.failures === 0);
        await o.advanceTime(1);
        await check('lease.expired', `${fp}/lease/renew`, 'POST', { leaseId: fl?.id }, 412);
        await check('expiry.requeue', fp, 'GET', undefined, 200, (b) => b?.state === 'queued' && b?.failures === 1);
        await check('expiry.once', fp, 'GET', undefined, 200, (b) => b?.failures === 1);
        await check('heartbeat.stale', `${fp}/lease`, 'POST', { runnerId: r.id }, 412);
        await beat(r.id, { ...heartbeat(), ai: heartbeat().ai.map((a) => ({ ...a, short: { state: 'unmeasurable' }, long: { state: 'unmeasurable' } })) });
      } else {
        if (attempt === 1) skip('lease.expired');
        await check('failure.return', `${fp}/lease/return`, 'POST', { leaseId: fl?.id, reason: 'failed' }, 200, (b) => b?.failures === attempt && b?.state === (attempt === 2 ? 'failed' : 'queued'));
      }
    }
    await check('failure.stopped', `${fp}/lease`, 'POST', { runnerId: r.id }, 412);
  } catch {
    results.push({ id: 'code-review.completed', ok: false, detail: '適合検査を完了できない（接続・応答・検査設定を確認）' });
  } finally {
    for (const [kind, ids] of [['jobs', jobs], ['runners', runners]] as const) for (const id of ids) {
      try { await check('cleanup', `/${kind}/${enc(id)}`, 'DELETE', undefined, 204); }
      catch { results.push({ id: 'code-review.cleanup', ok: false, detail: '検査用資源の後片付けに失敗' }); }
    }
  }
  return results;
}
