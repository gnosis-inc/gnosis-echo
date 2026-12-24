/**
 * cron の書き方（分 時 日 月 曜日 の 5 つ）の読み取りと、次に来る時刻。アプリ内の時刻のきっかけが使う。
 * 時刻はこの PC の時間帯で数える。DOM にも Node にも依存しない（renderer でも次回を出す）。
 *
 * 書けるもの: `*` / 数 / `a-b` / `*\/n` / `a-b/n` / それらの `,` 区切り。曜日は 0〜7（0 と 7 が日曜）。
 * 日と曜日の両方を絞ったときは、どちらかに合えば走る（cron と同じ）。
 */
import { t, tc } from './i18n';


export type Cron = {
  minute: Set<number>;
  hour: Set<number>;
  day: Set<number>;
  month: Set<number>;
  weekday: Set<number>;
  /** 日を絞っている（`*` でない） */
  dayRestricted: boolean;
  /** 曜日を絞っている（`*` でない） */
  weekdayRestricted: boolean;
};

const FIELDS: Array<{ name: string; min: number; max: number }> = [
  { name: tc('cron', '分'), min: 0, max: 59 },
  { name: tc('cron', '時'), min: 0, max: 23 },
  { name: tc('cron', '日'), min: 1, max: 31 },
  { name: tc('cron', '月'), min: 1, max: 12 },
  { name: tc('cron', '曜日'), min: 0, max: 7 },
];

function parseField(text: string, f: { name: string; min: number; max: number }): Set<number> {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(t('{field}「{part}」が読めません', { field: f.name, part }));
    let lo = f.min;
    let hi = f.max;
    if (m[2] !== undefined) {
      lo = Number(m[2]);
      // 「5/15」は 5 から最後まで 15 おき（cron と同じ）
      hi = m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? f.max : lo;
    }
    const step = m[4] !== undefined ? Number(m[4]) : 1;
    if (lo < f.min || hi > f.max || lo > hi) throw new Error(t('{field}「{part}」は {min}〜{max} で書きます', { field: f.name, part, min: f.min, max: f.max }));
    if (step < 1) throw new Error(t('{field}「{part}」の間隔は 1 以上で書きます', { field: f.name, part }));
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** cron の 5 つの欄を読む。読めなければ理由つきで throw */
export function parseCron(expr: string): Cron {
  const parts = expr.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw new Error(t('分 時 日 月 曜日 の 5 つを空白で区切って書きます'));
  const [minute, hour, day, month, weekday] = parts.map((p, i) => parseField(p, FIELDS[i]));
  if (weekday.has(7)) {
    weekday.delete(7);
    weekday.add(0);
  }
  return {
    minute,
    hour,
    day,
    month,
    weekday,
    dayRestricted: !parts[2].startsWith('*'),
    weekdayRestricted: !parts[4].startsWith('*'),
  };
}

function dayMatches(c: Cron, d: Date): boolean {
  const byDay = c.day.has(d.getDate());
  const byWeekday = c.weekday.has(d.getDay());
  if (c.dayRestricted && c.weekdayRestricted) return byDay || byWeekday;
  if (c.dayRestricted) return byDay;
  if (c.weekdayRestricted) return byWeekday;
  return true;
}

/**
 * after より後（同じ分は含まない）で最初に来る時刻。5 年先まで来なければ null（2 月 30 日など）。
 */
export function nextCronTime(cron: Cron, after: Date): Date | null {
  const t = new Date(after.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  const limit = after.getTime() + 5 * 366 * 24 * 60 * 60_000;
  while (t.getTime() <= limit) {
    if (!cron.month.has(t.getMonth() + 1)) {
      t.setMonth(t.getMonth() + 1, 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(cron, t)) {
      t.setDate(t.getDate() + 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!cron.hour.has(t.getHours())) {
      t.setHours(t.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!cron.minute.has(t.getMinutes())) {
      t.setMinutes(t.getMinutes() + 1, 0, 0);
      continue;
    }
    return t;
  }
  return null;
}

/** 書き方の検査と次回。読めなければ error、来なければ next は null */
export function cronPreview(expr: string, after: Date = new Date()): { next: Date | null; error?: undefined } | { next: null; error: string } {
  try {
    return { next: nextCronTime(parseCron(expr), after) };
  } catch (e) {
    return { next: null, error: e instanceof Error ? e.message : String(e) };
  }
}
