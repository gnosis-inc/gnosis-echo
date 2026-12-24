/**
 * 左の欄に出す AI の行。動いているものは、別のテスト先のものもそのテスト先の下に出す（CLI の実行・探検などが裏で続いているのが見える #1551）。
 * 終わったものは今のテスト先のものだけ。実行は、別のテスト先でもタブが並んでいる間は出す（タブに見出しが付く）
 */
export function aiViewsHere<V extends { id: string; kind: string; project?: string; tabId?: string; running?: boolean; waiting?: boolean }>(
  views: readonly V[],
  project: string | undefined,
  tabs: ReadonlyArray<{ id: string; aiGroup?: string }>,
): V[] {
  return views.filter((v) => !v.project || v.project === project || v.running || v.waiting || (v.kind === 'run' && tabs.some((x) => x.id === v.tabId || x.aiGroup === v.id)));
}
