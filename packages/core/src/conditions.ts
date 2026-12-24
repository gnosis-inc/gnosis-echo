/**
 * 条件のふり: アプリの中のブラウザで、位置情報・回線・タイムゾーン・言語・時刻を偽る（QA の「どんな条件で」）。
 * ここは選択肢と見せ方と、時刻をずらすスクリプトだけ（純粋）。当てるのは main（CDP の Emulation / Network）。
 */
import { t } from './i18n';

export type GeoPreset = { id: string; label: string; latitude: number; longitude: number };
export type NetworkPreset = { id: string; label: string; offline: boolean; latencyMs: number; downKbps: number; upKbps: number };

export const GEO_PRESETS: readonly GeoPreset[] = [
  { id: 'tokyo', label: t('東京'), latitude: 35.6812, longitude: 139.7671 },
  { id: 'osaka', label: t('大阪'), latitude: 34.7024, longitude: 135.4959 },
  { id: 'sapporo', label: t('札幌'), latitude: 43.0686, longitude: 141.3508 },
  { id: 'newyork', label: t('ニューヨーク'), latitude: 40.7128, longitude: -74.006 },
  { id: 'london', label: t('ロンドン'), latitude: 51.5074, longitude: -0.1278 },
];

/** 回線の速さ（速い順）。kbps は下り・上りの上限、latencyMs は 1 往復に足す遅れ */
export const NETWORK_PRESETS: readonly NetworkPreset[] = [
  { id: '4g', label: '4G', offline: false, latencyMs: 60, downKbps: 9000, upKbps: 1500 },
  { id: 'fast3g', label: t('速い 3G'), offline: false, latencyMs: 150, downKbps: 1600, upKbps: 750 },
  { id: 'slow3g', label: t('遅い 3G'), offline: false, latencyMs: 400, downKbps: 400, upKbps: 400 },
  { id: '2g', label: '2G', offline: false, latencyMs: 800, downKbps: 250, upKbps: 50 },
  { id: 'offline', label: t('オフライン'), offline: true, latencyMs: 0, downKbps: 0, upKbps: 0 },
];

export const TIMEZONE_PRESETS: readonly string[] = ['Asia/Tokyo', 'UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Australia/Sydney'];
export const LOCALE_PRESETS: readonly string[] = ['ja-JP', 'en-US', 'en-GB', 'zh-CN', 'ko-KR'];

/** 時刻のずらし方（いまから） */
export type ClockShift = { id: string; label: string; ms: number };
const DAY = 24 * 60 * 60 * 1000;
export const CLOCK_SHIFTS: readonly ClockShift[] = [
  { id: 'h1', label: t('1 時間後'), ms: 60 * 60 * 1000 },
  { id: 'd1', label: t('1 日後'), ms: DAY },
  { id: 'd7', label: t('7 日後'), ms: 7 * DAY },
  { id: 'd30', label: t('30 日後'), ms: 30 * DAY },
  { id: 'd365', label: t('1 年後'), ms: 365 * DAY },
  { id: 'back1', label: t('1 日前'), ms: -DAY },
];

export type Conditions = {
  geo?: string;
  network?: string;
  timezone?: string;
  locale?: string;
  /** 本当の時刻に足す ms（0 や undefined で無し） */
  clockShiftMs?: number;
};

export function hasConditions(c: Conditions | null | undefined): boolean {
  return Boolean(c && (c.geo || c.network || c.timezone || c.locale || c.clockShiftMs));
}

export function geoPreset(id: string | undefined): GeoPreset | null {
  return GEO_PRESETS.find((g) => g.id === id) ?? null;
}

export function networkPreset(id: string | undefined): NetworkPreset | null {
  return NETWORK_PRESETS.find((n) => n.id === id) ?? null;
}

/** 枠の下に出す短い札の文 */
export function describeConditions(c: Conditions | null | undefined): string[] {
  if (!c) return [];
  const out: string[] = [];
  const g = geoPreset(c.geo);
  if (g) out.push(t('位置: {v}', { v: g.label }));
  const n = networkPreset(c.network);
  if (n) out.push(t('回線: {v}', { v: n.label }));
  if (c.timezone) out.push(t('時間帯: {v}', { v: c.timezone }));
  if (c.locale) out.push(t('言語: {v}', { v: c.locale }));
  if (c.clockShiftMs) {
    const s = CLOCK_SHIFTS.find((x) => x.ms === c.clockShiftMs);
    out.push(t('時刻: {v}', { v: s ? s.label : t('{n} 分', { n: `${c.clockShiftMs > 0 ? '+' : ''}${Math.round(c.clockShiftMs / 60000)}` }) }));
  }
  return out;
}

/**
 * ページの Date を shiftMs だけずらす（新しい文書ごとに最初に動かす）。時計は止めずに進む。
 * Date.now / new Date() / Date() を差し替え、引数つきの new Date(...) はそのまま
 */
export function clockShiftScript(shiftMs: number): string {
  const ms = Math.round(shiftMs);
  return `(() => {
  const shift = ${ms};
  if (!shift || window.__echoClockShift === shift) return;
  const Real = window.__echoRealDate || Date;
  window.__echoRealDate = Real;
  window.__echoClockShift = shift;
  const now = () => Real.now() + shift;
  const Shifted = function Date(...args) {
    if (!(this instanceof Shifted)) return new Real(now()).toString();
    return args.length === 0 ? new Real(now()) : new Real(...args);
  };
  Shifted.prototype = Real.prototype;
  Shifted.now = now;
  Shifted.parse = Real.parse;
  Shifted.UTC = Real.UTC;
  Object.defineProperty(Shifted, 'name', { value: 'Date' });
  window.Date = Shifted;
})();`;
}
