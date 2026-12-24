/**
 * 初回起動の推奨設定。「どこで使うか」とこの PC の資源から、各設定の推奨値を決める（純粋）。
 * 書き込むのはアプリ（main）。値の範囲は各設定の読み込み側（runConcurrency 等）に合わせる。
 */
import type { UsePlace } from './agreement';

export type MachineInfo = {
  /** 論理コア数 */
  cpus: number;
  /** 搭載メモリ（GB） */
  memGB: number;
  /** userData のあるディスクの空き（MB）。測れなければ undefined */
  freeMB?: number;
  /** git config user.name。無ければ undefined */
  gitName?: string;
};

export type RecommendedSetup = {
  autoUpdateCheck: boolean;
  notifications: { waiting: boolean; finished: boolean; sound: boolean };
  runConcurrency: number;
  runsQuotaMB: number;
  name: string;
  cli: boolean;
};

/** 並列はブラウザ 1 つで 300〜500MB 使い、同じアカウントのテストはログインを共有するので、推奨は 2 まで */
const MAX_RECOMMENDED_CONCURRENCY = 2;

export function recommendSetup(use: UsePlace, m: MachineInfo): RecommendedSetup {
  const byCpu = Math.floor(m.cpus / 2);
  const byMem = Math.floor(m.memGB / 4);
  const runConcurrency = Math.max(1, Math.min(MAX_RECOMMENDED_CONCURRENCY, byCpu, byMem));
  // 空きの 1% を 100MB 単位で、200〜1000MB に収める
  const quota = m.freeMB === undefined ? 200 : Math.round((m.freeMB * 0.01) / 100) * 100;
  const runsQuotaMB = Math.max(200, Math.min(1000, quota));
  return {
    autoUpdateCheck: use !== 'restricted',
    notifications: { waiting: true, finished: true, sound: use === 'personal' },
    runConcurrency,
    runsQuotaMB,
    name: m.gitName?.trim() ?? '',
    cli: true,
  };
}
