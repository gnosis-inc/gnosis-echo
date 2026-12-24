import type { TaskObserved } from '@gnosis-echo/core';
import { t } from './i18n';

/** タスクの節の札（保存は成功 / 失敗のまま。見せ分けだけ 3 つ。#1001 の設計 3 章） */
export function taskLabel(result: TaskObserved['result']): string {
  return result === 'done' ? t('できた') : result === 'not-done' ? t('できなかった') : t('判断できなかった');
}

/**
 * run・show の人向けの出力に足すタスクの節の要約: 1 行目に札・手数・時間・前の回との差、続けて理由・詰まった所・感想。
 * 例「できた 23 手 4 分・できた回の真ん中より +8 手（前より詰まった）」
 */
export function taskReport(task: TaskObserved): string[] {
  const sec = Math.round(task.ms / 1000);
  const time = sec < 60 ? t('{s} 秒', { s: sec }) : t('{m} 分', { m: Math.round(sec / 60) });
  const parts = [t('{label} {n} 手 {time}', { label: taskLabel(task.result), n: task.actions, time })];
  const c = task.compared;
  if (c?.median && task.result !== 'not-judged') {
    const d = Math.round(task.actions - c.median.actions);
    parts.push(t('できた回の真ん中より {d} 手', { d: d > 0 ? `+${d}` : String(d) }) + (c.slower ? t('（前より詰まった）') : ''));
  }
  if (c?.past.total) parts.push(t('前 {total} 回中 {done} 回できた', { total: c.past.total, done: c.past.done }));
  const out = [parts.join(t('・'))];
  if (task.note) out.push(t('理由: {note}', { note: task.note.split('\n')[0]! }));
  for (const s of task.stuck) out.push(t('詰まった所（{n} 手目）: {note}', { n: s.hand + 1, note: s.note.split('\n')[0]! }));
  if (task.impression) out.push(t('感想: {text}', { text: task.impression.replace(/\s+/g, ' ') }));
  return out;
}
