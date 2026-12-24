import { t } from './i18n';

/**
 * テストのタグ（tests/<id>.yaml の tags）。グループ = タグ（smoke / nightly のように、いつも流す・時々流すを表す）。
 * タグの形はここ 1 か所で決める（CLI の test add / check・アプリの保存と付け外し・AI の作成がみな同じものを呼ぶ）。
 * fs に依らない純粋な決まりだけを置く（画面からも読む）。テストから読む tagsOf は test-graph.ts
 */

/** タグ 1 つの長さの上限 */
export const TAG_MAX_LENGTH = 32;
/** 1 本のテストに付けられるタグの数の上限 */
export const TAG_MAX_COUNT = 10;
export const TAG_RE = /^[a-z0-9_-]+$/;

/** 1 つのタグを整える（前後の空白を落とし小文字に）。形に合わなければ null */
export function normalizeTag(raw: string): string | null {
  const tag = raw.trim().toLowerCase();
  return tag.length > 0 && tag.length <= TAG_MAX_LENGTH && TAG_RE.test(tag) ? tag : null;
}

/** タグの形の説明（CLI・アプリのエラー文に添える） */
export function tagRule(): string {
  return t('タグは英数字と - _ だけ（大文字は小文字にそろえる）、{len} 文字まで、1 本のテストに {count} 個まで', { len: TAG_MAX_LENGTH, count: TAG_MAX_COUNT });
}

/**
 * テストに書いてあるタグを整える: 小文字にそろえ、重複は 1 つにし、形に合わないものと上限を超えた分は落として
 * issues に理由を出す。タグの書き間違いでそのテストが --all や時刻のきっかけから外れないよう、planGraph は issues を
 * 注意（warnings）にする（走らせられる。test add / check / list / show が注意として出す）
 */
export function normalizeTags(raw: readonly unknown[] | undefined): { tags: string[]; issues: string[] } {
  const tags: string[] = [];
  const issues: string[] = [];
  for (const r of raw ?? []) {
    const tag = typeof r === 'string' ? normalizeTag(r) : null;
    if (tag === null) {
      issues.push(t('タグ「{tag}」は形に合いません（{rule}）', { tag: shownTag(r), rule: tagRule() }));
      continue;
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > TAG_MAX_COUNT) {
    issues.push(t('タグが {n} 個あります（{rule}）', { n: tags.length, rule: tagRule() }));
    tags.length = TAG_MAX_COUNT;
  }
  return { tags, issues };
}

/** 注意に出すための、合わなかったタグの見せ方。YAML の {toString: 1} のように String() が投げる値でも落ちない */
function shownTag(r: unknown): string {
  if (typeof r === 'string') return r;
  try {
    return typeof r === 'object' && r !== null ? JSON.stringify(r) : String(r);
  } catch {
    return '?';
  }
}

/** 選ぶタグ全部を持つか（AND）。want が空なら何でも合う */
export function hasAllTags(tags: readonly string[], want: readonly string[]): boolean {
  return want.every((w) => tags.includes(w));
}

/** どのタグで回したかを 1 行に（「#smoke #nightly」。CLI の出力と実行記録の runs.label に同じ形で入れる） */
export function tagRunLabel(tags: readonly string[]): string {
  return tags.map((x) => `#${x}`).join(' ');
}
