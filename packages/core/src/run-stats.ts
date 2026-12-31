/**
 * テスト先ごとの成功率と、落ちた理由の内訳（#985）。記録 DB の行から数えるだけで、AI は使わない。
 * CLI（gnosis-echo runs stats）と画面（テストの一覧の上）が同じ形を出す。
 *
 * 成功率 = 成功 / (成功 + 失敗)。人が止めたものは分母に入れず、件数と理由にだけ出す（止めたのは壊れたからとは限らない。
 * runs.ts の newlyFailedCases と同じ扱い）。走らせなかったもの（skipped）は数えない。
 * agent send の確かめ（agent-check.ts）もテストではないので数えない。
 */
import { isAgentCheckId } from './agent-check';
import { deviceLabel, runItemKey } from './device';
import { FAILURE_REASONS, FAILURE_REASON_LABEL, classifyFailure, type FailureReason } from './failure-reasons';
import type { RecordStore } from './record-store';
import type { RunTrigger } from './records';
import type { CaseResult } from './schema';

export const DEFAULT_STATS_DAYS = 30;

export type StatRow = {
  /** テスト別ならテストの id、端末別なら端末（pc か端末の名前）、全体は空 */
  key: string;
  label: string;
  passed: number;
  failed: number;
  stopped: number;
  /** 成功 / (成功 + 失敗)。0〜1。どちらも 0 なら null */
  rate: number | null;
  reasons: Array<{ reason: FailureReason; label: string; count: number }>;
  /** 節の前提を見た数の合計（#986。checked = 目印を見た節、missed = 欠けていた節、missedPassed = 欠けていたのに通った節） */
  needs: NeedsCount;
};

export type NeedsCount = { checked: number; missed: number; missedPassed: number };

export type RunStats = {
  days: number;
  /** 絞ったきっかけ（無ければ全部） */
  trigger?: RunTrigger;
  since: string;
  until: string;
  /** 期間に始まった実行の数 */
  runs: number;
  total: StatRow;
  byTest: StatRow[];
  byDevice: StatRow[];
};

/** 数える 1 件（記録 DB の行 ＋ 落ちた理由）。 */
export type StatInput = {
  run: string;
  test: string;
  testTitle: string;
  device?: string;
  status: 'passed' | 'failed' | 'cancelled' | 'skipped';
  reason: FailureReason | null;
  needs?: NeedsCount;
};

type Acc = { key: string; label: string; passed: number; failed: number; stopped: number; reasons: Map<FailureReason, number>; needs: NeedsCount };

const acc = (key: string, label: string): Acc => ({ key, label, passed: 0, failed: 0, stopped: 0, reasons: new Map(), needs: { checked: 0, missed: 0, missedPassed: 0 } });

function add(a: Acc, r: StatInput): void {
  if (r.status === 'passed') a.passed++;
  else if (r.status === 'failed') a.failed++;
  else if (r.status === 'cancelled') a.stopped++;
  if (r.reason) a.reasons.set(r.reason, (a.reasons.get(r.reason) ?? 0) + 1);
  if (r.needs) {
    a.needs.checked += r.needs.checked;
    a.needs.missed += r.needs.missed;
    a.needs.missedPassed += r.needs.missedPassed;
  }
}

function row(a: Acc): StatRow {
  const n = a.passed + a.failed;
  return {
    key: a.key,
    label: a.label,
    passed: a.passed,
    failed: a.failed,
    stopped: a.stopped,
    rate: n === 0 ? null : a.passed / n,
    // 多い順。同数なら分類の並び（FAILURE_REASONS）の順
    reasons: [...a.reasons]
      .sort((x, y) => y[1] - x[1] || FAILURE_REASONS.indexOf(x[0]) - FAILURE_REASONS.indexOf(y[0]))
      .map(([reason, count]) => ({ reason, label: FAILURE_REASON_LABEL[reason], count })),
    needs: { ...a.needs },
  };
}

/** 低い順（直すべきものが上）。成功率が無いもの（止めただけ）は最後 */
const byRate = (x: StatRow, y: StatRow) =>
  (x.rate ?? 2) - (y.rate ?? 2) || y.passed + y.failed - (x.passed + x.failed) || x.label.localeCompare(y.label);

/** 記録を数える。rows は新しい順（テストの名前は新しい記録のものを使う）。 */
export function summarizeStats(rows: readonly StatInput[], range: { days: number; trigger?: RunTrigger; since: string; until: string }): RunStats {
  const total = acc('', '');
  const tests = new Map<string, Acc>();
  const devices = new Map<string, Acc>();
  const runs = new Set<string>();
  for (const r of rows) {
    if (r.status === 'skipped') continue;
    runs.add(r.run);
    add(total, r);
    let tAcc = tests.get(r.test);
    if (!tAcc) tests.set(r.test, (tAcc = acc(r.test, r.testTitle)));
    add(tAcc, r);
    const dev = r.device ?? 'pc';
    let dAcc = devices.get(dev);
    if (!dAcc) devices.set(dev, (dAcc = acc(dev, deviceLabel(dev as Parameters<typeof deviceLabel>[0]))));
    add(dAcc, r);
  }
  return {
    ...range,
    runs: runs.size,
    total: row(total),
    byTest: [...tests.values()].map(row).sort(byRate),
    byDevice: [...devices.values()].map(row).sort(byRate),
  };
}

/**
 * 記録 DB から、プロジェクトの期間（既定 30 日）の成功率と理由を出す。
 * 理由は記録に書いてあればそれを、無ければ（#985 より前の記録）証拠の result.json をその場で分類する。
 * 前の記録は書き換えない（記録は追記だけ）。
 */
export function recordStats(
  store: RecordStore,
  project: string,
  opts: { days?: number; trigger?: RunTrigger; now?: Date; readResult: (runId: string, caseId: string) => CaseResult | null },
): RunStats {
  const days = opts.days ?? DEFAULT_STATS_DAYS;
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = store.listRecordsSince(project, since, opts.trigger).filter((r) => !isAgentCheckId(r.test)).map((r): StatInput => {
    const reason =
      r.reason ??
      classifyFailure(r.status === 'failed' ? opts.readResult(r.runId, runItemKey(r.test, r.device)) : null, r.status);
    return { run: r.run, test: r.test, testTitle: r.testTitle, ...(r.device ? { device: r.device } : {}), status: r.status, reason, ...(r.needs ? { needs: r.needs } : {}) };
  });
  return summarizeStats(rows, { days, ...(opts.trigger ? { trigger: opts.trigger } : {}), since, until: now.toISOString() });
}

/** 0.283… → "28%"。成功率が無ければ "—" */
export function formatSuccessRate(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}
