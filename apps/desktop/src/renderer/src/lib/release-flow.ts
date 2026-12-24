/**
 * 左の欄の「変更の流れ」の並べ方（純粋な計算。描画は ChangeFlow.tsx）。
 * 変更を日ごとにまとめる（今日・昨日・それより前は日付）。日付の区切りはこの端末の現地時間。
 */
export type DayKey = 'today' | 'yesterday' | 'date';
export type DayGroup<T> = { key: DayKey; date: string; items: T[] };

const dateOf = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** 新しい順の変更を、日ごとの束にする（束の順も新しい順。日付の読めない変更は最後の束に） */
export function groupByDay<T extends { at: string }>(items: readonly T[], now: Date = new Date()): DayGroup<T>[] {
  const today = dateOf(now.toISOString());
  const yesterday = dateOf(new Date(now.getTime() - 86_400_000).toISOString());
  const groups: DayGroup<T>[] = [];
  for (const item of items) {
    const date = dateOf(item.at);
    const last = groups[groups.length - 1];
    if (last && last.date === date) last.items.push(item);
    else groups.push({ key: date === today ? 'today' : date === yesterday ? 'yesterday' : 'date', date, items: [item] });
  }
  return groups;
}

/** 日付の束の見出し（date のときは M/D）。locale は Intl の言語 */
export function dayLabel(group: DayGroup<unknown>, labels: { today: string; yesterday: string }, locale: string): string {
  if (group.key === 'today') return labels.today;
  if (group.key === 'yesterday') return labels.yesterday;
  if (!group.date) return '';
  const [y, m, d] = group.date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' });
}
