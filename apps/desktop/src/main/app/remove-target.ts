/** 一覧から外すだけ。テスト先のファイル・会話・最近使った履歴は残す。 */
export function removeTarget(dir: string, deps: {
  targets: string[];
  current: string | null;
  keyOf: (dir: string) => string;
  close: () => void;
  save: (targets: string[]) => void;
}): boolean {
  const key = deps.keyOf(dir);
  // ブランチで開いている場合も同じテスト先として扱う。閉じる前に旧設定の一覧を確定する。
  const remaining = deps.targets.filter((target) => deps.keyOf(target) !== key);
  const current = deps.current !== null && deps.keyOf(deps.current) === key;
  if (current) deps.close(); // 実行中などで断られたら、一覧は変えない
  deps.save(remaining);
  return current;
}
