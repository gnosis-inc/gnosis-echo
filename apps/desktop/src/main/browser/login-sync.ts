import fs from 'node:fs';
import {
  authenticatorsFile,
  blockedSite,
  commonLoginPath,
  forgetSavedLogin,
  listAuthenticators,
  listCommonLogins,
  savedLoginPath,
  parseTotp,
  putAuthenticator,
  readAuthenticator,
  readSharedLogin,
  removeAuthenticator,
  writeSharedLogin,
  type Authenticator,
  type LoginSecretStore,
  type SharedLogin,
} from '@gnosis-echo/core';
import type { SecretSource } from '../app/vault.ts';

/**
 * 保存したログイン（共通のセッションでサイトごとに保存したユーザー名とパスワード）を、同じアカウントの端末へ運ぶ（vault.ts がサーバーに読めない形で運ぶ）。
 * ユーザー名とパスワードは `o:<origin>`、認証アプリの鍵（authenticators.ts の置き場の 1 件）は別の文書の `a:<id>`
 * （端末 1 台が盗まれたときに二段階認証まで破られないよう、共有するかを別に選ぶ）。
 * 届いたものは受け取る側でも確かめ直す: http(s) の origin だけ・開かせないサイトは落とす・形と大きさ。
 * 値はキーチェーンにだけ置く（今と同じ）。キーチェーンを毎回読まないよう、保存のファイルが変わったときだけ読み直す。
 */

const O = 'o:';
const A = 'a:';
const MAX_JSON = 64 * 1024;

/** http(s) の origin そのもので、開かせないサイトでないもの */
function okOrigin(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 300) return false;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && u.origin === v && !blockedSite(v);
  } catch {
    return false;
  }
}

function okUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && !blockedSite(v);
  } catch {
    return false;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 届いたユーザー名とパスワードを受け取るか */
export function acceptLoginItem(dir: string, key: string, value: unknown): boolean {
  if (!key.startsWith(O)) return false;
  const origin = key.slice(O.length);
  if (!okOrigin(origin) || !commonLoginPath(dir, origin)) return false;
  if (value === undefined) return true;
  if (!isObj(value) || JSON.stringify(value).length > MAX_JSON) return false;
  const r = value.login;
  if (!isObj(r)) return false;
  if (r.v !== 2 || r.origin !== origin || !okUrl(r.loginUrl) || typeof r.auto !== 'boolean' || typeof r.user !== 'boolean' || typeof r.savedAt !== 'string' || r.savedAt.length > 40) return false;
  if (typeof value.password !== 'string' || !value.password || value.password.length > 4096) return false;
  return value.username === undefined || (typeof value.username === 'string' && value.username.length <= 512);
}

const shortStr = (v: unknown, max: number): boolean => v === undefined || (typeof v === 'string' && v.length <= max);

/** 運ぶ形: 一覧の 1 件と鍵 */
type SharedAuthenticator = { entry: Authenticator; totp: string };

/** 届いた認証アプリの鍵を受け取るか（id は項目の名前と同じ・打つ先は http(s) の origin で開かせないサイトでない） */
export function acceptTotpItem(key: string, value: unknown): boolean {
  if (!key.startsWith(A) || !/^[0-9a-f]{24}$/.test(key.slice(A.length))) return false;
  if (value === undefined) return true;
  if (!isObj(value) || typeof value.totp !== 'string' || value.totp.length > 2048 || !parseTotp(value.totp)) return false;
  const e = value.entry;
  if (!isObj(e) || e.id !== key.slice(A.length) || !okOrigin(e.origin)) return false;
  return typeof e.addedAt === 'string' && e.addedAt.length <= 40 && shortStr(e.user, 512) && shortStr(e.label, 512);
}

/** 保存のファイルが変わったときだけキーチェーンを読み直す */
function cached<T>(read: (sp: string) => T, file: (sp: string) => string = savedLoginPath): (sp: string) => T {
  const memo = new Map<string, { stamp: string; value: T }>();
  return (sp) => {
    let stamp = '';
    try {
      const st = fs.statSync(file(sp));
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      // 保存が無い
    }
    const hit = memo.get(sp);
    if (hit && hit.stamp === stamp) return hit.value;
    const value = read(sp);
    memo.set(sp, { stamp, value });
    return value;
  };
}

/**
 * dir = 共通のセッションのログインの置き場（commonLoginsDir）。authDir = 認証アプリの鍵の置き場（authenticators.ts）。
 * logins = 保存したログインを運ぶか（未指定は運ぶ）。totp = 認証アプリの鍵を運ぶか。2 つは別々に入/切できる
 */
export function loginSecretSources(o: { dir: () => string; authDir: () => string; store: LoginSecretStore; logins?: boolean; totp: boolean; onChange: () => void }): SecretSource[] {
  const readLogin = cached((sp) => readSharedLogin(sp, o.store));
  // 一覧のファイルが変わったときだけ、鍵を全部読み直す。一覧にあるのに読めない鍵があれば throw してその回の共有をやめる
  // （黙って抜くと「消した」と取り違えられ、ほかの端末の鍵まで消える。読めなかった回はキャッシュもしない）
  const readTotps = cached((dir) => {
    const out: Record<string, SharedAuthenticator> = {};
    for (const entry of listAuthenticators(dir)) {
      const r = readAuthenticator(dir, entry.id, o.store, true);
      if (!r) throw new Error(`authenticator ${entry.id} is unreadable`);
      out[A + entry.id] = { entry, totp: r.totp };
    }
    return out;
  }, authenticatorsFile);
  const each = (fn: (origin: string, sp: string) => void) => {
    const dir = o.dir();
    for (const l of listCommonLogins(dir)) {
      const sp = commonLoginPath(dir, l.origin);
      if (sp) fn(l.origin, sp);
    }
  };
  const logins: SecretSource = {
    kind: 'logins',
    read: () => {
      const out: Record<string, unknown> = {};
      each((origin, sp) => {
        const v = readLogin(sp);
        if (v) out[O + origin] = v;
      });
      return out;
    },
    apply: (patch) => {
      const dir = o.dir();
      for (const [k, v] of Object.entries(patch)) {
        const sp = commonLoginPath(dir, k.slice(O.length));
        if (!sp) continue;
        if (v === undefined) {
          forgetSavedLogin(sp, o.store);
          continue;
        }
        // 決まった項目だけで組み立てる
        const s = v as SharedLogin;
        const r = s.login;
        writeSharedLogin(sp, { login: { v: 2, origin: r.origin, loginUrl: r.loginUrl, auto: r.auto, savedAt: r.savedAt, user: r.user }, ...(s.username ? { username: s.username } : {}), password: s.password }, o.store);
      }
      o.onChange();
    },
    accept: (k, v) => acceptLoginItem(o.dir(), k, v),
  };
  const withLogins = o.logins === false ? [] : [logins];
  if (!o.totp) return withLogins;
  const totp: SecretSource = {
    kind: 'totp',
    read: () => ({ ...readTotps(o.authDir()) }),
    apply: (patch) => {
      const dir = o.authDir();
      for (const [k, v] of Object.entries(patch)) {
        const id = k.slice(A.length);
        if (v === undefined) {
          removeAuthenticator(dir, id, o.store);
          continue;
        }
        // 決まった項目だけで組み立てる。手元に同じ鍵が別の id であれば手元の分は消える（次に読むとき「消した」として伝わり、ほかの端末もまとまる）
        const { entry: e, totp: key } = v as SharedAuthenticator;
        putAuthenticator(dir, { id, origin: e.origin, addedAt: e.addedAt, ...(e.user ? { user: e.user } : {}), ...(e.label ? { label: e.label } : {}) }, key, o.store);
      }
      o.onChange();
    },
    accept: (k, v) => acceptTotpItem(k, v),
  };
  return [...withLogins, totp];
}

type SecretSelection = { ai?: boolean; logins?: boolean; totp?: boolean; sessions?: boolean; passkeys?: boolean };
/**
 * 共有する秘密の種類（設定の syncSecrets から）。ログインに使うもの（保存したログイン・認証アプリの鍵・共通のセッション・パスキー）は、
 * サインインしたら既定で共有する（端末ごとに入れ直さなくてよいように。切ったときだけ止める）。AI の接続は選んだときだけ
 */
export function secretSelection(sel: SecretSelection | undefined): SecretSelection {
  return { ...sel, logins: sel?.logins !== false, totp: sel?.totp !== false, sessions: sel?.sessions !== false, passkeys: sel?.passkeys !== false };
}
