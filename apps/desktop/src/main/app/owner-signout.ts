/**
 * 端末どうしの共有を入れたアカウント（共有の持ち主）と、この PC のサインインの関係。
 * - 同期は使用中のアカウントではなく持ち主で続ける（持ち主がこの PC でサインインしたままなら、使用中を替えても止めない）
 * - 持ち主がこの PC からサインアウトした（人が外した・発行元に断られた）ときだけ、共有で運ぶログイン情報をこの PC から消す
 *   （サインインし直せば共有から戻る）
 * 設計: Notion「設計: 共有は「共有を入れたアカウント」についていく・そのアカウントが外れたらログイン情報を消す」
 */

/** 同期に使うアカウント: 持ち主がこの PC でサインインしていれば持ち主、いなければ使用中 */
export function syncAccount(owner: string | undefined, active: string | null, signedIn: string[]): string | null {
  return owner && signedIn.includes(owner) ? owner : active;
}

/**
 * サインインの一覧が prev → next に変わったとき、持ち主が外れたか。
 * 起動直後（prev を知らない）は消さない: キーチェーンを開けなかった等でも一覧が空に見えるので、目で見た変化だけで決める
 */
export function ownerSignedOut(owner: string | undefined, prev: string[] | null, next: string[]): boolean {
  return !!owner && prev !== null && prev.includes(owner) && !next.includes(owner);
}

/** 消す種類（共有で運ぶログイン情報のうち、入にしているもの）。AI の接続・設定・お気に入りは消さない */
export type LoginKinds = { logins?: boolean; totp?: boolean; sessions?: boolean; passkeys?: boolean };
export const LOGIN_KINDS = ['logins', 'totp', 'sessions', 'passkeys'] as const;
export function kindsToForget(sel: LoginKinds): (typeof LOGIN_KINDS)[number][] {
  return LOGIN_KINDS.filter((k) => sel[k] === true);
}
