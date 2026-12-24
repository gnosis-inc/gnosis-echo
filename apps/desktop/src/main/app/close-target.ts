/** 閉じたあとに前に出すテスト先: 左の欄の並びで次、無ければ前。ほかに開いているものが無ければ null */
export function neighborTarget(dir: string, open: string[], order: string[]): string | null {
  const rank = (r: string) => (order.indexOf(r) < 0 ? order.length : order.indexOf(r));
  const roots = [...new Set([...open, dir])].sort((x, y) => rank(x) - rank(y));
  const i = roots.indexOf(dir);
  return roots[i + 1] ?? roots[i - 1] ?? null;
}

/**
 * テスト先を 1 つだけ閉じる（#1555）。一覧からは外さない。前に出しているものなら、隣の開いているテスト先へ移ってから閉じ、
 * 隣が無ければテスト先の無い画面にする。前に出しているテスト先が替わったら true
 */
export function closeTarget(dir: string, deps: {
  current: string | null;
  /** ブラウザを開いているテスト先 */
  open: string[];
  /** 左の欄の並び */
  order: string[];
  /** 閉じられないなら理由を throw */
  assertCanClose: (current: boolean) => void;
  switchTo: (dir: string) => void;
  closeProject: () => void;
  closeBrowsers: () => void;
}): boolean {
  const current = dir === deps.current;
  if (!current && !deps.open.includes(dir)) return false;
  deps.assertCanClose(current);
  if (current) {
    const next = neighborTarget(dir, deps.open, deps.order);
    if (!next) {
      deps.closeProject();
      return true;
    }
    deps.switchTo(next); // 開けなければ throw。何も閉じない
  }
  deps.closeBrowsers();
  return current;
}
