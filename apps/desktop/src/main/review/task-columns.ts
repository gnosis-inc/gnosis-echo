// 「タスク」のボードの列（#1473 #1489）。main と画面の両方が使うので、node の部品を読まない
/** 列を変えるのに要るカードの中身（tasks.ts の TaskItem の一部） */
type ColumnItem = { kind: 'issue' | 'change'; assignees: string[]; draft: boolean };

/** ボードの列（#1473）。Issue は担当がいるか、PR / MR は下書きか */
export type TaskColumn = 'todo' | 'doing' | 'draft' | 'review';
export function taskColumn(item: ColumnItem): TaskColumn {
  if (item.kind === 'issue') return item.assignees.length ? 'doing' : 'todo';
  return item.draft ? 'draft' : 'review';
}
/** 動かせる先。Issue の列（未着手・着手中）と PR / MR の列（下書き・レビュー待ち）の間は動かさない */
export function taskMoves(item: ColumnItem): TaskColumn[] {
  const from = taskColumn(item);
  return (item.kind === 'issue' ? ['todo', 'doing'] as TaskColumn[] : ['draft', 'review'] as TaskColumn[]).filter((c) => c !== from);
}

