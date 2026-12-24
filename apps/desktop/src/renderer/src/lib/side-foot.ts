/** 左の欄の一番下に出すもの（#1265 で左端の帯をやめた代わり）。テスト先の一覧（sessionTree）から決める */
export type SideFootTarget = { current: boolean; working?: boolean; waiting?: boolean };

export function sideFoot(tree: SideFootTarget[]): {
  /** 「＋ テスト先を足す」: テスト先が 1 つも無いときだけ（ほかに足す入口が見えないため。1 つ以上なら、まとまりの ＋ タブ の一覧と設定から） */
  addTarget: boolean;
  /** いま開いていないテスト先で AI が動いている数（0 なら印を出さない） */
  busy: number;
  /** そのうち 1 つでも返事を待っていれば待ちの色（作業中に紛れて見落とさない） */
  waiting: boolean;
} {
  const busy = tree.filter((x) => !x.current && x.working);
  return { addTarget: tree.length === 0, busy: busy.length, waiting: busy.some((x) => x.waiting) };
}

/** テスト先の並び（path の列）で from を to の前（after なら後ろ）へ動かした並び。左上のタイルのドラッグ（#1433） */
export function moveTarget(order: string[], from: string, to: string, after: boolean): string[] {
  if (from === to) return order;
  const rest = order.filter((x) => x !== from);
  const i = rest.indexOf(to);
  if (i < 0) return order;
  rest.splice(after ? i + 1 : i, 0, from);
  return rest;
}
