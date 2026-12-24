import { t } from './i18n';
import zlib from 'node:zlib';
import type { Bitmap } from './shot-diff';

/**
 * PNG を画素（RGBA、1 画素 4 バイト）に。見た目の確認（expectLooks）が写しを比べるのに使う。
 * ブラウザの写し（8 bit・インターレース無し・RGB / RGBA / グレー）だけを読めれば足りるので、それ以外は断る。
 */
export function decodePng(buf: Uint8Array): Bitmap {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 8 || b.readUInt32BE(0) !== 0x89504e47) throw new Error(t('PNG ではありません'));
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= b.length; ) {
    const len = b.readUInt32BE(at);
    const type = b.toString('latin1', at + 4, at + 8);
    const body = b.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      colorType = body[9];
      if (depth !== 8 || body[12] !== 0 || ![0, 2, 4, 6].includes(colorType)) throw new Error(t('この PNG の形式は読めません（8 bit・インターレース無しのみ）'));
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const up = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += up;
      else if (filter === 3) v += (a + up) >> 1;
      else if (filter === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      cur[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const s = x * channels;
      if (channels >= 3) {
        out[o] = cur[s];
        out[o + 1] = cur[s + 1];
        out[o + 2] = cur[s + 2];
        out[o + 3] = channels === 4 ? cur[s + 3] : 255;
      } else {
        out[o] = out[o + 1] = out[o + 2] = cur[s];
        out[o + 3] = channels === 2 ? cur[s + 1] : 255;
      }
    }
    prev = cur;
  }
  return { width, height, data: out };
}

/** 見た目の確認の既定の許し（違う升の割合）。描画の揺れ（文字の縁・アンチエイリアス）は升の側で吸う */
export const LOOKS_TOLERANCE = 0.02;

export type LooksResult = {
  ok: boolean;
  /** 違う升の割合（0〜1） */
  ratio: number;
  /** 大きさが違う（基準 → いま）。違えば比べずに失敗 */
  size?: { baseline: [number, number]; current: [number, number] };
};

/** いまの写しと基準の写し（どちらも PNG）を比べる。大きさは 2px までの違いを許して共通部分で比べる */
export function compareLooks(current: Uint8Array, baseline: Uint8Array, tolerance = LOOKS_TOLERANCE): LooksResult {
  const a = decodePng(baseline);
  const b = decodePng(current);
  if (Math.abs(a.width - b.width) > 2 || Math.abs(a.height - b.height) > 2) {
    return { ok: false, ratio: 1, size: { baseline: [a.width, a.height], current: [b.width, b.height] } };
  }
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  // 描画の揺れ（線の縁が 1px ずれる・アンチエイリアスの色）は「変わった」に数えない:
  // 画素の色が、相手の同じ位置の周り 1px のどれかと近ければ同じとみなす（両方向で見る）
  const near = (x: Bitmap, i: number, y: Bitmap, px: number, py: number) => {
    for (let dy = -1; dy <= 1; dy++) {
      const yy = py + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx;
        if (xx < 0 || xx >= width) continue;
        const j = (yy * y.width + xx) * 4;
        if (Math.abs(x.data[i] - y.data[j]) + Math.abs(x.data[i + 1] - y.data[j + 1]) + Math.abs(x.data[i + 2] - y.data[j + 2]) <= 60) return true;
      }
    }
    return false;
  };
  const cell = 8;
  let total = 0;
  let changed = 0;
  for (let cy = 0; cy < height; cy += cell) {
    for (let cx = 0; cx < width; cx += cell) {
      total++;
      let n = 0;
      let all = 0;
      for (let y = cy; y < Math.min(cy + cell, height); y++) {
        for (let x = cx; x < Math.min(cx + cell, width); x++) {
          all++;
          if (!near(a, (y * a.width + x) * 4, b, x, y) || !near(b, (y * b.width + x) * 4, a, x, y)) n++;
        }
      }
      if (n / all > 0.1) changed++;
    }
  }
  const ratio = total ? changed / total : 0;
  return { ok: ratio <= tolerance, ratio };
}
