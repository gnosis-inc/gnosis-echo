import type { Camera, Size } from './camera';

/** パンで図から離れても、全体図と今見ている範囲の両方を含める。 */
export function minimapBounds(content: { width: number; height: number }, box: Size, c: Camera) {
  const x = Math.min(0, -c.x / c.k);
  const y = Math.min(0, -c.y / c.k);
  return {
    x, y,
    w: Math.max(content.width, (box.w - c.x) / c.k) - x,
    h: Math.max(content.height, (box.h - c.y) / c.k) - y,
  };
}

export function centerCamera(c: Camera, box: Size, point: { x: number; y: number }): Camera {
  return { k: c.k, x: box.w / 2 - point.x * c.k, y: box.h / 2 - point.y * c.k };
}
