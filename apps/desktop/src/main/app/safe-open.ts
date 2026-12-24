import fs from 'node:fs';
import path from 'node:path';

/**
 * 「開く」「フォルダを開く」で OS に渡してよいかを決める（#1367）。
 *
 * パスはリポジトリ（人から受け取る資産）が指すことがあり、`.app` / `.command` やそれへのリンクを
 * `shell.openPath` に渡すと、フォルダを見るつもりで押した人の手元でアプリが起動する。
 * そこで OS に「開け」と渡すのは、リンクを辿った本当の場所が拡張子の無いただのフォルダのときだけにし、
 * それ以外（ファイル・`Foo.app` のような拡張子つきのフォルダ）は Finder で場所を見せるだけにする。
 *
 * - open: `shell.openPath(path)`（path はリンクを辿った先）
 * - reveal: `shell.showItemInFolder(path)`（何も起動しない）
 * - null: その場所が無い
 */
export type FolderOpen = { kind: 'open' | 'reveal'; path: string } | null;

export function folderOpenAction(target: string): FolderOpen {
  let real: string;
  let stat: fs.Stats;
  try {
    real = fs.realpathSync(target);
    stat = fs.statSync(real);
  } catch {
    // 先の無いリンクも含めて、辿れないものは開かない（リンク自体が残っていれば場所だけ見せる）
    try {
      fs.lstatSync(target);
      return { kind: 'reveal', path: target };
    } catch {
      return null;
    }
  }
  // mac は拡張子つきのフォルダ（.app .bundle .pkg …）をアプリ・パッケージとして起動するので、拡張子があれば見せるだけ
  if (stat.isDirectory() && !path.basename(real).includes('.')) return { kind: 'open', path: real };
  return { kind: 'reveal', path: target };
}

/** ブラウザに渡してよい URL か（http / https だけ。file: や独自スキームは OS がアプリを起動し得る） */
export function isWebUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/** folderOpenAction の結果どおりに shell へ渡す。場所が無ければ false */
export function openFolderSafely(
  target: string,
  shell: { openPath: (p: string) => Promise<string>; showItemInFolder: (p: string) => void },
): boolean {
  const action = folderOpenAction(target);
  if (!action) return false;
  if (action.kind === 'open') void shell.openPath(action.path);
  else shell.showItemInFolder(action.path);
  return true;
}
