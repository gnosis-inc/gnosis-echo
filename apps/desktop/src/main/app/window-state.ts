/**
 * メインウィンドウの位置・大きさ・最大化を覚えて、次の起動（更新の再起動も）で戻す。
 * 覚えた位置がどの画面にも十分に重ならない（外部ディスプレイを外した等）ときは使わず、既定の大きさで開く。
 */
export type Rect = { x: number; y: number; width: number; height: number };
export type WindowState = Rect & { maximized?: boolean; fullScreen?: boolean };

/** 画面に最低これだけ見えていれば、その位置で開く（タイトルバーをつかんで戻せる大きさ） */
const MIN_VISIBLE = 100;
const MIN_WIDTH = 400;
const MIN_HEIGHT = 300;

function overlap(a: Rect, b: Rect): { w: number; h: number } {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { w: Math.max(0, w), h: Math.max(0, h) };
}

/** 保存してあった状態のうち、今の画面の並びで使えるもの。使えなければ null */
export function restorableState(saved: unknown, workAreas: Rect[]): WindowState | null {
  if (!saved || typeof saved !== 'object') return null;
  const s = saved as Partial<WindowState>;
  const nums = [s.x, s.y, s.width, s.height];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const rect: Rect = {
    x: Math.round(s.x!),
    y: Math.round(s.y!),
    width: Math.max(MIN_WIDTH, Math.round(s.width!)),
    height: Math.max(MIN_HEIGHT, Math.round(s.height!)),
  };
  const visible = workAreas.some((area) => {
    const o = overlap(rect, area);
    return o.w >= Math.min(MIN_VISIBLE, rect.width) && o.h >= Math.min(MIN_VISIBLE, rect.height);
  });
  if (!visible) return null;
  return { ...rect, maximized: s.maximized === true, fullScreen: s.fullScreen === true };
}
