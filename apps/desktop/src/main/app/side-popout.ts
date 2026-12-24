/**
 * 元の窓から開いてよい窓か。右の欄の別窓（renderer の PopoutWindow）だけ: 中身は about:blank、名前は echo-side-<数字>。
 *
 * 別窓は元の窓の webPreferences（preload の window.echo・sandbox: true）を引き継ぐ。それでも外のページに window.echo を渡さないのは
 * ①ここで about:blank だけ開かせる ②別窓の遷移を止める（will-navigate）③別窓からさらに窓を開かせない、の 3 つがそろっているから。
 * どれかを緩めるときは、他の 2 つで守れているかを確かめる（src/main/index.ts の createWindow）
 */
export function isSidePopout(url: string, frameName: string): boolean {
  return url === 'about:blank' && /^echo-side-\d+$/.test(frameName);
}

/** window.open の features（"left=..,top=..,width=..,height=.."）から窓の場所を読む。4 つそろわなければ null */
export function popoutRect(features: string): { x: number; y: number; width: number; height: number } | null {
  const v: Record<string, number> = {};
  for (const part of features.split(',')) {
    const [k, raw] = part.split('=').map((s) => s.trim());
    const n = Number(raw);
    if (k && raw !== undefined && raw !== '' && Number.isFinite(n)) v[k] = Math.round(n);
  }
  const { left: x, top: y, width, height } = v;
  return [x, y, width, height].every((n) => n !== undefined) ? { x, y, width, height } : null;
}

/**
 * 実況の外の小窓（echo を畳んでいる間だけ出す。renderer の PopoutWindow を name=echo-pip で使う）か。
 * 守り方は右の欄の別窓と同じ（about:blank だけ・遷移させない・そこから窓を開かせない）
 */
export function isPipPopout(url: string, frameName: string): boolean {
  return url === 'about:blank' && /^echo-pip-\d+$/.test(frameName);
}
