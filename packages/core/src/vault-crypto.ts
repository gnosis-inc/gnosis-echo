import crypto from "node:crypto";

/**
 * 端末どうしで秘密を共有するための暗号の部品（サーバーには読めない形）。electron に依存しない。
 *
 * - アカウントのデータ鍵（32 バイト）で中身を AES-256-GCM で暗号化する。鍵の世代（epoch）と名前を AAD に入れ、
 *   別の名前・古い世代の暗号文へのすり替えを見分ける
 * - 端末ごとに X25519 の鍵の組を持つ。データ鍵は「承認した端末の秘密鍵 × 受け取る端末の公開鍵」の共有鍵で包む
 *   （包んだ端末の公開鍵が分かれば、誰が包んだかも確かめられる）
 * - 承認の番号は、受け取る端末と承認する端末の公開鍵から作る 6 桁。両方の画面に同じ番号が出れば、
 *   サーバーがどちらの公開鍵もすり替えていない
 * - 端末の記録の印（HMAC）はデータ鍵から作る。データ鍵を持たないサーバーは、端末を足しても印を付けられない
 */

const IV = 12;
const TAG = 16;

export type DeviceKeys = { pub: string; priv: string };

const b64 = (b: Buffer): string => b.toString("base64url");
const unb64 = (s: string): Buffer => Buffer.from(s, "base64url");

/** 端末の鍵の組。pub は生の 32 バイト、priv は PKCS#8（どちらも base64url） */
export function newDeviceKeys(): DeviceKeys {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const jwk = publicKey.export({ format: "jwk" });
  return {
    pub: jwk.x!,
    priv: b64(privateKey.export({ format: "der", type: "pkcs8" })),
  };
}

/** 公開鍵の形か（32 バイトの base64url） */
export function validPub(pub: unknown): pub is string {
  return (
    typeof pub === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(pub) &&
    unb64(pub).length === 32
  );
}

function shared(priv: string, pub: string): Buffer {
  const out = crypto.diffieHellman({
    privateKey: crypto.createPrivateKey({
      key: unb64(priv),
      format: "der",
      type: "pkcs8",
    }),
    publicKey: crypto.createPublicKey({
      key: { kty: "OKP", crv: "X25519", x: pub },
      format: "jwk",
    }),
  });
  // 弱い公開鍵（共有鍵が全部 0 になる）は断る
  if (out.every((b) => b === 0)) throw new Error("weak public key");
  return out;
}

function hkdf(key: Buffer, info: string): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", key, Buffer.alloc(0), info, 32));
}

function seal(key: Buffer, aad: string, plain: Buffer): string {
  const iv = crypto.randomBytes(IV);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return b64(Buffer.concat([iv, c.getAuthTag(), body]));
}

function open(key: Buffer, aad: string, text: string): Buffer | null {
  try {
    const data = unb64(text);
    if (data.length < IV + TAG) return null;
    const d = crypto.createDecipheriv("aes-256-gcm", key, data.subarray(0, IV));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(data.subarray(IV, IV + TAG));
    return Buffer.concat([d.update(data.subarray(IV + TAG)), d.final()]);
  } catch {
    return null;
  }
}

/** 承認を始める前に新しい端末が置く約束（乱数を後から明かす。番号を後から合わせにいけないように） */
export function pairCommit(pub: string, nonce: string): string {
  return b64(
    crypto.createHash("sha256").update(`gnosis-echo-commit/1\n${pub}\n${nonce}`).digest(),
  );
}

export function newNonce(): string {
  return b64(crypto.randomBytes(32));
}

/**
 * 承認の番号（6 桁）。新しい端末は乱数を約束してから承認する端末の乱数を受け取り、そのあとで明かすので、
 * 間に入ったサーバーはどちらの側でも番号を合わせにいけない
 */
export function pairCode(p: {
  user: string;
  newId: string;
  newPub: string;
  newNonce: string;
  fromId: string;
  fromPub: string;
  fromNonce: string;
}): string {
  const h = crypto
    .createHash("sha256")
    .update(
      [
        "gnosis-echo-pair/1",
        p.user,
        p.newId,
        p.newPub,
        p.newNonce,
        p.fromId,
        p.fromPub,
        p.fromNonce,
      ].join("\n"),
    )
    .digest();
  return String(h.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

/** 包む文脈（アカウント・両方の端末・世代）。HKDF と AAD の両方に入れる */
export type WrapContext = {
  user: string;
  fromId: string;
  fromPub: string;
  toId: string;
  toPub: string;
  epoch: number;
};

const wrapInfo = (c: WrapContext) =>
  ["gnosis-echo-wrap/1", c.user, c.fromId, c.fromPub, c.toId, c.toPub, c.epoch].join("\n");

/** データ鍵を、受け取る端末の公開鍵で包む（myPriv は包む端末 = fromId の秘密鍵） */
export function wrapDataKey(dataKey: Buffer, myPriv: string, c: WrapContext): string {
  const k = hkdf(shared(myPriv, c.toPub), wrapInfo(c));
  return seal(k, wrapInfo(c), dataKey);
}

/** 包まれたデータ鍵を開く（myPriv は受け取る端末 = toId の秘密鍵）。開けなければ null */
export function unwrapDataKey(wrapped: string, myPriv: string, c: WrapContext): Buffer | null {
  if (!validPub(c.fromPub)) return null;
  try {
    const key = open(hkdf(shared(myPriv, c.fromPub), wrapInfo(c)), wrapInfo(c), wrapped);
    return key && key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

/** 端末の記録の印。データ鍵を持つ端末だけが付けられる */
export function deviceMac(dataKey: Buffer, id: string, pub: string): string {
  return b64(
    crypto
      .createHmac("sha256", hkdf(dataKey, "gnosis-echo-device/1"))
      .update(`${id}\n${pub}`)
      .digest(),
  );
}

export function deviceMacOk(
  dataKey: Buffer,
  id: string,
  pub: string,
  mac: unknown,
): boolean {
  if (typeof mac !== "string") return false;
  const want = unb64(deviceMac(dataKey, id, pub));
  const got = unb64(mac);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/**
 * 中身を暗号化する。名前・世代・書いた回数（seq）を AAD に入れる。seq は書くたびに増やし、
 * 受け取る端末は前に見たものより小さい seq を断る（サーバーが古い中身を返す巻き戻しを見分ける）
 */
export function sealItem(
  dataKey: Buffer,
  user: string,
  epoch: number,
  seq: number,
  name: string,
  plain: Buffer,
): string {
  return seal(hkdf(dataKey, "gnosis-echo-item/1"), ["item", user, name, epoch, seq].join("\n"), plain);
}

export function openItem(
  dataKey: Buffer,
  user: string,
  epoch: number,
  seq: number,
  name: string,
  text: string,
): Buffer | null {
  return open(hkdf(dataKey, "gnosis-echo-item/1"), ["item", user, name, epoch, seq].join("\n"), text);
}

/** 秘密の値の指紋（前回の記録に残す）。端末の乱数の HMAC にして、手元のファイルから値を当てられないようにする */
export function secretHasher(salt: Buffer): (text: string) => string {
  const k = hkdf(salt, "gnosis-echo-hash/1");
  return (text) => b64(crypto.createHmac("sha256", k).update(text).digest());
}
