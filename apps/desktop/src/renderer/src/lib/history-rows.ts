/**
 * 操作の履歴（アプリの中のブラウザで人がした手）の renderer 側の扱い。
 * 区切りごとにまとめる・今日見た画面のパス・時刻の表示。純粋な関数だけ。AI に渡す形は core の history-ai.ts。
 */

type Step = { action: string; describe: string; value?: string; key?: string; name?: string; role?: string; path?: string };

export type HistoryItem =
  | { id: string; t: string; account: string; device: string; kind: 'step'; url: string; title?: string; step: Step; shot?: string; moved?: { url: string; title?: string }; fails?: number; ok?: boolean }
  | { id: string; t: string; account: string; device: string; kind: 'nav'; url: string; title?: string; shot?: string; how: 'open' | 'typed' | 'back' | 'forward' | 'reload' | 'link' }
  | { id: string; t: string; account: string; device: string; kind: 'mark'; title: string };

export type HistorySection = {
  /** 区切り。先頭の区切りより前の手は null（見出しは時刻だけ） */
  mark: Extract<HistoryItem, { kind: 'mark' }> | null;
  rows: Array<Exclude<HistoryItem, { kind: 'mark' }>>;
};

/** 区切りごとにまとめる（古い順のまま） */
export function groupHistory(items: HistoryItem[]): HistorySection[] {
  const out: HistorySection[] = [];
  let cur: HistorySection | null = null;
  for (const it of items) {
    if (it.kind === 'mark') {
      cur = { mark: it, rows: [] };
      out.push(cur);
      continue;
    }
    if (!cur) {
      cur = { mark: null, rows: [] };
      out.push(cur);
    }
    cur.rows.push(it);
  }
  return out;
}

/** いまの区切り（最後の区切りから後）の手。区切りが無ければ全部 */
export function currentSection(items: HistoryItem[]): HistorySection {
  const sections = groupHistory(items);
  return sections[sections.length - 1] ?? { mark: null, rows: [] };
}

/** 区切りの見出しに出す時刻（HH:MM） */
export function clock(t: string): string {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 今日の履歴から「見た画面」のパス（対象の中だけ。クエリは見ない）。遷移図の画面の path と突き合わせる */
export function seenPaths(items: HistoryItem[], baseUrl: string): Set<string> {
  const out = new Set<string>();
  const add = (url: string | undefined) => {
    if (!url) return;
    const p = pathnameWithin(url, baseUrl);
    if (p) out.add(p);
  };
  for (const it of items) {
    if (it.kind === 'mark') continue;
    add(it.url);
    if (it.kind === 'step') add(it.moved?.url);
  }
  return out;
}

/** 対象の URL の中なら、そのパス名（クエリ無し・末尾の / 無し）。外なら null */
export function pathnameWithin(url: string, baseUrl: string): string | null {
  try {
    const u = new URL(url);
    const b = new URL(baseUrl);
    if (u.origin !== b.origin) return null;
    const p = u.pathname.replace(/\/+$/, '');
    return p || '/';
  } catch {
    return null;
  }
}

/** 遷移図の画面の path を同じ形に（クエリ無し・末尾の / 無し） */
export function screenPathKey(path: string): string {
  const p = path.replace(/[?#].*$/, '').replace(/\/+$/, '');
  return p || '/';
}
