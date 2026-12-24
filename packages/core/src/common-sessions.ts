import fs from 'node:fs';
import path from 'node:path';
import { forgetFreshStash } from './kept-accounts';
import type { LoginSecretStore } from './saved-login';
import { readStorageState, writeStorageState, type StorageState } from './storage-state';

/**
 * echo 共通のセッション: どのプロジェクトでも使う外部サービス（メール・チャット・管理系）のログイン状態。
 * echo を使っている端末に 1 つだけ（echo 本体の userData の `common-sessions/default.json`）。プロジェクトのフォルダには何も書かない。
 * 開いている間の操作は履歴・遷移図に残さない（テストの対象ではないので）。お気に入りもここで開く。
 * 同じサービスの 2 つ目のアカウントは、そのサービスのアカウント切り替え（Google のアカウント追加等）で持つ。
 */

/** 共通のセッションで新しいタブを開いたときのページ */
export const COMMON_START_URL = 'https://www.google.com/';

/** 共通のセッションの id（セッションの鍵 common:<id>@端末・保存ファイルの名前） */
export const DEFAULT_COMMON_ID = 'default';

/** 共通のセッションのタブの並び（browser-layout の readCommonLayout）。ログイン状態の保存ファイルとは別 */
export const COMMON_LAYOUT_FILE = 'layout.json';

/** 置き場（`<baseDir>/common-sessions/`。baseDir は echo の userData） */
function commonSessionsDir(baseDir: string): string {
  const dir = path.join(baseDir, 'common-sessions');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 共通のセッションのログイン状態の保存ファイル（storageState） */
export function commonSessionPath(baseDir: string): string {
  return path.join(commonSessionsDir(baseDir), `${DEFAULT_COMMON_ID}.json`);
}

/**
 * 共通のセッションを何個も持てた頃の置き場を 1 つにまとめる。名前付きの共通（`index.json` と `<id>.json`）の
 * Cookie・ストレージを default.json へ足し（同じ Cookie・同じ origin は default.json の方を残す）、名前付きの分は消す
 */
export function migrateCommonSessions(baseDir: string): void {
  const dir = path.join(baseDir, 'common-sessions');
  if (!fs.existsSync(dir)) return;
  const others = fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.json') && n !== `${DEFAULT_COMMON_ID}.json` && n !== 'index.json' && n !== COMMON_LAYOUT_FILE && !n.endsWith('.meta.json'));
  if (others.length === 0 && !fs.existsSync(path.join(dir, 'index.json'))) return;
  const file = commonSessionPath(baseDir);
  let merged: StorageState = readStorageState(file) ?? { cookies: [], origins: [] };
  for (const n of others) {
    const st = readStorageState(path.join(dir, n));
    if (st) merged = mergeStorageState(merged, st);
  }
  if (merged.cookies.length > 0 || merged.origins.length > 0) writeStorageState(file, merged);
  for (const n of fs.readdirSync(dir)) {
    if (n === `${DEFAULT_COMMON_ID}.json` || n === `${DEFAULT_COMMON_ID}.meta.json` || n === COMMON_LAYOUT_FILE) continue;
    fs.rmSync(path.join(dir, n), { force: true });
  }
}

/** a に b を足す（同じ Cookie = 名前・ドメイン・パス、同じ origin は a を残す） */
function mergeStorageState(a: StorageState, b: StorageState): StorageState {
  const key = (c: StorageState['cookies'][number]) => `${c.name}\u0000${c.domain}\u0000${c.path}`;
  const have = new Set(a.cookies.map(key));
  const origins = new Set(a.origins.map((o) => o.origin));
  return {
    cookies: [...a.cookies, ...b.cookies.filter((c) => !have.has(key(c)))],
    origins: [...a.origins, ...b.origins.filter((o) => !origins.has(o.origin))],
  };
}

// ---- 新しいセッションの一時の置き場 ----

/**
 * 新しいセッション（保存しないセッション）のログイン状態を、開いている間だけ置いておく場所（`<baseDir>/fresh-sessions/<id>.json`）。
 * 更新・終了で echo を止めても、開き直したときログインしたままにするため。人がそのセッションを閉じたとき・
 * アカウントとして保存したときに消す。落ちた等で残ったものは pruneFreshSessions が日数で消す
 */
export function freshSessionPath(baseDir: string, id: string): string {
  const dir = path.join(baseDir, 'fresh-sessions');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${path.basename(id)}.json`);
}

/** 新しいセッションの置き場の id（ほかと重ならない） */
export function newFreshSessionId(now: Date = new Date()): string {
  return `f-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** 置き場の id（ファイル名から）。置き場のファイルでなければ null */
export function freshSessionIdOf(file: string): string | null {
  const m = /^(f-[a-z0-9]+)\.json$/.exec(path.basename(file));
  return m ? m[1] : null;
}

/** 長く書かれていない置き場を消す（開き直されないまま残ったもの）。kept = 残したアカウントの置き場の id（消さない） */
export function pruneFreshSessions(baseDir: string, keepDays: number, now: Date = new Date(), kept: Set<string> = new Set(), store?: LoginSecretStore): void {
  const dir = path.join(baseDir, 'fresh-sessions');
  if (!fs.existsSync(dir)) return;
  const limit = now.getTime() - keepDays * 24 * 60 * 60 * 1000;
  // 置き場（f-….json と隣の .login.json・.meta.json）を id ごとにまとめ、どれも長く書かれていなければまとめて消す
  // （保存したログインとキーチェーンの値も一緒に。残したアカウントの置き場と台帳は消さない）
  const newest = new Map<string, number>();
  for (const name of fs.readdirSync(dir)) {
    const id = /^(f-[a-z0-9]+)\./.exec(name)?.[1];
    if (!id || kept.has(id)) continue;
    try {
      newest.set(id, Math.max(newest.get(id) ?? 0, fs.statSync(path.join(dir, name)).mtimeMs));
    } catch {
      // 消えた
    }
  }
  for (const [id, at] of newest) {
    if (at >= limit) continue;
    try {
      forgetFreshStash(path.join(dir, `${id}.json`), store);
    } catch {
      // 消せなければ次の機会に
    }
  }
}
