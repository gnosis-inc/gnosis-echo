/**
 * 通信速度: アプリの中のブラウザが受け取ったバイト数から、いまの下りの速さを出す（純粋。main が CDP の
 * Network.dataReceived を足し、1 秒ごとに読む）。通信が止まったら「直前の速さ」（最後の通信の山の高さ）を残す。
 */
export type NetSpeed = {
  /** いまの下り（byte/秒）。直近の窓の平均。通信が無ければ 0 */
  bps: number;
  /** 直前の通信の山の高さ（byte/秒）。まだ一度も無ければ 0 */
  last: number;
};

export class RateMeter {
  private samples: Array<{ t: number; bytes: number }> = [];
  private peak = 0;
  private last = 0;
  private wasActive = false;
  private readonly windowMs: number;

  constructor(windowMs = 2000) {
    this.windowMs = windowMs;
  }

  add(bytes: number, now: number): void {
    if (bytes > 0) this.samples.push({ t: now, bytes });
  }

  read(now: number): NetSpeed {
    const from = now - this.windowMs;
    while (this.samples.length > 0 && this.samples[0].t < from) this.samples.shift();
    const sum = this.samples.reduce((a, s) => a + s.bytes, 0);
    const bps = Math.round(sum / (this.windowMs / 1000));
    if (bps > 0) {
      // 新しい山の始まりなら測り直す
      this.peak = this.wasActive ? Math.max(this.peak, bps) : bps;
      this.last = this.peak;
    }
    this.wasActive = bps > 0;
    return { bps, last: this.last };
  }
}

/** 速さの文（↓ は付けない）: 0 B/s・850 B/s・12 KB/s・1.2 MB/s */
export function formatRate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  if (bps < 1000) return `${Math.round(bps)} B/s`;
  if (bps < 1_000_000) return `${bps < 10_000 ? (bps / 1000).toFixed(1) : Math.round(bps / 1000)} KB/s`;
  return `${(bps / 1_000_000).toFixed(bps < 10_000_000 ? 1 : 0)} MB/s`;
}
