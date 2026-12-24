import { blockedSite, type StorageCookie, type StorageState } from '@gnosis-echo/core';
import type { SecretSource } from '../app/vault.ts';
import { t } from '../i18n.ts';

/**
 * 共通のセッションのログイン状態（Cookie）を、同じアカウントの端末へ運ぶ（vault.ts がサーバーに読めない形で運ぶ）。
 * 項目はドメインごと（`d:<ホスト>`。先頭の . を外したもの）。その中の Cookie を、届いた側で丸ごと入れ替える。
 *
 * Cookie の値は開くたびに書き換わるもの（Google の SIDCC など）があり、そのまま送ると端末どうしで書き換え合う。
 * そこで、Cookie の名前の組が変わったとき（ログイン・ログアウト）と、前に送ってから REFRESH_MS たったときだけ新しい値を出す。
 * 開かせないサイト（金融・行政など）の Cookie は送らず、受け取らない。localStorage・IndexedDB は運ばない（Cookie だけ）。
 */

const D = 'd:';
/** 名前の組が同じでも、これだけたったら今の値を送る */
export const REFRESH_MS = 60 * 60 * 1000;
const MAX_COOKIES = 300;
const MAX_JSON = 256 * 1024;
const SAME_SITE = new Set(['Strict', 'Lax', 'None']);
const HOST = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)*$/;

export const hostOfCookie = (c: { domain: string }): string => c.domain.replace(/^\./, '').toLowerCase();

const okHost = (host: string): boolean => HOST.test(host) && !blockedSite(`https://${host}/`);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 届いた Cookie の組を受け取るか（ドメインが項目のホストと同じもの・形と大きさ） */
export function acceptSessionItem(key: string, value: unknown): boolean {
  if (!key.startsWith(D)) return false;
  const host = key.slice(D.length);
  if (!okHost(host)) return false;
  if (value === undefined) return true;
  if (!isObj(value) || !Array.isArray(value.cookies) || value.cookies.length > MAX_COOKIES || JSON.stringify(value).length > MAX_JSON) return false;
  return value.cookies.every(
    (c: unknown) =>
      isObj(c) &&
      typeof c.name === 'string' &&
      c.name.length > 0 &&
      c.name.length <= 1024 &&
      typeof c.value === 'string' &&
      c.value.length <= 8192 &&
      typeof c.domain === 'string' &&
      (c.domain.toLowerCase() === host || c.domain.toLowerCase() === `.${host}`) &&
      typeof c.path === 'string' &&
      c.path.startsWith('/') &&
      c.path.length <= 1024 &&
      typeof c.expires === 'number' &&
      typeof c.httpOnly === 'boolean' &&
      typeof c.secure === 'boolean' &&
      SAME_SITE.has(c.sameSite as string),
  );
}

const order = (a: StorageCookie, b: StorageCookie) => (a.name + '\0' + a.domain + '\0' + a.path < b.name + '\0' + b.domain + '\0' + b.path ? -1 : 1);
/** 決まった項目だけで組み立てる */
const pick = (c: StorageCookie): StorageCookie => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite });
const namesOf = (cookies: StorageCookie[]) => cookies.map((c) => `${c.name}\0${c.domain}\0${c.path}`).join('\n');

/** 期限切れでなく、開かせないサイトでない Cookie をホストごとに */
export function cookiesByHost(state: StorageState, nowSec: number): Map<string, StorageCookie[]> {
  const out = new Map<string, StorageCookie[]>();
  for (const c of state.cookies) {
    if (c.expires > 0 && c.expires <= nowSec) continue;
    const host = hostOfCookie(c);
    if (!okHost(host)) continue;
    out.set(host, [...(out.get(host) ?? []), pick(c)]);
  }
  for (const list of out.values()) list.sort(order);
  return out;
}

export function sessionSecretSource(o: {
  /** 共通のセッションの保存（読めない＝鍵で開けないときは throw。無いときは空） */
  read: () => StorageState;
  /** 届いた Cookie を当てる（ホスト → そのホストの Cookie。undefined はそのホストの Cookie を消す） */
  apply: (byHost: Map<string, StorageCookie[]>, expected: StorageState) => unknown | Promise<unknown>;
  now?: () => number;
}): SecretSource {
  const now = () => o.now?.() ?? Date.now();
  /** ホストごとに最後に送った・受け取った値（名前の組と時刻） */
  const memo = new Map<string, { names: string; at: number; cookies: StorageCookie[] }>();
  let lastRead: StorageState | undefined;
  return {
    kind: 'sessions',
    read: () => {
      const out: Record<string, unknown> = {};
      lastRead = o.read();
      const current = cookiesByHost(lastRead, Math.floor(now() / 1000));
      for (const host of memo.keys()) if (!current.has(host)) memo.delete(host);
      for (const [host, cookies] of current) {
        const names = namesOf(cookies);
        const m = memo.get(host);
        if (!m || m.names !== names || now() - m.at >= REFRESH_MS) memo.set(host, { names, at: now(), cookies });
        out[D + host] = { cookies: memo.get(host)!.cookies };
      }
      return out;
    },
    apply: async (patch) => {
      const byHost = new Map<string, StorageCookie[]>();
      for (const [k, v] of Object.entries(patch)) {
        const host = k.slice(D.length);
        const cookies = v === undefined ? [] : (v as { cookies: StorageCookie[] }).cookies.map(pick).sort(order);
        byHost.set(host, cookies);
      }
      if (byHost.size) await o.apply(byHost, lastRead ?? o.read());
      for (const [host, cookies] of byHost) {
        if (cookies.length) memo.set(host, { names: namesOf(cookies), at: now(), cookies });
        else memo.delete(host);
      }
    },
    accept: acceptSessionItem,
  };
}

/** 保存の Cookie のうち、届いたホストの分を入れ替える */
export function replaceHostCookies(state: StorageState, byHost: Map<string, StorageCookie[]>): StorageState {
  const keep = state.cookies.filter((c) => !byHost.has(hostOfCookie(c)));
  return { ...state, cookies: [...keep, ...[...byHost.values()].flat()] };
}

// 同じ保存先の「開く・閉じる・書き戻す・受信する」を直列化する。失敗しても後続を止めない。
const pending = new Map<string, Promise<unknown>>();
const cleared = new Map<string, number>();
/** 明示的な削除の前から待っていた受信は、内容が同じ空状態でも当てない。ロック内で呼ぶ。 */
export function invalidateSessionState(file: string): void {
  cleared.set(file, (cleared.get(file) ?? 0) + 1);
}
export function withSessionState<T>(file: string, work: () => Promise<T>): Promise<T> {
  const run = (pending.get(file) ?? Promise.resolve()).then(work, work);
  pending.set(file, run);
  void run.finally(() => { if (pending.get(file) === run) pending.delete(file); }).catch(() => {});
  return run;
}

export type SessionCookieReceiver = { replaceCookies: (by: Map<string, StorageCookie[]>) => Promise<() => Promise<void>> };

/** 生きたセッションをすべて反映してから保存。途中失敗なら適用済みのセッションも戻す。 */
export function applySessionState(o: {
  file: string;
  read: () => StorageState;
  write: (state: StorageState) => void;
  hosts: () => SessionCookieReceiver[];
}, by: Map<string, StorageCookie[]>, expected?: StorageState): Promise<void> {
  const revision = cleared.get(o.file) ?? 0;
  return withSessionState(o.file, async () => {
    if (revision !== (cleared.get(o.file) ?? 0)) throw new Error(t('ログイン状態が変わったため、次の同期で共有し直します'));
    const before = o.read();
    if (expected) {
      const selected = (state: StorageState) => state.cookies.filter((c) => by.has(hostOfCookie(c))).map(pick).sort(order);
      if (JSON.stringify(selected(before)) !== JSON.stringify(selected(expected))) throw new Error(t('ログイン状態が変わったため、次の同期で共有し直します'));
    }
    const undo: Array<() => Promise<void>> = [];
    try {
      for (const host of o.hosts()) undo.push(await host.replaceCookies(by));
      o.write(replaceHostCookies(before, by));
    } catch (error) {
      for (const restore of undo.reverse()) { try { await restore(); } catch { /* hostが書き戻しを止める */ } }
      throw error;
    }
  });
}
