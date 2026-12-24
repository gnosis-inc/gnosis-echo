// リポジトリの一番上に、決めたもの以外を置かせない（npm run ci と CI の最初に回す）。
//
//   node scripts/root-guard.mjs     一番上にある（コミットされた・これからコミットされる）ものを一覧と比べる
//
// 一番上は、初めて来た人が最初に見る場所なので、作業の残り（メモ・一時ファイル・試しのスクリプト）が紛れ込まないようにする。
// 足すときは、この一覧を同じ PR で直す（なぜ一番上に要るかを PR に書く）。
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ALLOWED = [
  // 設定
  '.gitattributes',
  '.githooks',
  '.github',
  '.gitignore',
  '.gitleaks.toml',
  '.npmrc',
  'package.json',
  'package-lock.json',
  'tsconfig.base.json',
  'Makefile',
  // 文書
  'README.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'CODE_OF_CONDUCT.md',
  'TRADEMARKS.md',
  'LICENSE',
  'NOTICE',
  'AGENTS.md',
  'CLAUDE.md',
  // 中身
  'apps',
  'packages',
  'scripts',
  'docs',
  'design',
  'echo-test',
];

/** 一覧に無い、一番上のもの */
export function unknownAtRoot(paths) {
  const top = new Set(paths.map((p) => p.split('/')[0]).filter(Boolean));
  return [...top].filter((t) => !ALLOWED.includes(t)).sort();
}

function git(...args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // 追っているもの・git add したもの・まだ git add していないが .gitignore に入っていないもの（これからコミットされうる）
  const paths = [...git('ls-files'), ...git('ls-files', '--others', '--exclude-standard')];
  const unknown = unknownAtRoot(paths);
  if (unknown.length) {
    console.error(`リポジトリの一番上に、決めたもの以外があります: ${unknown.join(', ')}`);
    console.error('  作業の残りなら消すか .gitignore に。一番上に要るものなら scripts/root-guard.mjs の一覧に足し、なぜ要るかを PR に書いてください');
    process.exit(1);
  }
  console.log(`一番上は決めたものだけです（${ALLOWED.length} 件の一覧）`);
}
