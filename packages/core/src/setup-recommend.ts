/**
 * 初回起動の推奨設定。「どこで使うか」とこの PC の資源から、各設定の推奨値を決める（純粋）。
 * 書き込むのはアプリ（main）。値の範囲は各設定の読み込み側（runsQuotaMB 等）に合わせる。
 * 同時に走らせるテストの数はここで決めない（既定の 1 件ずつのまま）。並列はベータで、同じアカウントのテストがログインを壊し合うことがあるので、人が選んだときだけにする
 */
import type { UsePlace } from './agreement';

export type MachineInfo = {
  /** userData のあるディスクの空き（MB）。測れなければ undefined */
  freeMB?: number;
  /** git config user.name。無ければ undefined */
  gitName?: string;
};

export type RecommendedSetup = {
  autoUpdateCheck: boolean;
  notifications: { waiting: boolean; finished: boolean; sound: boolean };
  runsQuotaMB: number;
  name: string;
  cli: boolean;
};

export function recommendSetup(use: UsePlace, m: MachineInfo): RecommendedSetup {
  // 空きの 1% を 100MB 単位で、200〜1000MB に収める
  const quota = m.freeMB === undefined ? 200 : Math.round((m.freeMB * 0.01) / 100) * 100;
  const runsQuotaMB = Math.max(200, Math.min(1000, quota));
  return {
    autoUpdateCheck: use !== 'restricted',
    notifications: { waiting: true, finished: true, sound: use === 'personal' },
    runsQuotaMB,
    name: m.gitName?.trim() ?? '',
    cli: true,
  };
}
