import fs from 'node:fs';
import path from 'node:path';
import type { StorageIndexedDB } from './indexed-db';
import { openSession, sealSession } from './session-crypt';

/**
 * ログイン状態の保存ファイル（Playwright の storageState と同じ形）と、アプリの中のブラウザ（Electron の
 * session）との行き来。ランナーは `--storage` でこのファイルを受け取るので、中身の形は Playwright に合わせる。
 *
 * ファイルは暗号化して書く（session-crypt。ランナーも Playwright にパスではなく読んだ中身を渡す）。
 *
 * Electron には依存しない（Cookie の形だけを構造で受ける）。アプリ側はここで作った配列を
 * `session.cookies.set / get` に渡すだけにして、変換の決まりはここで試験する。
 */

export type StorageCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** UNIX 秒。セッション Cookie は -1 */
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
};

export type StorageOrigin = {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
  /** IndexedDB（ランナーは Playwright が、アプリの中のブラウザは indexedDbCollectScript で書き出す） */
  indexedDB?: StorageIndexedDB[];
};

export type StorageState = { cookies: StorageCookie[]; origins: StorageOrigin[] };

export function emptyStorageState(): StorageState {
  return { cookies: [], origins: [] };
}

/** 保存ファイルを読む。無い・壊れている・暗号の鍵で開けないときは null（呼ぶ側が「未ログイン」として扱う） */
export function readStorageState(file: string): StorageState | null {
  if (!fs.existsSync(file)) return null;
  try {
    const text = openSession(fs.readFileSync(file));
    if (text === null) return null;
    const raw = JSON.parse(text) as Partial<StorageState>;
    return {
      cookies: Array.isArray(raw.cookies) ? raw.cookies.filter(isCookieLike) : [],
      origins: Array.isArray(raw.origins) ? raw.origins.filter(isOriginLike) : [],
    };
  } catch {
    return null;
  }
}

/**
 * 保存ファイルを書く（暗号化。途中で落ちても壊れたファイルが残らないよう、隣に書いてから置き換える。
 * 隣の名前にプロセス番号を付けるのは、アプリとランナーが同じ保存へ同時に書き戻しても混ざらないように）
 */
export function writeStorageState(file: string, state: StorageState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const normalized = normalizeStorageState(state);
  // 暗号化して書くので人が読む整形は要らない（大きな保存で、整形の分だけ書く量・時間が増える）
  const text = JSON.stringify(normalized);
  fs.writeFileSync(tmp, sealSession(text), { mode: 0o600 });
  const written = fs.statSync(tmp, { bigint: true }).ino;
  fs.renameSync(tmp, file);
  // 置き換えた直後に別のプロセス（ランナー）がさらに置き換えていたら、自分の中身にその目印を付けて覚えない
  const st = statOf(file);
  lastSeen.delete(file);
  if (st && st.ino === written && st.ino !== 0n) lastSeen.set(file, { stamp: stampOf(st), state: normalized, text });
  forgetMissing();
}

/**
 * このプロセスが最後に読んだ・書いた保存（ファイル → 目印と中身・比べるための文字列）。
 * ブラウザは Cookie が変わるたびに書き戻すので、毎回ファイルを読んで復号して比べ直すと、保存が大きいほど main が止まる。
 * 書くのはいつも隣に書いてから置き換える（アプリ・ランナーとも）ので、別のプロセスが書けば目印（変更時刻・大きさ・ino）が変わる。
 * ino を持たない置き場（ino が 0 になる FAT・ネットワークドライブ）では覚えない。
 * 覚えた state は呼ぶ側に渡したものと同じなので、その場で書き換えない（書き換えると覚えだけ変わり、書き戻しを飛ばす）
 */
const lastSeen = new Map<string, { stamp: string; state: StorageState; text: string }>();

function statOf(file: string): fs.BigIntStats | null {
  try {
    return fs.statSync(file, { bigint: true });
  } catch {
    return null;
  }
}

function stampOf(st: fs.BigIntStats): string {
  return `${st.mtimeNs}:${st.ctimeNs}:${st.size}:${st.ino}`;
}

function fileStamp(file: string): string | null {
  const st = statOf(file);
  return st && st.ino !== 0n ? stampOf(st) : null;
}

/** 消えた保存（消したアカウント・新しいセッション）の覚えを捨てる。大きな保存を持ち続けない */
function forgetMissing(): void {
  for (const file of lastSeen.keys()) if (!fs.existsSync(file)) lastSeen.delete(file);
}

/** 比べるための文字列（sameStorageState と同じ並べ方） */
export function storageStateText(state: StorageState): string {
  return JSON.stringify(normalizeStorageState(state));
}

/**
 * 書き戻しの前に読む前の保存と、その比べるための文字列。最後に読んだ・書いたときから変わっていなければファイルを読まない。
 * 返す state は覚えと同じもの（書き換えない）。無い・読めないときは null
 */
export function readStorageStateForCompare(file: string): { state: StorageState; text: string } | null {
  const stamp = fileStamp(file);
  const hit = lastSeen.get(file);
  if (stamp && hit && hit.stamp === stamp) return { state: hit.state, text: hit.text };
  lastSeen.delete(file);
  const state = readStorageState(file);
  if (!state) return null;
  if (!stamp) return { state, text: storageStateText(state) };
  const normalized = normalizeStorageState(state);
  const entry = { stamp, state: normalized, text: JSON.stringify(normalized) };
  // 読んでいる間に書き換えられたら覚えない（次に読み直す）
  if (fileStamp(file) === stamp) lastSeen.set(file, entry);
  return { state: entry.state, text: entry.text };
}

function isCookieLike(c: unknown): c is StorageCookie {
  return typeof c === 'object' && c !== null && typeof (c as StorageCookie).name === 'string' && typeof (c as StorageCookie).domain === 'string';
}
function isOriginLike(o: unknown): o is StorageOrigin {
  return typeof o === 'object' && o !== null && typeof (o as StorageOrigin).origin === 'string';
}

// ---- Electron の Cookie との行き来 ----

/** Electron の `session.cookies.get()` が返す形（必要な項目だけ） */
export type ElectronCookie = {
  name: string;
  value: string;
  domain?: string;
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  session?: boolean;
  /** UNIX 秒 */
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
};

/** Electron の `session.cookies.set()` に渡す形 */
export type ElectronCookieSet = {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
};

const TO_ELECTRON_SAME_SITE = { Strict: 'strict', Lax: 'lax', None: 'no_restriction' } as const;

/**
 * 保存ファイルの Cookie を Electron に入れる形へ。
 * 先頭に `.` の付く domain は「ドメイン Cookie」（サブドメインにも送る）なので domain を渡し、
 * 付かないものは「ホスト限定」なので domain を渡さない（渡すと Electron がドメイン Cookie にしてしまう）。
 */
export function cookiesToElectron(cookies: StorageCookie[]): ElectronCookieSet[] {
  return cookies.map((c) => {
    const host = c.domain.replace(/^\./, '');
    const out: ElectronCookieSet = {
      url: `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`,
      name: c.name,
      value: c.value,
      path: c.path || '/',
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: TO_ELECTRON_SAME_SITE[c.sameSite] ?? 'lax',
    };
    if (c.domain.startsWith('.')) out.domain = c.domain;
    if (typeof c.expires === 'number' && c.expires > 0) out.expirationDate = c.expires;
    return out;
  });
}

const FROM_ELECTRON_SAME_SITE = { strict: 'Strict', lax: 'Lax', no_restriction: 'None', unspecified: 'Lax' } as const;

/** Electron から取り出した Cookie を保存ファイルの形へ（ランナーが読める形） */
export function cookiesFromElectron(cookies: ElectronCookie[]): StorageCookie[] {
  return cookies
    .filter((c) => c.name && typeof c.domain === 'string' && c.domain.length > 0)
    .map((c) => {
      const domain = c.domain as string;
      return {
        name: c.name,
        value: c.value,
        // Electron はドメイン Cookie を先頭 `.` 付きで返す。ホスト限定は付かない（hostOnly が真）
        domain: c.hostOnly ? domain.replace(/^\./, '') : domain,
        path: c.path || '/',
        expires: c.session || typeof c.expirationDate !== 'number' ? -1 : Math.floor(c.expirationDate),
        httpOnly: Boolean(c.httpOnly),
        secure: Boolean(c.secure),
        sameSite: FROM_ELECTRON_SAME_SITE[c.sameSite ?? 'unspecified'] ?? 'Lax',
      };
    });
}

/**
 * ある origin の localStorage（と、読めたなら IndexedDB）を入れ替える。indexedDB を渡さなければ前の分を持ち回す。
 * 読めたデータベースのうち中身を書き出せなかったもの（skipped の名前）は、前の分があればそれを残す。
 * 空になった origin は落とす
 */
export function replaceOriginStorage(
  origins: StorageOrigin[],
  origin: string,
  localStorage: Array<{ name: string; value: string }>,
  idb?: { databases: StorageIndexedDB[]; skipped: string[] },
): StorageOrigin[] {
  const rest = origins.filter((o) => o.origin !== origin);
  const prev = origins.find((o) => o.origin === origin);
  const indexedDB = idb
    ? [...idb.databases, ...(prev?.indexedDB ?? []).filter((d) => idb.skipped.includes(d.name) && !idb.databases.some((x) => x.name === d.name))]
    : (prev?.indexedDB ?? []);
  if (localStorage.length === 0 && indexedDB.length === 0) return rest;
  const next: StorageOrigin = { origin, localStorage };
  if (indexedDB.length > 0) next.indexedDB = indexedDB;
  return [...rest, next];
}

/**
 * ログインの状態らしいものがあるか: 宛ての Cookie か、その origin の localStorage・IndexedDB。
 * トークンを localStorage に置くアプリ（Convex Auth・Firebase 等）は Cookie が無い
 */
export function hasAuthStateFor(state: StorageState, url: string): boolean {
  if (hasCookiesFor(state, url)) return true;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  return state.origins.some((o) => o.origin === origin && (o.localStorage.length > 0 || (o.indexedDB?.length ?? 0) > 0));
}

/** 対象（baseUrl）のホスト宛ての Cookie があるか。何も無い状態で保存を上書きしない判断に使う */
export function hasCookiesFor(state: StorageState, baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return state.cookies.length > 0;
  }
  return state.cookies.some((c) => {
    const d = c.domain.replace(/^\./, '');
    return host === d || host.endsWith(`.${d}`);
  });
}

/** 対象（baseUrl）のホスト宛ての Cookie の名前（並べ替え済み・重なりなし）。値は返さない */
export function cookieNamesFor(state: StorageState, baseUrl: string): string[] {
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return [];
  }
  const names = state.cookies
    .filter((c) => {
      const d = c.domain.replace(/^\./, '');
      return host === d || host.endsWith(`.${d}`);
    })
    .map((c) => c.name);
  return [...new Set(names)].sort();
}

/** 前の保存にあって、いまの状態から消えた対象宛ての Cookie の名前（ログアウト・追い出しで消えたものを見分ける） */
export function lostCookiesFor(prev: StorageState, next: StorageState, baseUrl: string): string[] {
  const now = new Set(cookieNamesFor(next, baseUrl));
  return cookieNamesFor(prev, baseUrl).filter((n) => !now.has(n));
}

/** origin ごとの IndexedDB のデータベースの件数（`名前:件数`。記録用で、中身は返さない） */
export function indexedDbCounts(state: StorageState, origin: string): string[] {
  const o = state.origins.find((x) => x.origin === origin);
  return (o?.indexedDB ?? []).map((d) => `${d.name}:${d.stores.reduce((n, s) => n + s.records.length, 0)}`).sort();
}

/**
 * 前の保存で中身のあったデータベースが、いまは空（レコード 0 件）になっていたら、そのデータベースだけ前の保存のまま残す。
 * ログインの Cookie が残っているのにログインのトークン（Firebase Auth 等）だけが消えた状態を保存すると、
 * 開き直したページが「トークンが無い = ログアウトした」と見てサーバーのセッションまで消すことがある。
 * 呼ぶ側は、対象宛ての Cookie が残っているときだけ使う（本当のログアウトは Cookie も消える）
 */
export function keepEmptiedDatabases(prev: StorageState, next: StorageState): { state: StorageState; kept: string[] } {
  const kept: string[] = [];
  const count = (d: StorageIndexedDB) => d.stores.reduce((n, s) => n + s.records.length, 0);
  const origins = next.origins.map((o) => {
    const before = prev.origins.find((x) => x.origin === o.origin)?.indexedDB;
    if (!before || !o.indexedDB) return o;
    const indexedDB = o.indexedDB.map((d) => {
      const old = before.find((x) => x.name === d.name);
      if (old && count(d) === 0 && count(old) > 0) {
        kept.push(`${new URL(o.origin).host}/${d.name}`);
        return old;
      }
      return d;
    });
    return { ...o, indexedDB };
  });
  return { state: kept.length > 0 ? { ...next, origins } : next, kept };
}

/** 並び順を揃える（比較と、書き出しの差分を小さくするため） */
export function normalizeStorageState(state: StorageState): StorageState {
  const key = (c: StorageCookie) => `${c.domain}\u0000${c.path}\u0000${c.name}`;
  return {
    cookies: [...state.cookies].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)),
    origins: [...state.origins]
      .sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0))
      .map((o) => ({
        ...o,
        localStorage: [...o.localStorage].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
        ...(o.indexedDB
          ? {
              indexedDB: [...o.indexedDB]
                .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
                .map((d) => ({ ...d, stores: [...d.stores].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) })),
            }
          : {}),
      })),
  };
}

/** 中身が同じか（書き戻しの要否） */
export function sameStorageState(a: StorageState, b: StorageState): boolean {
  return storageStateText(a) === storageStateText(b);
}

