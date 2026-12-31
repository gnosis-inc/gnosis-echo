import { nextZoom } from '../browser/page-keys.ts';

/**
 * echo の画面そのもの（左の一覧・上の帯・会話・道具）の拡大率。中のブラウザのページの拡大とは別。
 * ディスプレイごとに覚える（小さな画面へ窓を移したときだけ縮め、戻したら元の大きさにする）。electron に依存しない
 */
export const UI_ZOOM_MIN = 0.5;
export const UI_ZOOM_MAX = 2;

export type UiZooms = Record<string, number>;
type DisplayLike = { label?: string; bounds: { width: number; height: number } };

/** ディスプレイの鍵。id はつなぎ直すと変わることがあるので、名前と大きさで見分ける */
export const displayKey = (d: DisplayLike): string => `${d.label ?? ''}|${d.bounds.width}x${d.bounds.height}`;

const usable = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= UI_ZOOM_MIN && v <= UI_ZOOM_MAX;

/** そのディスプレイで覚えている大きさ。無い・壊れているときは 1 */
export function zoomFor(saved: unknown, key: string): number {
  const v = saved && typeof saved === 'object' ? (saved as Record<string, unknown>)[key] : undefined;
  return usable(v) ? v : 1;
}

/** 1 段変える（0 = 元の大きさ） */
export function stepUiZoom(now: number, dir: 1 | -1 | 0): number {
  return dir === 0 ? 1 : Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, nextZoom(now, dir)));
}

/** 覚える。元の大きさ（1）は書かない */
export function withZoom(saved: UiZooms | undefined, key: string, zoom: number): UiZooms {
  const next = { ...saved };
  if (zoom === 1) delete next[key];
  else next[key] = zoom;
  return next;
}
