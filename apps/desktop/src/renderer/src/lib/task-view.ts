import type { TaskObserved } from '@gnosis-echo/core';
import { t } from './i18n';

/**
 * タスクの節（AI を利用者のように使う）の結果の見せ方。札は 3 つ（できた / できなかった / 判断できなかった）で、
 * 記録の合否（通った・落ちた）とは別に出す。判断できなかった（AI に頼めなかった・ログインの壁など）を「できなかった」と混ぜない
 */
export const TASK_RESULT_LABEL = (): Record<TaskObserved['result'], string> => ({
  done: t('できた'),
  'not-done': t('できなかった'),
  'not-judged': t('判断できなかった'),
});

export const TASK_REASON_LABEL = (): Record<NonNullable<TaskObserved['reason']>, string> => ({
  'gave-up': t('AI があきらめた'),
  'limit-time': t('時間の上限で止めた'),
  'limit-actions': t('手数の上限で止めた'),
  'limit-tokens': t('AI の量の上限で止めた'),
  stuck: t('同じ所で進めなくなった'),
  'verifier-rejected': t('終えたと言ったが、確認で認められなかった'),
  'no-ai': t('AI が使えなかった'),
  'app-not-running': t('アプリが動いていなかった'),
  'cannot-set-up': t('前提を画面で作れなかった'),
  'login-wall': t('ログイン画面で止まった'),
  browser: t('ブラウザの問題で続けられなかった'),
});

export const STUCK_KIND_LABEL = (): Record<TaskObserved['stuck'][number]['kind'], string> => ({
  'not-found': t('探しても見つからない'),
  'unclear-words': t('言葉が分かりにくい'),
  'went-back': t('戻された'),
  error: t('エラー'),
  waited: t('待たされた'),
  'input-rejected': t('入力が通らない'),
  other: t('そのほか'),
});

/** 「2 分 10 秒」「35 秒」 */
export function taskDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? t('{m} 分 {s} 秒', { m: Math.floor(s / 60), s: s % 60 }) : t('{s} 秒', { s });
}

/** 前の回との比べを 1 行ずつの文に。比べる過去が無ければ空 */
export function taskComparedLines(task: TaskObserved): string[] {
  const c = task.compared;
  if (!c || c.runs.length === 0) return [];
  const lines: string[] = [];
  if (c.slower) lines.push(t('前より詰まった'));
  lines.push(t('前の {total} 回中 {done} 回できた', { total: c.past.total, done: c.past.done }));
  if (c.range) lines.push(t('前の手数: {min}〜{max} 手', { min: c.range[0], max: c.range[1] }));
  if (c.newStuck.length) lines.push(t('前の回には無かった詰まった所: {screens}', { screens: c.newStuck.join(t('、')) }));
  return lines;
}
