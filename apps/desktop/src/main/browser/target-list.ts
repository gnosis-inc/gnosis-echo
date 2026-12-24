import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

/**
 * OS の一時フォルダー（#1445）。AI が CLI で試しに流したテスト先の写しはここに作られ、使い終わると消えるので、
 * テスト先の一覧には入れない
 */
export function tempRoots(tmpdir = os.tmpdir(), platform = process.platform): string[] {
  const roots = [tmpdir];
  try {
    roots.push(fs.realpathSync.native(tmpdir));
  } catch {
    /* 無ければそのまま */
  }
  if (platform !== 'win32') roots.push('/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp');
  if (platform === 'darwin') roots.push('/var/folders', '/private/var/folders');
  return [...new Set(roots.map((r) => path.resolve(r)))];
}

/** dir が一時フォルダーの中か（一時フォルダーそのものも含む） */
export function inTempDir(dir: string, roots: string[] = tempRoots()): boolean {
  const d = path.resolve(dir);
  return roots.some((r) => d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
}

/**
 * 同じリポジトリの同じ場所か を見る鍵（#1445）: origin の URL（ホスト・ポート・パス）＋ リポジトリの中の位置。
 * echo の取り込み先・Orca の作業場所・CI の clone は git の本体が別でも同じテスト先。
 * https / ssh の違い・末尾の .git・ホストの大文字小文字・ログイン名は見ない（同じリポジトリの書き方の違い）。
 * ポートとパスは区別する（別のリポジトリかもしれない）。URL を読めなければ null
 */
export function sameRepoKey(originUrl: string | null | undefined, relative: string): string | null {
  const repo = repoLocation(originUrl?.trim() ?? '');
  return repo ? `${repo}\n${relative.split(path.sep).join('/')}` : null;
}

function repoLocation(url: string): string | null {
  if (!url) return null;
  const scp = /^(?:[^@/\s]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(url);
  let host: string;
  let p: string;
  if (scp) {
    host = scp[1]!.toLowerCase();
    p = scp[2]!;
  } else {
    try {
      const u = new URL(url);
      if (!u.host) return null;
      host = u.host.toLowerCase();
      p = decodeURIComponent(u.pathname);
    } catch {
      return null;
    }
  }
  const trimmed = p.replace(/\/+$/, '').replace(/\.git$/, '').replace(/^\/+/, '');
  return trimmed ? `${host}/${trimmed}` : null;
}

/**
 * 同じ鍵（sameRepoKey）の行を 1 行にまとめる。並びは先に出る行の位置のまま、中身はいま開いている行があればそれ、
 * 無ければ先の行。隠す行の中身は merge で残す行に寄せる（AI の作業中の印など）。鍵の無い行はそのまま
 */
export function collapseSameRepo<T extends { current: boolean }>(rows: T[], keyOf: (row: T) => string | null, merge: (keep: T, hidden: T) => T = (keep) => keep): T[] {
  const out: T[] = [];
  const at = new Map<string, number>();
  for (const row of rows) {
    const k = keyOf(row);
    const i = k ? at.get(k) : undefined;
    if (i === undefined) {
      if (k) at.set(k, out.length);
      out.push(row);
    } else if (row.current && !out[i]!.current) {
      out[i] = merge(row, out[i]!);
    } else {
      out[i] = merge(out[i]!, row);
    }
  }
  return out;
}

/** git の config の中身から origin の URL を読む（git を起動しない。一覧を出すたびに読むので軽く） */
export function originFromGitConfig(text: string): string | null {
  let inOrigin = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (section) {
      inOrigin = /^remote\s+"origin"$/i.test(section[1]!);
      continue;
    }
    if (!inOrigin) continue;
    const kv = /^url\s*=\s*(.+)$/i.exec(line);
    if (kv) return kv[1]!.trim().replace(/^"(.*)"$/, '$1');
  }
  return null;
}

/** git の本体（--git-common-dir）の config から origin を読む。読めなければ null */
export function originOfRepoDir(repoDir: string): string | null {
  try {
    return originFromGitConfig(fs.readFileSync(path.join(repoDir, 'config'), 'utf8'));
  } catch {
    return null;
  }
}
