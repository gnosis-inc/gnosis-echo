/**
 * 設定検索と ⌘K パレットで共通の照合。
 * Orca の settings-search と同じ考え方: 分類名 > 名前 > 説明 > 言いかえ語 の順に重く、
 * 完全一致 > 前方一致 > 部分一致 の順に高い点を付ける。0 = 不一致。
 */

export type Field = 'pane' | 'title' | 'description' | 'keyword';

const FIELD_WEIGHT: Record<Field, number> = { pane: 40, title: 30, description: 10, keyword: 20 };

export function normalize(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60)) // カタカナ→ひらがな
    .trim();
}

/** 1 つの文字列に対する一致の強さ（0 = 不一致）。 */
export function matchStrength(query: string, value: string): number {
  if (!query) return 0;
  const v = normalize(value);
  if (!v) return 0;
  if (v === query) return 3;
  if (v.startsWith(query)) return 2;
  if (v.includes(query)) return 1;
  return 0;
}

/**
 * 複数フィールドのスコア。空白区切りの語はすべて当たる必要がある（AND）。
 * 戻り値 0 は不一致。
 */
export function scoreFields(query: string, fields: Array<[Field, string]>): number {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return 0;
  let total = 0;
  for (const term of terms) {
    let best = 0;
    for (const [field, value] of fields) {
      const st = matchStrength(term, value);
      if (st > 0) best = Math.max(best, FIELD_WEIGHT[field] + st * 3);
    }
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

/** 表示用: value の中で query の語が当たった範囲（NFKC 正規化後の位置ではなく元の文字位置）。 */
export function highlightRanges(query: string, value: string): Array<[number, number]> {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const ranges: Array<[number, number]> = [];
  if (terms.length === 0) return ranges;
  // 元文字列と正規化文字列の長さが一致する場合だけ位置を写す（NFKC で長さが変わる文字は稀）
  const lower = normalize(value);
  if (lower.length !== value.length) return ranges;
  for (const term of terms) {
    let from = 0;
    for (;;) {
      const i = lower.indexOf(term, from);
      if (i < 0) break;
      ranges.push([i, i + term.length]);
      from = i + term.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  // 重なりを畳む
  const merged: Array<[number, number]> = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
