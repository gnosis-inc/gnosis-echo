import fs from 'node:fs';
import path from 'node:path';
import type { Bookmark } from './bookmarks';

/**
 * 開いたページ: アプリの中のブラウザの URL 欄で、打ちかけの入力から予測を出すための記録。
 * URL・題・回数・最後に開いた時刻だけ（操作の履歴 `_local/history` とは別物）。
 * プロジェクト・セッションをまたいで echo 本体（userData の `visits.json`）に置く。
 */
export type Visit = {
  url: string;
  title?: string;
  count: number;
  /** ISO 8601 */
  last: string;
};

/** URL 欄の予測 1 件 */
export type UrlSuggestion = { kind: 'visit' | 'bookmark'; url: string; title?: string };

/** 覚えておく数。超えたら最後に開いたのが古いものから捨てる */
const KEEP_VISITS = 3000;
/** 直前と同じ URL がこの間に来たら回数を足さない */
const SAME_VISIT_MS = 5000;

const visitsFile = (baseDir: string) => path.join(baseDir, 'visits.json');

export function readVisits(baseDir: string): Visit[] {
  const file = visitsFile(baseDir);
  if (!fs.existsSync(file)) return [];
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(v) ? v.filter((x): x is Visit => Boolean(x && typeof x === 'object' && typeof (x as Visit).url === 'string' && typeof (x as Visit).last === 'string')) : [];
  } catch {
    return [];
  }
}

export function writeVisits(baseDir: string, list: Visit[]): void {
  const file = visitsFile(baseDir);
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(list), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

/** 開いた（新しく並べ直した一覧を返す）。http(s) だけ。題が分かれば覚え直す */
export function addVisit(list: Visit[], input: { url: string; title?: string }, now: Date = new Date()): Visit[] {
  if (!/^https?:\/\//i.test(input.url)) return list;
  const title = input.title?.trim() || undefined;
  const hit = list.find((v) => v.url === input.url);
  // 読み込みとページの中の移動（pushState など）で同じ URL が続けて来る。それは 1 回に数える
  const again = hit === list[0] && hit !== undefined && now.getTime() - Date.parse(hit.last) < SAME_VISIT_MS;
  const next: Visit = hit ? { ...hit, count: hit.count + (again ? 0 : 1), last: now.toISOString(), title: title ?? hit.title } : { url: input.url, title, count: 1, last: now.toISOString() };
  const rest = list.filter((v) => v !== hit);
  return [next, ...rest].slice(0, KEEP_VISITS);
}

/** 開いたまま題だけ分かった（回数は増やさない）。変わらなければ同じ一覧を返す */
export function retitleVisit(list: Visit[], url: string, title: string): Visit[] {
  const t = title.trim();
  const i = list.findIndex((v) => v.url === url);
  if (!t || i < 0 || list[i]!.title === t) return list;
  const next = [...list];
  next[i] = { ...list[i]!, title: t };
  return next;
}

/** 比べる形（スキームと www. を落として小文字） */
const bare = (url: string) => url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '').toLowerCase();

/**
 * 打ちかけの入力に合う、開いたページとブックマーク（良い順）。
 * 語は空白で分け、全部が URL か題に入っているものだけ。URL の頭に合うもの → 区切り（. / 等）の後ろに合うもの → それ以外、
 * 同じ段の中は回数と新しさ（ブックマークは少し上げる）。
 */
export function suggestUrls(input: string, visits: Visit[], bookmarks: Bookmark[], limit = 6, now: Date = new Date()): UrlSuggestion[] {
  const q = bare(input.trim());
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const byUrl = new Map<string, { s: UrlSuggestion; count: number; last: number }>();
  for (const v of visits) byUrl.set(v.url, { s: { kind: 'visit', url: v.url, title: v.title }, count: v.count, last: Date.parse(v.last) || 0 });
  for (const b of bookmarks) {
    const hit = byUrl.get(b.url);
    byUrl.set(b.url, { s: { kind: 'bookmark', url: b.url, title: hit?.s.title ?? b.title }, count: (hit?.count ?? 0) + 5, last: Math.max(hit?.last ?? 0, Date.parse(b.t) || 0) });
  }
  const scored: Array<{ s: UrlSuggestion; score: number }> = [];
  for (const c of byUrl.values()) {
    const u = bare(c.s.url);
    const hay = `${u} ${(c.s.title ?? '').toLowerCase()}`;
    if (!terms.every((t) => hay.includes(t))) continue;
    const head = terms[0]!;
    const rank = u.startsWith(q) ? 3 : u.split(/[./?#&=_-]/).some((part) => part.startsWith(head)) ? 2 : 1;
    const days = Math.max(0, (now.getTime() - c.last) / 86_400_000);
    const frecency = Math.log2(1 + c.count) / (1 + days / 7);
    scored.push({ s: c.s, score: rank * 1000 + frecency });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
}

/** 検索の予測（Google の suggest の応答 `[q, [候補…], …]`）から候補を取り出す */
export function parseSearchSuggestions(body: unknown, limit = 5): string[] {
  if (!Array.isArray(body) || !Array.isArray(body[1])) return [];
  return (body[1] as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, limit);
}
