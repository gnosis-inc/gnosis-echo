// CLI のプロジェクトと、アプリが開いているプロジェクトが同じテスト先か（#1105）。
// 置き場が同じなら同じ。違っても、同じリポジトリ（git の共有フォルダが同じ）の worktree で、
// リポジトリの中の位置（echo-test/site など）が同じなら同じテスト先として扱う。
// ただし判断の決まり（prompts/ の上書き）はアプリが開いている側のものが使われるので、prompts/ の中身が違えば頼まない
//（worktree で決まりを直して回したのに、古い決まりの合否が残らないように）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** git の共有フォルダと、リポジトリの中の位置。git の外なら undefined */
function repoPlace(dir: string): { common: string; prefix: string } | undefined {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-prefix'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    }).split('\n');
    const common = out[0]?.trim();
    if (!common) return undefined;
    return { common: real(common), prefix: (out[1] ?? '').trim().replace(/\/+$/, '') };
  } catch {
    return undefined;
  }
}

/**
 * prompts/ の中身の指紋。アプリの readOverrides（packages/ai/src/system-prompts.ts）と同じく直下の名前を並べ、
 * 中身は readFileSync で読む（リンクはリンク先の中身）。読めないもの（フォルダ・切れたリンク）は名前と「読めない」を入れる。
 * prompts/ が無ければ空の指紋
 */
function promptsPrint(root: string): string {
  const h = crypto.createHash('sha256');
  const dir = path.join(root, 'prompts');
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    names = [];
  }
  for (const name of names.sort()) {
    h.update(`${name}\0`);
    try {
      h.update('f');
      h.update(fs.readFileSync(path.join(dir, name)));
    } catch {
      h.update('unreadable');
    }
    h.update('\0');
  }
  return h.digest('hex');
}

/**
 * same = 同じ置き場、worktree = 同じリポジトリの別の worktree の同じ位置（prompts/ も同じ）、
 * prompts-differ = 同じテスト先だが prompts/ の中身が違う、false = 別のテスト先
 */
export type SameProject = 'same' | 'worktree' | 'prompts-differ' | false;

export function sameProject(a: string, b: string): SameProject {
  if (real(a) === real(b)) return 'same';
  const pa = repoPlace(a);
  if (!pa) return false;
  const pb = repoPlace(b);
  if (!pb) return false;
  if (pa.common !== pb.common || pa.prefix !== pb.prefix) return false;
  return promptsPrint(a) === promptsPrint(b) ? 'worktree' : 'prompts-differ';
}
