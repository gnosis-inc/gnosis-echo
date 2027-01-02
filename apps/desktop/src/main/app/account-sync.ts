import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  bookmarkOrder,
  bookmarksDir,
  listBookmarkFolders,
  listBookmarks,
  writeBookmarks,
  type Bookmark,
  type BookmarkFolder,
} from "@gnosis-echo/core";
import {
  DISCOVERY_PATH,
  PROTOCOL_VERSION,
  blobListPath,
  validName,
  type BlobList,
  type Discovery,
  type PutResult,
  type VaultTokenCreated,
  type VaultTokenScope,
} from "@gnosis-echo/protocol";
import { t } from "../i18n.ts";
import type { Vault, VaultAction, VaultStatus } from "./vault.ts";

/**
 * 同じ echo アカウント（サインインしたユーザー）の端末どうしで、秘密でない設定とお気に入りを共有する。
 * サーバーはサインインしたユーザーごとの箱にバイト列を世代つきで出し入れするだけ（@gnosis-echo/protocol の blobs）。
 * 同期の前に申告（/.well-known/gnosis-echo）を読み、blobs に対応していなければ同期しない。
 *
 * 1 つの文書（settings.json・bookmarks.json）は「項目ごとに、最後に変えた時刻と値」を持つ。
 * 前に同期したときの値（state.json）と比べて、こちらで変わった項目はこちらの値を、変わっていない項目は
 * サーバーの値を採る（両方で変わっていたら後から同期した方）。初めての端末は、サーバーにある項目はサーバーに従う。
 * 書き戻しは世代つきで、別の端末が先に書いていたら読み直してやり直す。
 *
 * AI の接続・共通のセッション・保存したログインは、ここではなく vault.ts がサーバーに読めない形で運ぶ（同期の続きで動く）。
 *
 * 設計: Notion「設計書 / 設定と共通セッションの共有」
 */

/**
 * 共有する設定（settings.json の鍵）。PC ごとの事情（ウィンドウ・保存の上限・定期実行・この PC の名前など）は入れない。
 * name（あなたの名前）だけは手元の置き場が identity.json（CLI と共有）で、main が読み書きを振り分ける
 */
export const SYNCED_SETTINGS = [
  "language",
  "name",
  "trackers",
  "notifications",
  "autoUpdateCheck",
] as const;

/** あなたの名前の長さの上限（保存するときも同じ条件で断る） */
export const NAME_MAX = 200;

export type SyncEntry = { at: number; value?: unknown; deleted?: true };
export type SyncDoc = { v: 1; entries: Record<string, SyncEntry> };
/** 前に同期したときの項目ごとの値の指紋と時刻 */
export type SyncBase = Record<string, { hash: string; at: number }>;

const ABSENT = "-";

/** 指紋の作り方（正規化した JSON から）。秘密の文書はデータ鍵の HMAC を使う（vault-crypto の secretHasher） */
export type Hasher = (canonicalJson: string) => string;
const sha256: Hasher = (text) =>
  crypto.createHash("sha256").update(text).digest("base64url");

/** 鍵の順に左右されない指紋 */
export function valueHash(v: unknown, hash: Hasher = sha256): string {
  if (v === undefined) return ABSENT;
  const canon = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(canon)
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.entries(x as Record<string, unknown>)
              .filter(([, y]) => y !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, y]) => [k, canon(y)]),
          )
        : x;
  return hash(JSON.stringify(canon(v)));
}

/**
 * 手元（local）・前回（base）・サーバー（remote）をまとめる。
 * doc は書き戻す文書、apply は手元に当てる項目（undefined は消す）、pushed はサーバー側を変えたか
 */
export function mergeDoc(
  local: Record<string, unknown>,
  base: SyncBase | undefined,
  remote: SyncDoc | null,
  now: number,
  hash: Hasher = sha256,
): {
  doc: SyncDoc;
  apply: Record<string, unknown>;
  pushed: boolean;
  base: SyncBase;
} {
  const entries: Record<string, SyncEntry> = {};
  const apply: Record<string, unknown> = {};
  const next: SyncBase = {};
  let pushed = false;
  const keys = new Set([
    ...Object.keys(local),
    ...Object.keys(base ?? {}),
    ...Object.keys(remote?.entries ?? {}),
  ]);
  for (const k of keys) {
    const l = local[k];
    const lh = valueHash(l, hash);
    const b = base?.[k];
    const r = remote?.entries[k];
    // 前回の記録が無い項目（初めての端末）は、サーバーに無いときだけ手元を出す
    const localChanged = b ? lh !== b.hash : l !== undefined && !r;
    let e: SyncEntry | undefined;
    if (localChanged) {
      const at = Math.max(now, (r?.at ?? 0) + 1);
      e = l === undefined ? { at, deleted: true } : { at, value: l };
      pushed = true;
    } else if (r) {
      e = r;
      const rv = r.deleted ? undefined : r.value;
      if (valueHash(rv, hash) !== lh) apply[k] = rv;
    }
    if (!e) continue;
    entries[k] = e;
    next[k] = {
      hash: valueHash(e.deleted ? undefined : e.value, hash),
      at: e.at,
    };
  }
  return { doc: { v: 1, entries }, apply, pushed, base: next };
}

// ---- サーバー ----

export type SyncFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: Uint8Array;
  },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
  json(): Promise<unknown>;
}>;

/** 同期の途中で共有が切られた・アカウントが替わった */
export class SyncCancelled extends Error {}

export class SyncServerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** 一覧の続きを読む上限（1 ページ 1000 件のサーバーで 100 万件） */
const MAX_LIST_PAGES = 1000;

/** @gnosis-echo/protocol の申告と blobs を叩く */
export class SyncClient {
  private readonly base: string;
  private readonly token: () => Promise<string | null>;
  private readonly fetch: SyncFetch;

  constructor(o: {
    serverUrl: string;
    token: () => Promise<string | null>;
    fetch: SyncFetch;
  }) {
    this.base = o.serverUrl.replace(/\/+$/, "");
    this.token = o.token;
    this.fetch = o.fetch;
  }

  private async call(
    p: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: Uint8Array;
    } = {},
    before?: () => void,
  ) {
    const token = await this.token();
    if (!token) throw new SyncServerError(t("サインインしていません"), 401);
    // 送る直前に確かめる（トークンを待つ間に共有を切られたら送らない）
    before?.();
    const res = await this.fetch(`${this.base}${p}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...init.headers },
    }).catch(() => {
      throw new SyncServerError(t("同期のサーバーに接続できませんでした"), 0);
    });
    if (res.status === 401)
      throw new SyncServerError(
        t("同期のサーバーがサインインを受け付けませんでした"),
        401,
      );
    if (res.status === 403) {
      // 箱の上限（大きさ・件数）を超えた書き込みは、使えないアカウントとは別に伝える（消せば書ける）
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      if (body?.error === "over_quota")
        throw new SyncServerError(t("同期の保存先がいっぱいです（大きさか件数の上限）"), 403);
      throw new SyncServerError(t("このアカウントでは同期を使えません"), 403);
    }
    return res;
  }

  /** 申告を読み、版と blobs の対応を確かめる。合わなければ throw */
  async discover(): Promise<Discovery> {
    const res = await this.fetch(`${this.base}${DISCOVERY_PATH}`).catch(() => {
      throw new SyncServerError(t("同期のサーバーに接続できませんでした"), 0);
    });
    const d = res.ok
      ? ((await res.json().catch(() => null)) as Discovery | null)
      : null;
    const versionOk =
      d &&
      typeof d.protocol === "number" &&
      d.protocol <= PROTOCOL_VERSION &&
      d.protocol >= PROTOCOL_VERSION - 1;
    if (
      !d ||
      !versionOk ||
      !Array.isArray(d.features) ||
      !d.features.includes("blobs")
    )
      throw new SyncServerError(
        t("このサーバーは設定とお気に入りの共有に対応していません"),
        res.status,
      );
    return d;
  }

  /** サーバーの URL（echo の鍵に入れる） */
  get serverUrl(): string {
    return this.base;
  }

  /**
   * 箱だけを触るトークンを作る（protocol の vault-tokens）。ci = CI の鍵の箱（vault/ci/<box>/）を読むだけ、
   * mobile = スマホの箱（mobile/<box>/）の読み書き。token はこの返事にしか無い
   */
  async createVaultToken(box: string, label: string, scope: VaultTokenScope = "ci"): Promise<VaultTokenCreated> {
    const res = await this.call("/v1/vault-tokens", {
      method: "POST",
      body: Buffer.from(JSON.stringify({ box, label: label.slice(0, 100), ...(scope === "ci" ? {} : { scope }) })),
      headers: { "content-type": "application/json" },
    });
    const b = res.status === 201 ? ((await res.json().catch(() => null)) as VaultTokenCreated | null) : null;
    if (!b || typeof b.id !== "string" || typeof b.token !== "string" || !b.token.startsWith("echo_vault_") || b.box !== box)
      throw new SyncServerError(scope === "mobile" ? t("このサーバーはスマホに対応していません") : t("このサーバーは CI の鍵に対応していません"), res.status);
    return b;
  }

  /** いま持っているトークンの数（ci と mobile を合わせて）。読めなければ null */
  async countVaultTokens(): Promise<number | null> {
    const res = await this.call("/v1/vault-tokens");
    const b = res.ok ? ((await res.json().catch(() => null)) as { items?: unknown } | null) : null;
    return Array.isArray(b?.items) ? b.items.length : null;
  }

  /** 共有を読むだけのトークンを消す。もう無ければ何もしない */
  async deleteVaultToken(id: string): Promise<void> {
    const res = await this.call(`/v1/vault-tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404)
      throw new SyncServerError(t("同期のサーバーが失敗しました（{status}）", { status: res.status }), res.status);
  }

  private static blob(name: string): string {
    return `/v1/blobs/${name.split("/").map(encodeURIComponent).join("/")}`;
  }

  async get(
    name: string,
  ): Promise<{ data: Buffer; generation: string } | null> {
    const res = await this.call(SyncClient.blob(name));
    if (res.status === 404) return null;
    if (!res.ok)
      throw new SyncServerError(
        t("同期のサーバーが失敗しました（{status}）", { status: res.status }),
        res.status,
      );
    const generation = /^"?(\d+)"?$/.exec(res.headers.get("etag") ?? "")?.[1];
    if (!generation)
      throw new SyncServerError(
        t("同期のサーバーが失敗しました（{status}）", { status: "etag" }),
        res.status,
      );
    return { data: Buffer.from(await res.arrayBuffer()), generation };
  }

  /** generation '0' は「まだ無いはず」。別の端末が先に書いていれば 'conflict'。before は送る直前に呼ぶ（throw すれば送らない） */
  async put(
    name: string,
    data: Uint8Array,
    generation: string,
    before?: () => void,
  ): Promise<string | "conflict"> {
    const pre: Record<string, string> =
      generation === "0"
        ? { "if-none-match": "*" }
        : { "if-match": `"${generation}"` };
    const res = await this.call(SyncClient.blob(name), {
      method: "PUT",
      body: data,
      headers: { "content-type": "application/octet-stream", ...pre },
    }, before);
    if (res.status === 412) return "conflict";
    if (!res.ok)
      throw new SyncServerError(
        t("同期のサーバーが失敗しました（{status}）", { status: res.status }),
        res.status,
      );
    return String(((await res.json()) as PutResult).generation);
  }

  /** 消す。もう無ければ何もしない。世代が合わなければ 'conflict' */
  async del(name: string, generation: string): Promise<void | "conflict"> {
    const res = await this.call(SyncClient.blob(name), {
      method: "DELETE",
      headers: { "if-match": `"${generation}"` },
    });
    if (res.status === 412) return "conflict";
    if (!res.ok && res.status !== 404)
      throw new SyncServerError(
        t("同期のサーバーが失敗しました（{status}）", { status: res.status }),
        res.status,
      );
  }

  /** prefix の下を全部読む。サーバーが途中で切ったら（next）、after で最後まで続きを読む */
  async list(
    prefix: string,
  ): Promise<Array<{ name: string; generation: string }>> {
    const items: BlobList["items"] = [];
    let after: string | undefined;
    // 壊れたサーバーが増え続ける next を返しても、同期を終わらせる
    for (let pages = 1; ; pages++) {
      if (pages > MAX_LIST_PAGES)
        throw new SyncServerError(
          t("同期のサーバーが失敗しました（{status}）", { status: "next" }),
          200,
        );
      const res = await this.call(blobListPath(prefix, { after }));
      if (!res.ok)
        throw new SyncServerError(
          t("同期のサーバーが失敗しました（{status}）", { status: res.status }),
          res.status,
        );
      const page = (await res.json()) as BlobList;
      // 続きが進まない（同じ・前の名前を返す）サーバーで回り続けない。途中までの一覧は同期に使わない
      if (
        page.next !== undefined &&
        (typeof page.next !== "string" ||
          !page.next ||
          (after !== undefined && page.next <= after))
      )
        throw new SyncServerError(
          t("同期のサーバーが失敗しました（{status}）", { status: "next" }),
          res.status,
        );
      items.push(...page.items);
      if (page.next === undefined) return items;
      after = page.next;
    }
  }
}

/** 文書の置き場（SyncClient そのもの、または暗号化して置く vault の箱） */
export type DocStore = {
  get(name: string): Promise<{ data: Buffer; generation: string } | null>;
  put(
    name: string,
    data: Uint8Array,
    generation: string,
  ): Promise<string | "conflict">;
};

/** 1 つの文書を同期して、次の base と、通信を待つ間に手元が変わったか（dirty。もう一度同期する）を返す。衝突したら読み直す */
export async function syncDoc(
  client: DocStore,
  name: string,
  io: {
    read: () => Record<string, unknown>;
    apply: (patch: Record<string, unknown>) => void | Promise<void>;
    accept: (key: string, value: unknown) => boolean;
  },
  base: SyncBase | undefined,
  now: () => number,
  alive: () => void = () => {},
  hash: Hasher = sha256,
): Promise<{ base: SyncBase; dirty: boolean }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const got = await client.get(name);
    alive();
    const raw = got ? parseDoc(got.data) : null;
    const remote = acceptDoc(raw, io.accept);
    const local = io.read();
    const m = mergeDoc(local, base, remote, now(), hash);
    // この端末が受け取らない項目（新しい版の項目・この端末では選んでいない項目）は、当てずにそのまま残して書き戻す
    for (const [k, e] of Object.entries(raw?.entries ?? {}))
      if (!(k in m.doc.entries) && !(k in (remote?.entries ?? {}))) m.doc.entries[k] = e;
    if (m.pushed) {
      const r = await client.put(
        name,
        Buffer.from(JSON.stringify(m.doc)),
        got?.generation ?? "0",
      );
      if (r === "conflict") continue;
    }
    alive();
    // 通信を待つ間に手元で変えた項目は当てない（前回の記録はサーバーの値になるので、次の同期で手元の値を送る）
    const after = io.read();
    const apply = Object.fromEntries(
      Object.entries(m.apply).filter(
        ([k]) => valueHash(after[k], hash) === valueHash(local[k], hash),
      ),
    );
    if (Object.keys(apply).length) await io.apply(apply);
    return {
      base: m.base,
      dirty: valueHash(after, hash) !== valueHash(local, hash),
    };
  }
  throw new SyncServerError(
    t("ほかの端末と同時に書き換えが続いたため、同期をあとでやり直します"),
    412,
  );
}

/** 届いた文書から、共有していない項目・形の合わない値を落とす（サーバーや別の版の端末が何を置いても手元を壊さない） */
function acceptDoc(
  doc: SyncDoc | null,
  accept: (key: string, value: unknown) => boolean,
): SyncDoc | null {
  if (!doc) return null;
  const entries: Record<string, SyncEntry> = {};
  for (const [k, e] of Object.entries(doc.entries)) {
    if (!e || typeof e !== "object" || typeof e.at !== "number") continue;
    if (e.deleted ? accept(k, undefined) : accept(k, e.value)) entries[k] = e;
  }
  return { v: 1, entries };
}

function parseDoc(data: Buffer): SyncDoc | null {
  try {
    const d = JSON.parse(data.toString("utf8")) as SyncDoc;
    return d && d.v === 1 && d.entries && typeof d.entries === "object"
      ? d
      : null;
  } catch {
    return null;
  }
}

// ---- 手元の読み書き ----

const isBool = (v: unknown): boolean => typeof v === "boolean";
/** 共有する設定ごとの、受け取ってよい値（undefined は「消した」） */
const SETTING_OK: Record<
  (typeof SYNCED_SETTINGS)[number],
  (v: unknown) => boolean
> = {
  language: (v) => v === "system" || v === "ja" || v === "en",
  name: (v) => typeof v === "string" && v.trim() !== "" && v.trim().length <= NAME_MAX,
  trackers: (v) => v === "block" || v === "mark" || v === "send",
  notifications: (v) =>
    !!v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.entries(v).every(
      ([k, x]) => ["waiting", "finished", "sound"].includes(k) && isBool(x),
    ),
  autoUpdateCheck: isBool,
};

/** 届いた設定の項目を受け取るか */
export function acceptSetting(key: string, value: unknown): boolean {
  if (!Object.hasOwn(SETTING_OK, key)) return false;
  return (
    value === undefined || SETTING_OK[key as keyof typeof SETTING_OK](value)
  );
}

/** 設定のうち共有する項目 */
export function readSyncedSettings(
  s: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // 受け取る側で断る値は送らない（送る・受け取るの条件をそろえる）
  for (const k of SYNCED_SETTINGS) if (s[k] !== undefined && acceptSetting(k, s[k])) out[k] = s[k];
  return out;
}

/**
 * お気に入りの文書の項目: `bm:<名前>` = お気に入り 1 つ、`fd:<名前>` = フォルダ 1 つ、`order` = 列の並び（名前の配列）。
 * 中身は項目ごとにまとめ、並びは最後に変えた端末に従う（並びに無いものは最後に足した順で足す）
 */
const BM = "bm:";
const FD = "fd:";
const ORDER = "order";

type BookmarkEntry = Bookmark | BookmarkFolder;

/** 名前として受け取ってよいか（ファイル名・パスにならないもの） */
const plainId = (id: unknown): id is string =>
  typeof id === "string" &&
  validName(id) &&
  !id.includes("/") &&
  !id.includes(".");

/** お気に入りのアイコンのファイル名か（<名前>.<画像の拡張子> だけ。index.json などほかのファイルを指させない） */
function iconOf(id: string, icon: string): boolean {
  const m = /^(.+)\.(png|svg|jpg|ico|gif|webp)$/.exec(icon);
  return !!m && m[1] === id;
}

/** 届いたお気に入りの項目を受け取るか */
export function acceptBookmark(key: string, value: unknown): boolean {
  if (key === ORDER)
    return (
      value === undefined ||
      (Array.isArray(value) && value.length <= 10000 && value.every(plainId))
    );
  const id = key.startsWith(BM)
    ? key.slice(BM.length)
    : key.startsWith(FD)
      ? key.slice(FD.length)
      : null;
  if (!plainId(id)) return false;
  if (value === undefined) return true;
  if (!value || typeof value !== "object") return false;
  const b = value as Record<string, unknown>;
  if (typeof b.title !== "string" || typeof b.t !== "string") return false;
  if (key.startsWith(FD)) return true;
  if (typeof b.url !== "string" || !/^https?:\/\//i.test(b.url)) return false;
  if (b.folder !== undefined && !plainId(b.folder)) return false;
  return (
    b.icon === undefined || (typeof b.icon === "string" && iconOf(id, b.icon))
  );
}

/** 手元のお気に入りとフォルダを、列の並びの順で */
export function localBookmarkEntries(baseDir: string): BookmarkEntry[] {
  const byId = new Map<string, BookmarkEntry>(
    [...listBookmarks(baseDir), ...listBookmarkFolders(baseDir)].map((e) => [
      e.id,
      e,
    ]),
  );
  return bookmarkOrder(baseDir).flatMap((id) => byId.get(id) ?? []);
}

const isFolderEntry = (e: BookmarkEntry): e is BookmarkFolder =>
  (e as BookmarkFolder).kind === "folder";

/** お気に入りを項目に（アイコンはファイル名だけ。中身は別に送る） */
export function readSyncedBookmarks(
  list: BookmarkEntry[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const e of list) {
    if (isFolderEntry(e)) out[FD + e.id] = { title: e.title, t: e.t };
    else
      out[BM + e.id] = {
        title: e.title,
        url: e.url,
        t: e.t,
        ...(e.icon ? { icon: e.icon } : {}),
        ...(e.folder ? { folder: e.folder } : {}),
      };
  }
  out[ORDER] = list.map((e) => e.id);
  return out;
}

/** 届いた項目を当てた並び。並びに無いもの（別の端末で同時に足したもの）は最後に足した順で足す */
export function bookmarksAfter(
  list: BookmarkEntry[],
  apply: Record<string, unknown>,
): BookmarkEntry[] {
  const byId = new Map(list.map((e) => [e.id, e]));
  let order = list.map((e) => e.id);
  for (const [k, v] of Object.entries(apply)) {
    if (k === ORDER) {
      order = Array.isArray(v) ? (v as string[]) : [];
      continue;
    }
    const folder = k.startsWith(FD);
    if (!folder && !k.startsWith(BM)) continue;
    const id = k.slice(BM.length);
    if (v === undefined) {
      byId.delete(id);
      continue;
    }
    // 決まった項目だけで組み立てる（値の中の id などで、確かめた名前を上書きさせない）
    const b = v as {
      title: string;
      url?: string;
      t: string;
      icon?: string;
      folder?: string;
    };
    byId.set(
      id,
      folder
        ? { id, kind: "folder", title: b.title, t: b.t }
        : {
            id,
            title: b.title,
            url: b.url!,
            t: b.t,
            ...(b.icon ? { icon: b.icon } : {}),
            ...(b.folder ? { folder: b.folder } : {}),
          },
    );
  }
  const seen = new Set<string>();
  const out: BookmarkEntry[] = [];
  for (const id of order) {
    const e = byId.get(id);
    if (e && !seen.has(id)) {
      seen.add(id);
      out.push(e);
    }
  }
  const rest = [...byId.values()]
    .filter((e) => !seen.has(e.id))
    .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  return [...out, ...rest];
}

// ---- 動かす ----

export type SyncStatus = {
  enabled: boolean;
  state: "off" | "idle" | "syncing" | "error";
  lastSyncAt?: number;
  error?: string;
  /** 秘密の共有（vault.ts） */
  vault?: VaultStatus;
  /** 共有を入れたのは別のアカウント。いまのアカウントを使っている間は止まっている（「このアカウントで共有」で乗り換え） */
  otherAccount?: boolean;
};

/**
 * これまでの既定のサーバー（開発用。GCP gnosis-echo-dev）。サーバーを持たない前の版の記録は、ここで同期したものとみなす。
 * 記録はサーバーごと: 向け先が替わったら、前のサーバーでの「前回」を持ち越さない（持ち越すと、変えていない項目を新しいサーバーへ送らない）
 */
export const PREVIOUS_DEFAULT_SERVER_URL = "https://echo-server-1035406508996.asia-northeast1.run.app";
/** 記録のサーバーと、いまのサーバーが同じか（前の版の記録は PREVIOUS_DEFAULT_SERVER_URL のもの） */
export const sameServer = (recorded: string | undefined, current: string): boolean =>
  (recorded ?? PREVIOUS_DEFAULT_SERVER_URL).replace(/\/+$/, "") === current.replace(/\/+$/, "");

type SyncState = {
  user?: string;
  /** この記録を作ったサーバー */
  server?: string;
  settings?: SyncBase;
  bookmarks?: SyncBase;
  lastSyncAt?: number;
};

export type AccountSyncDeps = {
  serverUrl: () => string | null;
  /** サインインしているユーザー（sub）。していなければ null */
  user: () => string | null;
  token: () => Promise<string | null>;
  fetch: SyncFetch;
  enabled: () => boolean;
  /** userData */
  dir: string;
  readSettings: () => Record<string, unknown>;
  /** 同期から書く（同期のきっかけにしない） */
  writeSettings: (patch: Record<string, unknown>) => void;
  /** お気に入りが届いた。removed は別の端末で外されたもの */
  onBookmarks: (removed: string[]) => void;
  onChange: (s: SyncStatus) => void;
  now?: () => number;
  /** 秘密の共有。同期の続きで動く */
  vault?: Vault;
};

const INTERVAL_MS = 5 * 60 * 1000;
const SOON_MS = 3000;
/** 端末を足す途中（相手の画面の操作を待つ間）は短い間隔で見に行く */
const PAIR_MS = 4000;
/**
 * 短い間隔で見に行くのは、待ちが始まってから（または承認の操作をしてから）この間だけ。
 * 承認しないまま置いておく端末が、ずっと 4 秒おきにサーバーへ来ないように。承認の画面を開いている間は画面の側が見に行く
 */
const PAIR_WINDOW_MS = 10 * 60 * 1000;

export class AccountSync {
  private readonly deps: AccountSyncDeps;
  private running: Promise<void> | null = null;
  private again = false;
  private soonTimer: ReturnType<typeof setTimeout> | null = null;
  private pairTimer: ReturnType<typeof setTimeout> | null = null;
  /** 短い間隔で見に行き始めた時刻（待っていない間は null） */
  private pairSince: number | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private error: string | undefined;
  private syncing = false;

  constructor(deps: AccountSyncDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private get stateFile(): string {
    return path.join(this.deps.dir, "sync", "state.json");
  }

  private readState(): SyncState {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as SyncState;
    } catch {
      return {};
    }
  }

  private writeState(s: SyncState): void {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(s), "utf8");
    fs.renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }

  private active(): boolean {
    return (
      this.deps.enabled() &&
      this.deps.serverUrl() !== null &&
      this.deps.user() !== null
    );
  }

  /** 共有を入れたのが別のアカウント（サインインしてある別の人を使っている間）。その間は止まるだけで、共有は切らない */
  private otherOwner(): boolean {
    const owner = this.readState().user;
    const user = this.deps.user();
    return !!owner && !!user && owner !== user;
  }

  status(): SyncStatus {
    const enabled = this.deps.enabled();
    if (!this.active())
      return {
        enabled,
        state: "off",
      };
    if (this.otherOwner())
      return {
        enabled,
        state: "off",
        otherAccount: true,
        error: t("共有は別のアカウントで入れています"),
      };
    const lastSyncAt = this.readState().lastSyncAt;
    const vault = this.deps.vault?.status();
    return {
      enabled,
      state: this.syncing ? "syncing" : this.error ? "error" : "idle",
      ...(lastSyncAt ? { lastSyncAt } : {}),
      ...(this.error ? { error: this.error } : {}),
      ...(vault ? { vault } : {}),
    };
  }

  private emit(): void {
    this.deps.onChange(this.status());
  }

  /** 起動・サインインのあと。定期の同期も始める */
  start(): void {
    if (!this.interval) {
      this.interval = setInterval(() => void this.sync(), INTERVAL_MS);
      this.interval.unref?.();
    }
    void this.sync();
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    if (this.soonTimer) clearTimeout(this.soonTimer);
    if (this.pairTimer) clearTimeout(this.pairTimer);
    this.interval = this.soonTimer = this.pairTimer = null;
  }

  /** 端末の承認などの画面の操作。すぐ同期して行う */
  vaultAction(a: VaultAction): Promise<void> {
    this.deps.vault?.request(a);
    this.pairSince = null;
    return this.sync();
  }

  /** 共有を入れたアカウント（共有の持ち主）。まだ入れていなければ undefined */
  owner(): string | undefined {
    return this.readState().user;
  }

  /**
   * 人が共有を入れた（入れ直した）。いまのアカウントで始め直す: 前のアカウントの記録は使わず、
   * この端末の設定とお気に入りのうちサーバーに無いものは、このアカウントへ送る
   */
  enable(): Promise<void> {
    const user = this.deps.user();
    if (user && this.readState().user !== user) this.writeState({ user });
    return this.sync();
  }

  /** 手元で共有する設定・お気に入りを変えた。少し待ってまとめて送る */
  soon(): void {
    if (!this.active()) return;
    if (this.soonTimer) clearTimeout(this.soonTimer);
    this.soonTimer = setTimeout(() => {
      this.soonTimer = null;
      void this.sync();
    }, SOON_MS);
    this.soonTimer.unref?.();
  }

  /** 走っている同期（続けて走るものも）が終わるまで待つ */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** いま同期する（走っていれば終わってからもう一度）。失敗は状態に出し、throw しない */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        void this.sync();
      }
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const serverUrl = this.deps.serverUrl();
    const user = this.deps.user();
    if (!this.deps.enabled() || !serverUrl || !user) {
      this.error = undefined;
      this.emit();
      return;
    }
    const prev = this.readState();
    if (prev.user && prev.user !== user) {
      // 別のアカウントを使っている（サインインし直した・切り替えた）。この端末の設定とお気に入りを
      // そのアカウントへ勝手に送らないよう止めておく。共有は切らないので、元のアカウントに戻せば続きから。
      // 人が「このアカウントで共有」を選んだら（enable）そのアカウントで始める
      this.error = undefined;
      this.emit();
      return;
    }
    // 同期の途中でアカウントが替わった・共有が切られたら、それ以上送らず当てない
    const alive = (): void => {
      if (!this.deps.enabled() || this.deps.user() !== user)
        throw new SyncCancelled();
    };
    this.syncing = true;
    this.emit();
    try {
      const token = async (): Promise<string | null> => {
        alive();
        const tk = await this.deps.token();
        alive();
        return tk;
      };
      const client = new SyncClient({
        serverUrl,
        token,
        fetch: this.deps.fetch,
      });
      await client.discover();
      // 別のサーバーに替わったら、前回の記録を捨てて初めての端末としてつなぐ（手元の値を新しいサーバーへ送る）
      const same = prev.user === user && sameServer(prev.server, client.serverUrl);
      const state: SyncState = same ? { ...prev, server: client.serverUrl } : { user, server: client.serverUrl };
      // 誰の・どのサーバーの共有かを先に残す（途中で失敗しても、次に別のアカウントで入ったら止められるように）
      if (!same || prev.server !== client.serverUrl) this.writeState(state);
      const now = () => this.now();
      const settings = await syncDoc(
        client,
        "settings.json",
        {
          read: () => readSyncedSettings(this.deps.readSettings()),
          apply: (a) => this.deps.writeSettings(a),
          accept: acceptSetting,
        },
        state.settings,
        now,
        alive,
      );
      // 当てた分の記録は文書ごとに残す（後の通信が失敗しても、当てた値を次の同期で手元の変更と取り違えない）
      state.settings = settings.base;
      this.writeState(state);
      const bmBase = this.deps.dir;
      let bmChanged = false;
      const removed: string[] = [];
      const bookmarks = await syncDoc(
        client,
        "bookmarks.json",
        {
          read: () => readSyncedBookmarks(localBookmarkEntries(bmBase)),
          apply: (a) => {
            writeBookmarks(
              bmBase,
              bookmarksAfter(localBookmarkEntries(bmBase), a),
            );
            for (const [k, v] of Object.entries(a))
              if (v === undefined && k.startsWith(BM))
                removed.push(k.slice(BM.length));
            bmChanged = true;
          },
          accept: acceptBookmark,
        },
        state.bookmarks,
        now,
        alive,
      );
      state.bookmarks = bookmarks.base;
      this.writeState(state);
      // 届いた並びに無いもの（同時に足したもの）を後ろに足したときは、その並びを続けて送る
      if (settings.dirty || bookmarks.dirty || bmChanged) this.again = true;
      // アイコンの通信が失敗しても、外されたお気に入りのタブは閉じる
      if (bmChanged) this.deps.onBookmarks(removed);
      if (await this.syncIcons(client, alive)) this.deps.onBookmarks([]);
      await this.deps.vault?.sync(client, user, alive);
      state.lastSyncAt = this.now();
      this.writeState(state);
      this.error = undefined;
    } catch (e) {
      // 途中で切られた・替わったのは失敗ではない（次の同期で、そのときの状態から始める）
      if (e instanceof SyncCancelled) this.again = true;
      else this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.syncing = false;
      this.emit();
      if (this.pairTimer) clearTimeout(this.pairTimer);
      this.pairTimer = null;
      const waiting = !!this.deps.vault?.waiting() && this.active();
      if (!waiting) this.pairSince = null;
      else this.pairSince ??= this.now();
      if (waiting && this.now() - this.pairSince! < PAIR_WINDOW_MS) {
        this.pairTimer = setTimeout(() => {
          this.pairTimer = null;
          void this.sync();
        }, PAIR_MS);
        this.pairTimer.unref?.();
      }
    }
  }

  /** お気に入りのアイコン: 手元にあってサーバーに無いものは送り、手元に無いものは取ってくる。取ってきたら true */
  private async syncIcons(
    client: SyncClient,
    alive: () => void,
  ): Promise<boolean> {
    const dir = bookmarksDir(this.deps.dir);
    const remote = new Set(
      (await client.list("bookmarks/icons")).map((i) =>
        i.name.slice("bookmarks/icons/".length),
      ),
    );
    let got = false;
    for (const b of listBookmarks(this.deps.dir)) {
      if (!b.icon) continue;
      const name = path.basename(b.icon);
      if (!validName(name) || !iconOf(b.id, name)) continue;
      const file = path.join(dir, name);
      const here = fs.existsSync(file);
      if (here && !remote.has(name)) {
        await client.put(`bookmarks/icons/${name}`, fs.readFileSync(file), "0");
      } else if (!here && remote.has(name)) {
        const blob = await client.get(`bookmarks/icons/${name}`);
        alive();
        if (blob) {
          fs.writeFileSync(file, blob.data);
          got = true;
        }
      }
    }
    return got;
  }
}
