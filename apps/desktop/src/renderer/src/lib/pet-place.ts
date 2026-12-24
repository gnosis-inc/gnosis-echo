/**
 * echo のペット（#1436）の置き場と、会話の窓の出る位置の計算（純粋）。
 * 置き場は住んでいる場所（本文）の右下からの距離で持つ（窓の大きさを変えても右下に付いてくる）。
 */
export type PetPlace = { right: number; bottom: number };
export type PetSize = { width: number; height: number };
export type Area = { width: number; height: number };

/** 窓と縁・ペットとの間 */
const GAP = 8;

/** ペットが住んでいる場所からはみ出さないように置き場を収める */
export function clampPetPlace(p: PetPlace, area: Area, pet: number): PetPlace {
  const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));
  return { right: clamp(p.right, area.width - pet), bottom: clamp(p.bottom, area.height - pet) };
}

/**
 * 会話の窓の位置と大きさ（住んでいる場所の左上からの座標）。
 * ペットが右半分にいれば窓の右端をペットの右端にそろえ（左へ伸びる）、左半分なら左端をそろえる。
 * 下半分にいれば上に、上半分なら下に出す。場所に収まらない大きさは縮める
 */
export function petCardRect(p: PetPlace, size: PetSize, area: Area, pet: number): { x: number; y: number; width: number; height: number; side: 'left' | 'right'; below: boolean } {
  const petLeft = area.width - p.right - pet;
  const petTop = area.height - p.bottom - pet;
  const side: 'left' | 'right' = petLeft + pet / 2 < area.width / 2 ? 'left' : 'right';
  const below = petTop + pet / 2 < area.height / 2;
  const width = Math.max(0, Math.min(size.width, area.width - GAP * 2));
  const room = below ? area.height - (petTop + pet + GAP) - GAP : petTop - GAP - GAP;
  const height = Math.max(0, Math.min(size.height, room));
  const rawX = side === 'right' ? petLeft + pet - width : petLeft;
  const x = Math.min(Math.max(GAP, rawX), Math.max(GAP, area.width - GAP - width));
  const y = below ? petTop + pet + GAP : petTop - GAP - height;
  return { x, y, width, height, side, below };
}
