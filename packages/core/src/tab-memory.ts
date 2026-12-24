/**
 * タブのメモリ: アプリの中のブラウザで、見えているタブがどれだけメモリを使っているか（純粋。main が
 * プロセスの使用量と CDP の JS ヒープ・DOM の数を集め、renderer が枠の下の列に出す）。
 */
export type TabMemory = {
  /** タブのプロセスが使っているメモリ（byte）。取れなければ undefined */
  process?: number;
  /** JS ヒープの使用中と確保済み（byte） */
  heapUsed?: number;
  heapTotal?: number;
  /** DOM の数 */
  nodes?: number;
  documents?: number;
  listeners?: number;
};

/** 大きさの文: 850 B・12 KB・1.2 MB・142 MB・1.4 GB（1000 区切り。速さの formatRate と揃える） */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  if (bytes < 1_000_000) return `${bytes < 10_000 ? (bytes / 1000).toFixed(1) : Math.round(bytes / 1000)} KB`;
  if (bytes < 1_000_000_000) return `${bytes < 10_000_000 ? (bytes / 1_000_000).toFixed(1) : Math.round(bytes / 1_000_000)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

/** 枠の下の列に出す数: プロセスの使用量、取れなければ JS ヒープ */
export function memoryHeadline(m: TabMemory | null | undefined): number | undefined {
  return m?.process ?? m?.heapUsed;
}
