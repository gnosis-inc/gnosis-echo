import { t } from './i18n.js';

/** 必ず終わるまでの時間があるもの（探検・移し替え）の進み具合。main の AiLimit と同じ形に、終わった時刻を足したもの */
export type Usage = { count?: string; startedAt: string; limitMs: number; endedAt?: string };

/** 経過を 分:秒 に */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * 「12 画面 · 3:12 / 最長 9:00 · AI 0 トークン」（#1669）。終わったら、かかった時間で止まる。
 * 探検も移し替えも決まった手順で押すだけで AI を呼ばないので、使ったトークンはいつも 0
 */
export function usageText(u: Usage, now: number): string {
  const ms = (u.endedAt ? Date.parse(u.endedAt) : now) - Date.parse(u.startedAt);
  const time = t('{time} / 最長 {max}', { time: clock(ms), max: clock(u.limitMs) });
  return [u.count, time, t('AI {n} トークン', { n: 0 })].filter(Boolean).join(' · ');
}
