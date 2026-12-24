import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './runtime.mjs';
import { reviewContext } from './src/context.mjs';
const REVIEW_DIR = path.join(ROOT, 'docs/review');

export function loadReviewers(only) {
  const dir = path.join(REVIEW_DIR, 'reviewers');
  const all = (reviewContext() ? reviewContext().policy.ids.map((id) => `${id}.md`) : readdirSync(dir))
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({ id: f.replace(/\.md$/, ''), text: read(`reviewers/${f}`) }));
  if (!only) return all;
  const unknown = only.filter((id) => !all.some((r) => r.id === id));
  if (unknown.length) throw new Error(`知らない担当: ${unknown.join(', ')}（${all.map((r) => r.id).join(' / ')}）`);
  return all.filter((r) => only.includes(r.id));
}

/**
 * 指示文（docs/review/）は origin/main のものを読む（作業ブランチで緩めた指示で、その PR 自身を判定させない）。
 * main にまだ無いもの（新しく足す担当など）だけ手元から
 */
export const read = (f) => {
  if (reviewContext()) return reviewContext().policy.read(`docs/review/${f}`);
  try {
    return execFileSync('git', ['show', `origin/main:docs/review/${f}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return readFileSync(path.join(REVIEW_DIR, f), 'utf8');
  }
};
