import type { StorageOrigin, StorageState } from './storage-state';

/**
 * 保存したログイン状態のうち、テストが持ち込む・書き戻すのは「ログインに要るもの」だけにする。
 *
 * 対象のサービスは、検索欄の語・開いたフォルダ・選んだ行などの画面の覚えを localStorage に置くことが多い。
 * それを丸ごと持ち込み・書き戻すと、前のテストが残した覚えを次のテストが引き継ぎ、走らせる順番しだいで
 * 通ったり落ちたりする（前のテストの検索語で一覧が絞られたまま始まる、など）。
 *
 * ログインに要るもの = Cookie・IndexedDB（Firebase などはここに鍵を置く）・名前か値がログインらしい localStorage・
 * 一度きりの設定（言語・案内やバナーを閉じた印・同意。外すと案内が画面をふさぐ）。
 * それ以外の localStorage は、テストの始めには持ち込まず、終わりの書き戻しでは保存の値のまま残す
 * （保存は人の echo のブラウザとも共有しているので、テストが人の画面の覚えを消したり書き換えたりしない）。
 */

/**
 * 名前で見分ける: トークン・セッション・利用者・認証の部品の名前と、一度きりの設定
 * （言語は画面の文言が変わるとテストの語が合わなくなる。案内・同意の印が無いと、案内が画面をふさいで手が届かない）
 */
const LOGIN_NAME =
  /(auth|token|session|jwt|refresh|credential|login|oidc|oauth|msal|cognito|okta|firebase|supabase|^sb-|amplify|keycloak|user|account|lang|locale|i18n|onboard|tour|tutorial|welcome|intro|seen|dismiss|consent|announcement)/i;
/** 値で見分ける: JWT そのもの、またはトークンを含む JSON */
const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/;
const TOKEN_IN_JSON = /"(access_?token|refresh_?token|id_?token|accessToken|refreshToken|idToken)"\s*:/i;

/** ログインに要る localStorage の項目か */
export function isLoginEntry(name: string, value: string): boolean {
  return LOGIN_NAME.test(name) || JWT.test(value.trim()) || TOKEN_IN_JSON.test(value);
}

/** テストを始めるときに持ち込む分。画面の覚え（ログインに要らない localStorage）を外す */
export function loginOnly(state: StorageState): StorageState {
  return {
    cookies: state.cookies,
    origins: state.origins
      .map((o) => ({ ...o, localStorage: o.localStorage.filter((e) => isLoginEntry(e.name, e.value)) }))
      .filter((o) => o.localStorage.length > 0 || (o.indexedDB?.length ?? 0) > 0),
  };
}

/**
 * テストの終わりに書き戻す中身。Cookie・IndexedDB・ログインに要る localStorage はテストの終わりの値に、
 * それ以外の localStorage は保存の値のまま（テストで作った・変えた・消した画面の覚えは保存に入れない）。
 */
export function withLoginFrom(saved: StorageState, current: StorageState): StorageState {
  const savedBy = new Map(saved.origins.map((o) => [o.origin, o]));
  const currentBy = new Map(current.origins.map((o) => [o.origin, o]));
  const origins: StorageOrigin[] = [];
  for (const origin of new Set([...savedBy.keys(), ...currentBy.keys()])) {
    const before = savedBy.get(origin);
    const after = currentBy.get(origin);
    const page = (before?.localStorage ?? []).filter((e) => !isLoginEntry(e.name, e.value));
    const login = (after?.localStorage ?? []).filter((e) => isLoginEntry(e.name, e.value));
    // 保存で画面の覚えだった名前が、テストの後にログインらしい値になっていても、保存の方を残す（同じ名前を 2 つにしない）
    const pageNames = new Set(page.map((e) => e.name));
    const localStorage = [...page, ...login.filter((e) => !pageNames.has(e.name))];
    const indexedDB = after ? after.indexedDB : before?.indexedDB;
    if (localStorage.length === 0 && !indexedDB?.length) continue;
    origins.push({ origin, localStorage, ...(indexedDB ? { indexedDB } : {}) });
  }
  return { cookies: current.cookies, origins };
}
