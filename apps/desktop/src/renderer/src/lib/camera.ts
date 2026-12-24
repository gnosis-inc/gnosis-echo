// 遷移図の視点（パンとズーム）。画面の点 = 図の点 × k + (x, y)。
export type Camera = { x: number; y: number; k: number };
export type Size = { w: number; h: number };

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 4;

const clampK = (k: number) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, k));

/** 図全体が枠に収まり、真ん中に来る視点。等倍より大きくはしない */
export function fitCamera(box: Size, content: Size, pad = 16): Camera {
  if (box.w <= 0 || box.h <= 0 || content.w <= 0 || content.h <= 0) return { x: 0, y: 0, k: 1 };
  const k = clampK(Math.min(1, (box.w - pad * 2) / content.w, (box.h - pad * 2) / content.h));
  return { x: (box.w - content.w * k) / 2, y: (box.h - content.h * k) / 2, k };
}

/** 画面の点 (px, py) を動かさずに倍率を k へ */
export function zoomAt(c: Camera, px: number, py: number, k: number): Camera {
  const nk = clampK(k);
  const r = nk / c.k;
  return { x: px - (px - c.x) * r, y: py - (py - c.y) * r, k: nk };
}

/** ホイール 1 回ぶん。ピンチ（ctrlKey つき）と ⌘/Ctrl + ホイールは拡大縮小、それ以外は動かす */
export function wheelCamera(
  c: Camera,
  e: { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  px: number,
  py: number,
): Camera {
  // 行・ページ単位（Windows のマウスなど）はピクセルに直す
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  const dx = e.deltaX * unit;
  const dy = e.deltaY * unit;
  // マウスの 1 段（100 前後）は 1.28 倍まで。ピンチの細かい量はそのまま効く
  if (e.ctrlKey || e.metaKey) return zoomAt(c, px, py, c.k * Math.exp(-Math.max(-25, Math.min(25, dy)) * 0.01));
  // Shift + 縦ホイールは横に動かす
  if (e.shiftKey && dx === 0) return { ...c, x: c.x - dy };
  return { ...c, x: c.x - dx, y: c.y - dy };
}

/** 図の矩形が枠の中に見えていなければ、倍率はそのままで真ん中に持ってくる。見えていれば同じ視点を返す */
export function revealRect(c: Camera, box: Size & { left?: number }, r: { x: number; y: number; w: number; h: number }, margin = 24): Camera {
  const offset = box.left ?? 0;
  const left = r.x * c.k + c.x - offset;
  const top = r.y * c.k + c.y;
  const right = left + r.w * c.k;
  const bottom = top + r.h * c.k;
  if (left >= margin && top >= margin && right <= box.w - margin && bottom <= box.h - margin) return c;
  return { k: c.k, x: offset + box.w / 2 - (r.x + r.w / 2) * c.k, y: box.h / 2 - (r.y + r.h / 2) * c.k };
}
