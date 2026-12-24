/** 別窓（右の欄を窓に出したもの）の位置と大きさ。画面の座標（左上が原点） */
export type PopoutBounds = { x: number; y: number; width: number; height: number };

/** 別窓の最小の大きさ（これより小さく覚えていたら既定に戻す） */
const MIN_W = 280;
const MIN_H = 240;

/** 覚えていた文字列から位置と大きさを読む。壊れていれば null（既定の場所に開く） */
export function parsePopoutBounds(text: string | null | undefined): PopoutBounds | null {
  if (!text) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const { x, y, width, height } = v as Record<string, unknown>;
  if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  if ((width as number) < MIN_W || (height as number) < MIN_H) return null;
  return { x: Math.round(x as number), y: Math.round(y as number), width: Math.round(width as number), height: Math.round(height as number) };
}

/**
 * window.open の features。覚えた場所が無ければ、元の窓の右端に寄せた欄の幅の窓にする。
 * near は元の窓の位置と大きさ（screenX / screenY / outerWidth / outerHeight）
 */
export function popoutFeatures(saved: PopoutBounds | null, near: PopoutBounds, sideWidth: number): string {
  const b =
    saved ??
    (() => {
      const width = Math.max(MIN_W, Math.round(sideWidth));
      return { x: near.x + Math.max(0, near.width - width), y: near.y, width, height: Math.max(MIN_H, near.height) };
    })();
  return `popup=yes,left=${b.x},top=${b.y},width=${b.width},height=${b.height}`;
}
