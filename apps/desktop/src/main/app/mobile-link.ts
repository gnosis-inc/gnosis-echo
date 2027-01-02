import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KeyCrypt } from "@gnosis-echo/ai";
import { MAX_VAULT_TOKENS, VAULT_MOBILE_PREFIX } from "@gnosis-echo/protocol";
import { t } from "../i18n.ts";
import { SyncServerError, type SyncClient } from "./account-sync.ts";
import { MobileCalls, type MobileCallSource } from "./mobile-calls.ts";

/**
 * スマホ版 echo とつなぐ（#1439 段 1）。スマホはサインインせず、秘密の共有（vault.ts）にも加わらない。
 * サーバーの箱 mobile/<box>/ と、その箱だけを読み書きできるトークン（vault-tokens の scope: mobile）を使う。中身は箱の鍵
 * （AES-256-GCM。追加データは箱の中の名前）で暗号化し、サーバーは読めない。
 *
 * 2 段でつなぐ。QR はつなぎ始めるためだけのもので、写されても、つないだあとの箱は読めない:
 *   1. 受付の箱: PC が受付の箱・トークン・鍵と、この回だけの PC の鍵の組（ECDH P-256）を作り、QR に入れて見せる（10 分）。
 *      スマホは自分の鍵の組を作り、名前と公開鍵を受付の箱の phone.json に置く（最初の 1 台だけ）。
 *   2. 人が PC で名前を見て認めると、PC は本当の箱・トークン・鍵を作り、ECDH（PC の秘密鍵 × スマホの公開鍵）で包んで
 *      受付の箱の grant.json に置く。開けるのは、その公開鍵の秘密鍵を持つスマホだけ。スマホは受け取ったら grant.json を消し、
 *      PC は受付の箱とトークンを消す。QR の写しを持つ人は、受付の箱が消えるまで中を見られても、本当の箱には届かない。
 *
 *   mobile/<箱>/pc.json     PC の名前（PC が書く）
 *   mobile/<箱>/phone.json  スマホの名前（受付の箱では公開鍵も）。本当の箱から消えたら、スマホの側で外した
 *   mobile/<箱>/totp.json   認証アプリの鍵（PC が書く。鍵を送るを入れているときだけ）
 *   mobile/<箱>/approver.json CI の承認の公開鍵（スマホが書く。#1440）
 *   mobile/<受付>/grant.json 本当の箱のトークン・箱・鍵（ECDH で包む）
 *
 * 何台でもつなげる（#1820）。箱・トークン・鍵・設定・エラーは端末ごとに分け、見回りも端末ごとに進める（1 台の期限切れ・失敗・外すは
 * ほかの端末に及ばない）。共有するのは「この呼び出しにはもう答えた」の印だけ（mobile-calls.ts）。つなぐ途中の QR は同時に 1 つ。
 *
 * つないだアカウントとサーバーを覚え、ほかのアカウント・サーバーでは触らない（外したつもりで別のアカウントの箱を消さない）。
 * 外すと、トークンを消してから箱の中身を消し、サーバーで消せてから手元を消す。手元は userData/mobile/link.json（0600。{ v: 2, devices }。
 * 前の版の 1 台だけの形も読む）、
 * 鍵は OS の鍵（safeStorage）で暗号化して置く。設計: Notion「段 1 の設計｜スマホの箱・つなぎ方・呼び出しと答え」
 */

/** QR に入れる文字の頭 */
export const MOBILE_LINK_SCHEME = "gnosis-echo-mobile:1:";
/** QR を出しておく時間・認めてからスマホが受け取るまでの時間 */
export const MOBILE_PENDING_MS = 10 * 60_000;
/** 見回りが、遅い端末を待つのはここまで（残りは続けさせたまま、ほかの端末の次の見回りへ進む） */
const TICK_WAIT_MS = 10_000;
const GRANT_INFO = Buffer.from("gnosis-echo-mobile-grant");

/** つないだ（つなぐ途中の）端末 1 台 */
export type MobileDevice = {
  id: string;
  /** pending = QR を出してスマホを待つ / found = スマホが来た（人が認めるのを待つ） / linked = つないでいる */
  state: "pending" | "found" | "linked";
  /** pending のとき QR に入れる文字 */
  link?: string;
  expiresAt?: number;
  phone?: { name: string; at: number };
  /** linked で、スマホがまだ受け取っていない */
  waiting?: true;
  /** 認証アプリの鍵をスマホへ送る */
  totp: boolean;
  /** スマホへ送った認証アプリの鍵の数 */
  totpCount?: number;
  /** スマホが CI の承認の鍵（生体認証でだけ使える）を置いた */
  approver?: true;
  /** 認めていた鍵が替わって、切に戻した（人が入れ直すまで出す） */
  approverChanged?: true;
  /** CI の承認をスマホで受ける（人が PC で入れたときだけ。鍵が替わると切に戻る） */
  approve?: true;
  error?: string;
};

/** error = QR を出せなかった理由（端末ごとの失敗は devices の error） */
export type MobileStatus = { devices: MobileDevice[]; error?: string };

/** スマホへ送る認証アプリの鍵 1 件。totp は otpauth の URI か鍵の文字列（スマホが読む） */
export type MobileTotp = { id: string; site: string; user?: string; totp: string };

export type MobileLinkDeps = {
  dir: string;
  crypt: KeyCrypt;
  /** サインインしたアカウント（無ければ null） */
  user: () => string | null;
  /** サインインしていてサーバーがスマホに対応していれば、そのサーバーの口。どちらかが無ければ理由を throw */
  client: () => Promise<SyncClient>;
  pcName: () => string;
  /** 認証アプリの鍵の一覧（読めないときは throw。そのときは前の中身のまま） */
  totps: () => MobileTotp[];
  /** いま人を待っているもの（呼び出し。mobile-calls.ts）。無ければ呼び出しを置かない */
  calls?: (ctx: MobileCallContext) => MobileCallSource[];
  now?: () => number;
  /** 見回りが遅い端末を待つ長さ（テストで短くする） */
  tickWaitMs?: number;
  onChange?: (s: MobileStatus) => void;
};

/** 呼び出しを作るときに要るもの。approver = 人が PC で認めた、CI の承認の公開鍵（認めていなければ無い） */
export type MobileCallContext = { box: string; approver?: string };

/** 箱 1 つぶん。key は crypt で暗号化した base64 */
type Box = { box: string; key: string; tokenId: string };

type Local = {
  id: string;
  user: string;
  server: string;
  state: "pending" | "found" | "linked";
  /** 受付の箱（スマホが受け取るまで）。ecdh = この回だけの PC の秘密鍵（crypt で暗号化）、link = QR の文字（crypt で暗号化） */
  pairing?: Box & { ecdh: string; link?: string; phonePub?: string; until: number };
  /** 本当の箱（認めたあと） */
  main?: Box;
  phone?: { name: string; at: number };
  totp: boolean;
  /** 最後に置いた totp.json の指紋（変わったときだけ置き直す） */
  totpHash?: string;
  totpCount?: number;
  /** スマホが置いた CI の承認の公開鍵と、人が PC で認めたか */
  approver?: { pub: string; on: boolean; changed?: true };
};

/** 箱の中の名前（追加データ）。mobile/<box>/<name> */
export const mobileBlob = (box: string, name: string) => `${VAULT_MOBILE_PREFIX}${box}/${name}`;

function gcmSeal(key: Buffer, aad: string, plain: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  return Buffer.from(JSON.stringify({ v: 1, iv: iv.toString("base64url"), data: data.toString("base64url") }));
}

function gcmOpen(key: Buffer, aad: string, body: Buffer): Buffer | null {
  try {
    const env = JSON.parse(body.toString("utf8")) as { v?: unknown; iv?: unknown; data?: unknown };
    if (env.v !== 1 || typeof env.iv !== "string" || typeof env.data !== "string") return null;
    const iv = Buffer.from(env.iv, "base64url");
    const data = Buffer.from(env.data, "base64url");
    if (iv.length !== 12 || data.length < 16) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(data.subarray(data.length - 16));
    return Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  } catch {
    return null;
  }
}

/** 箱の鍵で包む。形は { v: 1, iv, data }（base64url。data は暗号文と認証タグ）。スマホの apps/mobile/box.mjs と同じ */
export function sealMobile(key: Buffer, name: string, value: unknown): Buffer {
  return gcmSeal(key, name, Buffer.from(JSON.stringify(value)));
}

/** 開けない（鍵・名前が違う・書き換えられた・形が違う）なら null */
export function openMobile(key: Buffer, name: string, body: Buffer): unknown {
  const plain = gcmOpen(key, name, body);
  if (!plain) return null;
  try {
    return JSON.parse(plain.toString("utf8"));
  } catch {
    return null;
  }
}

/** ECDH（P-256）の共有の値から、受け渡しの鍵を作る（HKDF-SHA256。スマホの box.mjs と同じ） */
export function grantKey(priv: crypto.KeyObject, peerPub: Buffer): Buffer {
  const pub = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: peerPub.subarray(1, 33).toString("base64url"), y: peerPub.subarray(33, 65).toString("base64url") }, format: "jwk" });
  const shared = crypto.diffieHellman({ privateKey: priv, publicKey: pub });
  return Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.alloc(0), GRANT_INFO, 32));
}

/** 公開鍵（非圧縮 65 バイト）。形が違えば null */
function rawPub(text: unknown): Buffer | null {
  if (typeof text !== "string") return null;
  const b = Buffer.from(text, "base64url");
  if (b.length !== 65 || b[0] !== 4) return null;
  try {
    grantKey(crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey, b);
    return b;
  } catch {
    return null;
  }
}

/** QR の文字。s = サーバー、t = 受付のトークン、b = 受付の箱、k = 受付の箱の鍵、p = PC の公開鍵、n = PC の名前 */
export function mobileLinkText(o: { server: string; token: string; box: string; key: Buffer; pub: Buffer; pc: string }): string {
  const body = { v: 1, s: o.server, t: o.token, b: o.box, k: o.key.toString("base64url"), p: o.pub.toString("base64url"), n: o.pc.slice(0, 100) };
  return MOBILE_LINK_SCHEME + Buffer.from(JSON.stringify(body)).toString("base64url");
}

/** 端末ごとの、保存しない覚え */
type Live = {
  calls: MobileCalls;
  /** スマホが外したかを最後に確かめた時刻（呼び出しの見回りは 3 秒ごと、こちらは 30 秒ごと） */
  phoneCheckedAt: number;
  error?: string;
  ticking?: Promise<void>;
};

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class MobileLink {
  private readonly deps: MobileLinkDeps;
  /** QR を出せなかった理由 */
  private error: string | undefined;
  /** 端末の id（QR を出す操作は "start"）→ 順番待ち */
  private readonly busy = new Map<string, Promise<unknown>>();
  private readonly live = new Map<string, Live>();
  /** 答えを受けた呼び出し（全部の端末で共有する） */
  private readonly answered = new Set<string>();
  private lastEmitted = "";

  constructor(deps: MobileLinkDeps) {
    this.deps = deps;
  }

  private get file(): string {
    return path.join(this.deps.dir, "mobile", "link.json");
  }

  private load(): Local[] {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as { v?: unknown; devices?: unknown } & Partial<Local>;
      const list = (raw.v === 2 ? (Array.isArray(raw.devices) ? raw.devices : []) : [raw]) as Partial<Local>[];
      return list.flatMap((l): Local[] => {
        const box = l?.main ?? l?.pairing;
        if (!l || typeof l.user !== "string" || typeof l.server !== "string" || !box) return [];
        // 前の版の 1 台には id が無い。次に保存するまで、読むたびに同じ id にする
        return [{ ...(l as Local), id: l.id ?? crypto.createHash("sha256").update(box.box).digest("base64url").slice(0, 16) }];
      });
    } catch {
      return [];
    }
  }

  private find(id: string): Local | undefined {
    return this.load().find((l) => l.id === id);
  }

  private write(devices: Local[]): void {
    if (devices.length === 0) {
      fs.rmSync(this.file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, devices }), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** この端末だけを置き換える（読んでから書くまで待ちを挟まないので、ほかの端末の変更を消さない） */
  private save(l: Local): void {
    const all = this.load();
    const i = all.findIndex((x) => x.id === l.id);
    if (i < 0) all.push(l);
    else all[i] = l;
    this.write(all);
  }

  private forget(id: string): void {
    this.write(this.load().filter((l) => l.id !== id));
    this.live.delete(id);
  }

  private liveOf(id: string): Live {
    let v = this.live.get(id);
    if (!v) this.live.set(id, (v = { calls: new MobileCalls(this.answered), phoneCheckedAt: 0 }));
    return v;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private seal(b: Buffer): string {
    const s = this.deps.crypt.encrypt(b.toString("base64"));
    if (!s) throw new Error(t("この PC では鍵を暗号化して保存できないため、スマホとつなげません"));
    return s.toString("base64");
  }

  private unseal(s: string | undefined): Buffer | null {
    if (!s) return null;
    const plain = this.deps.crypt.decrypt(Buffer.from(s, "base64"));
    return plain === null ? null : Buffer.from(plain, "base64");
  }

  private keyOf(b: Box): Buffer {
    const k = this.unseal(b.key);
    if (!k) throw new Error(t("スマホの箱の鍵を読めません。外してつなぎ直してください"));
    return k;
  }

  /** 同じ端末への操作を 1 つずつ（見回りと人の操作が重ならないように）。ほかの端末は待たせない */
  private serial<T>(id: string, f: () => Promise<T>): Promise<T> {
    const before = this.busy.get(id) ?? Promise.resolve();
    const run = before.then(f, f);
    const settled = run.then(
      () => {},
      () => {},
    );
    this.busy.set(id, settled);
    void settled.then(() => {
      if (this.busy.get(id) === settled) this.busy.delete(id);
    });
    return run;
  }

  private emit(): MobileStatus {
    const s = this.status();
    const sig = JSON.stringify(s);
    if (sig !== this.lastEmitted) {
      this.lastEmitted = sig;
      this.deps.onChange?.(s);
    }
    return s;
  }

  status(): MobileStatus {
    return { devices: this.load().map((l) => this.view(l)), ...(this.error ? { error: this.error } : {}) };
  }

  private view(l: Local): MobileDevice {
    const link = l.state === "pending" ? this.unseal(l.pairing?.link)?.toString("utf8") : undefined;
    const error = this.live.get(l.id)?.error;
    return {
      id: l.id,
      state: l.state,
      ...(link ? { link, expiresAt: l.pairing!.until } : {}),
      ...(l.phone ? { phone: l.phone } : {}),
      ...(l.state === "linked" && l.pairing ? { waiting: true as const } : {}),
      totp: l.totp,
      ...(l.state === "linked" && l.totpCount !== undefined ? { totpCount: l.totpCount } : {}),
      ...(l.state === "linked" && l.approver ? { approver: true as const, ...(l.approver.on ? { approve: true as const } : {}), ...(l.approver.changed ? { approverChanged: true as const } : {}) } : {}),
      ...(error ? { error } : {}),
    };
  }

  /** 次に見回る間隔（ms）。つないでいなければ null */
  interval(): number | null {
    const all = this.load();
    if (all.length === 0) return null;
    return all.every((l) => l.state === "linked" && !l.pairing) && !this.deps.calls ? 30_000 : 3_000;
  }

  /** つないだアカウント・サーバーの口。別のアカウントでサインインしている・サーバーが替わったら throw（そのままでは触らない） */
  private async clientFor(l: Local): Promise<SyncClient> {
    if (this.deps.user() !== l.user) throw new Error(t("スマホとつないだ echo アカウントでサインインしてください"));
    const client = await this.deps.client();
    if (client.serverUrl !== l.server) throw new Error(t("スマホとつないだときと別のサーバーにつながっています"));
    return client;
  }

  /** 端末 1 台への人の操作。失敗はその端末の error に出して返す */
  private act(id: string, f: (l: Local) => Promise<void>): Promise<MobileStatus> {
    return this.serial(id, async () => {
      const l = this.find(id);
      if (!l) return this.emit();
      const live = this.liveOf(id);
      this.error = undefined;
      delete live.error;
      try {
        await f(l);
      } catch (e) {
        live.error = reason(e);
      }
      return this.emit();
    });
  }

  /** 箱・トークン・鍵を作る */
  private async newBox(client: SyncClient, label: string): Promise<{ box: Box; key: Buffer; token: string }> {
    const box = crypto.randomBytes(16).toString("base64url");
    const key = crypto.randomBytes(32);
    const sealed = this.seal(key);
    const token = await client.createVaultToken(box, label, "mobile").catch(async (e: unknown) => {
      // 403 はプランなどでも返る。数を見て、上限のときだけその理由にする
      const full = e instanceof SyncServerError && e.status === 403 && ((await client.countVaultTokens().catch(() => null)) ?? 0) >= MAX_VAULT_TOKENS;
      throw full ? new Error(t("つなげる数の上限（CI の鍵と合わせて {n} 個）です。使っていないスマホか CI の鍵を外すと、つなげます", { n: MAX_VAULT_TOKENS })) : e;
    });
    return { box: { box, key: sealed, tokenId: token.id }, key, token: token.token };
  }

  /** 端末を足す（つないだ端末はそのまま。つなぐ途中のものがあれば先にやめる）。受付の箱とトークンを作って QR を出す */
  start(): Promise<MobileStatus> {
    return this.serial("start", async () => {
      this.error = undefined;
      try {
        for (const { id } of this.load().filter((l) => l.state !== "linked")) {
          await this.serial(id, async () => {
            const l = this.find(id);
            if (l && l.state !== "linked") await this.drop(await this.clientFor(l), l);
          });
        }
        await this.open();
      } catch (e) {
        this.error = reason(e);
      }
      return this.emit();
    });
  }

  private async open(): Promise<void> {
    const user = this.deps.user();
    if (!user) throw new Error(t("スマホとつなぐには echo アカウントにサインインしてください"));
    const client = await this.deps.client();
    const pc = this.deps.pcName().slice(0, 100) || "PC";
    const ecdh = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = ecdh.publicKey.export({ format: "jwk" });
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
    const priv = this.seal(ecdh.privateKey.export({ format: "der", type: "pkcs8" }));
    const made = await this.newBox(client, t("スマホ（{pc}）", { pc }));
    const id = crypto.randomBytes(12).toString("base64url");
    const l: Local = { id, user, server: client.serverUrl, state: "pending", pairing: { ...made.box, ecdh: priv, until: this.now() + MOBILE_PENDING_MS }, totp: true };
    // 置き終えるまで、この端末の見回りを待たせる
    await this.serial(id, async () => {
      this.save(l);
      try {
        l.pairing!.link = this.seal(Buffer.from(mobileLinkText({ server: client.serverUrl, token: made.token, box: made.box.box, key: made.key, pub, pc })));
        this.save(l);
        const name = mobileBlob(made.box.box, "pc.json");
        await client.put(name, sealMobile(made.key, name, { v: 1, name: pc }), "0");
      } catch (e) {
        await this.drop(client, l);
        throw e;
      }
    });
  }

  /** 来たスマホを「このスマホ」と認める。本当の箱を作り、スマホの公開鍵で包んで渡す */
  confirm(id: string): Promise<MobileStatus> {
    return this.act(id, async (l) => {
      if (l.state !== "found" || !l.pairing?.phonePub) return;
      const client = await this.clientFor(l);
      if (this.now() > l.pairing.until) {
        await this.drop(client, l);
        this.error = t("つなぐ時間が過ぎました。QR を出し直してください");
        return;
      }
      const privDer = this.unseal(l.pairing.ecdh);
      if (!privDer) throw new Error(t("スマホの箱の鍵を読めません。外してつなぎ直してください"));
      const priv = crypto.createPrivateKey({ key: privDer, format: "der", type: "pkcs8" });
      const pc = this.deps.pcName().slice(0, 100) || "PC";
      const made = await this.newBox(client, t("スマホ（{pc}）", { pc }));
      try {
        const pcName = mobileBlob(made.box.box, "pc.json");
        await client.put(pcName, sealMobile(made.key, pcName, { v: 1, name: pc }), "0");
        const grant = mobileBlob(l.pairing.box, "grant.json");
        const body = gcmSeal(grantKey(priv, Buffer.from(l.pairing.phonePub, "base64url")), grant, Buffer.from(JSON.stringify({ v: 1, t: made.token, b: made.box.box, k: made.key.toString("base64url") })));
        await client.put(grant, body, "0");
      } catch (e) {
        await this.dropBox(client, made.box);
        throw e;
      }
      l.main = made.box;
      l.state = "linked";
      // スマホが受け取るまでの期限（受け取らなければ、この端末の分を全部消す）
      l.pairing.until = this.now() + MOBILE_PENDING_MS;
      delete l.pairing.link;
      this.save(l);
      await this.push(client, l);
    });
  }

  /**
   * 外す・やめる・断る（その端末のトークンと箱を消す）。サーバーで消せてから手元を消す（手元だけ消すと、スマホがトークンで箱を
   * 読めるまま外す手立てが無くなる）。消せなければ error に出し、もう一度押せば続きから
   */
  remove(id: string): Promise<MobileStatus> {
    return this.act(id, async (l) => this.drop(await this.clientFor(l), l));
  }

  setTotp(id: string, on: boolean): Promise<MobileStatus> {
    return this.act(id, async (l) => {
      l.totp = on;
      delete l.totpHash;
      this.save(l);
      if (l.state === "linked") await this.push(await this.clientFor(l), l);
    });
  }

  /** CI の承認をスマホで受ける / やめる。受けるのは、いまスマホが置いている鍵だけ */
  setApprove(id: string, on: boolean): Promise<MobileStatus> {
    return this.act(id, async (l) => {
      if (!l.approver || l.state !== "linked") return;
      l.approver = { pub: l.approver.pub, on };
      this.save(l);
    });
  }

  /** スマホが置いた CI の承認の鍵を読む。替わった・消えたら、人が PC で認め直すまで受けない */
  private async readApprover(client: SyncClient, l: Local): Promise<void> {
    if (!l.main) return;
    const name = mobileBlob(l.main.box, "approver.json");
    const got = await client.get(name);
    const v = got ? (openMobile(this.keyOf(l.main), name, got.data) as { v?: unknown; pub?: unknown } | null) : null;
    const pub = v?.v === 1 ? rawPub(v.pub)?.toString("base64url") : undefined;
    if (pub === l.approver?.pub) return;
    if (pub) l.approver = { pub, on: false, ...(l.approver?.on || l.approver?.changed ? { changed: true as const } : {}) };
    else delete l.approver;
    this.save(l);
  }

  /** 見回り: 端末ごとに並べて進める。前の見回りが終わっていない端末は飛ばし、遅い端末を待つのは TICK_WAIT_MS まで */
  async tick(): Promise<MobileStatus> {
    const runs = this.load().map(({ id }) => {
      const live = this.liveOf(id);
      live.ticking ??= this.serial(id, () => this.tickOne(id)).finally(() => delete live.ticking);
      return live.ticking;
    });
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(runs), new Promise<void>((r) => (timer = setTimeout(r, this.deps.tickWaitMs ?? TICK_WAIT_MS)))]);
    clearTimeout(timer);
    return this.emit();
  }

  /** 端末 1 台の見回り: 期限・スマホが来たか・受け取ったか・スマホが外したか・認証アプリの鍵が変わったか・呼び出し */
  private async tickOne(id: string): Promise<void> {
    const l = this.find(id);
    if (!l) return;
    const live = this.liveOf(id);
    try {
      const client = await this.clientFor(l);
      const p = l.pairing;
      if (p && this.now() > p.until) {
        // 期限切れ: 来ていない・認めていない・受け取っていない。この端末の分を全部やめる
        await this.drop(client, l);
      } else if (l.state === "pending" && p) {
        const name = mobileBlob(p.box, "phone.json");
        const got = await client.get(name);
        const phone = got ? (openMobile(this.keyOf(p), name, got.data) as { name?: unknown; pub?: unknown } | null) : null;
        const pub = rawPub(phone?.pub);
        if (phone && pub) {
          l.state = "found";
          l.phone = { name: typeof phone.name === "string" ? phone.name.slice(0, 100) : "", at: this.now() };
          p.phonePub = pub.toString("base64url");
          delete p.link;
          this.save(l);
        }
      } else if (l.state === "linked" && l.main) {
        if (p && !(await client.get(mobileBlob(p.box, "grant.json")))) {
          // スマホが受け取った: 受付の箱とトークンを消す（QR の写しではもう何も読めない）
          await this.dropBox(client, p);
          delete l.pairing;
          this.save(l);
        }
        const checkPhone = !l.pairing && this.now() - live.phoneCheckedAt >= 30_000;
        if (checkPhone) live.phoneCheckedAt = this.now();
        if (checkPhone && !(await client.get(mobileBlob(l.main.box, "phone.json")))) {
          // スマホの側で外した
          await this.drop(client, l);
        } else {
          await this.push(client, l);
          if (checkPhone) await this.readApprover(client, l);
          await this.syncCalls(client, l, l.main, live.calls);
        }
      }
      delete live.error;
    } catch (e) {
      live.error = reason(e);
    }
    this.emit();
  }

  private async syncCalls(client: SyncClient, l: Local, main: Box, calls: MobileCalls): Promise<void> {
    const read = this.deps.calls;
    if (!read) return;
    const sources = () => read({ box: main.box, ...(l.approver?.on ? { approver: l.approver.pub } : {}) });
    const now = sources();
    if (calls.due(now, this.now())) await calls.sync(client, main.box, this.keyOf(main), now, () => this.now(), sources);
  }

  /** 認証アプリの鍵を本当の箱に置き直す（変わったときだけ）。切ってあれば消す */
  private async push(client: SyncClient, l: Local): Promise<void> {
    if (!l.main) return;
    const key = this.keyOf(l.main);
    const name = mobileBlob(l.main.box, "totp.json");
    const items = l.totp ? this.deps.totps() : [];
    const h = crypto.createHash("sha256").update(JSON.stringify(items)).digest("hex");
    if (h === l.totpHash) return;
    const cur = await client.get(name);
    if (!l.totp) {
      if (cur) await client.del(name, cur.generation);
    } else if ((await client.put(name, sealMobile(key, name, { v: 1, items }), cur?.generation ?? "0")) === "conflict") {
      return; // 次の見回りでやり直す
    }
    l.totpHash = h;
    l.totpCount = items.length;
    this.save(l);
  }

  /** トークンを先に消し（スマホから届かなくする）、箱の中身を全部消す */
  private async dropBox(client: SyncClient, b: Box): Promise<void> {
    await client.deleteVaultToken(b.tokenId);
    for (const item of await client.list(`${VAULT_MOBILE_PREFIX}${b.box}`)) await client.del(item.name, item.generation);
  }

  /** この端末の箱とトークンを全部消し、消せたら手元からも外す */
  private async drop(client: SyncClient, l: Local): Promise<void> {
    if (l.pairing) await this.dropBox(client, l.pairing);
    if (l.main) await this.dropBox(client, l.main);
    this.forget(l.id);
  }
}
