/**
 * 「変更」の一覧（ChangeList.tsx）の純粋な部分（test/change-list.test.mjs）。GitHub の PR 一覧と同じく、1 行目は題だけ、
 * 番号・sha・ブランチ・いつは 2 行目に小さく出すので、題から番号を外す。
 */
import { t } from './i18n';

/**
 * 題と、題から外した番号（#12・!12）。「題 (#12)」はスカッシュマージ・マージコミットの題（main の commitTitle）、
 * 「Merge pull request #12 from owner/branch」は本文を読む前に作った行の件名（ブランチ名を題の代わりにする）
 */
export function splitTitle(title: string): { title: string; number: string | null } {
  const merge = /^Merge pull request (#\d+) from [^/\s]+\/(\S+)$/.exec(title.trim());
  if (merge) return { title: merge[2]!, number: merge[1]! };
  const gitlab = /^Merge branch '([^']+)' into '[^']+'$/.exec(title.trim());
  if (gitlab) return { title: gitlab[1]!, number: null };
  const tail = /^(.+?)\s+\(([#!]\d+)\)$/.exec(title.trim());
  if (tail) return { title: tail[1]!, number: tail[2]! };
  return { title: title.trim(), number: null };
}

/** いつ（GitHub の「3 日前」）。30 日より前は日付 */
export function ago(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return t('たった今');
  if (s < 3600) return t('{n} 分前', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} 時間前', { n: Math.floor(s / 3600) });
  if (s < 86400 * 30) return t('{n} 日前', { n: Math.floor(s / 86400) });
  return new Date(ms).toLocaleDateString();
}

type ChangeLike = { url: string; title: string; at: string; run?: string };
type PrLike = { url: string; number: number; updatedAt: string; mergedAt?: string };
/** 一覧の 1 行: 変更の行（手元に保存した）か、まだ行にしていない PR / MR か。両方あれば PR の状態を変更の行に添える */
export type ListRow<C extends ChangeLike, P extends PrLike> = { key: string; at: string; change?: C; pr?: P };

/**
 * 変更の行と最近の PR / MR を 1 つの一覧にする（新しい順）。同じ URL は 1 行にまとめ、
 * まだ確かめていないマージコミットの行（件名が「Merge pull request #12 …」のまま）は、同じ番号の PR の行があれば出さない（同じものが 2 行にならない）
 */
export function listRows<C extends ChangeLike, P extends PrLike>(changes: readonly C[], prs: readonly P[]): Array<ListRow<C, P>> {
  const prAt = (p: P) => p.mergedAt ?? p.updatedAt;
  const byUrl = new Map(prs.map((p) => [p.url, p]));
  const numbers = new Set(prs.map((p) => `#${p.number}`));
  const used = new Set<string>();
  const rows: Array<ListRow<C, P>> = [];
  for (const c of changes) {
    const pr = byUrl.get(c.url);
    if (pr) { used.add(pr.url); rows.push({ key: c.url, at: prAt(pr), change: c, pr }); continue; }
    // 前の仕組みが push 済みの履歴から拾ったマージコミット（件名が「Merge pull request #12 from …」のまま）だけを PR の行に任せる。
    // 「題 (#12)」は手元のコミットの題でもありうるので、番号だけでは隠さない
    const merge = /^Merge pull request (#\d+) from \S+$/.exec(c.title.trim());
    if (!c.run && merge && numbers.has(merge[1]!)) continue;
    rows.push({ key: c.url, at: c.at, change: c });
  }
  for (const p of prs) if (!used.has(p.url)) rows.push({ key: p.url, at: prAt(p), pr: p });
  return rows.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
}

/** 一覧の絞り込み: マージ前（既定）・マージ済み・すべて */
export type MergeFilter = 'open' | 'merged' | 'all';
type RowLike = { change?: { title: string; head: string; url?: string; branch?: string; label?: string; members?: Array<{ url: string; label: string; title: string }> }; pr?: { url?: string; number: number; title: string; state?: string; source?: string; target?: string; author?: string } };

/**
 * マージ済みの行か。PR / MR は状態で、コミットの行は題がマージのコミットの形（「Merge pull request #12 …」「Merge branch 'x' into 'y'」
 * 「題 (#12)」= スカッシュマージ）かで決める（手元のコミットの題に番号を付けることは少ない）
 */
export function isMerged(row: RowLike): boolean {
  if (row.pr) return row.pr.state === 'merged';
  const title = row.change?.title.trim() ?? '';
  return /^Merge pull request #\d+ from \S+$/.test(title) || /^Merge branch '[^']+' into '[^']+'$/.test(title) || /\s\([#!]\d+\)$/.test(title);
}

/**
 * 開いたときに左上のアイコンの件数（unread）だった変更。main の印は一覧を開いた時点で消える（件数も消える）ので、
 * どれのことだったかを ids に覚えておく（ids は開いた行・「すべて見た」で減る。アプリを閉じるまで）。返すのは一覧にまだあるもの、新しい順
 */
export function freshChanges<C extends { id: string; at: string; unread?: boolean }>(changes: readonly C[], ids: Set<string>): C[] {
  for (const c of changes) if (c.unread) ids.add(c.id);
  return changes.filter((c) => ids.has(c.id)).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
}

/** 人が選んでまとめた変更か */
export const isBundle = (url: string | undefined): boolean => url?.startsWith('echo-set:') ?? false;

/** 探す言葉に当てる文字（題・番号・sha・ブランチ・作った人）。小文字にそろえる */
function rowText(row: RowLike): string {
  const c = row.change, p = row.pr;
  return [c?.title, c?.head, c?.branch, c?.label, ...(c?.members ?? []).flatMap((m) => [m.label, m.title]), p?.title, p ? `#${p.number}` : '', p ? `!${p.number}` : '', p?.source, p?.target, p?.author].filter(Boolean).join('\n').toLowerCase();
}

/**
 * 絞り込んだ行。query は空白で分けた言葉がすべて含まれるもの（大小文字を区別しない）、states は空ならすべて
 */
export function filterRows<R extends RowLike>(rows: readonly R[], opts: { query: string; merge: MergeFilter; states?: ReadonlySet<string>; stateOf?: (row: R) => string }): R[] {
  const words = opts.query.toLowerCase().split(/\s+/).filter(Boolean);
  // まとめた変更は、中の 1 件が一覧に持つ行の文字（番号など）でも見つける
  const texts = new Map(words.length ? rows.map((row) => [row.change?.url ?? row.pr?.url, rowText(row)] as const) : []);
  return rows.filter((row) => {
    // まとめた変更はマージ前とマージ済みが混ざるので、どちらでも出す
    if (opts.merge !== 'all' && !isBundle(row.change?.url) && isMerged(row) !== (opts.merge === 'merged')) return false;
    if (opts.states?.size && opts.stateOf && !opts.states.has(opts.stateOf(row))) return false;
    if (!words.length) return true;
    const text = [rowText(row), ...(row.change?.members ?? []).map((m) => texts.get(m.url) ?? '')].join('\n');
    return words.every((w) => text.includes(w));
  });
}
