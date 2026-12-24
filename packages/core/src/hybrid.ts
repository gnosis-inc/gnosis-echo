import { t } from './i18n';
import crypto from 'node:crypto';
import { cborDecode, cborEncode, cborMap, type CborValue } from './cbor';

/**
 * スマホのパスキーを使う（FIDO の hybrid = caBLE v2 の、パソコン側）。
 *
 * パソコンが QR を出す → スマホが読み、Bluetooth で暗号化した合図を出し、中継サーバー（Google / Apple）につなぐ →
 * パソコンは合図を QR の秘密で開いて同じ中継につなぎ、Noise（KNpsk0）で握手 → 以後は暗号化した CTAP2 のやりとり。
 * 手本は Chromium の device/fido/cable（v2_handshake.cc・fido_tunnel_device.cc・noise.cc）。
 * ここは Bluetooth・WebSocket を持たない（アプリ側が合図と中継の通信を渡す）。
 */

const QR_PREFIX = 'FIDO:/';
/** 知っている中継サーバー（id 0 = Google、1 = Apple） */
const ASSIGNED_DOMAINS = ['cable.ua5v.com', 'cable.auth.com'];
const DERIVED = { eidKey: 1, tunnelId: 2, psk: 3 } as const;
const NOISE_KN = 'Noise_KNpsk0_P256_AESGCM_SHA256';
/** 中継の WebSocket のサブプロトコル */
export const HYBRID_WS_PROTOCOL = 'fido.cable';
/** スマホが出す合図の service data の UUID（Google の割り当て・FIDO の割り当て）。16 bit の短い形 */
export const HYBRID_ADVERT_UUIDS = ['fde2', 'fff9'];

export type HybridMessageType = 'shutdown' | 'ctap' | 'update' | 'json';
const MESSAGE_TYPES: HybridMessageType[] = ['shutdown', 'ctap', 'update', 'json'];

// ---- QR ----

const DIGIT_WIDTHS = [0, 3, 5, 8, 10, 13, 15, 17];

/** QR に入れるバイト列を数字の列に（7 バイトずつ、リトルエンディアンの整数を 17 桁に） */
export function bytesToDigits(b: Buffer): string {
  let out = '';
  for (let i = 0; i < b.length; i += 7) {
    const chunk = b.subarray(i, i + 7);
    let v = 0n;
    for (let j = chunk.length - 1; j >= 0; j--) v = (v << 8n) | BigInt(chunk[j]);
    out += v.toString().padStart(DIGIT_WIDTHS[chunk.length], '0');
  }
  return out;
}

export type HybridQr = {
  /** QR に描く文字列（FIDO:/ と数字。英数字モードで小さくなるよう大文字） */
  text: string;
  /** この QR の身元の鍵（握手に使う） */
  identity: crypto.ECDH;
  secret: Buffer;
  /** 合図を開く鍵 */
  eidKey: Buffer;
};

export function makeHybridQr(kind: 'create' | 'get', now = Date.now()): HybridQr {
  const identity = crypto.createECDH('prime256v1');
  identity.generateKeys();
  const secret = crypto.randomBytes(16);
  const contents = new Map<CborValue, CborValue>([
    [0, identity.getPublicKey(null, 'compressed')],
    [1, secret],
    [2, ASSIGNED_DOMAINS.length],
    [3, Math.floor(now / 1000)],
    [4, false],
    [5, kind === 'create' ? 'mc' : 'ga'],
  ]);
  return { text: QR_PREFIX + bytesToDigits(cborEncode(contents)), identity, secret, eidKey: derive(secret, Buffer.alloc(0), DERIVED.eidKey, 64) };
}

function derive(secret: Buffer, salt: Buffer, type: number, len: number): Buffer {
  const info = Buffer.alloc(4);
  info.writeUInt32LE(type);
  return Buffer.from(crypto.hkdfSync('sha256', secret, salt, info, len));
}

// ---- 中継サーバー ----

/** 合図に入っている中継サーバーの番号を名前に。256 以上はハッシュから作る名前 */
export function decodeTunnelDomain(id: number): string | null {
  if (id < 256) return ASSIGNED_DOMAINS[id] ?? null;
  const templ = Buffer.alloc(31);
  templ.write('caBLEv2 tunnel server domain', 0, 'ascii');
  templ.writeUInt16LE(id, 28);
  let v = crypto.createHash('sha256').update(templ).digest().readBigUInt64LE(0);
  const chars = 'abcdefghijklmnopqrstuvwxyz234567';
  const tld = Number(v & 3n);
  v >>= 2n;
  let out = 'cable.';
  while (v !== 0n) {
    out += chars[Number(v & 31n)];
    v >>= 5n;
  }
  return `${out}.${['com', 'org', 'net', 'info'][tld]}`;
}

// ---- 合図 ----

export type HybridAdvert = { plaintext: Buffer; routingId: Buffer; domain: string };

/** Bluetooth の合図（service data の 20 バイト）をこの QR の鍵で開く。この QR 宛てでなければ null */
export function openHybridAdvert(data: Buffer, qr: Pick<HybridQr, 'eidKey'>): HybridAdvert | null {
  if (data.length !== 20) return null;
  const mac = crypto.createHmac('sha256', qr.eidKey.subarray(32)).update(data.subarray(0, 16)).digest();
  if (!crypto.timingSafeEqual(mac.subarray(0, 4), data.subarray(16, 20))) return null;
  const d = crypto.createDecipheriv('aes-256-ecb', qr.eidKey.subarray(0, 32), null);
  d.setAutoPadding(false);
  const pt = Buffer.concat([d.update(data.subarray(0, 16)), d.final()]);
  if (pt[0] !== 0) return null;
  const domain = decodeTunnelDomain(pt.readUInt16LE(14));
  if (!domain) return null;
  return { plaintext: pt, routingId: pt.subarray(11, 14), domain };
}

export function hybridConnectUrl(advert: HybridAdvert, qr: Pick<HybridQr, 'secret'>): string {
  const tunnelId = derive(qr.secret, Buffer.alloc(0), DERIVED.tunnelId, 16);
  return `wss://${advert.domain}/cable/connect/${advert.routingId.toString('hex').toUpperCase()}/${tunnelId.toString('hex').toUpperCase()}`;
}

// ---- 握手（Noise KNpsk0, P-256, AES-GCM, SHA-256） ----

const sha256 = (...parts: Buffer[]) => {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};
const hkdf = (ikm: Buffer, salt: Buffer, len: number) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.alloc(0), len));

class Noise {
  ck: Buffer;
  h: Buffer;
  private k = Buffer.alloc(32);
  private n = 0;
  constructor(name: string) {
    this.ck = Buffer.alloc(32);
    this.ck.write(name, 0, 'ascii');
    this.h = Buffer.from(this.ck);
  }
  mixHash(x: Buffer) {
    this.h = sha256(this.h, x);
  }
  mixKey(ikm: Buffer) {
    const o = hkdf(ikm, this.ck, 64);
    this.ck = o.subarray(0, 32);
    this.k = o.subarray(32);
    this.n = 0;
  }
  mixKeyAndHash(ikm: Buffer) {
    const o = hkdf(ikm, this.ck, 96);
    this.ck = o.subarray(0, 32);
    this.mixHash(o.subarray(32, 64));
    this.k = o.subarray(64);
    this.n = 0;
  }
  private nonce() {
    const b = Buffer.alloc(12);
    b.writeUInt32BE(this.n++, 0);
    return b;
  }
  encryptAndHash(pt: Buffer) {
    const c = crypto.createCipheriv('aes-256-gcm', this.k, this.nonce());
    c.setAAD(this.h);
    const ct = Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
    this.mixHash(ct);
    return ct;
  }
  decryptAndHash(ct: Buffer) {
    const d = crypto.createDecipheriv('aes-256-gcm', this.k, this.nonce());
    d.setAAD(this.h);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    this.mixHash(ct);
    return pt;
  }
  trafficKeys(): [Buffer, Buffer] {
    const o = hkdf(Buffer.alloc(0), this.ck, 64);
    return [o.subarray(0, 32), o.subarray(32)];
  }
}

/** 握手のあとの暗号化（32 バイト単位に詰めてから AES-GCM。番号は 12 バイトの末尾 4 バイト） */
export class HybridCrypter {
  private rn = 0;
  private wn = 0;
  constructor(
    private readonly readKey: Buffer,
    private readonly writeKey: Buffer,
  ) {}
  private static nonce(n: number) {
    const b = Buffer.alloc(12);
    b.writeUInt32BE(n, 8);
    return b;
  }
  encrypt(msg: Buffer): Buffer {
    const size = (msg.length + 1 + 31) & ~31;
    const padded = Buffer.alloc(size);
    msg.copy(padded);
    padded[size - 1] = size - msg.length - 1;
    const c = crypto.createCipheriv('aes-256-gcm', this.writeKey, HybridCrypter.nonce(this.wn++));
    return Buffer.concat([c.update(padded), c.final(), c.getAuthTag()]);
  }
  decrypt(ct: Buffer): Buffer {
    const d = crypto.createDecipheriv('aes-256-gcm', this.readKey, HybridCrypter.nonce(this.rn));
    d.setAuthTag(ct.subarray(ct.length - 16));
    const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    this.rn++;
    const pad = pt[pt.length - 1];
    if (pad + 1 > pt.length) throw new Error(t('スマホからの知らせが壊れています'));
    return pt.subarray(0, pt.length - pad - 1);
  }
}

/** パソコン側の握手。first を中継に送り、返事を finish に渡す */
export function startHybridHandshake(qr: Pick<HybridQr, 'identity' | 'secret'>, advert: HybridAdvert): { first: Buffer; finish: (resp: Buffer) => HybridCrypter } {
  const psk = derive(qr.secret, advert.plaintext, DERIVED.psk, 32);
  const noise = new Noise(NOISE_KN);
  noise.mixHash(Buffer.from([1]));
  noise.mixHash(qr.identity.getPublicKey());
  noise.mixKeyAndHash(psk);
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  const ePub = e.getPublicKey();
  noise.mixHash(ePub);
  noise.mixKey(ePub);
  const first = Buffer.concat([ePub, noise.encryptAndHash(Buffer.alloc(0))]);
  return {
    first,
    finish: (resp) => {
      if (resp.length !== 65 + 16) throw new Error(t('スマホとの握手の返事が読めません'));
      const peer = resp.subarray(0, 65);
      noise.mixHash(peer);
      noise.mixKey(peer);
      noise.mixKey(e.computeSecret(peer));
      noise.mixKey(qr.identity.computeSecret(peer));
      if (noise.decryptAndHash(resp.subarray(65)).length !== 0) throw new Error(t('スマホとの握手の返事が読めません'));
      const [write, read] = noise.trafficKeys();
      return new HybridCrypter(read, write);
    },
  };
}

/** スマホ側の握手（試験用。パソコン側と往復できるかを確かめる） */
export function respondHybridHandshakeForTest(qrIdentityPublicKey: Buffer, secret: Buffer, advert: HybridAdvert, first: Buffer): { resp: Buffer; crypter: HybridCrypter } {
  const psk = derive(secret, advert.plaintext, DERIVED.psk, 32);
  const noise = new Noise(NOISE_KN);
  noise.mixHash(Buffer.from([1]));
  noise.mixHash(qrIdentityPublicKey);
  noise.mixKeyAndHash(psk);
  const peerE = first.subarray(0, 65);
  noise.mixHash(peerE);
  noise.mixKey(peerE);
  noise.decryptAndHash(first.subarray(65));
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  const ePub = e.getPublicKey();
  noise.mixHash(ePub);
  noise.mixKey(ePub);
  noise.mixKey(e.computeSecret(peerE));
  noise.mixKey(e.computeSecret(qrIdentityPublicKey));
  const resp = Buffer.concat([ePub, noise.encryptAndHash(Buffer.alloc(0))]);
  const [read, write] = noise.trafficKeys();
  return { resp, crypter: new HybridCrypter(read, write) };
}

/** 合図を作る（試験用。スマホが出すものと同じ形） */
export function sealHybridAdvertForTest(qr: Pick<HybridQr, 'eidKey'>, routingId: Buffer, domainId: number): Buffer {
  const pt = Buffer.alloc(16);
  crypto.randomBytes(10).copy(pt, 1);
  routingId.copy(pt, 11);
  pt.writeUInt16LE(domainId, 14);
  const c = crypto.createCipheriv('aes-256-ecb', qr.eidKey.subarray(0, 32), null);
  c.setAutoPadding(false);
  const ct = Buffer.concat([c.update(pt), c.final()]);
  return Buffer.concat([ct, crypto.createHmac('sha256', qr.eidKey.subarray(32)).update(ct).digest().subarray(0, 4)]);
}

// ---- 握手のあと ----

/** 握手のあとスマホが最初に送る知らせ（できること・getInfo）。読めなければ null */
export function readHybridHello(pt: Buffer): { features: string[]; getInfo: Buffer | null } | null {
  let m = (() => {
    try {
      return cborMap(cborDecode(pt).value);
    } catch {
      return null;
    }
  })();
  if (!m && pt.length >= 2) {
    // 古い版: 末尾 2 バイトが詰め物の長さ
    const pad = pt.readUInt16LE(pt.length - 2);
    if (pad + 2 <= pt.length) {
      try {
        m = cborMap(cborDecode(pt.subarray(0, pt.length - pad - 2)).value);
      } catch {
        m = null;
      }
    }
  }
  if (!m) return null;
  const f = m.get(3);
  const features = Array.isArray(f) ? f.filter((x): x is string => typeof x === 'string') : ['ctap'];
  const gi = m.get(1);
  return { features, getInfo: Buffer.isBuffer(gi) ? gi : null };
}

/** やりとりの 1 通を作る（種類の 1 バイト＋中身） */
export function hybridFrame(type: HybridMessageType, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([MESSAGE_TYPES.indexOf(type)]), payload]);
}

export function readHybridFrame(pt: Buffer): { type: HybridMessageType; payload: Buffer } | null {
  if (pt.length === 0) return null;
  const type = MESSAGE_TYPES[pt[0]];
  return type ? { type, payload: pt.subarray(1) } : null;
}
