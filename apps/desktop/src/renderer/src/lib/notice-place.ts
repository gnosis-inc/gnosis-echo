/**
 * ページの上に浮かせる通知（#1547）の置き場の計算（純粋）。
 * 本文の左下からの距離で持つ（窓の大きさを変えても左下に付いてくる。右下はペットの場所）
 */
export type NoticePlace = { left: number; bottom: number };
type Size = { width: number; height: number };

/** 縁との間 */
const GAP = 12;
/** 通知の幅。狭い本文では縮める */
const WIDTH = 440;
/** ブラウザの枠の下の列（道具）に掛からない高さ */
export const DEFAULT_NOTICE_PLACE: NoticePlace = { left: GAP, bottom: 26 + GAP };

/** 通知の幅と、これより高くなったら中で送る高さ */
export function noticeLimits(area: Size): { width: number; maxHeight: number } {
  return { width: Math.max(0, Math.min(WIDTH, area.width - GAP * 2)), maxHeight: Math.max(0, Math.floor(area.height * 0.6)) };
}

/** 本文からはみ出さないように収める */
export function clampNoticePlace(p: NoticePlace, area: Size, size: Size): NoticePlace {
  const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));
  return { left: clamp(p.left, area.width - size.width), bottom: clamp(p.bottom, area.height - size.height) };
}
