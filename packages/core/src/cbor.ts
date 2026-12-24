/**
 * CBOR の書き・読み（パスキーの CTAP2 とスマホとのつなぎ方に使う分だけ）。
 * 書くのは CTAP2 の正準形（Map の鍵は書いたバイト列の長さ → 辞書順）。読むのは整数・バイト列・文字列・配列・Map・真偽・null。
 * Map は鍵が整数のことがあるので JavaScript の Map で表す。
 */
import { t } from './i18n';

export type CborValue = number | string | boolean | null | Buffer | CborValue[] | Map<CborValue, CborValue>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  }
  if (n < 0x100000000) {
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  }
  const b = Buffer.alloc(9);
  b[0] = (major << 5) | 27;
  b.writeBigUInt64BE(BigInt(n), 1);
  return b;
}

export function cborEncode(v: CborValue): Buffer {
  if (v instanceof Map) {
    const entries = [...v.entries()].map(([k, x]) => [cborEncode(k), cborEncode(x)] as const);
    entries.sort((a, b) => a[0].length - b[0].length || Buffer.compare(a[0], b[0]));
    return Buffer.concat([head(5, entries.length), ...entries.flat()]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cborEncode)]);
  if (typeof v === 'string') {
    const s = Buffer.from(v, 'utf8');
    return Buffer.concat([head(3, s.length), s]);
  }
  if (typeof v === 'boolean') return Buffer.from([v ? 0xf5 : 0xf4]);
  if (v === null) return Buffer.from([0xf6]);
  if (Number.isInteger(v)) return v >= 0 ? head(0, v) : head(1, -1 - v);
  throw new Error(t('CBOR にできない値です（{value}）', { value: String(v) }));
}

/** 先頭の 1 つを読む。rest は読み残し（COSE の鍵のあとに続くものを読むときに使う） */
export function cborDecode(buf: Buffer): { value: CborValue; rest: Buffer } {
  let i = 0;
  const need = (n: number) => {
    if (i + n > buf.length) throw new Error(t('CBOR が途中で切れています'));
  };
  const arg = (ai: number): number => {
    if (ai < 24) return ai;
    if (ai === 24) {
      need(1);
      return buf[i++];
    }
    if (ai === 25) {
      need(2);
      const v = buf.readUInt16BE(i);
      i += 2;
      return v;
    }
    if (ai === 26) {
      need(4);
      const v = buf.readUInt32BE(i);
      i += 4;
      return v;
    }
    if (ai === 27) {
      need(8);
      const v = Number(buf.readBigUInt64BE(i));
      i += 8;
      return v;
    }
    throw new Error(t('CBOR の長さが読めません'));
  };
  const item = (depth: number): CborValue => {
    if (depth > 32) throw new Error(t('CBOR が深すぎます'));
    need(1);
    const b = buf[i++];
    const major = b >> 5;
    const ai = b & 31;
    if (major === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22 || ai === 23) return null;
      if (ai === 26) {
        need(4);
        const v = buf.readFloatBE(i);
        i += 4;
        return v;
      }
      if (ai === 27) {
        need(8);
        const v = buf.readDoubleBE(i);
        i += 8;
        return v;
      }
      throw new Error(t('CBOR の値が読めません'));
    }
    const n = arg(ai);
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2) {
      need(n);
      const v = Buffer.from(buf.subarray(i, i + n));
      i += n;
      return v;
    }
    if (major === 3) {
      need(n);
      const v = buf.toString('utf8', i, i + n);
      i += n;
      return v;
    }
    if (major === 4) return Array.from({ length: n }, () => item(depth + 1));
    if (major === 5) {
      const m = new Map<CborValue, CborValue>();
      for (let k = 0; k < n; k++) {
        const key = item(depth + 1);
        m.set(key, item(depth + 1));
      }
      return m;
    }
    if (major === 6) return item(depth + 1);
    throw new Error(t('CBOR が読めません'));
  };
  const value = item(0);
  return { value, rest: buf.subarray(i) };
}

export function cborMap(v: CborValue | undefined): Map<CborValue, CborValue> | null {
  return v instanceof Map ? v : null;
}
