/**
 * `gnosis-echo watch run` の動く部分: 決まった速さで要求を送り、phase.command で変更の段階を読み、
 * 変更が終わってから stop.afterSeconds 経ったら止める。結果は samples.jsonl（1 要求 1 行）と watch.json。
 *
 * - 送る時刻は「始めた時刻 + i / rate」で先に決める。応答を待たずに次を送る（同時に待つ数が maxInFlight を超えたら送らず rejected）
 * - 段階の読みは送るのと別に回す（読みが遅くても送る量は変えない）。読めなかった回は数えて次で読む
 * - 秘密のヘッダー（valueFrom）は baseUrl の origin が使えるページに入っているときだけ付ける。値はファイル・ログに出さない
 */
import { execFile } from 'node:child_process';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveSecretFor, toOrigin } from '@gnosis-echo/core';
import { t } from './i18n';
import { classify, expandEnv, parsePhaseOutput, PhaseTracker, type PhaseState, type Sample, type StopReason, type WatchPlan, type WatchRequest, type WatchResult } from './watch';

export interface Probe {
  (url: string, init: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number }): Promise<{ status: number } | { error: 'timeout' | 'conn_error' }>;
}

/** 転送はたどらない（3xx をそのまま数える。秘密のヘッダーを転送先へ出さない） */
export const fetchProbe: Probe = async (url, init) => {
  try {
    const res = await fetch(url, { method: init.method, headers: init.headers, body: init.body, redirect: 'manual', signal: AbortSignal.timeout(init.timeoutMs) });
    await res.arrayBuffer().catch(() => undefined);
    return { status: res.status };
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    return { error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'conn_error' };
  }
};

/** phase.command を 1 回走らせて状態を読む（シェルを通さない） */
export function readPhase(command: string[], timeoutSeconds: number, cwd: string): Promise<PhaseState> {
  return new Promise((resolve, reject) => {
    execFile(command[0], command.slice(1), { cwd, timeout: timeoutSeconds * 1000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const why = String(stderr || err.message).trim().split('\n').slice(-1)[0]?.slice(0, 300) ?? '';
        reject(new Error(t('phase.command が失敗しました: {why}', { why })));
        return;
      }
      try {
        resolve(parsePhaseOutput(stdout));
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** 計画のヘッダーを組み立てる。secret = valueFrom のものを付けたヘッダー、plain = 付けないヘッダー */
export function buildHeaders(plan: WatchPlan, baseUrl: string): { plain: Record<string, string>; secret: Record<string, string>; authenticated: boolean } {
  const origin = toOrigin(baseUrl) ?? '';
  const plain: Record<string, string> = {};
  const secret: Record<string, string> = {};
  let authenticated = false;
  for (const [k, h] of Object.entries(plan.headers)) {
    if (typeof h === 'string') {
      plain[k] = expandEnv(h);
      continue;
    }
    // 使えるページに無ければ throw（値は返さない）。登録が無ければ付けずに続ける（判定は「測れていない」になる）
    const s = resolveSecretFor(h.valueFrom, origin);
    if (s) {
      secret[k] = s.value;
      authenticated = true;
    }
  }
  return { plain, secret: { ...plain, ...secret }, authenticated };
}

export interface WatchRunOptions {
  plan: WatchPlan;
  baseUrl: string;
  outDir: string;
  /** phase.command を走らせる場所 */
  cwd: string;
  probe?: Probe;
  phase?: () => Promise<PhaseState>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  signal?: AbortSignal;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isoOf = (s: number | null) => (s === null ? '-' : new Date(s * 1000).toISOString());

export async function runWatch(opts: WatchRunOptions): Promise<WatchResult> {
  const { plan, baseUrl } = opts;
  const now = opts.now ?? (() => Date.now() / 1000);
  const sleep = opts.sleep ?? realSleep;
  const log = opts.log ?? (() => undefined);
  const probe = opts.probe ?? fetchProbe;
  const phase = opts.phase ?? (() => readPhase(plan.phase.command, plan.phase.timeoutSeconds, opts.cwd));
  const headers = buildHeaders(plan, baseUrl);
  const base = baseUrl.replace(/\/+$/, '');

  mkdirSync(opts.outDir, { recursive: true });
  const out = createWriteStream(path.join(opts.outDir, 'samples.jsonl'));
  const counts: Record<string, number> = {};
  const record = (s: Sample) => {
    out.write(JSON.stringify(s) + '\n');
    counts[s.outcome] = (counts[s.outcome] ?? 0) + 1;
  };

  const tracker = new PhaseTracker(plan.phase);
  let phaseErrors = 0;
  let pending: Promise<void> | null = null;
  const inFlight = new Set<Promise<void>>();

  const one = async (req: WatchRequest, sched: number) => {
    const body = req.body === undefined ? undefined : JSON.stringify(req.body);
    const h: Record<string, string> = { ...(req.auth ? headers.secret : headers.plain), 'x-request-id': randomUUID() };
    if (body !== undefined && !Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) h['Content-Type'] = 'application/json';
    let r: Awaited<ReturnType<Probe>>;
    try {
      r = await probe(base + req.path, { method: req.method, headers: h, body, timeoutMs: plan.timeoutSeconds * 1000 });
    } catch {
      r = { error: 'conn_error' };
    }
    const done = now();
    const status = 'status' in r ? r.status : 0;
    record({ name: req.name, sched: Math.round(sched * 1000) / 1000, latencyMs: Math.round((done - sched) * 10000) / 10, status, outcome: classify(status, req.expect, 'error' in r ? r.error : undefined) });
  };

  const startedAt = now();
  const interval = 1 / plan.rate;
  let nextPoll = startedAt;
  let lastReport = startedAt;
  let stopAt: number | null = null;
  let stopReason: StopReason = 'interrupted';
  let i = 0;

  for (;;) {
    const t0 = now();
    if (opts.signal?.aborted) {
      stopReason = 'interrupted';
      break;
    }
    if (!pending && t0 >= nextPoll) {
      nextPoll = t0 + plan.phase.everySeconds;
      pending = phase().then(
        (s) => {
          const before = [tracker.startedAt, tracker.finishedAt];
          tracker.observe(s, now());
          if (before[0] === null && tracker.startedAt !== null) log(t('変更の始まりを見つけました: {at}（状態 {state}）', { at: isoOf(tracker.startedAt), state: s.state }));
          if (before[1] === null && tracker.finishedAt !== null) log(t('変更の終わりを見つけました: {at}（状態 {state}）', { at: isoOf(tracker.finishedAt), state: s.state }));
        },
        (e) => {
          phaseErrors++;
          log(t('段階を読めませんでした（次で読み直します）: {error}', { error: e instanceof Error ? e.message : String(e) }));
        },
      ).finally(() => {
        pending = null;
      });
    }
    if (stopAt === null) {
      if (tracker.done) {
        stopAt = (tracker.finishedAt as number) + plan.stop.afterSeconds;
        stopReason = 'after_window_done';
      } else if (tracker.startedAt === null && t0 - startedAt >= plan.stop.waitStartSeconds) {
        stopAt = t0;
        stopReason = 'change_not_found';
      } else if (tracker.startedAt !== null && t0 - tracker.startedAt >= plan.stop.maxChangeSeconds) {
        stopAt = t0;
        stopReason = 'change_not_finished';
      }
    }
    if (t0 - lastReport >= 60) {
      lastReport = t0;
      log(t('送った {n} 件: {counts}', { n: i, counts: JSON.stringify(counts) }));
    }
    const sched = startedAt + i * interval;
    if (stopAt !== null && sched >= stopAt) break;
    if (sched > t0) {
      await sleep(Math.min(sched - t0, Math.max(0, nextPoll - t0), 1) * 1000);
      continue;
    }
    const req = plan.requests[i % plan.requests.length];
    i++;
    if (inFlight.size >= plan.maxInFlight) {
      record({ name: req.name, sched: Math.round(sched * 1000) / 1000, latencyMs: null, status: 0, outcome: 'rejected' });
      continue;
    }
    const p = one(req, sched).finally(() => inFlight.delete(p));
    inFlight.add(p);
  }

  // 送った分の応答は待つ（タイムアウトで必ず返る）。段階の読みは待たない
  await Promise.all(inFlight);
  await new Promise<void>((r) => out.end(r));
  const result: WatchResult = {
    plan: plan.name,
    baseUrl: base,
    watchStartedAt: startedAt,
    watchStoppedAt: now(),
    stopReason,
    changeStartedAt: tracker.startedAt,
    changeFinishedAt: tracker.finishedAt,
    initial: tracker.initial,
    final: tracker.final,
    events: tracker.events,
    phaseErrors,
    authenticated: headers.authenticated,
    ratePerSecond: plan.rate,
    timeoutSeconds: plan.timeoutSeconds,
    requests: plan.requests.map((r) => r.name),
    sent: i,
  };
  writeFileSync(path.join(opts.outDir, 'watch.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}
