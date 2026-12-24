/**
 * 遷移図で選んでいる画面・操作（⌘/Ctrl を押しながら・Shift + ドラッグで囲んで複数）。会話の入力欄に添えて、送る文の頭に付ける。
 */

import { t } from './i18n.js';

export type MapPick = { kind: 'screen' | 'op'; id: string; title: string };

export const pickKey = (p: Pick<MapPick, 'kind' | 'id'>) => `${p.kind}:${p.id}`;

/** 押した。足す（⌘/Ctrl）なら選んでいれば外し、無ければ後ろに足す。足さないならそれ 1 つにする */
export function togglePick(picks: MapPick[], pick: MapPick, add: boolean): MapPick[] {
  if (!add) return [pick];
  const k = pickKey(pick);
  return picks.some((x) => pickKey(x) === k) ? picks.filter((x) => pickKey(x) !== k) : [...picks, pick];
}

export type Rect = { x: number; y: number; w: number; h: number };

/** 2 点（ドラッグの始めと今）を矩形に。どちら向きに引いても同じ */
export function rectOf(ax: number, ay: number, bx: number, by: number): Rect {
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

/** 囲みに少しでも掛かった箱の id（並びは pos の順） */
export function idsInRect(pos: ReadonlyMap<string, { x: number; y: number }>, size: { w: number; h: number }, r: Rect): string[] {
  const out: string[] = [];
  for (const [id, p] of pos) {
    if (p.x < r.x + r.w && p.x + size.w > r.x && p.y < r.y + r.h && p.y + size.h > r.y) out.push(id);
  }
  return out;
}

/** 囲み始める前に選んでいたものに、囲んだものを足す（重なりは 1 つ） */
export function addPicks(base: MapPick[], more: MapPick[]): MapPick[] {
  const have = new Set(base.map(pickKey));
  return [...base, ...more.filter((x) => !have.has(pickKey(x)))];
}

const KIND = { screen: t('画面'), op: t('操作') };

/** 送る文の頭に付ける一文。無ければ空 */
export function pickPreface(picks: MapPick[]): string {
  if (picks.length === 0) return '';
  const items = picks.map((p) => t('{kind} {id}「{title}」', { kind: KIND[p.kind], id: p.id, title: p.title })).join(t('・'));
  return `${t('（遷移図の{items}について）', { items })}\n`;
}

/**
 * 箱を掴んだときに一緒に動かす箱。掴んだ箱を選んでいれば、選んでいる画面の箱を全部（操作の選択は画面に数えない）。
 * 選んでいなければ掴んだ箱だけ。位置の分からない箱は外す
 */
export function grabbed(picks: readonly MapPick[], id: string, pos: ReadonlyMap<string, { x: number; y: number }>): Map<string, { x: number; y: number }> {
  const screens = picks.filter((p) => p.kind === 'screen').map((p) => p.id);
  const ids = screens.includes(id) ? screens : [id];
  return new Map(ids.flatMap((x) => (pos.has(x) ? [[x, { ...pos.get(x)! }] as const] : [])));
}

/** 掴んだ箱を、枠の上で動いた分（dx, dy）だけ図の上で動かす（倍率 k で割る） */
export function moveGrabbed(start: ReadonlyMap<string, { x: number; y: number }>, dx: number, dy: number, k: number): Map<string, { x: number; y: number }> {
  return new Map([...start].map(([id, p]) => [id, { x: p.x + dx / k, y: p.y + dy / k }] as const));
}
