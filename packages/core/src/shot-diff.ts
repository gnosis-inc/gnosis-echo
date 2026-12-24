import type { Model, ModelScreen } from './model';
import type { Box } from './model-local';

/**
 * 写し差分: いまの画面と、遷移図に残っている前回の写し（探検・実行）との違いを、粗い升目で数える。
 * 画素の完全一致は求めない（描画の幅・フォント・時刻で変わる）。升ごとに「変わった画素の割合」を見て、
 * 多い升だけを「違う所」として返す。renderer はこれを薄く重ねて見せる。
 */
export type Bitmap = {
  width: number;
  height: number;
  /** 1 画素 4 バイト（BGRA / RGBA どちらでも。並びが同じなら差は同じ） */
  data: Uint8Array;
};

export type ShotDiff = {
  /** 比べた大きさ（両方の写しの共通部分） */
  width: number;
  height: number;
  cell: number;
  /** 違う升（画素の座標） */
  cells: Box[];
  count: number;
};

export type ShotDiffOptions = {
  /** 升の一辺（px） */
  cell?: number;
  /** 画素が「違う」とみなす RGB の差の合計 */
  pixelThreshold?: number;
  /** 升が「違う」とみなす、違う画素の割合 */
  cellRatio?: number;
};

export function diffBitmaps(a: Bitmap, b: Bitmap, opts: ShotDiffOptions = {}): ShotDiff {
  const cell = Math.max(4, opts.cell ?? 24);
  const pixelThreshold = opts.pixelThreshold ?? 60;
  // 探検の写し（別プロセスの Chromium・1 倍）といまの画面（2 倍を落とす）は文字の縁が揃わない。
  // 升の 1/4 以上が変わったときだけ「違う」にすると、文字の縁の揺れは消え、入力した値・消えた要素・太字の違いは残る（手元で測った）
  const cellRatio = opts.cellRatio ?? 0.25;
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  const cells: Box[] = [];
  if (width <= 0 || height <= 0) return { width: 0, height: 0, cell, cells, count: 0 };
  for (let cy = 0; cy < height; cy += cell) {
    const ch = Math.min(cell, height - cy);
    for (let cx = 0; cx < width; cx += cell) {
      const cw = Math.min(cell, width - cx);
      let changed = 0;
      for (let y = cy; y < cy + ch; y++) {
        let ia = (y * a.width + cx) * 4;
        let ib = (y * b.width + cx) * 4;
        for (let x = 0; x < cw; x++) {
          const d = Math.abs(a.data[ia] - b.data[ib]) + Math.abs(a.data[ia + 1] - b.data[ib + 1]) + Math.abs(a.data[ia + 2] - b.data[ib + 2]);
          if (d > pixelThreshold) changed++;
          ia += 4;
          ib += 4;
        }
      }
      if (changed / (cw * ch) > cellRatio) cells.push({ x: cx, y: cy, w: cw, h: ch });
    }
  }
  return { width, height, cell, cells: mergeRows(cells), count: cells.length };
}

/** 横に隣り合う升をつなげて箱を減らす（見せるときの枠が細かすぎないように） */
function mergeRows(cells: Box[]): Box[] {
  const out: Box[] = [];
  for (const c of cells) {
    const last = out[out.length - 1];
    if (last && last.y === c.y && last.h === c.h && last.x + last.w === c.x) last.w += c.w;
    else out.push({ ...c });
  }
  return out;
}

/** URL のパス（クエリ無し・末尾の / 無し）。対象の外なら null */
export function pathnameWithin(url: string, baseUrl: string): string | null {
  try {
    const u = new URL(url);
    const b = new URL(baseUrl);
    if (u.origin !== b.origin) return null;
    const p = u.pathname.replace(/\/+$/, '');
    return p || '/';
  } catch {
    return null;
  }
}

/** 遷移図の画面の path を同じ形に */
export function screenPathKey(path: string): string {
  const p = path.replace(/[?#].*$/, '').replace(/\/+$/, '');
  return p || '/';
}

/** このパスの画面（開始画面 → 画面 → メニュー等の順で選ぶ）。無ければ null */
export function screenForPath(model: Model, pathname: string): ModelScreen | null {
  const cands = model.screens.filter((s) => screenPathKey(s.path) === pathname);
  const rank = (s: ModelScreen) => (s.start ? 0 : (s.kind ?? 'page') === 'page' ? 1 : 2);
  return [...cands].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}
