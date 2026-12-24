/**
 * 実行記録（runs/）の保持。録画・trace・スクショは 1 ランで数十 MB になり、放っておくと
 * ディスクを食い続けるので、プロジェクトごとに「合計の上限」を決めて古いランから消す。
 *
 * 判断（どれを消すか）は純粋関数 planRunsPruning に寄せ、ファイル操作は pruneRuns が持つ。
 * 上限はこの PC の設定（プロジェクトには入れない。ディスクの事情は PC ごとに違う）。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 既定の上限。200MB ≒ 数ラン分。足りなければ設定で増やす。 */
export const DEFAULT_RUNS_QUOTA_MB = 200;

export type RunUsage = {
  runId: string;
  /** そのランのフォルダ以下の合計バイト数。 */
  bytes: number;
};

export type PruneResult = {
  /** 消したラン（古い順）。 */
  deleted: string[];
  bytesBefore: number;
  bytesAfter: number;
};

/**
 * どのランを消すかを決める。runs は古い順に渡す（runId は辞書順＝時刻順）。
 *
 * - 合計が quotaBytes 以下になるまで、古いものから消す
 * - protect に入っているラン（いま実行中のもの）と、**いちばん新しいラン**は消さない。
 *   最新を守るのは、それ 1 つで上限を超えていても直近の結果が見られるようにするため
 * - quotaBytes <= 0 は「制限しない」
 */
export function planRunsPruning(
  runs: readonly RunUsage[],
  quotaBytes: number,
  protect: Iterable<string> = [],
): string[] {
  if (!(quotaBytes > 0)) return [];
  const keep = new Set(protect);
  if (runs.length > 0) keep.add(runs[runs.length - 1]!.runId);
  let total = runs.reduce((sum, r) => sum + r.bytes, 0);
  const victims: string[] = [];
  for (const r of runs) {
    if (total <= quotaBytes) break;
    if (keep.has(r.runId)) continue;
    victims.push(r.runId);
    total -= r.bytes;
  }
  return victims;
}

/** フォルダ以下の合計バイト数。読めないものは 0 と数える（途中で落ちない）。 */
export function dirSize(dir: string): number {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try {
          total += fs.statSync(p).size;
        } catch {
          /* 消えた直後など。0 として進む */
        }
      }
    }
  }
  return total;
}

/**
 * runs/ の各ランの容量。古い順。manifest.json の無いフォルダ（書き込み途中・壊れたもの）も
 * ディスクは使っているので数に入れる。
 */
export function measureRuns(runsDir: string): RunUsage[] {
  if (!fs.existsSync(runsDir)) return [];
  return fs
    .readdirSync(runsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .map((runId) => ({ runId, bytes: dirSize(path.join(runsDir, runId)) }));
}

export const mbToBytes = (mb: number): number => Math.round(mb * 1024 * 1024);

/**
 * 上限を超えていたら古いランから消す。実行の終了時に呼ぶ。
 * @param protect 消してはいけない runId（いま書いている最中のラン）
 */
export function pruneRuns(
  runsDir: string,
  quotaBytes: number,
  protect: Iterable<string> = [],
): PruneResult {
  const runs = measureRuns(runsDir);
  const bytesBefore = runs.reduce((s, r) => s + r.bytes, 0);
  const victims = planRunsPruning(runs, quotaBytes, protect);
  let freed = 0;
  const deleted: string[] = [];
  for (const runId of victims) {
    const dir = path.join(runsDir, runId);
    // runsDir の直下だけを消す（runId に区切り文字が混ざっていても外へ出ない）
    if (path.dirname(dir) !== path.resolve(runsDir)) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      deleted.push(runId);
      freed += runs.find((r) => r.runId === runId)?.bytes ?? 0;
    } catch {
      /* 開かれているファイルがあるなど。次回の実行でまた試す */
    }
  }
  return { deleted, bytesBefore, bytesAfter: bytesBefore - freed };
}

/** 人が読む容量表記（MB 単位、1 桁）。 */
export function formatMB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
