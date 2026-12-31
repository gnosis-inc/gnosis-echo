import fs from 'node:fs';
import path from 'node:path';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';

/**
 * リモートの無いテスト先（URL だけで始めたもの）で、人が選んだ「Issue を出すリポジトリ」（#1769）。
 * 置き場は `_local/issue-repo.json`（この PC だけ。git に入れない）。リモートがあるテスト先では使わない。
 */
const fileOf = (root: string) => path.join(projectLocalDir(root, '', { noLinks: true }), 'issue-repo.json');

/** 選んだリポジトリの URL（https）。選んでいない・読めないなら null */
export function readIssueRepo(root: string): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(root), 'utf8')) as { url?: unknown } | null;
    return typeof raw?.url === 'string' && raw.url.startsWith('https://') ? raw.url : null;
  } catch {
    return null;
  }
}

export function writeIssueRepo(root: string, url: string): void {
  const file = fileOf(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureLocalIgnored(path.join(path.dirname(file), 'x'));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ url }, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}
