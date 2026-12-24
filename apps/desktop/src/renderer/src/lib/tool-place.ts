/**
 * 道具の窓（認証・データ・通信・開発者ツールなど。#1580）の出る位置の計算（純粋）。
 * 置き場は住んでいる場所（本文）の右上からの距離で持つ（echo の窓の大きさを変えても右に付いてくる）。
 */
export type ToolSize = { width: number; height: number };
export type ToolSpot = { right: number; top: number };
type Area = { width: number; height: number };
type Rect = { x: number; y: number; width: number; height: number };

const GAP = 8;
/** 右端との間（会話の窓・ペットの元の場所とそろえる） */
const RIGHT = 10;
/** 元の場所の上端。ブラウザの URL 欄とブックマークの列を隠さない高さ */
const TOP = 78;
export const TOOL_MIN: ToolSize = { width: 320, height: 220 };

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(min, v), Math.max(min, max));

/**
 * 窓の位置と大きさ（住んでいる場所の左上からの座標）。spot は人が動かした場所（null = まだ動かしていない）。
 * 動かしていなければ右上に出し、開いている会話の窓（chat）と重なるなら、入るときだけその左に出す。
 * corner は大きさを変えるつまみの角（窓が左半分にいれば右下、右半分なら左下 = 縁から遠い方）
 */
export function toolRect(spot: ToolSpot | null, size: ToolSize, area: Area, chat: Rect | null): Rect & { corner: 'left' | 'right' } {
  const width = Math.max(0, Math.min(size.width, area.width - GAP * 2));
  const height = Math.max(0, Math.min(size.height, area.height - GAP * 2));
  let x = area.width - (spot?.right ?? RIGHT) - width;
  const y = clamp(spot?.top ?? TOP, GAP, area.height - GAP - height);
  if (!spot && chat && chat.x < x + width && chat.x + chat.width > x && chat.y < y + height && chat.y + chat.height > y) {
    const beside = chat.x - GAP - width;
    if (beside >= GAP) x = beside;
  }
  x = clamp(x, GAP, area.width - GAP - width);
  return { x, y, width, height, corner: x + width / 2 < area.width / 2 ? 'right' : 'left' };
}

/** つまみを dx, dy 動かした後の大きさと場所。つまみと反対の角（上の角）は動かさない */
export function resizeTool(from: Rect & { corner: 'left' | 'right' }, dx: number, dy: number, area: Area): ToolSize & { spot: ToolSpot } {
  const room = from.corner === 'left' ? from.x + from.width - GAP : area.width - GAP - from.x;
  const width = clamp(from.width + (from.corner === 'left' ? -dx : dx), Math.min(TOOL_MIN.width, room), room);
  const height = clamp(from.height + dy, Math.min(TOOL_MIN.height, area.height - GAP - from.y), area.height - GAP - from.y);
  const x = from.corner === 'left' ? from.x + from.width - width : from.x;
  return { width, height, spot: { right: area.width - x - width, top: from.y } };
}
