import type { TaskItem } from '../../../main/review/tasks';
import { taskColumn, type TaskColumn } from '../../../main/review/task-columns';

/** 「タスク」のボードの列（#1473）。GitHub・GitLab で同じ形にするため、Issue・PR / MR の状態から決める */
export { taskColumn, taskMoves, type TaskColumn } from '../../../main/review/task-columns';
export const TASK_COLUMNS: TaskColumn[] = ['todo', 'doing', 'draft', 'review'];

/** 画面で打った「a, b」を名前の並びに（担当・ラベル）。ラベルは空白を含みうるので、区切りは読点・カンマだけ */
export function splitNames(text: string): string[] {
  return text.split(/[,、]/).map((s) => s.trim().replace(/^@/, '')).filter(Boolean);
}

/** 語で絞る（題・番号・作成者・担当・ラベル）。空白で区切った語をすべて含むもの */
export function matchTask(item: Pick<TaskItem, 'title' | 'number' | 'author' | 'assignees' | 'labels'>, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [item.title, `#${item.number}`, `!${item.number}`, item.author ?? '', ...item.assignees, ...item.labels].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}

/** 列ごとに分ける（並びは受け取った順＝更新の新しい順のまま） */
export function taskBoard<T extends Pick<TaskItem, 'kind' | 'assignees' | 'draft'>>(items: T[]): Record<TaskColumn, T[]> {
  const out: Record<TaskColumn, T[]> = { todo: [], doing: [], draft: [], review: [] };
  for (const item of items) out[taskColumn(item)].push(item);
  return out;
}

/** 人の印の色相（0〜359）。同じ名前はいつも同じ色 */
export function personHue(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return h;
}
