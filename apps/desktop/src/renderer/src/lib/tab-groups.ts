/**
 * 左の欄のセッションの節の中で、AI が立てたタブを AI のタブグループにまとめる（Dia のタブグループに倣う）。
 * 人のタブはそのまま 1 行ずつ。aiGroup が同じタブは 1 つのグループにまとめ、グループは最初のタブの位置に置く
 * （並びは崩さず、同じ AI のタブだけを見出しの下に寄せる）。
 */

/** CLI（外のエージェント）が `browser open` で立てたタブのグループ（main の CLI_TAB_GROUP と同じ） */
export const CLI_TAB_GROUP = 'cli';

/**
 * CLI のグループの見出し（#1438）。名乗った CLI のグループは `cli:名前` で「CLI-名前」、名乗らない前の版の CLI は「CLI」。
 * CLI のグループでなければ null
 */
export function cliGroupLabel(id: string): string | null {
  if (id === CLI_TAB_GROUP) return 'CLI';
  return id.startsWith(`${CLI_TAB_GROUP}:`) ? `CLI-${id.slice(CLI_TAB_GROUP.length + 1)}` : null;
}

export type GroupItem<T> = { kind: 'tab'; tab: T } | { kind: 'group'; id: string; tabs: T[] };

export function groupTabs<T extends { aiGroup?: string }>(tabs: readonly T[]): Array<GroupItem<T>> {
  const out: Array<GroupItem<T>> = [];
  const groups = new Map<string, T[]>();
  for (const tab of tabs) {
    const id = tab.aiGroup;
    if (!id) {
      out.push({ kind: 'tab', tab });
      continue;
    }
    const g = groups.get(id);
    if (g) {
      g.push(tab);
      continue;
    }
    const list = [tab];
    groups.set(id, list);
    out.push({ kind: 'group', id, tabs: list });
  }
  return out;
}
