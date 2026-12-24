/**
 * `gnosis-echo watch`: 変更（デプロイ・切り替え・メンテナンスなど）の前・最中・後に、決まった速さで要求を送り続け、
 * 区間ごとのエラーと速さを比べて合否を出す。ここは純粋な部分（計画の読み取り・区間の決め方・集計・合否・記録の文）。
 * 要求を送る・段階を読むのは watch-run.ts。
 *
 * - 送る時刻を先に決めて送る（open-loop）。応答が遅くなっても送る量は減らさず、遅れは「送る予定の時刻 → 応答」で測る
 * - 変更の始まりと終わりは、外のコマンド（phase.command）が出す状態の変化から決める。何を読むか（デプロイの記録・API など）は使う側が書く
 * - 合否は pass / fail / inconclusive（測れなかった。合格にしない）
 */
import YAML from 'yaml';
import { t } from './i18n';

export const WINDOWS = ['before', 'during', 'after'] as const;
export type Window = (typeof WINDOWS)[number];

/** ヘッダーの値: そのままの文字（{{env.名前}} を差し込める）か、秘密の参照（テストの valueFrom と同じ決まり） */
export type HeaderValue = string | { valueFrom: string };

export interface WatchRequest {
  name: string;
  method: string;
  path: string;
  /** ok に数える状態コード */
  expect: number[];
  body?: unknown;
  /** false なら秘密（valueFrom）のヘッダーを付けない（ログイン画面など、ログインの前でも見えるもの） */
  auth: boolean;
}

export interface WatchCriteria {
  /** 成功で終わったと見なす状態（phase.done のどれか）。無ければ状態は見ない */
  state?: boolean;
  maxErrors: Record<Window, number>;
  minRequests: Record<Window, number>;
  /** 最中の p95 の上限（ms） */
  duringP95MsMax?: number;
  /** 後の p95 を前と比べる。前の件数が baselineMinRequests 未満なら fallbackMsMax で見る */
  afterP95?: { ratioMax: number; slackMs: number; baselineMinRequests: number; fallbackMsMax: number };
  /** E2E（gnosis-echo run --json の結果）を合否に入れる。無ければ E2E は見ない */
  e2e?: { minTests: number; flakyIsFailure: boolean };
}

export interface WatchPlan {
  name: string;
  baseUrl?: string;
  rate: number;
  timeoutSeconds: number;
  maxInFlight: number;
  headers: Record<string, HeaderValue>;
  requests: WatchRequest[];
  phase: { command: string[]; everySeconds: number; timeoutSeconds: number; done: string[]; failed: string[] };
  stop: { afterSeconds: number; waitStartSeconds: number; maxChangeSeconds: number };
  criteria: WatchCriteria;
}

const NAME_OK = /^[\p{L}\p{N}_.-]+$/u;
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function num(o: Obj, key: string, fallback: number, where: string, opts: { min?: number; max?: number; int?: boolean } = {}): number {
  const v = o[key];
  if (v === undefined) return fallback;
  const min = opts.min ?? 0;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (opts.int && !Number.isInteger(v))) {
    throw new Error(t('{where}.{key} は {min} 以上の数で書いてください', { where, key, min }));
  }
  if (opts.max !== undefined && v > opts.max) throw new Error(t('{where}.{key} は {max} 以下にしてください', { where, key, max: opts.max }));
  return v;
}

/** 見張りは変更の間に普段の利用を真似るもので、負荷をかける道具ではない。速さと同時に待つ数に上限を置く */
export const WATCH_MAX_RATE = 20;
export const WATCH_MAX_IN_FLIGHT = 200;

function perWindow(v: unknown, fallback: number, where: string): Record<Window, number> {
  if (v === undefined) return { before: fallback, during: fallback, after: fallback };
  if (typeof v === 'number') return perWindow({ before: v, during: v, after: v }, fallback, where);
  if (!isObj(v)) throw new Error(t('{where} は数か {before, during, after} で書いてください', { where }));
  const out = {} as Record<Window, number>;
  for (const w of WINDOWS) out[w] = num(v, w, fallback, where, { int: true });
  return out;
}

function strList(v: unknown, where: string): string[] {
  if (v === undefined) return [];
  const list = Array.isArray(v) ? v : [v];
  if (!list.every((x) => typeof x === 'string' && x.trim())) throw new Error(t('{where} は文字の配列で書いてください', { where }));
  return list.map((x) => (x as string).trim());
}

/** 計画の YAML を読む。形が違えば理由を投げる（送り始める前に全部確かめる） */
export function parseWatchPlan(raw: string, fallbackName: string): WatchPlan {
  let v: unknown;
  try {
    v = YAML.parse(raw);
  } catch (e) {
    throw new Error(t('計画を YAML として読めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
  }
  if (!isObj(v)) throw new Error(t('計画は requests と phase を持つ YAML'));
  const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : fallbackName;
  if (!NAME_OK.test(name)) throw new Error(t('計画の name「{name}」は文字・数字・_ . - だけにする', { name }));
  const baseUrl = typeof v.baseUrl === 'string' && v.baseUrl.trim() ? v.baseUrl.trim() : undefined;

  const headers: Record<string, HeaderValue> = {};
  if (v.headers !== undefined) {
    if (!isObj(v.headers)) throw new Error(t('headers は「名前: 値」の組で書いてください'));
    for (const [k, h] of Object.entries(v.headers)) {
      if (!/^[A-Za-z0-9-]+$/.test(k)) throw new Error(t('headers の名前「{name}」は英数字と - だけ', { name: k }));
      if (typeof h === 'string') headers[k] = h;
      else if (isObj(h) && typeof h.valueFrom === 'string' && h.valueFrom.trim()) headers[k] = { valueFrom: h.valueFrom.trim() };
      else throw new Error(t('headers.{name} は文字か {valueFrom: 秘密の名前} で書いてください', { name: k }));
    }
  }

  if (!Array.isArray(v.requests) || v.requests.length === 0) throw new Error(t('計画に requests がありません（name・path を持つ配列）'));
  const seen = new Set<string>();
  const requests = v.requests.map((r, i): WatchRequest => {
    if (!isObj(r)) throw new Error(t('requests[{i}] は name・path を持つ組で書いてください', { i }));
    const rname = typeof r.name === 'string' ? r.name.trim() : '';
    if (!rname || !NAME_OK.test(rname)) throw new Error(t('requests[{i}] の name は文字・数字・_ . - だけ', { i }));
    if (seen.has(rname)) throw new Error(t('requests の name「{name}」が重なっています', { name: rname }));
    seen.add(rname);
    const p = typeof r.path === 'string' ? r.path.trim() : '';
    // 別のサイトへ送らせない（秘密のヘッダーが baseUrl 以外へ出ないように）。パスだけを受け取る
    if (!/^\/(?!\/)/.test(p)) throw new Error(t('requests「{name}」の path は / で始まるパスで書いてください（別のサイトは指せません）', { name: rname }));
    const method = typeof r.method === 'string' ? r.method.trim().toUpperCase() : 'GET';
    if (!METHODS.includes(method)) throw new Error(t('requests「{name}」の method「{method}」は使えません', { name: rname, method }));
    const expect = r.expect === undefined ? [200] : (Array.isArray(r.expect) ? r.expect : [r.expect]);
    if (!expect.every((x) => Number.isInteger(x) && (x as number) >= 100 && (x as number) <= 599)) {
      throw new Error(t('requests「{name}」の expect は状態コード（100〜599）の配列', { name: rname }));
    }
    return { name: rname, method, path: p, expect: expect as number[], ...(r.body !== undefined ? { body: r.body } : {}), auth: r.auth !== false };
  });

  if (!isObj(v.phase)) throw new Error(t('計画に phase がありません（状態を JSON で出すコマンド）'));
  const ph = v.phase;
  const command = Array.isArray(ph.command) ? ph.command : [];
  if (command.length === 0 || !command.every((x) => typeof x === 'string' && x)) {
    throw new Error(t('phase.command は [実行するもの, 引数...] の配列で書いてください（シェルは通しません）'));
  }
  const done = strList(ph.done, 'phase.done');
  const failed = strList(ph.failed, 'phase.failed');
  if (done.length === 0) throw new Error(t('phase.done に、変更が成功で終わった状態を 1 つ以上書いてください'));
  const phase = {
    command: command as string[],
    everySeconds: num(ph, 'everySeconds', 5, 'phase', { min: 1 }),
    timeoutSeconds: num(ph, 'timeoutSeconds', 30, 'phase', { min: 1 }),
    done,
    failed,
  };

  const st = isObj(v.stop) ? v.stop : {};
  const stop = {
    afterSeconds: num(st, 'afterSeconds', 300, 'stop'),
    waitStartSeconds: num(st, 'waitStartSeconds', 3600, 'stop', { min: 1 }),
    maxChangeSeconds: num(st, 'maxChangeSeconds', 7200, 'stop', { min: 1 }),
  };

  const c = isObj(v.criteria) ? v.criteria : {};
  const criteria: WatchCriteria = {
    state: c.state !== false,
    maxErrors: perWindow(c.maxErrors, 0, 'criteria.maxErrors'),
    minRequests: perWindow(c.minRequests, 1, 'criteria.minRequests'),
  };
  if (c.duringP95MsMax !== undefined) criteria.duringP95MsMax = num(c, 'duringP95MsMax', 0, 'criteria');
  if (c.afterP95 !== undefined) {
    if (!isObj(c.afterP95)) throw new Error(t('criteria.afterP95 は ratioMax・slackMs・baselineMinRequests・fallbackMsMax の組'));
    const a = c.afterP95;
    criteria.afterP95 = {
      ratioMax: num(a, 'ratioMax', 1.5, 'criteria.afterP95'),
      slackMs: num(a, 'slackMs', 0, 'criteria.afterP95'),
      baselineMinRequests: num(a, 'baselineMinRequests', 30, 'criteria.afterP95', { int: true }),
      fallbackMsMax: num(a, 'fallbackMsMax', 3000, 'criteria.afterP95'),
    };
  }
  if (c.e2e !== undefined) {
    const e = isObj(c.e2e) ? c.e2e : {};
    criteria.e2e = { minTests: num(e, 'minTests', 1, 'criteria.e2e', { int: true }), flakyIsFailure: e.flakyIsFailure === true };
  }

  return {
    name,
    ...(baseUrl ? { baseUrl } : {}),
    rate: num(v, 'rate', 1, 'plan', { min: 0.01, max: WATCH_MAX_RATE }),
    timeoutSeconds: num(v, 'timeoutSeconds', 10, 'plan', { min: 0.1 }),
    maxInFlight: num(v, 'maxInFlight', 50, 'plan', { min: 1, max: WATCH_MAX_IN_FLIGHT, int: true }),
    headers,
    requests,
    phase,
    stop,
    criteria,
  };
}

/** {{env.名前}} を GNOSIS_ECHO_ENV_<名前> で埋める（テストと同じ決まり。それ以外の環境変数は読まない）。足りなければ throw */
export function expandEnv(text: string, env: Record<string, string | undefined> = process.env): string {
  return text.replace(/\{\{\s*env\.([A-Za-z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const val = env[`GNOSIS_ECHO_ENV_${key}`];
    if (val === undefined) throw new Error(t('{ref} の値がありません（環境変数 {env}）', { ref: `{{env.${key}}}`, env: `GNOSIS_ECHO_ENV_${key}` }));
    return val;
  });
}

// ---- 状態の変化から、変更の始まりと終わりを決める ----

/** phase.command が出す 1 回分。state は必須、at（ISO 時刻）・id（版など）・detail は任意 */
export interface PhaseState {
  state: string;
  at?: string;
  id?: string;
  detail?: unknown;
}

/** コマンドの出力（JSON 1 つ）を読む。読めなければ throw */
export function parsePhaseOutput(stdout: string): PhaseState {
  let v: unknown;
  try {
    v = JSON.parse(stdout.trim() || 'null');
  } catch {
    throw new Error(t('phase.command の出力が JSON ではありません'));
  }
  // 何も始まっていない（記録がまだ無い）ときは state を空にしてよい
  if (v === null) return { state: '' };
  if (!isObj(v) || typeof v.state !== 'string') throw new Error(t('phase.command の出力に state（文字）がありません'));
  return {
    state: v.state,
    ...(typeof v.at === 'string' ? { at: v.at } : {}),
    ...(typeof v.id === 'string' ? { id: v.id } : {}),
    ...(v.detail !== undefined ? { detail: v.detail } : {}),
  };
}

const parseTime = (s: string | undefined): number | null => {
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms / 1000 : null;
};

export type PhaseEvent = PhaseState & { observedAt: number };

/**
 * 状態の変化から変更の始まりと終わりを決める（時刻は UNIX 秒）。
 * - 見始めたときの状態を「前」とする。そのとき既に途中（done・failed 以外の状態）なら、その状態の時刻を始まりにする
 * - 状態・時刻・id のどれかが変わったら始まり。done か failed になったら終わり
 * - 途中を見逃すほど速く終わったら、始まりは「最後に変わっていなかった時刻」に寄せる
 */
export class PhaseTracker {
  initial: PhaseState | null = null;
  final: PhaseState | null = null;
  startedAt: number | null = null;
  finishedAt: number | null = null;
  events: PhaseEvent[] = [];
  private lastKey: string | null = null;
  private lastPoll: number | null = null;

  constructor(private readonly ends: { done: string[]; failed: string[] }) {}

  private terminal(state: string): boolean {
    return this.ends.done.includes(state) || this.ends.failed.includes(state);
  }

  observe(s: PhaseState, now: number): void {
    const key = JSON.stringify([s.state, s.at ?? null, s.id ?? null]);
    if (this.initial === null) {
      this.initial = s;
      this.lastKey = key;
      this.events.push({ ...s, observedAt: now });
      if (s.state && !this.terminal(s.state)) this.startedAt = parseTime(s.at) ?? now;
      this.lastPoll = now;
      return;
    }
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.events.push({ ...s, observedAt: now });
      const stamp = parseTime(s.at) ?? now;
      if (this.startedAt === null) this.startedAt = this.terminal(s.state) ? (this.lastPoll ?? now) : stamp;
      if (this.terminal(s.state) && this.finishedAt === null) {
        this.finishedAt = Math.max(stamp, this.startedAt);
        this.final = s;
      }
    }
    this.lastPoll = now;
  }

  get done(): boolean {
    return this.finishedAt !== null;
  }
}

// ---- 集計 ----

export type Outcome = 'ok' | 'server_error' | 'rate_limited' | 'auth_error' | 'unexpected_status' | 'timeout' | 'conn_error' | 'client_error' | 'rejected';

/** 1 要求の結果。sched = 送る予定の時刻（UNIX 秒）、latencyMs = 予定 → 応答（送れなかったら null） */
export interface Sample {
  name: string;
  sched: number;
  latencyMs: number | null;
  status: number;
  outcome: Outcome;
}

/** ok 以外はすべてエラーに数える */
export function classify(status: number, expect: number[], error?: 'timeout' | 'conn_error' | 'client_error'): Outcome {
  if (error) return error;
  if (expect.includes(status)) return 'ok';
  if (status >= 500) return 'server_error';
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'auth_error';
  return 'unexpected_status';
}

/** 最近傍順位法（nearest-rank）。空なら null */
export function percentile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((q / 100) * sorted.length)) - 1];
}

export function windowOf(sched: number, start: number | null, end: number | null): Window {
  if (start === null || sched < start) return 'before';
  if (end === null || sched < end) return 'during';
  return 'after';
}

export interface WindowStats {
  requests: number;
  errors: number;
  errorsByKind: Record<string, number>;
  /** 要求の名前:状態コード（応答が無ければ結果の種類）ごとの件数 */
  errorsByRequest: Record<string, number>;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  maxMs: number | null;
  seconds?: number;
}

const sortedEntries = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

export function summarize(samples: Sample[], start: number | null, end: number | null): Record<Window, WindowStats> & { afterVsBeforeP95: number | null } {
  const out = {} as Record<Window, WindowStats>;
  for (const w of WINDOWS) {
    const items = samples.filter((s) => windowOf(s.sched, start, end) === w);
    const lat = items.map((s) => s.latencyMs).filter((x): x is number => x !== null);
    const byKind: Record<string, number> = {};
    const byReq: Record<string, number> = {};
    for (const s of items) {
      if (s.outcome === 'ok') continue;
      byKind[s.outcome] = (byKind[s.outcome] ?? 0) + 1;
      const k = `${s.name}:${s.status || s.outcome}`;
      byReq[k] = (byReq[k] ?? 0) + 1;
    }
    out[w] = {
      requests: items.length,
      errors: Object.values(byKind).reduce((a, b) => a + b, 0),
      errorsByKind: sortedEntries(byKind),
      errorsByRequest: sortedEntries(byReq),
      p50Ms: percentile(lat, 50),
      p95Ms: percentile(lat, 95),
      p99Ms: percentile(lat, 99),
      maxMs: lat.length ? Math.max(...lat) : null,
      ...(w === 'during' && start !== null && end !== null ? { seconds: Math.round((end - start) * 10) / 10 } : {}),
    };
  }
  const b = out.before.p95Ms;
  const a = out.after.p95Ms;
  return { ...out, afterVsBeforeP95: a !== null && b ? Math.round((a / b) * 1000) / 1000 : null };
}

// ---- 見張りの結果（watch.json）と E2E ----

export type StopReason = 'after_window_done' | 'change_not_found' | 'change_not_finished' | 'interrupted';

export interface WatchResult {
  plan: string;
  baseUrl: string;
  watchStartedAt: number;
  watchStoppedAt: number;
  stopReason: StopReason;
  changeStartedAt: number | null;
  changeFinishedAt: number | null;
  initial: PhaseState | null;
  final: PhaseState | null;
  events: PhaseEvent[];
  phaseErrors: number;
  /** 秘密のヘッダーを付けて送ったか（無ければ、ログインの要らない要求しか測れていないかもしれない） */
  authenticated: boolean;
  ratePerSecond: number;
  timeoutSeconds: number;
  requests: string[];
  sent: number;
}

export interface E2eSummary {
  ran: boolean;
  reason?: string;
  passed: number;
  failed: number;
  errored: number;
  flaky: number;
  failedTests: string[];
}

/** gnosis-echo run --json の出力から E2E の結果を取る。無い・読めなければ ran: false */
export function summarizeE2e(raw: unknown, reason?: string): E2eSummary {
  const empty = { passed: 0, failed: 0, errored: 0, flaky: 0, failedTests: [] };
  if (!isObj(raw) || !Array.isArray(raw.cases)) return { ran: false, reason: reason || t('E2E の結果がありません'), ...empty };
  const n = (k: string) => (typeof raw[k] === 'number' ? (raw[k] as number) : 0);
  const failedTests = raw.cases
    .filter((c): c is Obj => isObj(c) && c.status !== 'passed')
    .map((c) => `${String(c.caseId ?? c.testId ?? '?')}${typeof c.title === 'string' ? ` ${c.title}` : ''}`);
  return { ran: true, ...(reason ? { reason } : {}), passed: n('passed'), failed: n('failed'), errored: n('errored'), flaky: n('flaky'), failedTests };
}

// ---- 合否 ----

export interface Check {
  id: string;
  description: string;
  ok: boolean;
  actual: unknown;
  threshold: unknown;
}
export type Verdict = 'pass' | 'fail' | 'inconclusive';

const jpWindow = (w: Window) => ({ before: t('前'), during: t('最中'), after: t('後') })[w];

export function judge(plan: WatchPlan, watch: WatchResult | null, load: ReturnType<typeof summarize> | null, e2e: E2eSummary | null): { verdict: Verdict; blockers: string[]; failedChecks: string[]; checks: Check[] } {
  const c = plan.criteria;
  const checks: Check[] = [];
  const blockers: string[] = [];
  const check = (id: string, description: string, ok: boolean, actual: unknown, threshold: unknown) => checks.push({ id, description, ok, actual, threshold });

  if (!watch || !load) blockers.push(t('見張りの結果がありません（要求を送れていない）'));
  else {
    if (watch.changeStartedAt === null || watch.changeFinishedAt === null) blockers.push(t('変更の始まり・終わりを取れませんでした（{reason}）', { reason: watch.stopReason }));
    if (!watch.authenticated && Object.values(plan.headers).some((h) => typeof h !== 'string')) blockers.push(t('秘密のヘッダーを付けられず、ログインの要らない要求しか測れていません'));
  }
  if (c.e2e && !e2e?.ran) blockers.push(t('E2E が流れていません（{reason}）', { reason: e2e?.reason ?? '?' }));

  if (c.state && watch?.final) {
    const s = watch.final.state;
    check('state', t('変更が成功で終わった'), plan.phase.done.includes(s), s, plan.phase.done);
  }
  if (c.e2e && e2e?.ran) {
    const total = e2e.passed + e2e.failed + e2e.errored;
    let ok = e2e.failed === 0 && e2e.errored === 0 && total >= c.e2e.minTests;
    if (c.e2e.flakyIsFailure) ok = ok && e2e.flaky === 0;
    check('e2e', t('E2E が全件成功'), ok, { passed: e2e.passed, failed: e2e.failed, errored: e2e.errored, flaky: e2e.flaky }, { failed: 0, minTests: c.e2e.minTests });
  }
  if (load) {
    for (const w of WINDOWS) check(`errors_${w}`, t('{window}のエラーが {n} 件以下', { window: jpWindow(w), n: c.maxErrors[w] }), load[w].errors <= c.maxErrors[w], load[w].errors, c.maxErrors[w]);
    for (const w of WINDOWS) check(`requests_${w}`, t('{window}に {n} 件以上送った', { window: jpWindow(w), n: c.minRequests[w] }), load[w].requests >= c.minRequests[w], load[w].requests, c.minRequests[w]);
    if (c.duringP95MsMax !== undefined) {
      const d = load.during.p95Ms;
      check('during_p95', t('最中の p95 が上限以下'), d !== null && d <= c.duringP95MsMax, d, c.duringP95MsMax);
    }
    if (c.afterP95) {
      const a = c.afterP95;
      const before = load.before;
      const after = load.after.p95Ms;
      let limit: number;
      let description: string;
      if (before.requests >= a.baselineMinRequests && before.p95Ms !== null) {
        limit = before.p95Ms * a.ratioMax + a.slackMs;
        description = t('後の p95 が前の p95 × {ratio} + {slack}ms 以下', { ratio: a.ratioMax, slack: a.slackMs });
      } else {
        limit = a.fallbackMsMax;
        description = t('後の p95 が {limit}ms 以下（前が {n} 件未満なので固定の上限）', { limit, n: a.baselineMinRequests });
      }
      check('after_p95', description, after !== null && after <= limit, after, Math.round(limit * 10) / 10);
    }
  }

  let verdict: Verdict = blockers.length ? 'inconclusive' : checks.every((x) => x.ok) ? 'pass' : 'fail';
  // 変更そのものの失敗は、測れていなくても fail（先へ進めてはいけないことは確か）
  if (checks.some((x) => x.id === 'state' && !x.ok)) verdict = 'fail';
  return { verdict, blockers, failedChecks: checks.filter((x) => !x.ok).map((x) => x.id), checks };
}

// ---- 記録 ----

const iso = (s: number | null | undefined): string | null => (s === null || s === undefined ? null : new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'));

export function buildRecord(opts: { plan: WatchPlan; watch: WatchResult | null; samples: Sample[] | null; e2e: E2eSummary | null; meta: Record<string, string>; now?: Date }) {
  const { plan, watch } = opts;
  const load = watch && opts.samples ? summarize(opts.samples, watch.changeStartedAt, watch.changeFinishedAt) : null;
  const result = judge(plan, watch, load, opts.e2e);
  return {
    schemaVersion: 1,
    plan: plan.name,
    createdAt: (opts.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ...result,
    change: {
      id: watch?.final?.id ?? watch?.initial?.id ?? null,
      previousId: watch?.initial?.id ?? null,
      finalState: watch?.final?.state ?? null,
      startedAt: iso(watch?.changeStartedAt),
      finishedAt: iso(watch?.changeFinishedAt),
      detail: watch?.final?.detail ?? watch?.initial?.detail ?? null,
      events: (watch?.events ?? []).map(({ observedAt, ...e }) => ({ observedAt: iso(observedAt), ...e })),
    },
    load: watch && load
      ? {
          baseUrl: watch.baseUrl,
          authenticated: watch.authenticated,
          ratePerSecond: watch.ratePerSecond,
          timeoutSeconds: watch.timeoutSeconds,
          requests: watch.requests,
          watchStartedAt: iso(watch.watchStartedAt),
          watchStoppedAt: iso(watch.watchStoppedAt),
          stopReason: watch.stopReason,
          phaseErrors: watch.phaseErrors,
          ...load,
        }
      : null,
    e2e: opts.e2e,
    criteria: plan.criteria,
    meta: opts.meta,
  };
}

export type WatchRecord = ReturnType<typeof buildRecord>;

const ms = (v: number | null) => (v === null ? '-' : String(Math.round(v)));

/** 人が読む要約（Markdown。CI のログ・Job Summary・MR のコメントにそのまま貼れる） */
export function renderRecord(r: WatchRecord): string {
  const label = { pass: t('合格'), fail: t('不合格'), inconclusive: t('判定できず') }[r.verdict];
  const lines = [`## ${t('{plan} の合否: {verdict}', { plan: r.plan, verdict: label })}`, ''];
  for (const b of r.blockers) lines.push(`- ${t('判定できない理由: {reason}', { reason: b })}`);
  if (r.blockers.length) lines.push('');
  lines.push(t('変更: {start} → {end}（状態 {state}、{id}）', { start: r.change.startedAt ?? '-', end: r.change.finishedAt ?? '-', state: r.change.finalState ?? '-', id: r.change.id ?? '-' }));
  if (r.e2e) {
    lines.push(t('E2E: 実行 {ran}・成功 {passed}・失敗 {failed}・異常 {errored}・flaky {flaky}', { ran: r.e2e.ran ? 'yes' : 'no', passed: r.e2e.passed, failed: r.e2e.failed, errored: r.e2e.errored, flaky: r.e2e.flaky }));
    for (const x of r.e2e.failedTests) lines.push(`  - ${t('落ちた: {test}', { test: x })}`);
  }
  if (r.load) {
    lines.push('', t('送った要求: {rate} 件/秒（ログイン {auth}）', { rate: r.load.ratePerSecond, auth: r.load.authenticated ? 'yes' : 'no' }), '');
    lines.push(`| ${t('区間')} | ${t('件数')} | ${t('エラー')} | p50 (ms) | p95 (ms) | p99 (ms) |`, '|---|---:|---:|---:|---:|---:|');
    for (const w of WINDOWS) {
      const s = r.load[w];
      lines.push(`| ${jpWindow(w)} | ${s.requests} | ${s.errors} | ${ms(s.p50Ms)} | ${ms(s.p95Ms)} | ${ms(s.p99Ms)} |`);
    }
    for (const w of WINDOWS) {
      const by = r.load[w].errorsByRequest;
      if (Object.keys(by).length) lines.push('', t('{window}のエラーの内訳: {list}', { window: jpWindow(w), list: Object.entries(by).map(([k, n]) => `${k}=${n}`).join(', ') }));
    }
  }
  lines.push('', t('基準:'));
  for (const c of r.checks) lines.push(`- [${c.ok ? 'OK' : 'NG'}] ${t('{description}（実測 {actual} / 基準 {threshold}）', { description: c.description, actual: JSON.stringify(c.actual), threshold: JSON.stringify(c.threshold) })}`);
  return lines.join('\n') + '\n';
}

/** 合否 → 終了コード（run と揃える: 0 合格 / 1 不合格 / 3 判断できなかった） */
export const verdictExitCode = (v: Verdict): number => (v === 'pass' ? 0 : v === 'fail' ? 1 : 3);
