import crypto from "node:crypto";
import { ciBoxName, encodeEchoKey, newCiBox, sealCiBox, type CiBox } from "@gnosis-echo/core";
import fs from "node:fs";
import path from "node:path";
import type { KeyCrypt } from "@gnosis-echo/ai";
import { t } from "../i18n.ts";
import {
  sameServer,
  valueHash,
  syncDoc,
  SyncCancelled,
  SyncServerError,
  type DocStore,
  type SyncBase,
  type SyncClient,
} from "./account-sync.ts";
import {
  deviceMac,
  deviceMacOk,
  newDeviceKeys,
  newNonce,
  openItem,
  pairCode,
  pairCommit,
  sealItem,
  secretHasher,
  unwrapDataKey,
  validPub,
  wrapDataKey,
} from "@gnosis-echo/core";

/**
 * 秘密（AI の接続・保存したログイン・共通のセッション）を、同じ echo アカウントの端末どうしでサーバーに読めない形で共有する。
 * 設定とお気に入りの共有（account-sync）の同期の続きで動き、同じサーバーの箱（blobs）の vault/ の下を使う。
 *
 *   vault/meta.json           { epoch, check }  いまのデータ鍵の世代と、その鍵で開ける印
 *   vault/devices/<id>.json   端末の公開鍵・承認の約束（commit）と明かした乱数（reveal）・印（mac。データ鍵を持つ端末だけが付けられる）
 *   vault/pair/<id>.json      承認する端末の申し出（公開鍵と乱数）
 *   vault/keys/<id>.json      その端末へ包んだデータ鍵（世代ごとに数世代ぶん。休んでいた端末が順にたどって追いつける）
 *   vault/revoked/<id>.json   外した端末の記録（外す前の鍵の印つき）。外された端末は鍵を捨て、ほかの端末はその端末が包んだ鍵を受け取らない
 *   vault/items/<種類>.json   項目ごとの文書（account-sync と同じ形）を暗号化したもの。書くたびに seq を増やす
 *
 * 端末を足す: 新しい端末は公開鍵と約束を置いて待つ → 共有している端末で「承認を始める」（申し出を置く）→
 * 新しい端末が乱数を明かし、両方の画面に同じ 6 桁が出る → 人が見比べて、共有している端末で承認・新しい端末でも押す。
 * 片方だけでは受け取らない。約束してから明かすので、間に入ったサーバーは番号を合わせにいけない。
 * 端末を外すとデータ鍵を作り直す: 新しい鍵を手元に残してから世代を取り、残りの端末へ包み直して印を付け直し、中身も暗号化し直す。
 * サーバーが返すものは信じない: 前に見たより古い中身・同じ版で違う中身は断り、開けない鍵の作り直しでは手元の鍵を捨てない。
 *
 * 手元の置き場は userData/sync/vault.json（0600）。端末の秘密鍵・データ鍵・指紋の鍵は OS の鍵（safeStorage）で暗号化して置く。
 * 設計: Notion「設計書 / 設定と共通セッションの共有」4 章
 */

export type SecretSource = {
  /** vault/items/<kind>.json */
  kind: string;
  /** 手元の項目。確かに読めないとき（キーを開けない等）は throw する（無いものとして扱うと、ほかの端末から消してしまう） */
  read: () => Record<string, unknown>;
  apply: (patch: Record<string, unknown>) => void | Promise<void>;
  accept: (key: string, value: unknown) => boolean;
};

export type VaultDevice = {
  id: string;
  name: string;
  me?: true;
  /**
   * ok = 共有している / new = 承認を待っている（「承認を始める」） / offered = 相手の画面に番号が出るのを待っている /
   * compare = 番号を見比べて承認 / approved = 承認した（相手の画面で押すのを待つ）
   */
  state: "ok" | "new" | "offered" | "compare" | "approved";
  code?: string;
  pub: string;
  /** 約束（断るときに渡す。新しい端末がやり直すと変わる） */
  commit?: string;
  /** 承認した端末の名前と時刻 */
  by?: string;
  at?: number;
};

export type VaultStatus = {
  /**
   * off = 共有する秘密が無い / unavailable = この端末で秘密を暗号化して置けない /
   * waiting = ほかの端末の承認を待っている / confirm = 番号が出た（見比べて押す） / ready = 共有している
   */
  state: "off" | "unavailable" | "waiting" | "confirm" | "ready";
  code?: string;
  /** confirm のとき、承認する端末の名前 */
  from?: string;
  /** confirm で押した（承認が届くのを待っている） */
  confirmed?: true;
  devices?: VaultDevice[];
  /** 端末を外した（外した端末が受け取った秘密は使えるまま）。次の操作まで出す */
  revoked?: string;
  error?: string;
  /** 待っても直らない（承認からやり直すしかない）エラー */
  stuck?: true;
  /** waiting のとき、承認できそうな端末が残っていない（共有している記録が無いか、この端末と同じ名前か、長く見ていないものだけ）。共有を作り直せる */
  alone?: true;
  /** 共有すると選んだ種類 */
  secrets?: Record<string, true>;
  /** いま作った echo の鍵。この 1 回だけ見せる（次の操作で消す。手元にも残さない） */
  ciKey?: { box: string; name: string; key: string };
  /** CI の鍵の一覧（どの端末で作ったものも）。mine = この端末で作った（箱の中身をこの端末が置き直す） */
  ci?: CiEntry[];
};

/** CI の鍵で箱に入れる種類。ai = 入れる AI の接続の id（空なら入れない）、secrets = そのテスト先のテストの秘密 */
export type CiKinds = { ai: string[]; secrets: boolean };
/** CI の鍵の一覧の 1 件（共有の vault/items/ci.json。中身の秘密は持たない） */
export type CiEntry = { box: string; name: string; target: string; kinds: CiKinds; at: number; mine?: true };

export type VaultAction =
  | { type: "start"; id: string }
  | { type: "approve"; id: string; pub: string }
  | { type: "deny"; id: string; commit: string }
  | { type: "revoke"; id: string }
  /** 新しい端末で番号を見比べた。ok: false はやり直す（約束から作り直す） */
  | { type: "confirm"; ok: boolean }
  /** この端末を新しい端末としてやり直す（端末の鍵から作り直し、ほかの端末で承認し直す） */
  | { type: "reset" }
  /** 共有をサーバーごと作り直す（承認できる端末が 1 台も残っていないとき）。ほかの端末は承認し直す */
  | { type: "rebuild" }
  /**
   * CI の鍵を作る（アプリ無しで回す。設計: Notion「アプリ無しで回す」）。target はテスト先のフォルダ（この端末のもの）。
   * テスト先ごとの箱に、選んだ種類の秘密だけを箱だけの鍵で入れる
   */
  | { type: "ci"; name: string; target: string; kinds: CiKinds }
  /** CI の鍵を外す（トークンと箱を消す。共有の本体の鍵は作り直さない） */
  | { type: "ci-revoke"; box: string };

type Pairing = {
  nonce: string;
  commit: string;
  /** 受け取った申し出（最初の 1 つだけに結び付ける。明かしたあとは別の申し出を受けない） */
  fromId?: string;
  fromPub?: string;
  fromNonce?: string;
  /** 人が「同じ番号」を押した */
  ok?: true;
};

type Offer = { nonce: string; commit: string; pub: string };
type Seen = { epoch: number; seq: number; h: string };

type Local = {
  user: string;
  /** 項目の記録（bases・seen）と CI の箱を作ったサーバー。端末の鍵とデータ鍵はサーバーに結び付けない */
  server?: string;
  id: string;
  pub: string;
  /** 端末の秘密鍵（crypt で暗号化した base64） */
  priv: string;
  /** データ鍵（crypt で暗号化した base64）と世代 */
  key?: string;
  epoch?: number;
  /** 作り直す前の鍵（作り直しの途中で止まったとき、続きから仕上げる・古い世代の中身を開く） */
  prevKey?: string;
  prevEpoch?: number;
  /** 外す途中の端末（作り直しを続きからやり直す） */
  revoking?: string;
  /** 新しい端末として承認を待つ間の約束 */
  pair?: Pairing;
  /** 承認する側として出した申し出（端末 id ごと） */
  offers?: Record<string, Offer>;
  /** 断った約束（もう出さない。新しい端末がやり直すと約束が変わるので、また出る） */
  denied?: string[];
  /** 前回の記録の指紋の鍵（crypt で暗号化。この端末だけの乱数で、鍵を作り直しても変わらない） */
  salt?: string;
  /** 中身ごとに最後に受け取った世代・seq・中身の指紋（それより古いもの・同じ版で違うものを断る） */
  seen?: Record<string, Seen>;
  bases?: Record<string, SyncBase>;
  /** この端末で作った CI の鍵（箱の名前ごと）: 箱の鍵（crypt で暗号化）・テスト先のフォルダ・選んだ種類・最後に置いた中身の指紋と seq */
  ci?: Record<string, { key: string; target: string; kinds: CiKinds; h?: string; seq: number }>;
};

type Meta = { epoch: number; check: string };
type DeviceRec = {
  id: string;
  name: string;
  pub: string;
  at: number;
  commit?: string;
  reveal?: string;
  mac?: string;
  joined?: true;
  by?: string;
  byAt?: number;
  /** 最後に共有していた時刻（1 日ごとに書き直す。承認できる端末が残っているかの見立てに使う） */
  seenAt?: number;
};
type PairOffer = { from: string; fromPub: string; nonce: string; commit: string };
/** 包んだデータ鍵。prevMac = 包んだ端末が 1 つ前の世代の鍵を持っていた印（作り直しのとき） */
type Wrap = { epoch: number; from: string; fromPub: string; key: string; prevMac?: string };
type KeyFile = { wraps: Wrap[] };
/** 外した端末の記録。mac は外す前の鍵（世代 epoch - 1）の印 */
type Revoked = { id: string; epoch: number; mac: string };
type Envelope = { v: 1; epoch: number; seq: number; data: string };

const META = "vault/meta.json";
const devName = (id: string) => `vault/devices/${id}.json`;
const pairName = (id: string) => `vault/pair/${id}.json`;
const keyName = (id: string) => `vault/keys/${id}.json`;
const revokedName = (id: string) => `vault/revoked/${id}.json`;
const itemName = (kind: string) => `vault/items/${kind}.json`;
/** CI の鍵の一覧（中身の秘密は持たない。トークンの id は外すときに使う） */
const CI_LIST = "vault/items/ci.json";
type CiDoc = { v: 1; entries: Record<string, { at: number; value?: { name: string; target: string; kinds: CiKinds; token: string; by: string }; deleted?: true }> };
const CHECK = Buffer.from("gnosis-echo-vault");
const ID = /^[a-f0-9-]{36}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const DAY = 24 * 60 * 60 * 1000;
/** これより長く共有していない端末は、承認できる端末として数えない */
const STALE = 30 * DAY;
/** 包んだ鍵を何世代ぶん残すか（それより長く休んでいた端末は承認し直す） */
const KEEP_WRAPS = 8;
const revokedTag = (epoch: number) => `revoked:${epoch}`;

const parse = <T>(data: Buffer | undefined): T | null => {
  try {
    return data ? (JSON.parse(data.toString("utf8")) as T) : null;
  } catch {
    return null;
  }
};
const json = (v: unknown) => Buffer.from(JSON.stringify(v));
const wrapsOf = (data: Buffer | undefined): Wrap[] => {
  const f = parse<KeyFile>(data);
  return Array.isArray(f?.wraps) ? f.wraps.filter((w) => w && Number.isSafeInteger(w.epoch) && typeof w.from === "string" && typeof w.key === "string") : [];
};

/** 書き込みが別の端末と重なった。この回はやめ、次の同期で読み直してやり直す */
const busy = () => new SyncServerError(t("ほかの端末と同時に書き換えが続いたため、同期をあとでやり直します"), 412);
const mustPut = (r: string | "conflict"): string => {
  if (r === "conflict") throw busy();
  return r;
};

/** 待っても直らないエラー（画面に「承認からやり直す」「共有を作り直す」を出す） */
class StuckError extends Error {}

export type VaultDeps = {
  dir: string;
  crypt: KeyCrypt;
  deviceName: () => string;
  /** 共有すると選んだ秘密の種類 */
  sources: () => SecretSource[];
  /** OS の鍵を開いてよいか（キーチェーンの確認で本体を止めないよう、人が見ているときだけ）。省けば常に */
  mayOpen?: () => boolean;
  now?: () => number;
  /**
   * CI の鍵の箱に入れる中身（テスト先 target のフォルダ・選んだ種類から）。テスト先が無い・中身を読めないなら throw。
   * 省けば CI の鍵は作れない
   */
  ciContent?: (target: string, kinds: CiKinds) => CiBox;
};

type Me = { id: string; pub: string; priv: string; user: string };
type Listed = { rec: DeviceRec; generation: string };

export class Vault {
  private readonly deps: VaultDeps;
  private actions: VaultAction[] = [];
  private last: VaultStatus = { state: "off" };

  constructor(deps: VaultDeps) {
    this.deps = deps;
  }

  private get file(): string {
    return path.join(this.deps.dir, "sync", "vault.json");
  }

  private load(): Local | null {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Local;
    } catch {
      return null;
    }
  }

  private save(l: Local): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(l), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /**
   * 手元の項目を消した種類の「前回の記録」を忘れる（共有の持ち主がサインアウトして消したとき）。
   * 忘れないと、次に同期したとき「この端末で消した」と取り違え、ほかの端末からも消してしまう。
   * 記録が無ければ、サーバーにあるものを受け取る（mergeDoc）
   */
  forgetBases(kinds: string[]): void {
    const l = this.load();
    if (!l?.bases || !kinds.some((k) => k in l.bases!)) return;
    const bases = { ...l.bases };
    for (const k of kinds) delete bases[k];
    this.save({ ...l, bases });
  }

  /**
   * まだ送っていない変更がある種類（前回の記録と手元が違う・一度も送っていない・読めない）。
   * 共有の持ち主がサインアウトしたとき、これらは消さない（サーバーに無いので、消すと戻らない）
   */
  unsent(kinds: string[]): string[] {
    const l = this.load();
    let hash: ((text: string) => string) | null = null;
    try {
      hash = l ? this.hasher(l) : null;
    } catch {
      hash = null;
    }
    if (!l || !hash) return kinds;
    return kinds.filter((k) => {
      const src = this.deps.sources().find((s) => s.kind === k);
      const base = l.bases?.[k];
      if (!src || !base) return true;
      let local: Record<string, unknown>;
      try {
        local = src.read();
      } catch {
        return true;
      }
      const keys = new Set([...Object.keys(local), ...Object.keys(base)]);
      return [...keys].some((key) => valueHash(local[key], hash) !== (base[key]?.hash ?? valueHash(undefined, hash)));
    });
  }

  private seal(b: Buffer): string | null {
    const s = this.deps.crypt.encrypt(b.toString("base64"));
    return s ? s.toString("base64") : null;
  }

  private unseal(s: string | undefined): Buffer | null {
    if (!s) return null;
    const plain = this.deps.crypt.decrypt(Buffer.from(s, "base64"));
    return plain === null ? null : Buffer.from(plain, "base64");
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  status(): VaultStatus {
    const kinds = this.deps.sources().map((s) => s.kind);
    const secrets = Object.fromEntries(kinds.map((k) => [k, true as const]));
    return kinds.length || this.wantsCi() ? { ...this.last, secrets } : { state: "off", secrets };
  }

  /** CI の鍵がある（この端末で作った）か、作ろうとしている。共有する種類を選んでいなくても共有を動かす（CI の鍵の一覧と箱は共有の上に置くため） */
  private wantsCi(): boolean {
    return this.actions.some((a) => a.type === "ci") || Object.keys(this.load()?.ci ?? {}).length > 0;
  }

  /** 画面の操作。次の同期で行う */
  request(a: VaultAction): void {
    this.actions.push(a);
    delete this.last.revoked;
    delete this.last.ciKey;
  }

  /** 相手の画面の操作を待っている（短い間隔で見に行く） */
  waiting(): boolean {
    const s = this.status();
    return (
      s.state === "waiting" ||
      s.state === "confirm" ||
      !!s.devices?.some((d) => d.state === "offered" || d.state === "approved" || d.state === "compare")
    );
  }

  /** 同期の続きで呼ぶ。失敗は throw せず状態に出す（途中で切られたときだけ throw） */
  async sync(client: SyncClient, user: string, alive: () => void): Promise<void> {
    const ci = this.wantsCi();
    if (!this.deps.sources().length && !ci) {
      this.last = { state: "off" };
      return;
    }
    if (this.deps.mayOpen && !this.deps.mayOpen()) return;
    // 途中で秘密の共有を切られたら、それ以上送らず当てない（CI の鍵だけで動いているときは切られても続ける）
    const live = (): void => {
      alive();
      if (!ci && !this.deps.sources().length) throw new SyncCancelled();
    };
    const revoked = this.last.revoked;
    const ciKey = this.last.ciKey;
    try {
      this.last = await this.run(client, user, live);
      if (revoked !== undefined && this.last.revoked === undefined) this.last.revoked = revoked;
      if (ciKey && !this.last.ciKey) this.last.ciKey = ciKey;
    } catch (e) {
      if (e instanceof SyncCancelled) throw e;
      const { stuck: _s, ...last } = this.last;
      this.last = { ...last, error: e instanceof Error ? e.message : String(e), ...(e instanceof StuckError ? { stuck: true as const } : {}) };
    }
  }

  /** 端末の鍵の組から作り直した、まっさらの端末（指紋の鍵だけ引き継ぐ） */
  private fresh(user: string, salt?: string): Local | null {
    const keys = newDeviceKeys();
    const priv = this.seal(Buffer.from(keys.priv));
    const s = salt ?? this.seal(crypto.randomBytes(32));
    if (!priv || !s) return null;
    const next: Local = { user, id: crypto.randomUUID(), pub: keys.pub, priv, salt: s };
    this.save(next);
    return next;
  }

  private local(user: string): Local | null {
    const l = this.load();
    if (l && l.user === user && this.unseal(l.priv)) return l;
    // 初めて・別のアカウントに替わった・鍵を読めない（OS の鍵が替わった）→ 端末の鍵から作り直す
    return this.fresh(user);
  }

  private meOf(l: Local, user: string): Me {
    return { id: l.id, pub: l.pub, priv: this.unseal(l.priv)!.toString("utf8"), user };
  }

  private async run(client: SyncClient, user: string, alive: () => void): Promise<VaultStatus> {
    let l = this.local(user);
    if (!l) return { state: "unavailable" };
    const actions = this.actions.splice(0);
    if (actions.some((a) => a.type === "rebuild")) {
      // 共有をサーバーごと作り直す: vault/ の下を全部消し、この端末が最初の端末になる
      for (const item of await client.list("vault")) await client.del(item.name, item.generation);
      l = this.fresh(user, l.salt);
    } else if (actions.some((a) => a.type === "reset")) {
      // 新しい端末としてやり直す: 前の記録（承認の印つき）を消し、端末の鍵から作り直す
      for (const n of [devName(l.id), keyName(l.id), pairName(l.id)]) {
        const got = await client.get(n);
        if (got) await client.del(n, got.generation);
      }
      l = this.fresh(user, l.salt);
    }
    if (!l) return { state: "unavailable" };
    if (!sameServer(l.server, client.serverUrl) || l.server !== client.serverUrl) {
      // 別のサーバーに替わった: 前のサーバーでの項目の記録・受け取った版・CI の箱は持ち越さない（持ち越すと、
      // 新しいサーバーに無い項目を「消された」として共有を止め、変えていない項目を送らない）。
      // 端末の鍵とデータ鍵はそのまま使い、meta が無ければ下で置き直す（ほかの端末も同じ鍵なので承認し直さない）
      if (!sameServer(l.server, client.serverUrl)) {
        delete l.bases;
        delete l.seen;
        delete l.ci;
      }
      l.server = client.serverUrl;
      this.save(l);
    }
    const me = this.meOf(l, user);
    const meta = await client.get(META);
    alive();
    const m = parse<Meta>(meta?.data);

    if (!l.key) {
      if (!meta) {
        // 最初の端末: データ鍵を作る（同時に作った端末があれば、先に書いた方に従って承認を待つ）
        const key = crypto.randomBytes(32);
        const put = await client.put(META, json({ epoch: 1, check: sealItem(key, user, 1, 0, "meta", CHECK) }), "0");
        if (put !== "conflict") {
          this.adopt(l, key, 1);
          await this.register(client, l, { key, joined: true });
          return this.ready(client, l, me, alive, actions);
        }
      }
      return this.join(client, l, me, m, actions, alive);
    }

    let key = this.unseal(l.key);
    if (!key) throw new StuckError(t("共有の鍵を読めません"));
    // 作り直しの途中で、ほかの端末が先に作り直していた（サーバーの世代がこの端末の新しい鍵で開けない）: 前の鍵に戻して受け取り直す
    if (l.prevKey && m && m.epoch >= l.epoch! && !openItem(key, user, m.epoch, 0, "meta", m.check)) {
      Object.assign(l, { key: l.prevKey, epoch: l.prevEpoch });
      delete l.prevKey;
      delete l.prevEpoch;
      this.save(l);
      key = this.unseal(l.key)!;
    }
    if (!m) {
      // サーバーから消えていた（作り直されたサーバー）: いまの鍵で置き直す
      mustPut(await client.put(META, json({ epoch: l.epoch, check: sealItem(key, user, l.epoch!, 0, "meta", CHECK) }), meta?.generation ?? "0"));
    } else if (m.epoch > l.epoch!) {
      const r = await this.catchUp(client, l, me, key, m, alive);
      if (r === "revoked") {
        // 外された（外す前の鍵の印つきの記録）: 新しい端末として承認を待つところからやり直す
        const next = this.fresh(user, l.salt);
        if (!next) return { state: "unavailable" };
        return this.join(client, next, this.meOf(next, user), m, [], alive);
      }
      key = r;
      await this.register(client, l, { key, joined: true });
    } else if (m.epoch < l.epoch! && !l.revoking) {
      throw new StuckError(t("サーバーの共有の鍵が古い世代に戻っています。共有を止めました"));
    } else if (m.epoch === l.epoch && !openItem(key, user, m.epoch, 0, "meta", m.check)) {
      throw new StuckError(t("サーバーの共有の鍵がこの端末の鍵と合いません。共有を止めました"));
    }
    return this.ready(client, l, me, alive, actions);
  }

  /**
   * ほかの端末が鍵を作り直した: 世代を 1 つずつたどって受け取る。各世代の包みは、包んだ端末が 1 つ前の鍵を持っていた印（prevMac）と、
   * その端末が外されていないこと（いまの鍵の印つきの外した記録が無い）を確かめる。外された記録がこの端末なら "revoked"。
   * たどれないときも鍵は捨てない（作り直しの途中・サーバーの細工のことがある）
   */
  private async catchUp(client: SyncClient, l: Local, me: Me, key: Buffer, m: Meta, alive: () => void): Promise<Buffer | "revoked"> {
    const wraps = wrapsOf((await client.get(keyName(l.id)))?.data);
    const revoked: Revoked[] = [];
    for (const item of await client.list("vault/revoked")) {
      const r = parse<Revoked>((await client.get(item.name))?.data);
      if (r && typeof r.id === "string" && Number.isSafeInteger(r.epoch) && item.name === revokedName(r.id)) revoked.push(r);
    }
    alive();
    let k = key;
    let e = l.epoch!;
    while (e < m.epoch) {
      const mine = revoked.find((r) => r.id === l.id && r.epoch === e + 1);
      if (mine && deviceMacOk(k, l.id, revokedTag(mine.epoch), mine.mac)) return "revoked";
      const w = wraps.find((x) => x.epoch === e + 1);
      if (!w || !validPub(w.fromPub) || !deviceMacOk(k, w.from, w.fromPub, w.prevMac)) break;
      // 外された端末（いまの鍵の印つきの記録がある）が包んだ鍵は受け取らない
      if (revoked.some((r) => r.id === w.from && r.epoch === e + 1 && deviceMacOk(k, r.id, revokedTag(r.epoch), r.mac))) break;
      const next = unwrapDataKey(w.key, me.priv, { user: me.user, fromId: w.from, fromPub: w.fromPub, toId: l.id, toPub: l.pub, epoch: w.epoch });
      if (!next) break;
      k = next;
      e++;
    }
    if (e !== m.epoch || !openItem(k, me.user, m.epoch, 0, "meta", m.check)) throw new StuckError(t("作り直した共有の鍵がこの端末に届いていません"));
    this.adopt(l, k, e);
    return k;
  }

  private adopt(l: Local, key: Buffer, epoch: number): void {
    const sealed = this.seal(key);
    if (!sealed) throw new Error(t("共有の鍵をこの端末に保存できません"));
    l.key = sealed;
    l.epoch = epoch;
    delete l.prevKey;
    delete l.prevEpoch;
    delete l.pair;
    this.save(l);
  }

  /** 自分の端末の記録を置く。key があれば印を付ける */
  private async register(client: SyncClient, l: Local, o: { key?: Buffer; joined?: boolean; seen?: boolean } = {}): Promise<void> {
    const got = await client.get(devName(l.id));
    const cur = parse<DeviceRec>(got?.data);
    const same = cur?.pub === l.pub;
    const rec: DeviceRec = {
      id: l.id,
      name: this.deps.deviceName().slice(0, 100),
      pub: l.pub,
      at: (same && cur?.at) || this.now(),
      ...(l.pair ? { commit: l.pair.commit } : {}),
      ...(l.pair?.fromNonce ? { reveal: l.pair.nonce } : {}),
      // 承認した端末が付けた印と承認の記録は残す（鍵を受け取る前の置き直しで消さない）
      ...(o.key ? { mac: deviceMac(o.key, l.id, l.pub) } : same && cur?.mac ? { mac: cur.mac } : {}),
      ...(o.joined || (same && cur?.joined) ? { joined: true as const } : {}),
      ...(same && cur?.by ? { by: cur.by, byAt: cur.byAt } : {}),
      ...(o.seen || o.joined ? { seenAt: this.now() } : same && cur?.seenAt ? { seenAt: cur.seenAt } : {}),
    };
    if (cur && JSON.stringify(cur) === JSON.stringify(rec)) return;
    await client.put(devName(l.id), json(rec), got?.generation ?? "0");
  }

  /** 新しい端末として承認を待つ */
  private async join(client: SyncClient, l: Local, me: Me, m: Meta | null, actions: VaultAction[], alive: () => void): Promise<VaultStatus> {
    const answer = actions.find((a): a is Extract<VaultAction, { type: "confirm" }> => a.type === "confirm");
    if (answer && !answer.ok) {
      // 番号が違った・断られた・やり直す: 約束から作り直す（明かした乱数は使い回さない）
      delete l.pair;
      for (const n of [pairName(l.id), keyName(l.id)]) {
        const got = await client.get(n);
        if (got) await client.del(n, got.generation);
      }
    }
    if (!l.pair) {
      const nonce = newNonce();
      l.pair = { nonce, commit: pairCommit(l.pub, nonce) };
      this.save(l);
    }
    const p = l.pair;
    if (!p.fromNonce) {
      const offer = parse<PairOffer>((await client.get(pairName(l.id)))?.data);
      alive();
      if (offer && offer.commit === p.commit && ID.test(offer.from) && validPub(offer.fromPub) && NONCE.test(offer.nonce ?? "")) {
        // 最初の申し出に結び付けてから乱数を明かす
        p.fromId = offer.from;
        p.fromPub = offer.fromPub;
        p.fromNonce = offer.nonce;
        this.save(l);
      }
    }
    await this.register(client, l);
    if (!p.fromNonce) {
      // 承認できそうな端末が残っていなければ、共有を作り直せる（同じ PC を入れ直した・OS の鍵が替わった）
      const name = this.deps.deviceName().slice(0, 100);
      const others = (await this.devices(client)).filter((d) => d.rec.id !== l.id && d.rec.joined && d.rec.mac);
      const alone = others.every((d) => d.rec.name === name || (d.rec.seenAt ?? d.rec.at) < this.now() - STALE);
      return { state: "waiting", ...(alone ? { alone: true as const } : {}) };
    }
    if (answer?.ok) {
      p.ok = true;
      this.save(l);
    }
    const code = pairCode({ user: me.user, newId: l.id, newPub: l.pub, newNonce: p.nonce, fromId: p.fromId!, fromPub: p.fromPub!, fromNonce: p.fromNonce });
    const fromRec = parse<DeviceRec>((await client.get(devName(p.fromId!)))?.data);
    const from = fromRec && fromRec.pub === p.fromPub && typeof fromRec.name === "string" ? { from: fromRec.name.slice(0, 100) } : {};
    if (!p.ok) return { state: "confirm", code, ...from };
    const w = wrapsOf((await client.get(keyName(l.id)))?.data).find((x) => m && x.epoch === m.epoch);
    alive();
    if (!w || w.from !== p.fromId || w.fromPub !== p.fromPub || !m) return { state: "confirm", code, confirmed: true, ...from };
    const key = unwrapDataKey(w.key, me.priv, { user: me.user, fromId: p.fromId!, fromPub: p.fromPub!, toId: l.id, toPub: l.pub, epoch: w.epoch });
    if (!key || !openItem(key, me.user, m.epoch, 0, "meta", m.check)) throw new StuckError(t("届いた共有の鍵を開けませんでした。もう一度承認してください"));
    this.adopt(l, key, w.epoch);
    await this.register(client, l, { key, joined: true });
    return this.ready(client, l, me, alive, []);
  }

  private async devices(client: SyncClient): Promise<Listed[]> {
    const out: Listed[] = [];
    for (const item of await client.list("vault/devices")) {
      const got = await client.get(item.name);
      const rec = parse<DeviceRec>(got?.data);
      if (!got || !rec || typeof rec.id !== "string" || !ID.test(rec.id) || item.name !== devName(rec.id) || !validPub(rec.pub)) continue;
      out.push({ rec: { ...rec, name: typeof rec.name === "string" ? rec.name.slice(0, 100) : "" }, generation: got.generation });
    }
    return out;
  }

  /** 承認する側の番号。申し出を出していて、相手が約束どおりの乱数を明かしたときだけ */
  private offerCode(l: Local, me: Me, d: DeviceRec): string | null {
    const o = l.offers?.[d.id];
    if (!o || o.pub !== d.pub || o.commit !== d.commit || typeof d.reveal !== "string") return null;
    if (pairCommit(d.pub, d.reveal) !== o.commit) return null;
    return pairCode({ user: me.user, newId: d.id, newPub: d.pub, newNonce: d.reveal, fromId: l.id, fromPub: l.pub, fromNonce: o.nonce });
  }

  private hasher(l: Local): (text: string) => string {
    const salt = this.unseal(l.salt);
    if (!salt) throw new StuckError(t("共有の鍵を読めません"));
    return secretHasher(salt);
  }

  /** その端末へ包んだ鍵を置く。作り直しのときは前の世代の包みも数世代ぶん残す（休んでいた端末が順にたどれるように） */
  private async putWrap(client: SyncClient, id: string, wrap: Wrap, keepOld: boolean, before: () => void): Promise<void> {
    const got = await client.get(keyName(id));
    const prev = keepOld ? wrapsOf(got?.data).filter((w) => w.epoch !== wrap.epoch) : [];
    const wraps = [...prev, wrap].sort((a, b) => a.epoch - b.epoch).slice(-KEEP_WRAPS);
    mustPut(await client.put(keyName(id), json({ wraps } satisfies KeyFile), got?.generation ?? "0", before));
  }

  private async ready(client: SyncClient, l: Local, me: Me, alive: () => void, actions: VaultAction[]): Promise<VaultStatus> {
    let key = this.unseal(l.key)!;
    let list = await this.devices(client);
    alive();
    const find = (id: string) => list.find((d) => d.rec.id === id);
    let revoked: string | undefined;
    let ciKey: VaultStatus["ciKey"];
    const hashFor = () => this.hasher(l);
    // 共有している印を 1 日ごとに書き直す（ほかの端末が「承認できる端末が残っているか」を見立てる）
    const mine = find(l.id);
    if (!mine || (mine.rec.seenAt ?? 0) < this.now() - DAY) await this.register(client, l, { seen: true });

    for (const a of actions) {
      const d = "id" in a ? find(a.id) : undefined;
      if (a.type === "start" && d && d.rec.id !== l.id && typeof d.rec.commit === "string" && !deviceMacOk(key, d.rec.id, d.rec.pub, d.rec.mac)) {
        // 約束を見てから乱数を出す（相手が乱数を明かす前に、こちらの乱数を決めておく）
        const nonce = newNonce();
        l.offers = { ...l.offers, [d.rec.id]: { nonce, commit: d.rec.commit, pub: d.rec.pub } };
        this.save(l);
        const prev = await client.get(pairName(d.rec.id));
        await client.put(pairName(d.rec.id), json({ from: l.id, fromPub: l.pub, nonce, commit: d.rec.commit } satisfies PairOffer), prev?.generation ?? "0");
      } else if (a.type === "approve" && d && d.rec.pub === a.pub && this.offerCode(l, me, d.rec)) {
        // 見せた番号の公開鍵のままのときだけ包む
        const wrap: Wrap = {
          epoch: l.epoch!,
          from: l.id,
          fromPub: l.pub,
          key: wrapDataKey(key, me.priv, { user: me.user, fromId: l.id, fromPub: l.pub, toId: d.rec.id, toPub: d.rec.pub, epoch: l.epoch! }),
        };
        await this.putWrap(client, d.rec.id, wrap, false, alive);
        mustPut(await client.put(devName(d.rec.id), json({ ...d.rec, mac: deviceMac(key, d.rec.id, d.rec.pub), by: l.id, byAt: this.now() }), d.generation, alive));
      } else if (a.type === "deny" && typeof a.commit === "string") {
        l.denied = [...new Set([...(l.denied ?? []), a.commit])].slice(-50);
        if (l.offers?.[a.id]) delete l.offers[a.id];
        this.save(l);
      } else if (a.type === "revoke" && a.id !== l.id && ID.test(a.id)) {
        l.revoking = a.id;
        this.save(l);
      } else if (a.type === "ci") {
        ciKey = await this.addCi(client, l, me, a, hashFor(), alive);
      } else if (a.type === "ci-revoke") {
        await this.removeCi(client, l, me, a.box, hashFor(), alive);
      }
    }
    if (actions.length) list = await this.devices(client);

    if (l.revoking) {
      const name = find(l.revoking)?.rec.name ?? "";
      key = await this.rotate(client, l, me, list, alive);
      revoked = name;
      list = await this.devices(client);
    }

    // 中身
    const hash = this.hasher(l);
    let error: string | undefined;
    let stuck = false;
    for (const s of this.deps.sources()) {
      try {
        // 途中でその種類の共有を切られたら、それ以上送らず当てない
        const live = () => {
          alive();
          if (!this.deps.sources().some((x) => x.kind === s.kind)) throw new SyncCancelled();
        };
        const r = await syncDoc(this.store(client, l, me.user, hash, live), itemName(s.kind), s, l.bases?.[s.kind], () => this.now(), live, hash);
        l.bases = { ...l.bases, [s.kind]: r.base };
        this.save(l);
      } catch (e) {
        if (e instanceof SyncCancelled) throw e;
        error ??= e instanceof Error ? e.message : String(e);
        stuck ||= e instanceof StuckError;
      }
    }

    // 承認し終えた申し出は片づける
    const ok = new Set(list.filter((d) => deviceMacOk(key, d.rec.id, d.rec.pub, d.rec.mac)).map((d) => d.rec.id));
    for (const id of Object.keys(l.offers ?? {})) {
      const d = list.find((x) => x.rec.id === id);
      if (!d || (ok.has(id) && d.rec.joined)) {
        delete l.offers![id];
        this.save(l);
        const got = await client.get(pairName(id));
        if (got) await client.del(pairName(id), got.generation);
      }
    }
    const names = new Map(list.map((d) => [d.rec.id, d.rec.name]));
    const devices: VaultDevice[] = list
      .filter((d) => d.rec.id === l.id || ok.has(d.rec.id) || (typeof d.rec.commit === "string" && !l.denied?.includes(d.rec.commit)))
      .map((d): VaultDevice => {
        const base = { id: d.rec.id, name: d.rec.name, pub: d.rec.pub, ...(d.rec.commit ? { commit: d.rec.commit } : {}) };
        if (d.rec.id === l.id) return { ...base, me: true, state: "ok" };
        const by = d.rec.by && names.has(d.rec.by) ? { by: names.get(d.rec.by)!, at: d.rec.byAt } : {};
        const code = this.offerCode(l, me, d.rec);
        if (ok.has(d.rec.id)) return { ...base, ...by, state: d.rec.joined ? "ok" : "approved", ...(!d.rec.joined && code ? { code } : {}) };
        if (code) return { ...base, state: "compare", code };
        const o = l.offers?.[d.rec.id];
        return { ...base, state: o && o.pub === d.rec.pub && o.commit === d.rec.commit ? "offered" : "new" };
      });
    // この端末で作った CI の鍵の箱を、中身が変わっていれば置き直す（AI のキーや秘密を変えても CI が古いままにならない）
    let ci: CiEntry[] = [];
    try {
      ci = await this.refreshCi(client, l, me, hash, alive);
    } catch (e) {
      if (e instanceof SyncCancelled) throw e;
      error ??= e instanceof Error ? e.message : String(e);
    }
    return { state: "ready", devices, ...(ci.length ? { ci } : {}), ...(revoked !== undefined ? { revoked } : {}), ...(ciKey ? { ciKey } : {}), ...(error ? { error } : {}), ...(stuck ? { stuck: true as const } : {}) };
  }

  /** CI の鍵の一覧（vault/items/ci.json。項目は箱の名前ごと。共有の鍵で暗号化し、鍵を作り直すと一緒に暗号化し直される） */
  private async ciList(client: SyncClient, l: Local, me: Me, hash: (text: string) => string, live: () => void): Promise<{ doc: CiDoc; generation: string }> {
    const got = await this.store(client, l, me.user, hash, live).get(CI_LIST);
    const doc = parse<CiDoc>(got?.data);
    return { doc: doc && doc.v === 1 && doc.entries && typeof doc.entries === "object" ? doc : { v: 1, entries: {} }, generation: got?.generation ?? "0" };
  }

  private async putCiList(client: SyncClient, l: Local, me: Me, hash: (text: string) => string, live: () => void, edit: (doc: CiDoc) => void): Promise<void> {
    for (let i = 0; i < 3; i++) {
      const { doc, generation } = await this.ciList(client, l, me, hash, live);
      edit(doc);
      if ((await this.store(client, l, me.user, hash, live).put(CI_LIST, json(doc), generation)) !== "conflict") return;
    }
    throw busy();
  }

  /**
   * CI の鍵を作る: 読むだけのトークン（その箱だけ）を作り、テスト先の中身を箱だけの鍵で暗号化して箱に置き、一覧に足す。
   * 途中で失敗したらトークンと箱を消す（使える鍵を半端に残さない）。箱の鍵は echo の鍵と、この端末（置き直すため）にだけ置く
   */
  private async addCi(client: SyncClient, l: Local, me: Me, a: Extract<VaultAction, { type: "ci" }>, hash: (text: string) => string, alive: () => void): Promise<VaultStatus["ciKey"]> {
    if (!this.deps.ciContent) throw new Error(t("この版では CI の鍵を作れません"));
    const kinds: CiKinds = { ai: [...new Set(a.kinds.ai)].filter((x) => typeof x === "string").slice(0, 20), secrets: a.kinds.secrets === true };
    if (!kinds.ai.length && !kinds.secrets) throw new Error(t("CI の鍵に入れるものを 1 つ以上選んでください"));
    const content = this.deps.ciContent(a.target, kinds);
    const { box, key } = newCiBox();
    const name = (a.name.trim() || "CI").slice(0, 100);
    const sealed = this.seal(key);
    if (!sealed) throw new Error(t("共有の鍵をこの端末に保存できません"));
    const token = await client.createVaultToken(box, name);
    try {
      mustPut(await client.put(ciBoxName(box), sealCiBox(key, me.user, box, 1, content), "0", alive));
      await this.putCiList(client, l, me, hash, alive, (doc) => {
        doc.entries[box] = { at: this.now(), value: { name, target: content.target, kinds, token: token.id, by: l.id } };
      });
    } catch (e) {
      await client.deleteVaultToken(token.id).catch(() => {});
      const got = await client.get(ciBoxName(box)).catch(() => null);
      if (got) await client.del(ciBoxName(box), got.generation).catch(() => {});
      throw e;
    }
    l.ci = { ...l.ci, [box]: { key: sealed, target: a.target, kinds, h: hash(JSON.stringify({ ...content, at: "" })), seq: 1 } };
    this.save(l);
    return { box, name, key: encodeEchoKey({ v: 2, server: client.serverUrl, user: me.user, token: token.token, box, key: key.toString("base64url") }) };
  }

  /** CI の鍵を外す: トークンを先に消し（サーバーから読めなくする）、箱と一覧の項目を消す。どの端末からでも外せる */
  private async removeCi(client: SyncClient, l: Local, me: Me, box: string, hash: (text: string) => string, alive: () => void): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(box)) return;
    const { doc } = await this.ciList(client, l, me, hash, alive);
    const v = doc.entries[box]?.value;
    if (v?.token) await client.deleteVaultToken(v.token);
    const got = await client.get(ciBoxName(box));
    if (got) await client.del(ciBoxName(box), got.generation);
    await this.putCiList(client, l, me, hash, alive, (d) => {
      d.entries[box] = { at: this.now(), deleted: true };
    });
    if (l.ci?.[box]) {
      delete l.ci[box];
      this.save(l);
    }
  }

  /** この端末で作った箱の中身が変わっていれば置き直し、一覧を返す */
  private async refreshCi(client: SyncClient, l: Local, me: Me, hash: (text: string) => string, alive: () => void): Promise<CiEntry[]> {
    const { doc } = await this.ciList(client, l, me, hash, alive);
    for (const [box, mine] of Object.entries(l.ci ?? {})) {
      if (!doc.entries[box]?.value) {
        // ほかの端末で外された
        delete l.ci![box];
        this.save(l);
        continue;
      }
      if (!this.deps.ciContent) continue;
      let content: CiBox;
      try {
        content = this.deps.ciContent(mine.target, mine.kinds);
      } catch {
        continue; // テスト先が無い・キーを読めない: 前の中身のまま（消さない）
      }
      const h = hash(JSON.stringify({ ...content, at: "" }));
      if (h === mine.h) continue;
      const key = this.unseal(mine.key);
      if (!key) continue;
      const got = await client.get(ciBoxName(box));
      const seq = mine.seq + 1;
      if ((await client.put(ciBoxName(box), sealCiBox(key, me.user, box, seq, content), got?.generation ?? "0", alive)) === "conflict") continue;
      l.ci![box] = { ...mine, h, seq };
      this.save(l);
    }
    return Object.entries(doc.entries)
      .filter(([box, e]) => /^[A-Za-z0-9_-]{1,64}$/.test(box) && e?.value && typeof e.value.name === "string")
      .map(([box, e]) => ({ box, name: e.value!.name, target: e.value!.target, kinds: e.value!.kinds, at: e.at, ...(l.ci?.[box] ? { mine: true as const } : {}) }))
      .sort((x, y) => x.at - y.at);
  }

  /**
   * データ鍵を作り直して、外す端末を除いた印のある端末へ包み直す。
   * 新しい鍵と進み具合を先に手元へ残してから世代を取る（応答が途切れても続きから仕上げる）。
   * 世代を取れない・書き込みが重なったら throw して次の同期で続きから。すべて済むまで前の鍵は捨てない
   */
  private async rotate(client: SyncClient, l: Local, me: Me, list: Listed[], alive: () => void): Promise<Buffer> {
    const revoke = l.revoking!;
    if (!l.prevKey) {
      const sealed = this.seal(crypto.randomBytes(32));
      if (!sealed) throw new Error(t("共有の鍵をこの端末に保存できません"));
      Object.assign(l, { prevKey: l.key, prevEpoch: l.epoch, key: sealed, epoch: l.epoch! + 1 });
      this.save(l);
    }
    const old = this.unseal(l.prevKey)!;
    const oldEpoch = l.prevEpoch!;
    const next = this.unseal(l.key)!;
    const epoch = l.epoch!;
    // 世代を取る（もう取れていれば続きから）。サーバーが前の鍵の世代でなければ（ほかの端末が先に取った）何も変えずにやめる
    const cur = await client.get(META);
    const cm = parse<Meta>(cur?.data);
    if (!(cm && cm.epoch === epoch && openItem(next, me.user, epoch, 0, "meta", cm.check))) {
      if (!cur || !cm || cm.epoch !== oldEpoch || !openItem(old, me.user, oldEpoch, 0, "meta", cm.check)) throw busy();
      mustPut(await client.put(META, json({ epoch, check: sealItem(next, me.user, epoch, 0, "meta", CHECK) }), cur.generation));
    }
    const prevMac = deviceMac(old, l.id, l.pub);
    // 残すのは前の鍵の印がある端末（途中から: 新しい鍵の印を付け直した端末も）
    const keep = list.filter((d) => d.rec.id !== revoke && (deviceMacOk(old, d.rec.id, d.rec.pub, d.rec.mac) || deviceMacOk(next, d.rec.id, d.rec.pub, d.rec.mac)));
    for (const d of keep) {
      if (d.rec.id !== l.id) {
        const wrap: Wrap = {
          epoch,
          from: l.id,
          fromPub: l.pub,
          key: wrapDataKey(next, me.priv, { user: me.user, fromId: l.id, fromPub: l.pub, toId: d.rec.id, toPub: d.rec.pub, epoch }),
          prevMac,
        };
        await this.putWrap(client, d.rec.id, wrap, true, alive);
      }
      mustPut(await client.put(devName(d.rec.id), json({ ...d.rec, mac: deviceMac(next, d.rec.id, d.rec.pub) }), d.generation, alive));
      alive();
    }
    // 中身を新しい鍵で暗号化し直す。読むときと同じく、前に見たより古い中身は断る。知っている中身が無い・開けないときもやめる
    const hash = this.hasher(l);
    const items = await client.list("vault/items");
    for (const name of Object.keys(l.seen ?? {}))
      if (!items.some((i) => i.name === name)) throw new StuckError(t("共有した秘密がサーバーから消えています。共有を止めました"));
    for (const item of items) {
      const got = await client.get(item.name);
      const env = parse<Envelope>(got?.data);
      if (!got || !env || !Number.isSafeInteger(env.seq)) throw new SyncServerError(t("共有した秘密を開けませんでした。少し後でやり直します"), 0);
      if (env.epoch === epoch && openItem(next, me.user, epoch, env.seq, item.name, env.data)) continue;
      const plain = env.epoch === oldEpoch ? openItem(old, me.user, oldEpoch, env.seq, item.name, env.data) : null;
      if (!plain) throw new SyncServerError(t("共有した秘密を開けませんでした。少し後でやり直します"), 0);
      this.checkSeen(l, item.name, env.epoch, env.seq, hash(plain.toString("base64")));
      const seq = env.seq + 1;
      mustPut(await client.put(item.name, json({ v: 1, epoch, seq, data: sealItem(next, me.user, epoch, seq, item.name, plain) } satisfies Envelope), got.generation, alive));
      this.remember(l, item.name, { epoch, seq, h: hash(plain.toString("base64")) });
      alive();
    }
    // 外した記録を前の鍵の印つきで残し（外された端末は鍵を捨て、ほかの端末はその端末が包んだ鍵を受け取らない）、端末の記録を消す
    const prevRevoked = await client.get(revokedName(revoke));
    mustPut(await client.put(revokedName(revoke), json({ id: revoke, epoch, mac: deviceMac(old, revoke, revokedTag(epoch)) } satisfies Revoked), prevRevoked?.generation ?? "0"));
    for (const n of [devName(revoke), pairName(revoke), keyName(revoke)]) {
      const got = await client.get(n);
      if (got) await client.del(n, got.generation);
    }
    delete l.revoking;
    delete l.prevKey;
    delete l.prevEpoch;
    this.save(l);
    return next;
  }

  /** 前に見たより古い版・同じ版で中身が違うものは断る */
  private checkSeen(l: Local, name: string, epoch: number, seq: number, h: string): void {
    const seen = l.seen?.[name];
    if (!seen) return;
    if (epoch < seen.epoch || (epoch === seen.epoch && seq < seen.seq)) throw new StuckError(t("サーバーが前の版の秘密を返しました。共有を止めました"));
    if (epoch === seen.epoch && seq === seen.seq && h !== seen.h) throw new StuckError(t("サーバーが同じ版で違う秘密を返しました。共有を止めました"));
  }

  private remember(l: Local, name: string, s: Seen): void {
    l.seen = { ...l.seen, [name]: s };
    this.save(l);
  }

  /** 中身を暗号化して出し入れする箱。live は実際に送る直前にも確かめる（認証を待つ間に共有を切られたら送らない） */
  private store(client: SyncClient, l: Local, user: string, hash: (text: string) => string, live: () => void): DocStore {
    const key = this.unseal(l.key)!;
    const prev = this.unseal(l.prevKey);
    const seqs = new Map<string, number>();
    return {
      get: async (name) => {
        const got = await client.get(name);
        if (!got) {
          if (l.seen?.[name]) throw new StuckError(t("共有した秘密がサーバーから消えています。共有を止めました"));
          return null;
        }
        const env = parse<Envelope>(got.data);
        const k = env?.epoch === l.epoch ? key : env?.epoch === l.prevEpoch ? prev : null;
        const plain = env && k && Number.isSafeInteger(env.seq) ? openItem(k, user, env.epoch, env.seq, name, env.data) : null;
        // 開けないものを「無い」として扱うと手元の中身で上書きしてしまうので、この回はやめる
        if (!env || !plain) throw new SyncServerError(t("共有した秘密を開けませんでした。少し後でやり直します"), 0);
        const h = hash(plain.toString("base64"));
        this.checkSeen(l, name, env.epoch, env.seq, h);
        this.remember(l, name, { epoch: env.epoch, seq: env.seq, h });
        seqs.set(name, env.seq);
        return { data: plain, generation: got.generation };
      },
      put: async (name, data, generation) => {
        const seq = (seqs.get(name) ?? l.seen?.[name]?.seq ?? 0) + 1;
        const plain = Buffer.from(data);
        const body = json({ v: 1, epoch: l.epoch!, seq, data: sealItem(key, user, l.epoch!, seq, name, plain) } satisfies Envelope);
        const r = await client.put(name, body, generation, live);
        if (r !== "conflict") {
          this.remember(l, name, { epoch: l.epoch!, seq, h: hash(plain.toString("base64")) });
          seqs.set(name, seq);
        }
        return r;
      },
    };
  }
}
