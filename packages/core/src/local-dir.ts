import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { repoIdentitySync } from './branches';

/**
 * 手元だけの置き場 `<project>/_local/<sub>`（git に入れない。写し・クッキー・手元の note）。
 * worktree の中から開いても、本体の作業ツリーにある同じプロジェクトの `_local` を指す（ブランチをまたいで同じ）。
 * git 管理外・本体が見つからないときは、このプロジェクトの `_local/<sub>`。
 */
export function projectLocalDir(projectRoot: string, sub: string, opts: { noLinks?: boolean } = {}): string {
  const id = repoIdentitySync(projectRoot);
  // git の共通ディレクトリが <main>/.git なら、本体の作業ツリーは <main>
  const mainProject = id && path.basename(id.repoDir) === '.git' ? path.join(path.dirname(id.repoDir), id.relative) : null;
  const project = mainProject && fs.existsSync(mainProject) ? mainProject : projectRoot;
  if (opts.noLinks) refuseLinks(project, sub);
  return path.join(project, '_local', sub);
}

/**
 * noLinks: `_local` から sub までの途中と先にリンクがあれば断る。取り込んだリポジトリが `_local/downloads` などを
 * リンクとして持っていると、書いたものがリポジトリの外（またはリポジトリの共有される所）へ置かれるため。
 * 無いところから先は echo が作るので見ない。リンクを自分で確かめて黙って飛ばす使い方（file-tags・security）は付けない
 */
function refuseLinks(project: string, sub: string): void {
  let cur = project;
  for (const part of ['_local', ...sub.split(/[\\/]/).filter(Boolean)]) {
    cur = path.join(cur, part);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!st) return;
    if (st.isSymbolicLink()) throw new Error(t('手元の置き場がリンクになっているので使いません: {path}', { path: path.relative(project, cur) }));
  }
}

/**
 * `_local/` が git に入らないようにする。localDir（`…/_local/<sub>`）を持つプロジェクトの .gitignore に
 * `_local/` が無ければ足す（クッキー等の資格情報が共有へ漏れないため）。git 管理外なら何もしない。
 */
export function ensureLocalIgnored(localDir: string): void {
  const projectDir = path.dirname(path.dirname(localDir));
  if (!repoIdentitySync(projectDir)) return;
  const file = path.join(projectDir, '.gitignore');
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (cur.split(/\r?\n/).some((l) => /^\/?_local\/?$/.test(l.trim()))) return;
  const add = `${t('# この PC だけの情報（画面の写し・クッキー・手元の note）。git に入れない')}\n_local/\n`;
  fs.writeFileSync(file, cur ? `${cur.replace(/\n*$/, '\n')}${add}` : add, 'utf8');
}
