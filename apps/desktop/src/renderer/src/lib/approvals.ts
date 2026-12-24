/**
 * CI の手動承認（#1332）の画面の純粋な部分（test/approvals.test.mjs）: 件数の並び、対象のアドレスの並び、ジョブの状態の言葉。
 */
import { t } from './i18n';

type Counts = { create: number; update: number; delete: number; replace: number };
/** 件数（0 は出さない）。削除・作り直しを先頭に。danger は赤で出すもの */
export function planCounts(counts: Counts): Array<{ key: keyof Counts; label: string; n: number; danger: boolean }> {
  const all: Array<{ key: keyof Counts; label: string; danger: boolean }> = [
    { key: 'delete', label: t('削除'), danger: true },
    { key: 'replace', label: t('作り直し'), danger: true },
    { key: 'update', label: t('更新'), danger: false },
    { key: 'create', label: t('作成'), danger: false },
  ];
  return all.map((c) => ({ ...c, n: counts[c.key] })).filter((c) => c.n > 0);
}

const ORDER = ['delete', 'replace', 'update', 'create'];
/** 対象のアドレス: 削除・作り直し → 更新 → 作成（同じ action の中は元の順） */
export function orderedChanges<T extends { action: string }>(changes: T[]): T[] {
  const rank = (a: string) => { const i = ORDER.indexOf(a); return i < 0 ? ORDER.length : i; };
  return changes.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c.action) - rank(b.c.action) || a.i - b.i).map((x) => x.c);
}

/** action の言葉（知らないものはそのまま） */
export function actionLabel(action: string): string {
  return ({ delete: t('削除'), replace: t('作り直し'), update: t('更新'), create: t('作成') } as Record<string, string>)[action] ?? action;
}

/** 起動したジョブの状態。tone: 色（run・ok・ng） */
export function jobStatus(status: string): { label: string; tone: 'run' | 'ok' | 'ng'; done: boolean } {
  if (status === 'success') return { label: t('適用しました'), tone: 'ok', done: true };
  if (status === 'failed') return { label: t('止まりました'), tone: 'ng', done: true };
  if (status === 'canceled' || status === 'skipped') return { label: t('取り消されました'), tone: 'ng', done: true };
  if (status === 'running') return { label: t('実行中'), tone: 'run', done: false };
  return { label: t('起動を待っています'), tone: 'run', done: false };
}
