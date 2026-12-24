/**
 * 下の列・左の欄の入口から道具を出す（#1580）。元の窓に出ていれば、そのタブにするだけ。
 * 別窓に出していれば、タブを替えたうえで別窓を前に出す（元の窓の裏に隠れていても見つけられるように）。
 * 開発者ツールは別窓に置けず、元の窓へ戻して出すので、別窓は前に出さない
 */
export function showTool<T extends string>(id: T, side: { popped: boolean; popup: { focus: () => void } | null; setTab: (id: T) => void }): void {
  side.setTab(id);
  if (side.popped && id !== 'devtools') side.popup?.focus();
}
