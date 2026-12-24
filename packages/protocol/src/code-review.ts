/** code-review は中身を持たない配布の約束。規約は code-review.md。 */
export const CODE_REVIEW_HEARTBEAT_MS = 60_000;
export const CODE_REVIEW_STALE_MS = 180_000;
export const CODE_REVIEW_LEASE_MS = 20 * 60_000;
export const CODE_REVIEW_MAX_FAILURES = 2;
export type CodeReviewAI = 'claude' | 'codex';
export type CodeReviewTarget = { forge: 'github' | 'gitlab'; host: string; project: string };
export type CodeReviewJobInput = CodeReviewTarget & { number: number; head: string; requiredAI: CodeReviewAI[] };
export type CodeReviewJob = CodeReviewJobInput & {
  id: string; submittedBy: string; createdAt: string; failures: number;
  state: 'queued' | 'leased' | 'running' | 'done' | 'failed' | 'canceled';
  lease?: CodeReviewLease; result?: CodeReviewResult;
};
export type CodeReviewJobList = { items: CodeReviewJob[] };
/** 段 0 の usedPercent / windowDurationMins / resetsAt。推測値を残量にしない。 */
export type CodeReviewWindow = { state: 'measured'; usedPercent: number; windowDurationMins: number; resetsAt: string }
  | { state: 'unmeasurable' };
export type CodeReviewHeartbeat = {
  ai: { ai: CodeReviewAI; measuredAt: string; short: CodeReviewWindow; long: CodeReviewWindow }[];
  targets: CodeReviewTarget[];
  enabled: boolean; minRemainingPercent: number; concurrency: number;
  /** UTC、日曜=0、開始を含み終了を含まない。null=常時、[]=受けない。日を跨ぐ枠は分割。 */
  schedule: { day: number; startMinute: number; endMinute: number }[] | null;
};
export type CodeReviewRunnerInput = { hostId: string };
export type CodeReviewRunner = CodeReviewRunnerInput & {
  id: string; owner: string; heartbeat?: CodeReviewHeartbeat; receivedAt?: string; lastAssignedAt?: string;
};
export type CodeReviewRunnerList = { items: CodeReviewRunner[] };
/** id は貸すたびに変わる fencing id。認証の代わりにはならない。 */
export type CodeReviewLease = { id: string; runnerId: string; expiresAt: string };
export type CodeReviewLeaseInput = { runnerId: string };
export type CodeReviewLeaseAction = { leaseId: string };
export type CodeReviewReturn = CodeReviewLeaseAction & { reason: 'released' | 'failed' };
export type CodeReviewResult = {
  risk: 0 | 1 | 2 | 3; mustFix: number; merged: boolean;
  called: string[]; notCalled: string[];
  calls: { ai: CodeReviewAI; turns: number | null; inputTokens: number | null; outputTokens: number | null; durationMs: number; costUsd: number | null }[];
};
export type CodeReviewResultInput = CodeReviewLeaseAction & { result: CodeReviewResult };

// JSON の境界では型だけに頼らず、ネストした未知の項目も拒否する。エラーに受け取った値を写さない。
type Rule = (v: unknown) => boolean;
const object = (fields: Record<string, Rule>): Rule => (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v!).every((k) => Object.hasOwn(fields, k))
  && Object.entries(fields).every(([k, rule]) => rule((v as Record<string, unknown>)[k]));
const text = (re: RegExp, max = 200): Rule => (v) => typeof v === 'string' && v.length <= max && re.test(v);
const number = (min: number, max = Number.MAX_SAFE_INTEGER, integer = true): Rule => (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isSafeInteger(v));
const one = (...values: unknown[]): Rule => (v) => values.includes(v);
const array = (rule: Rule, max = 200): Rule => (v) => Array.isArray(v) && v.length <= max && v.every(rule);
const nullable = (rule: Rule): Rule => (v) => v === null || rule(v);
const id = text(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const timestamp: Rule = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const ai = one('claude', 'codex');
const target = { forge: one('github', 'gitlab'), host: text(/^[a-z0-9]+(?:[.-][a-z0-9]+)*(?::[1-9][0-9]{0,4})?$/), project: text(/^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$/) };
const window: Rule = (v) => object({ state: one('unmeasurable') })(v) || object({ state: one('measured'), usedPercent: number(0, 100, false), windowDurationMins: number(1), resetsAt: timestamp })(v);
const distinct = (rule: Rule): Rule => (v) => array(rule)(v) && new Set(v as unknown[]).size === (v as unknown[]).length;
const resultRule = object({
  risk: one(0, 1, 2, 3), mustFix: number(0), merged: one(true, false), called: distinct(id), notCalled: distinct(id),
  calls: array(object({ ai, turns: nullable(number(0)), inputTokens: nullable(number(0)), outputTokens: nullable(number(0)), durationMs: number(0), costUsd: nullable(number(0, Number.MAX_SAFE_INTEGER, false)) })),
});
const rules = {
  job: object({ ...target, number: number(1), head: text(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/), requiredAI: (v: unknown) => distinct(ai)(v) && (v as unknown[]).length > 0 }),
  runner: object({ hostId: id }),
  heartbeat: object({
    ai: (v: unknown) => array(object({ ai, measuredAt: timestamp, short: window, long: window }), 2)(v) && new Set((v as { ai: string }[]).map((x) => x.ai)).size === (v as unknown[]).length,
    targets: array(object(target)), enabled: one(true, false), minRemainingPercent: number(0, 100, false), concurrency: number(1, 100),
    schedule: nullable(array((v: unknown) => object({ day: number(0, 6), startMinute: number(0, 1439), endMinute: number(1, 1440) })(v) && (v as { startMinute: number; endMinute: number }).startMinute < (v as { endMinute: number }).endMinute)),
  }),
  lease: object({ runnerId: id }),
  action: object({ leaseId: id }),
  return: object({ leaseId: id, reason: one('released', 'failed') }),
  result: object({ leaseId: id, result: (v: unknown) => resultRule(v) && !(v as CodeReviewResult).called.some((x) => (v as CodeReviewResult).notCalled.includes(x)) }),
};
/** サーバーは全リクエストを検査し、失敗は 400 bad_request。未知の項目を黙って保存しない。 */
export function codeReviewRequestProblem(kind: keyof typeof rules, body: unknown): string | null {
  return rules[kind](body) ? null : `invalid code-review ${kind} (unknown fields or invalid values)`;
}
