import { hasAllTags, normalizeTag } from '@gnosis-echo/core/test-tags';

/**
 * テストのタグを画面で使うときの純粋な決まり（一覧の絞り込み・行に見せる数・付けるときの候補）。
 * タグの形そのもの（英数字と - _、小文字、上限）は core の test-tags.ts。
 */

/** 行に見せるタグの数。残りは「+N」 */
export const ROW_TAGS = 3;

type Tagged = { tags: string[] };

/** 行に見せる分と、畳む残りの数 */
export function shownTags(tags: readonly string[], limit: number): { shown: string[]; more: number } {
  return { shown: tags.slice(0, limit), more: Math.max(0, tags.length - limit) };
}

/** 絞り込み（選んだタグを全部持つもの。AND）。選んでいなければそのまま */
export function filterByTags<T extends Tagged>(tests: readonly T[], picked: readonly string[]): T[] {
  if (picked.length === 0) return [...tests];
  return tests.filter((x) => hasAllTags(x.tags, picked));
}

/** 今あるタグの候補（使っている本数の多い順 → 名前順） */
export function tagCandidates(tests: readonly Tagged[]): string[] {
  const counts = new Map<string, number>();
  for (const x of tests) for (const tag of x.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
}

/** 絞り込みのタグを押して、付け外しする（同じものを押せば外す） */
export function toggleTag(picked: readonly string[], tag: string): string[] {
  return picked.includes(tag) ? picked.filter((x) => x !== tag) : [...picked, tag];
}

/** 入力欄の文字をタグに。決まりに合わなければ null（大文字は小文字に、前後の空白は落とす） */
export function tagFromInput(text: string): string | null {
  return normalizeTag(text);
}

