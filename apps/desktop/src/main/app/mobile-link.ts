import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { KeyCrypt } from "@gnosis-echo/ai";
import { VAULT_MOBILE_PREFIX } from "@gnosis-echo/protocol";
import { t } from "../i18n.ts";
import type { SyncClient } from "./account-sync.ts";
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
 * つないだアカウントとサーバーを覚え、ほかのアカウント・サーバーでは触らない（外したつもりで別のアカウントの箱を消さない）。
 * 外すと、トークンを消してから箱の中身を消し、サーバーで消せてから手元を消す。手元は userData/mobile/link.json（0600）、
 * 鍵は OS の鍵（safeStorage）で暗号化して置く。設計: Notion「段 1 の設計｜スマホの箱・つなぎ方・呼び出しと答え」
 */

/** QR に入れる文字の頭 */
export const MOBILE_LINK_SCHEME = "gnosis-echo-mobile:1:";
/** QR を出しておく時間・認めてからスマホが受け取るまでの時間 */
export const MOBILE_PENDING_MS = 10 * 60_000;
const GRANT_INFO = Buffer.from("gnosis-echo-mobile-grant");

export type MobileStatus = {
  /** none = つないでいない / pending = QR を出してスマホを待つ / found = スマホが来た（人が認めるのを待つ） / linked = つないでいる */
  state: "none" | "pending" | "found" | "linked";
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
  onChange?: (s: MobileStatus) => void;
};

/** 呼び出しを作るときに要るもの。approver = 人が PC で認めた、CI の承認の公開鍵（認めていなければ無い） */
export type MobileCallContext = { box: string; approver?: string };

/** 箱 1 つぶん。key は crypt で暗号化した base64 */
type Box = { box: string; key: string; tokenId: string };

type Local = {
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

export class MobileLink {
  private readonly deps: MobileLinkDeps;
  private error: string | undefined;
  private busy: Promise<unknown> = Promise.resolve();
  private readonly calls = new MobileCalls();
  /** スマホが外したかを最後に確かめた時刻（呼び出しの見回りは 3 秒ごと、こちらは 30 秒ごと） */
  private phoneCheckedAt = 0;
  private lastEmitted = "";

  constructor(deps: MobileLinkDeps) {
    this.deps = deps;
  }

  private get file(): string {
    return path.join(this.deps.dir, "mobile", "link.json");
  }

  private load(): Local | null {
    try {
      const l = JSON.parse(fs.readFileSync(this.file, "utf8")) as Local;
      return l && typeof l.user === "string" && typeof l.server === "string" && (l.main || l.pairing) ? l : null;
    } catch {
      return null;
    }
  }

  private save(l: Local | null): void {
    if (!l?.main) this.calls.reset();
    if (!l) {
      fs.rmSync(this.file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(l), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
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

  /** 操作を 1 つずつ（見回りと人の操作が重ならないように） */
  private serial<T>(f: () => Promise<T>): Promise<T> {
    const run = this.busy.then(f, f);
    this.busy = run.catch(() => {});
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
    const l = this.load();
    const err = this.error ? { error: this.error } : {};
    if (!l) return { state: "none", totp: true, ...err };
    const link = l.state === "pending" ? this.unseal(l.pairing?.link)?.toString("utf8") : undefined;
    return {
      state: l.state,
      ...(link ? { link, expiresAt: l.pairing!.until } : {}),
      ...(l.phone ? { phone: l.phone } : {}),
      ...(l.state === "linked" && l.pairing ? { waiting: true as const } : {}),
      totp: l.totp,
      ...(l.state === "linked" && l.totpCount !== undefined ? { totpCount: l.totpCount } : {}),
      ...(l.state === "linked" && l.approver ? { approver: true as const, ...(l.approver.on ? { approve: true as const } : {}), ...(l.approver.changed ? { approverChanged: true as const } : {}) } : {}),
      ...err,
    };
  }

  /** 次に見回る間隔（ms）。つないでいなければ null */
  interval(): number | null {
    const l = this.load();
    if (!l) return null;
    return l.state === "linked" && !l.pairing && !this.deps.calls ? 30_000 : 3_000;
  }

  /** つないだアカウント・サーバーの口。別のアカウントでサインインしている・サーバーが替わったら throw（そのままでは触らない） */
  private async clientFor(l: Local): Promise<SyncClient> {
    if (this.deps.user() !== l.user) throw new Error(t("スマホとつないだ echo アカウントでサインインしてください"));
    const client = await this.deps.client();
    if (client.serverUrl !== l.server) throw new Error(t("スマホとつないだときと別のサーバーにつながっています"));
    return client;
  }

  /** 人の操作。失敗は状態の error に出して返す */
  private act(f: () => Promise<void>): Promise<MobileStatus> {
    return this.serial(async () => {
      this.error = undefined;
      try {
        await f();
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e);
      }
      return this.emit();
    });
  }

  /** 箱・トークン・鍵を作る */
  private async newBox(client: SyncClient, label: string): Promise<{ box: Box; key: Buffer; token: string }> {
    const box = crypto.randomBytes(16).toString("base64url");
    const key = crypto.randomBytes(32);
    const sealed = this.seal(key);
    const token = await client.createVaultToken(box, label, "mobile");
    return { box: { box, key: sealed, tokenId: token.id }, key, token: token.token };
  }

  /** 新しくつなぐ（前のつながりがあれば先に外す）。受付の箱とトークンを作って QR を出す */
  start(): Promise<MobileStatus> {
    return this.act(async () => {
      const prev = this.load();
      if (prev) {
        await this.dropAll(await this.clientFor(prev), prev);
        this.save(null);
      }
      const user = this.deps.user();
      if (!user) throw new Error(t("スマホとつなぐには echo アカウントにサインインしてください"));
      const client = await this.deps.client();
      const pc = this.deps.pcName().slice(0, 100) || "PC";
      const ecdh = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = ecdh.publicKey.export({ format: "jwk" });
      const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
      const priv = this.seal(ecdh.privateKey.export({ format: "der", type: "pkcs8" }));
      const made = await this.newBox(client, t("スマホ（{pc}）", { pc }));
      const l: Local = { user, server: client.serverUrl, state: "pending", pairing: { ...made.box, ecdh: priv, until: this.now() + MOBILE_PENDING_MS }, totp: true };
      this.save(l);
      try {
        l.pairing!.link = this.seal(Buffer.from(mobileLinkText({ server: client.serverUrl, token: made.token, box: made.box.box, key: made.key, pub, pc })));
        this.save(l);
        const name = mobileBlob(made.box.box, "pc.json");
        await client.put(name, sealMobile(made.key, name, { v: 1, name: pc }), "0");
      } catch (e) {
        await this.dropBox(client, made.box);
        this.save(null);
        throw e;
      }
    });
  }

  /** 来たスマホを「このスマホ」と認める。本当の箱を作り、スマホの公開鍵で包んで渡す */
  confirm(): Promise<MobileStatus> {
    return this.act(async () => {
      const l = this.load();
      if (!l || l.state !== "found" || !l.pairing?.phonePub) return;
      const client = await this.clientFor(l);
      if (this.now() > l.pairing.until) {
        await this.dropAll(client, l);
        this.save(null);
        throw new Error(t("つなぐ時間が過ぎました。QR を出し直してください"));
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
      // スマホが受け取るまでの期限（受け取らなければ全部消す）
      l.pairing.until = this.now() + MOBILE_PENDING_MS;
      delete l.pairing.link;
      this.save(l);
      await this.push(client, l);
    });
  }

  /**
   * 外す・やめる・断る（トークンと箱を消す）。サーバーで消せてから手元を消す（手元だけ消すと、スマホがトークンで箱を読めるまま
   * 外す手立てが無くなる）。消せなければ error に出し、もう一度押せば続きから
   */
  remove(): Promise<MobileStatus> {
    return this.act(async () => {
      const l = this.load();
      if (!l) return;
      await this.dropAll(await this.clientFor(l), l);
      this.save(null);
    });
  }

  setTotp(on: boolean): Promise<MobileStatus> {
    return this.act(async () => {
      const l = this.load();
      if (!l) return;
      l.totp = on;
      delete l.totpHash;
      this.save(l);
      if (l.state === "linked") await this.push(await this.clientFor(l), l);
    });
  }

  /** CI の承認をスマホで受ける / やめる。受けるのは、いまスマホが置いている鍵だけ */
  setApprove(on: boolean): Promise<MobileStatus> {
    return this.act(async () => {
      const l = this.load();
      if (!l?.approver || l.state !== "linked") return;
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

  /** 見回り: 期限・スマホが来たか・受け取ったか・スマホが外したか・認証アプリの鍵が変わったか */
  tick(): Promise<MobileStatus> {
    return this.serial(async () => {
      const l = this.load();
      if (!l) return this.status();
      try {
        const client = await this.clientFor(l);
        const p = l.pairing;
        if (p && this.now() > p.until) {
          // 期限切れ: 来ていない・認めていない・受け取っていない。全部やめる
          await this.dropAll(client, l);
          this.save(null);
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
          const checkPhone = !l.pairing && this.now() - this.phoneCheckedAt >= 30_000;
          if (checkPhone) this.phoneCheckedAt = this.now();
          if (checkPhone && !(await client.get(mobileBlob(l.main.box, "phone.json")))) {
            // スマホの側で外した
            await this.dropAll(client, l);
            this.save(null);
          } else {
            await this.push(client, l);
            if (checkPhone) await this.readApprover(client, l);
            const sources = this.deps.calls?.({ box: l.main.box, ...(l.approver?.on ? { approver: l.approver.pub } : {}) }) ?? [];
            if (this.deps.calls && this.calls.due(sources, this.now())) await this.calls.sync(client, l.main.box, this.keyOf(l.main), sources, () => this.now());
          }
        }
        this.error = undefined;
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e);
      }
      return this.emit();
    });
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

  private async dropAll(client: SyncClient, l: Local): Promise<void> {
    if (l.pairing) await this.dropBox(client, l.pairing);
    if (l.main) await this.dropBox(client, l.main);
  }
}
