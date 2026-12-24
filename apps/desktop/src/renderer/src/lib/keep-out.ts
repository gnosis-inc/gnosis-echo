/**
 * ページ（native の view）は DOM より上に描かれるので、DOM の浮きものと重なると浮きものが隠れる。
 * ふだんはページの上の view に重ねる（OverPage）。それができなかったときだけ、浮きものに data-keep-out を付けておき、ページの下端をその上で切る。
 */

export type Rect = { x: number; y: number; width: number; height: number };

/** 下端を切る浮きものとの間 */
const GAP = 8;

/**
 * 重なる浮きものを避けて、ページを下か横（右端・左端）から切る。ページは四角しか取れないので、
 * 削れる面積が小さい方を選ぶ（右下の小窓なら、横幅いっぱいの下切りより右切りの方が小さいことが多い）。
 * 横に重ならない浮きものは見ない。
 */
export function pageRectAvoiding(page: Rect, keepOuts: Rect[]): Rect {
  let { x, y, width, height } = page;
  for (const k of keepOuts) {
    if (k.width <= 0 || k.height <= 0) continue;
    const overlaps = k.x < x + width && k.x + k.width > x && k.y < y + height && k.y + k.height > y;
    if (!overlaps) continue;
    const cands: Rect[] = [{ x, y, width, height: Math.max(0, k.y - GAP - y) }];
    if (k.x - GAP > x) cands.push({ x, y, width: k.x - GAP - x, height });
    const left = k.x + k.width + GAP;
    if (left < x + width && k.x + k.width <= x + width) cands.push({ x: left, y, width: x + width - left, height });
    const area = (r: Rect) => r.width * r.height;
    // 面積が同じなら下切り（従来どおり）
    const best = cands.reduce((a, b) => (area(b) > area(a) ? b : a));
    ({ x, y, width, height } = best);
  }
  return { x, y, width, height };
}
