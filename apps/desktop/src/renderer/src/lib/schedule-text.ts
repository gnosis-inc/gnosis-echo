/**
 * 時刻のきっかけの「いつ」を、人が選ぶ形（毎日・平日・曜日・数時間ごと＋時刻）と cron の間で行き来する。
 * 保存は cron のまま（main の時計が読む）。画面では cron を見せない。
 */

import { t } from './i18n.js';

export type When =
  | { kind: 'daily'; time: string }
  | { kind: 'weekdays'; time: string }
  | { kind: 'weekly'; days: number[]; time: string }
  | { kind: 'hourly'; every: number };

export const WEEKDAYS = [t('日'), t('月'), t('火'), t('水'), t('木'), t('金'), t('土')];
export const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12];

export const DEFAULT_WHEN: When = { kind: 'weekdays', time: '09:00' };

function hm(time: string): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!m) return [9, 0];
  return [Math.min(23, Number(m[1])), Math.min(59, Number(m[2]))];
}

/** 選んだ形を cron にする。曜日が 1 つも無ければ null */
export function toCron(w: When): string | null {
  if (w.kind === 'hourly') return w.every === 1 ? '0 * * * *' : `0 */${w.every} * * *`;
  const [h, m] = hm(w.time);
  if (w.kind === 'daily') return `${m} ${h} * * *`;
  if (w.kind === 'weekdays') return `${m} ${h} * * 1-5`;
  if (w.days.length === 0) return null;
  return `${m} ${h} * * ${[...w.days].sort((a, b) => a - b).join(',')}`;
}

/** この画面で作った形の cron なら選ぶ形に戻す。それ以外（手で書いた cron）は null */
export function fromCron(cron: string): When | null {
  const p = cron.trim().split(/\s+/);
  if (p.length !== 5 || p[2] !== '*' || p[3] !== '*') return null;
  const [min, hour, , , dow] = p;
  if (min === '0' && dow === '*') {
    if (hour === '*') return { kind: 'hourly', every: 1 };
    const step = /^\*\/(\d+)$/.exec(hour);
    if (step && HOUR_STEPS.includes(Number(step[1]))) return { kind: 'hourly', every: Number(step[1]) };
  }
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || Number(min) > 59 || Number(hour) > 23) return null;
  const time = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
  if (dow === '*') return { kind: 'daily', time };
  if (dow === '1-5') return { kind: 'weekdays', time };
  if (!/^[0-7](,[0-7])*$/.test(dow)) return null;
  const days = [...new Set(dow.split(',').map((d) => Number(d) % 7))].sort((a, b) => a - b);
  return { kind: 'weekly', days, time };
}

/** 一覧に出す言い方。「平日 9:00」「毎週 月・木 18:30」「3 時間ごと」。読めない cron はそのまま */
export function describeCron(cron: string): string {
  const w = fromCron(cron);
  if (!w) return cron;
  if (w.kind === 'hourly') return w.every === 1 ? t('1 時間ごと') : t('{n} 時間ごと', { n: w.every });
  const time = w.time.replace(/^0(\d)/, '$1');
  if (w.kind === 'daily') return t('毎日 {time}', { time });
  if (w.kind === 'weekdays') return t('平日 {time}', { time });
  return t('毎週 {days} {time}', { days: w.days.map((d) => WEEKDAYS[d]).join(t('・')), time });
}

/** 時刻の表示: 10/27(火) 09:00 */
export function formatAt(iso: string): string {
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]}) ${hh}:${mm}`;
}

/** 時刻のきっかけの 1 回に起きたこと（main の ScheduleOutcome と同じ形） */
export type Outcome = {
  due: string;
  at: string;
  times: number;
  waited?: boolean;
  error?: string;
  result?: { passed: number; failed: number; skipped: number; cancelled: boolean };
};

export type OutcomeText = {
  /** いつ: 「11/4(水) 09:10」「11/4(水) 03:00 の回を 09:10 に」「… からの 3 回を 09:10 に 1 回」 */
  when: string;
  /** 何が: 「成功 3・失敗 1」「実行できるテストがありません」「実行中」「終わりの記録なし」 */
  what: string;
  tone: 'ok' | 'ng' | 'muted';
};

/** 時刻どおりとみなす遅れ（時計は 20 秒おきに見るので、同じ分のうちは遅れでない） */
const ON_TIME_MS = 60_000;

/**
 * 時刻のきっかけの行に出す「実際に起きたこと」。決まった説明文は作らず、来ていた時刻・走らせた時刻・回数・結果だけを言う。
 * 一文はまるごと t() の雛形（英語で語順が変わるので、助詞を別々に訳さない）
 */
export function describeOutcome(last: Outcome, state: { running?: boolean; waiting?: 'login' | 'continue' | 'input' } = {}): OutcomeText {
  const due = new Date(last.due);
  const atDate = new Date(last.at);
  const sameDay = due.toDateString() === atDate.toDateString();
  const at = sameDay ? formatAt(last.at).replace(/^.*\) /, '') : formatAt(last.at);
  const dueText = formatAt(last.due);
  let when: string;
  if (last.times >= 2) {
    const count = last.times >= 1000 ? t('1000 回以上') : t('{n} 回', { n: last.times });
    when = last.waited
      ? t('{due} からの {count}を、空いてから {at} に 1 回', { due: dueText, count, at })
      : t('{due} からの {count}を {at} に 1 回', { due: dueText, count, at });
  } else if (atDate.getTime() - due.getTime() >= ON_TIME_MS) {
    when = last.waited ? t('{due} の回を、空いてから {at} に', { due: dueText, at }) : t('{due} の回を {at} に', { due: dueText, at });
  } else {
    when = formatAt(last.at);
  }

  if (last.error) return { when, what: last.error, tone: 'ng' };
  if (state.running) {
    const waiting = state.waiting === 'login' ? t('ログイン待ち') : state.waiting === 'continue' ? t('対応待ち') : state.waiting === 'input' ? t('入力待ち') : null;
    return { when, what: waiting ?? t('実行中'), tone: 'muted' };
  }
  const r = last.result;
  if (!r) return { when, what: t('終わりの記録なし'), tone: 'muted' };
  const what = r.cancelled
    ? t('中止：成功 {passed}・失敗 {failed}', { passed: r.passed, failed: r.failed })
    : r.skipped > 0
      ? t('成功 {passed}・失敗 {failed}・飛ばし {skipped}', { passed: r.passed, failed: r.failed, skipped: r.skipped })
      : t('成功 {passed}・失敗 {failed}', { passed: r.passed, failed: r.failed });
  return { when, what, tone: r.failed > 0 || r.cancelled ? 'ng' : r.passed > 0 ? 'ok' : 'muted' };
}
