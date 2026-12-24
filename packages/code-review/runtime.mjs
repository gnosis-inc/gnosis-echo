import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewContext } from './src/context.mjs';
import { extractTree } from './src/temp-tree.mjs';
export const ROOT = import.meta.url ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..') : process.cwd();

export function sh(cmd, args, opts = {}) {
  const context = reviewContext();
  // gh's environment overrides must not redirect operations away from the selected remote.
  const env = cmd === 'gh' && context ? { ...process.env, GH_REPO: `${context.repository.host}/${context.repository.project}`, GH_HOST: context.repository.host } : process.env;
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd: context?.root ?? ROOT, env, ...opts }).trim();
}

export async function pool(tasks, n) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
      }
    }),
  );
  return results;
}

export function trustedLogins() {
  if (reviewContext()) return reviewContext().policy.trusted;
  const owners = readFileSync(path.join(ROOT, '.github/CODEOWNERS'), 'utf8').match(/^\*\s+(.+)$/m)?.[1] ?? '';
  return owners.split(/\s+/).map((o) => o.replace(/^@/, '')).filter(Boolean);
}

/** 手元の変更のファイル一覧（origin/main との分かれ目から、まだ git add していない新しいファイルも） */
function localFiles() {
  const base = sh('git', ['merge-base', 'HEAD', 'origin/main']);
  // --no-renames: 移動は「元の場所の削除」と「新しい場所の追加」として出す（元の場所も特に見る場所に当てるため）
  const numstat = sh('git', ['-c', 'core.quotepath=false', 'diff', '--numstat', '--no-renames', base]).split('\n').filter(Boolean);
  const untracked = sh('git', ['-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  return [
    ...numstat.map((l) => {
      const [a, d, f] = l.split('\t');
      return { filename: f, additions: Number(a) || 0, deletions: Number(d) || 0 };
    }),
    ...untracked.map((f) => ({ filename: f, additions: (readFileSync(path.join(ROOT, f), 'utf8').match(/\n/g) ?? []).length, deletions: 0 })),
  ];
}

/**
 * 手元の変更を、別の一時的な worktree に写して見せる（今の作業フォルダをそのまま AI に読ませない）。
 * 写すのは git が追う変更と、まだ git add していないが .gitignore に入っていないファイルだけなので、
 * .env など .gitignore に入れた秘密は AI から見えない。写す中身は AI に送る前に gitleaks で調べる
 */
export function loadLocal() {
  const base = sh('git', ['merge-base', 'HEAD', 'origin/main']);
  const untracked = sh('git', ['-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  const newFile = (f) => {
    try {
      execFileSync('git', ['diff', '--no-index', '--binary', '--', '/dev/null', f], { cwd: ROOT, encoding: 'utf8' });
      return '';
    } catch (e) {
      return e.stdout ?? ''; // 違いがあると終了コード 1
    }
  };
  // 見せる差分（main との分かれ目から）と、worktree に当てる差分（HEAD から）
  const diff = [sh('git', ['diff', base]), ...untracked.map(newFile)].filter(Boolean).join('\n');
  // 当てる差分は trim しない（末尾の空行の文脈行が消えると git apply が通らない）
  const raw = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const working = [raw(['diff', '--binary', 'HEAD']), ...untracked.map(newFile)].filter(Boolean).join('');
  // worktree を作らず、HEAD を一時フォルダーに書き出してから手元の差分を当てる
  const { tree, cleanup } = extractTree({ root: reviewContext()?.root ?? ROOT, rev: 'HEAD', prefix: 'gnosis-echo-review-local-' });
  try {
    // 一時フォルダーは git のリポジトリではない。上のフォルダーのリポジトリを見つけて、そこへ当てないようにする
    if (working) execFileSync('git', ['apply', '--whitespace=nowarn', '-'], { cwd: tree, input: working, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(tree) } });
    return {
      number: null,
      title: sh('git', ['log', '-1', '--format=%s']),
      body: '',
      tree,
      cleanup,
      diff,
      files: localFiles(),
      external: false,
      trailers: sh('git', ['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${base}..HEAD`]).split('\n'),
      labels: [],
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}
