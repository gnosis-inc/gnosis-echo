/**
 * 操作の時間計測: アプリの中のブラウザで、人が押した（クリック・キー）ところから、それで始まった通信が
 * 全部終わるまでを測る（純粋。main が手と CDP の Network.* の知らせを渡し、renderer が枠の下の列に出す）。
 * AI のチャットなら、送信を押してから流れてくる返事の最後までになる。
 *
 * - 押した知らせはページから IPC で来るので、押して出た要求の方が先に届くことがある。押す前 LEAD_MS に始まった要求も数える
 * - 押してから GRACE_MS 経ち、数えている要求が全部終わり、QUIET_MS 何も始まらなければ終わり。終わりの時刻は最後の要求が終わった時刻
 * - 通信が 1 つも無かった操作は残さない（測るものが無い）
 * - 数えている間に始まった要求も数える（返事のあとの読み直しまで含めて「終わるまで」）
 */
import { t } from './i18n';

export type ActionTiming = {
  id: string;
  /** 押した手の文（「送信」をクリックする など） */
  label: string;
  /** 始まり・終わり（ms、Date.now()） */
  start: number;
  end?: number;
  /** 最初の応答が届いた時刻（ms） */
  firstByte?: number;
  /** 数えた要求の数 */
  requests: number;
  /** まだ測っている */
  running: boolean;
};

export const TIMING_LEAD_MS = 1000;
export const TIMING_GRACE_MS = 1000;
export const TIMING_QUIET_MS = 500;
/** 残す数 */
export const TIMING_KEEP = 20;

/** claimed = 前の計測で数えた（次の計測の「押す前の要求」にしない） */
type Req = { key: string; start: number; firstByte?: number; end?: number; claimed?: boolean };

let timingSeq = 0;

export class ActionTimer {
  private recent: Req[] = [];
  private counted = new Map<string, Req>();
  private current: (ActionTiming & { begun: number; lastActivity: number }) | null = null;
  private done: ActionTiming[] = [];

  /** 人が押した。前の計測が続いていれば、そこまでで閉じる */
  begin(label: string, now: number): void {
    this.close(now);
    const from = now - TIMING_LEAD_MS;
    const lead = this.recent.filter((r) => r.start >= from && !r.claimed);
    const start = Math.min(now, ...lead.map((r) => r.start));
    this.current = { id: `m${++timingSeq}`, label, start, requests: 0, running: true, begun: now, lastActivity: now };
    this.counted = new Map();
    for (const r of lead) this.count(r);
  }

  requestStart(key: string, now: number): void {
    // 転送は同じ要求の続き
    if (this.recent.some((r) => r.key === key && r.end === undefined)) return;
    const r: Req = { key, start: now };
    this.recent.push(r);
    this.prune(now);
    if (this.current) {
      this.count(r);
      this.current.lastActivity = now;
    }
  }

  requestFirstByte(key: string, now: number): void {
    const r = this.find(key);
    if (!r || r.firstByte !== undefined) return;
    r.firstByte = now;
    if (this.current && this.counted.has(key) && (this.current.firstByte === undefined || now < this.current.firstByte)) this.current.firstByte = now;
  }

  requestEnd(key: string, now: number): void {
    const r = this.find(key);
    if (!r || r.end !== undefined) return;
    r.end = now;
    if (this.current && this.counted.has(key)) this.current.lastActivity = now;
  }

  /** 時間で終わりを見る。終わったら true */
  tick(now: number): boolean {
    const c = this.current;
    if (!c) return false;
    if (now - c.begun < TIMING_GRACE_MS) return false;
    if ([...this.counted.values()].some((r) => r.end === undefined)) return false;
    if (now - c.lastActivity < TIMING_QUIET_MS) return false;
    this.close(now);
    return true;
  }

  /** 人が「止める」を押した・タブが替わった。測っていたところまでで閉じる */
  stop(now: number): void {
    this.close(now);
  }

  clear(): void {
    this.current = null;
    this.counted = new Map();
    this.done = [];
  }

  get running(): boolean {
    return this.current !== null;
  }

  /** 新しい順。測っている最中のものが先頭 */
  list(): ActionTiming[] {
    const c = this.current;
    const head: ActionTiming[] = c && c.requests > 0 ? [{ id: c.id, label: c.label, start: c.start, ...(c.firstByte !== undefined ? { firstByte: c.firstByte } : {}), requests: c.requests, running: true }] : [];
    return [...head, ...this.done];
  }

  private count(r: Req): void {
    const c = this.current;
    if (!c || this.counted.has(r.key)) return;
    r.claimed = true;
    this.counted.set(r.key, r);
    c.requests += 1;
    if (r.firstByte !== undefined && (c.firstByte === undefined || r.firstByte < c.firstByte)) c.firstByte = r.firstByte;
  }

  private close(now: number): void {
    const c = this.current;
    this.current = null;
    if (!c || c.requests === 0) return;
    const reqs = [...this.counted.values()];
    const ends = reqs.map((r) => r.end ?? now);
    const t: ActionTiming = { id: c.id, label: c.label, start: c.start, end: Math.max(...ends), ...(c.firstByte !== undefined ? { firstByte: c.firstByte } : {}), requests: c.requests, running: false };
    this.done = [t, ...this.done].slice(0, TIMING_KEEP);
    this.counted = new Map();
  }

  private find(key: string): Req | undefined {
    for (let i = this.recent.length - 1; i >= 0; i--) if (this.recent[i].key === key) return this.recent[i];
    return undefined;
  }

  /** 終わって LEAD_MS 以上経った要求は捨てる（数えている要求は計測の側で持つ） */
  private prune(now: number): void {
    const from = now - TIMING_LEAD_MS;
    this.recent = this.recent.filter((r) => r.end === undefined || r.end >= from || r.start >= from);
  }
}

/** 時間の文: 120 ms・4.2 秒・1 分 5 秒 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return t('{n} 秒', { n: (ms / 1000).toFixed(ms < 10_000 ? 1 : 0) });
  const s = Math.round(ms / 1000);
  return t('{m} 分 {s} 秒', { m: Math.floor(s / 60), s: s % 60 });
}

/** 計測の長さ（測っている最中は now まで） */
export function timingMs(t: ActionTiming, now: number): number {
  return (t.end ?? now) - t.start;
}
