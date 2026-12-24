import fs from 'node:fs';
import path from 'node:path';

/**
 * 本人だけが読めるファイルとフォルダ（会話の添付の中身・仕事の記録は平文で置くので）。
 * Windows の chmod は読み取り専用の印しか変えないので、守りはユーザーのプロファイルの権限に任せる。
 * electron に依存しない（node:test でそのまま走る）。
 */
export const PRIVATE_FILE = 0o600;
const PRIVATE_DIR = 0o700;

function chmod(target: string, mode: number): void {
  try {
    fs.chmodSync(target, mode);
  } catch {
    // 権限を変えられないファイルシステム。保存は止めない
  }
}

export function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
  // 既にあったフォルダには mkdir の mode が効かない
  chmod(dir, PRIVATE_DIR);
}

/** 置き換えで書く。途中で落ちても壊れたファイルが残らない */
export function writePrivateAtomic(file: string, data: string): void {
  ensurePrivateDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, { encoding: 'utf8', mode: PRIVATE_FILE });
  // 前に落ちて残った .tmp には writeFile の mode が効かない
  chmod(tmp, PRIVATE_FILE);
  fs.renameSync(tmp, file);
}

/** フォルダの中を全部、本人だけにする（前の版が作った分）。リンクは辿らない。無ければ何もしない */
export function tightenPrivateTree(root: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  chmod(root, PRIVATE_DIR);
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) tightenPrivateTree(p);
    else if (e.isFile()) chmod(p, PRIVATE_FILE);
  }
}
