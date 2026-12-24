/**
 * CLI の実行にタブを貸すテスト先を選ぶ。頼まれたフォルダと同じテスト先（ログイン状態の置き場の鍵が同じ。
 * 同じリポジトリの別の worktree を含む）を、開いているもの → 左の一覧の順に探す。
 * 一覧に無い場所には貸さない（null）。同じ鍵が一覧に何本もあれば、頼まれたフォルダそのものを先に選ぶ
 */
export function linkTargetOf(asked: string, current: string | null, listed: readonly string[], keyOf: (dir: string) => string): string | null {
  const key = keyOf(asked);
  if (current && keyOf(current) === key) return current;
  if (listed.includes(asked)) return asked;
  return listed.find((dir) => keyOf(dir) === key) ?? null;
}
