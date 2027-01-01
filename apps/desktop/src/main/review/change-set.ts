import { createHash } from 'node:crypto';
import { t } from '../i18n.ts';
import { reviewLabel } from './state.ts';
import type { ReviewPr } from './types.ts';

const MAX_FILES = 3000;
const PATCH_PER_FILE = 10_000;
const PATCH_TOTAL = 100_000;
/** 同時に読む数（PR / MR の API と git を一度に呼びすぎない） */
const AT_ONCE = 5;

type File = ReviewPr['files'][number];

/** 題の後ろの番号（「題 (#12)」）。まとめた題に残すと、そのまとまりの番号に見える */
const bare = (title: string): string => title.replace(/\s+\([#!]\d+\)$/, '');

/** 前の変更の後に次の変更が来たときの、まとめた状態 */
function statusOf(prev: string, next: string): string {
  if (prev === 'removed' && next === 'added') return 'modified';
  if (next === 'removed') return next;
  return prev === 'added' || (prev === 'renamed' && next === 'modified') ? prev : next;
}

/** 変更ごとのファイルを 1 つの並びにする。同じファイルの差分は順につなぐ。差分の上限は、大きい 1 件が使い切らないように残りの件数で分ける */
export function mergeFiles(changes: ReadonlyArray<readonly File[]>): File[] {
  const files = new Map<string, File>();
  let remaining = PATCH_TOTAL;
  changes.forEach((change, i) => {
    let share = Math.floor(remaining / (changes.length - i));
    for (const f of change) {
      const from = f.status === 'renamed' && f.previous ? files.get(f.previous) : undefined;
      if (from) files.delete(f.previous!);
      const prev = files.get(f.path) ?? from;
      const before = prev?.patch ? `${prev.patch.replace(/\n$/, '')}\n` : '';
      const added = (f.patch ?? '').slice(0, Math.max(0, Math.min(PATCH_PER_FILE - before.length, share)));
      share -= added.length;
      remaining -= added.length;
      const patch = added ? before + added : prev?.patch;
      const status = prev ? statusOf(prev.status, f.status) : f.status;
      const previous = prev ? prev.previous ?? (status === 'added' ? undefined : f.previous) : f.previous;
      files.set(f.path, { path: f.path, status, ...(previous ? { previous } : {}), ...(patch ? { patch } : {}) });
    }
  });
  if (files.size > MAX_FILES) throw new Error(t('まとめた変更のファイルが多すぎます（{n} 件まで）', { n: MAX_FILES }));
  return [...files.values()];
}

/**
 * 選んだ変更をまとめて PR 1 つの形（ReviewPr）にする。中身は選んだものだけで、間にある変更は入れない。
 * head は中の変更の版から作る印（git の版ではない）。中の PR / MR が進むと変わる
 */
export async function readSetReview(url: string, members: readonly string[], read: (url: string) => Promise<ReviewPr>): Promise<ReviewPr> {
  const prs: ReviewPr[] = [];
  for (let i = 0; i < members.length; i += AT_ONCE) prs.push(...await Promise.all(members.slice(i, i + AT_ONCE).map(read)));
  const items = prs.map((pr) => ({ url: pr.url, label: reviewLabel(pr), title: pr.title.slice(0, 1000) }));
  return {
    url, repo: '', number: 0,
    title: t('{title} ほか {n} 件', { title: bare(items[0]!.title).slice(0, 900), n: items.length - 1 }),
    body: prs.map((pr, i) => `- ${items[i]!.label} ${items[i]!.title}${pr.body ? `\n${pr.body.slice(0, Math.floor(50_000 / prs.length))}` : ''}`).join('\n').slice(0, 60_000),
    head: createHash('sha1').update(prs.map((pr) => `${pr.url}@${pr.head}`).join('\n')).digest('hex'),
    base: prs[0]!.base, ancestor: prs[0]!.ancestor, merged: false, state: 'open',
    members: items,
    files: mergeFiles(prs.map((pr) => pr.files)),
  };
}
