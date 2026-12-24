/**
 * タブ・ブラウザ（セッションの節）の並べ替え（左の欄のドラッグ＆ドロップ）。画面（落とせるかの見た目）と main（実際に動かす）が同じ決まりを使う。
 * id を target の前（after なら後ろ）へ。target が null なら最後へ。
 * AI のタブ（AI が握っている ai・AI や CLI のタブグループに入っている aiGroup）は動かさず、その番号が変わる移動もしない。
 * （#481 のとき CLI は番号でタブを指していたための決まり。いまの CLI は id で指す（#492）。緩めるかは別に決める）。
 * グループを解けば（見出しの ×）人のタブとして動かせる
 */
type Movable = { id: string; aiGroup?: string; ai?: unknown };

/** AI のタブ（動かさない・番号を変えない） */
export function isAiTab(t: Movable): boolean {
  return !!t.ai || !!t.aiGroup;
}

/** list の中で id のものを target の前・後ろ（null なら最後）へ動かした新しい配列。動かせない・変わらないなら null */
function reorder<T>(list: readonly T[], keyOf: (x: T) => string, id: string, target: string | null, after: boolean): T[] | null {
  if (id === target) return null;
  const item = list.find((x) => keyOf(x) === id);
  if (!item) return null;
  const next = list.filter((x) => x !== item);
  if (target === null) next.push(item);
  else {
    const to = list.find((x) => keyOf(x) === target);
    if (!to) return null;
    next.splice(next.indexOf(to) + (after ? 1 : 0), 0, item);
  }
  return next.every((x, i) => x === list[i]) ? null : next;
}

/** AI のタブの番号（並びの位置）が変わらないか */
function keepsAiTabs(before: readonly Movable[], after: readonly Movable[]): boolean {
  return before.every((t, i) => !isAiTab(t) || after[i] === t);
}

/** タブを動かした後の並び（新しい配列）。動かせなければ null */
export function planTabMove<T extends Movable>(tabs: readonly T[], id: string, target: string | null, after = false): T[] | null {
  const tab = tabs.find((t) => t.id === id);
  if (!tab || isAiTab(tab)) return null;
  const next = reorder(tabs, (t) => t.id, id, target, after);
  return next && keepsAiTabs(tabs, next) ? next : null;
}

/** tabs をその場で並べ替える。動かしたら true */
export function moveTabIn<T extends Movable>(tabs: T[], id: string, target: string | null, after = false): boolean {
  const next = planTabMove(tabs, id, target, after);
  if (!next) return false;
  tabs.splice(0, tabs.length, ...next);
  return true;
}

/**
 * ブラウザ（セッションの節。タブをまとめて持つ）を動かした後の並び。動かせなければ null。
 * 節の中のタブの並びはそのままで、節ごと前後へ。fixed の節（共通のブラウザ）は動かさず、その位置も変えない
 * （ほかの節だけを並べ替えて空いた所に詰める）。AI のタブを持つ節も、全体の並びで番号が変わらなければ動かせる
 */
export function planSessionMove<S extends { key: string; tabs: readonly Movable[] }>(
  sessions: readonly S[],
  key: string,
  target: string | null,
  after = false,
  fixed: (s: S) => boolean = () => false,
): S[] | null {
  const movable = sessions.filter((s) => !fixed(s));
  if (!movable.some((s) => s.key === key) || (target !== null && !movable.some((s) => s.key === target))) return null;
  const order = reorder(movable, (s) => s.key, key, target, after);
  if (!order) return null;
  let i = 0;
  const next = sessions.map((s) => (fixed(s) ? s : order[i++]));
  return keepsAiTabs(sessions.flatMap((s) => s.tabs), next.flatMap((s) => s.tabs)) ? next : null;
}
