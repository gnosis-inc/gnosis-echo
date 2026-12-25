/**
 * 時間のかかる読み込みを、待たずに始める（届いたら apply。読めなければ前の表示のまま）。
 * 設定を開いたとき、接続の状態（届かない GitLab があると数秒かかる）が、ほかの設定の表示を待たせないため
 */
export function readLater<T>(read: () => Promise<T>, apply: (value: T) => void): void {
  void read().then(apply, () => undefined);
}
