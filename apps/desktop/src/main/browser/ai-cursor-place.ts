/** AI のカーソルと吹き出しの置き場の計算（純粋。描くのは ai-cursor.ts） */
export type Rect = { x: number; y: number; width: number; height: number };
export type Point = { x: number; y: number };

/** 押した印の輪が欠けないよう、先端のまわりに取る余白 */
const PAD = 16;
export const CHIP_HEIGHT = 24;
/** 吹き出しの幅の上限（長い手は … で切る） */
export const CHIP_MAX = 280;
/** ページの端との間 */
const EDGE = 4;

export type CursorPlace = {
  /** 重ねる view の場所（窓の中の px）。人の操作の邪魔をしないよう、カーソルと吹き出しの分だけ */
  bounds: Rect;
  /** view の中での、カーソルの先端と吹き出しの左上。無ければ描かない */
  tip: Point | null;
  chip: Point | null;
};

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)));

/**
 * page = ページの置き場（窓の中）、point = 触っている点（ページの中）、chipWidth = 吹き出しの幅（0 なら吹き出し無し）。
 * 吹き出しは右下に出し、入らなければ左・上に回す。点が無い手（開く・読み直す等）は吹き出しだけをページの下の真ん中に。
 * 点がページの外・描くものが無いなら null
 */
export function placeCursor(page: Rect, point: Point | null, chipWidth: number): CursorPlace | null {
  if (page.width <= 0 || page.height <= 0) return null;
  const right = page.x + page.width;
  const bottom = page.y + page.height;
  const w = Math.min(chipWidth, Math.max(0, page.width - EDGE * 2));
  if (!point) {
    if (w <= 0) return null;
    const x = Math.round(page.x + (page.width - w) / 2);
    const y = Math.max(page.y, bottom - CHIP_HEIGHT - 16);
    return { bounds: { x, y, width: w, height: Math.min(CHIP_HEIGHT, bottom - y) }, tip: null, chip: { x: 0, y: 0 } };
  }
  if (point.x < 0 || point.y < 0 || point.x > page.width || point.y > page.height) return null;
  const px = Math.round(page.x + point.x);
  const py = Math.round(page.y + point.y);
  let x0 = px - PAD;
  let y0 = py - PAD;
  let x1 = px + PAD + 6;
  let y1 = py + PAD + 8;
  let chip: Point | null = null;
  if (w > 0) {
    const cx = clamp(px + 14 + w + EDGE <= right ? px + 14 : px - 8 - w, page.x + EDGE, right - w - EDGE);
    const cy = clamp(py + 24 + CHIP_HEIGHT + EDGE <= bottom ? py + 24 : py - 10 - CHIP_HEIGHT, page.y, bottom - CHIP_HEIGHT);
    chip = { x: cx, y: cy };
    x0 = Math.min(x0, cx);
    y0 = Math.min(y0, cy);
    x1 = Math.max(x1, cx + w);
    y1 = Math.max(y1, cy + CHIP_HEIGHT);
  }
  // ページの外（echo の画面）には出さない
  x0 = Math.max(x0, page.x);
  y0 = Math.max(y0, page.y);
  x1 = Math.min(x1, right);
  y1 = Math.min(y1, bottom);
  return {
    bounds: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    tip: { x: px - x0, y: py - y0 },
    chip: chip && { x: chip.x - x0, y: chip.y - y0 },
  };
}
