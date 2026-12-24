import type { RunManifest } from './schema';

/** テスト 1 件の最新の結果。実行履歴（新しい順）から導出する。 */
export type LatestCaseStatus = {
  status: 'passed' | 'failed';
  runId: string;
  /** 人が中止したテスト（一覧では「中止」として見せる）。 */
  cancelled?: boolean;
};

/**
 * テストごとの最新結果。runs は listRuns() の並び（新しい順）で渡す。
 * 一覧の ○× と「前回成功 → 今回失敗」の判定の両方がこの 1 つの導出に乗る。
 */
export function latestStatusByCase(runs: RunManifest[]): Map<string, LatestCaseStatus> {
  const m = new Map<string, LatestCaseStatus>();
  for (const r of runs) {
    for (const c of r.cases) {
      if (!m.has(c.caseId)) {
        m.set(c.caseId, { status: c.status, runId: r.runId, cancelled: c.cancelled });
      }
    }
  }
  return m;
}

/**
 * 今回の実行で「新しく失敗した」テスト（前回は成功で、今回は失敗）。
 * 中止したテストは失敗扱いにしない（人が止めただけで、壊れたとは限らない）。
 * 終了通知の本文と、一覧で太字にする行（未確認の失敗）を決めるのに使う。
 */
export function newlyFailedCases(
  previous: Map<string, LatestCaseStatus>,
  manifest: RunManifest,
): string[] {
  return manifest.cases
    .filter((c) => c.status === 'failed' && !c.cancelled && previous.get(c.caseId)?.status === 'passed')
    .map((c) => c.caseId);
}

/** 実行の結果の内訳。通知・小窓・下部バーで同じ数字を出すための 1 か所。 */
export function summarizeRun(manifest: RunManifest): {
  passed: number;
  failed: number;
  cancelled: number;
} {
  let passed = 0;
  let failed = 0;
  let cancelled = 0;
  for (const c of manifest.cases) {
    if (c.cancelled) cancelled++;
    else if (c.status === 'passed') passed++;
    else failed++;
  }
  return { passed, failed, cancelled };
}
