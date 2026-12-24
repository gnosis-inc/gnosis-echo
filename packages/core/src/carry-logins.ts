import { getDomain } from 'tldts';
import { blockedSite } from './blocked-sites';
import { CARRY_SITE_GROUPS } from './carry-site-groups';
import type { StorageCookie, StorageState } from './storage-state';

/**
 * 共通のログイン（#694 を置き換え）。決めたサイトのログインは echo の中で 1 つだけにし、どのブラウザ（共通のセッション・
 * 名前付きアカウント・新しいアカウント）でも同じものを使う。どこでログイン・ログアウトしても、ほかのブラウザと
 * 共通のセッションの保存に同じものが入る（正は共通のセッションの保存）。
 *
 * Google・GitHub などのソーシャルログインや、Vercel のプレビューの保護のように、テスト先の手前で毎回求められる
 * ログインを、ブラウザごとにやり直さなくてよくする。共通にするのは決めたサイトの Cookie だけ
 *（localStorage・IndexedDB は共通にしない）。テスト先そのもののサイトは、一覧にあっても共通にしない
 *（テスト先へのログインはアカウントごと）。設定の鍵（carrySites）は前の呼び方のまま。
 */

/** 既定で共通にするサイト（設定で入れ替えられる） */
export const DEFAULT_CARRY_SITES: readonly string[] = CARRY_SITE_GROUPS.flatMap((g) => g.sites);

/**
 * 人が書いたサイトを小文字のホスト名にそろえる。先頭の `.` と、登録名でない `www.` は除く。URL を貼っても通す。
 * ドメインとして読めないもの（空白・IP・点の無いもの・ポート付き等）は null
 */
export function normalizeCarrySite(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {
      return null;
    }
  }
  s = s.replace(/^\*?\.+/, '').replace(/\.$/, '');
  // www.ck や www.github.io の www は登録名そのものなので取り除かない
  if (s.startsWith('www.') && registeredSite(s.slice(4))) s = s.slice(4);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return null;
  const labels = s.split('.');
  if (labels.some((label) => !label || label.startsWith('-') || label.endsWith('-'))) return null;
  // co.jp だけでなく github.io 等の共有サービスの境界も含め、その下の全利用者を写す指定を拒む
  if (!registeredSite(s)) return null;
  // 開かせないサイト（金融・行政など）のログインは共通にしない
  if (blockedSite(`https://${s}/`)) return null;
  return s;
}

/** 共有サービスも含めた登録単位（alice.github.io と bob.github.io は別のサイト） */
const registeredSite = (host: string): string | null => getDomain(host, { allowPrivateDomains: true });

/** 設定の値（未設定は既定）を、重複なし・読めないものを除いた一覧に */
export function carrySitesFrom(setting: unknown): string[] {
  if (!Array.isArray(setting)) return [...DEFAULT_CARRY_SITES];
  const out: string[] = [];
  for (const v of setting) {
    const s = typeof v === 'string' ? normalizeCarrySite(v) : null;
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** host がそのサイト（またはその下のサブドメイン）か */
function within(host: string, site: string): boolean {
  const h = host.replace(/^\.+/, '').toLowerCase();
  return h === site || h.endsWith(`.${site}`);
}

/** テスト先の URL のホスト（読めなければ null） */
function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return null;
  }
}

/**
 * そのブラウザで共通にするサイト。テスト先と登録単位が同じなら、兄弟サブドメインも含めて外す。
 * テスト先自体が公開サフィックスなどで登録単位を持たない場合も、親子のホストは外す
 */
export function carrySitesFor(sites: readonly string[], targetUrl: string | undefined): string[] {
  const target = hostOf(targetUrl);
  if (!target) return [...sites];
  const targetSite = registeredSite(target) ?? target;
  return sites.filter((s) => registeredSite(s) !== targetSite && !within(target, s) && !within(s, target));
}

/** その Cookie のドメインが入る共通のサイト（無ければ null） */
export function sharedSiteOf(domain: string, sites: readonly string[]): string | null {
  return sites.find((s) => within(domain, s)) ?? null;
}

/** 共通のセッションの保存から、そのサイトたちのログインの Cookie（切れたものは除く。-1 = ブラウザを閉じるまでの Cookie は残す） */
export function sharedCookies(common: StorageState | null, sites: readonly string[]): StorageCookie[] {
  if (!common || sites.length === 0) return [];
  const now = Date.now() / 1000;
  return common.cookies.filter((c) => sharedSiteOf(c.domain, sites) !== null && !(c.expires > 0 && c.expires < now));
}

/** そのサイトたちの Cookie を捨てて shared に置き換える（ブラウザが持っていた古いログインを残さない） */
export function withSharedCookies(cookies: readonly StorageCookie[], sites: readonly string[], shared: readonly StorageCookie[]): StorageCookie[] {
  return [...cookies.filter((c) => sharedSiteOf(c.domain, sites) === null), ...shared];
}

/** 共通のログインの、1 つのブラウザが変えた分。全部を渡すと、変えていない古い Cookie でほかの新しいログインを消す（#1575） */
export type SharedLoginChange = { set: StorageCookie[]; remove: StorageCookie[] };

/** 同じ Cookie かを見る鍵。ホスト限定（先頭の . なし）とドメイン Cookie は別のもの */
export function sharedCookieId(c: StorageCookie): string {
  return [c.name, c.domain.toLowerCase(), c.path || '/'].join('\u0000');
}

const byId = (cookies: readonly StorageCookie[]) => new Map(cookies.map((c) => [sharedCookieId(c), c]));

/** before から now までに変わった分。期限の延長だけは変わりに数えず、期限切れで消えた Cookie はログアウトとして渡さない */
export function sharedLoginChange(before: readonly StorageCookie[], now: readonly StorageCookie[], nowSec = Date.now() / 1000): SharedLoginChange {
  const old = byId(before);
  const cur = byId(now);
  return {
    set: now.filter((c) => old.get(sharedCookieId(c))?.value !== c.value),
    remove: before.filter((c) => !cur.has(sharedCookieId(c)) && !(c.expires > 0 && c.expires <= nowSec)),
  };
}

/** 保存に、変わった分だけを当てる。何も変わらなければ同じ state を返す */
export function applySharedLoginChange(state: StorageState, change: SharedLoginChange): StorageState {
  const cookies = byId(state.cookies);
  let changed = false;
  for (const c of change.remove) changed = cookies.delete(sharedCookieId(c)) || changed;
  for (const c of change.set) {
    if (cookies.get(sharedCookieId(c))?.value === c.value) continue;
    cookies.set(sharedCookieId(c), c);
    changed = true;
  }
  return changed ? { ...state, cookies: [...cookies.values()] } : state;
}
