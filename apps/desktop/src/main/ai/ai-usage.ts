import fs from 'node:fs';
import path from 'node:path';

/**
 * AI を使った量（トークン）の記録。接続ごとに、呼び出し 1 回を 1 行で userData/ai-usage/<年-月>.jsonl に足していく。
 * 設定 → AI の接続 に「今日・7 日・今月」を出すため。金額は出さない（料金表を echo が持つと外れていくので、
 * 正しい金額は提供元の利用状況の画面で見てもらう）。
 *
 * input は入力の全部（キャッシュから読んだ分・書いた分を含む）。cacheRead / cacheWrite はその内訳。
 * electron に依存しない（node:test でそのまま走る）。
 */

export type UsageEntry = { at: string; connection: string; model: string; input: number; output: number; cacheRead?: number; cacheWrite?: number };

export type UsageTotals = { calls: number; input: number; output: number; cacheRead: number };

export type UsageSummary = { today: UsageTotals; week: UsageTotals; month: UsageTotals };

const empty = (): UsageTotals => ({ calls: 0, input: 0, output: 0, cacheRead: 0 });

/** 手元の時刻での年-月（ファイル名と「今月」の区切り） */
function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export class AiUsageLog {
  private readonly dir: string;
  private readonly now: () => Date;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.dir = dir;
    this.now = now;
  }

  record(connection: string, model: string, u: { input: number; output: number; cacheRead?: number; cacheWrite?: number }): void {
    const at = this.now();
    const e: UsageEntry = { at: at.toISOString(), connection, model, input: u.input, output: u.output };
    if (u.cacheRead) e.cacheRead = u.cacheRead;
    if (u.cacheWrite) e.cacheWrite = u.cacheWrite;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.appendFileSync(path.join(this.dir, `${monthKey(at)}.jsonl`), `${JSON.stringify(e)}\n`, 'utf8');
    } catch {
      // 書けなくても AI の呼び出しは止めない
    }
  }

  /** 接続ごとの今日（手元の 0 時から）・7 日（いまから 7×24 時間）・今月（手元の 1 日 0 時から） */
  summary(): Record<string, UsageSummary> {
    const now = this.now();
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekStart = now.getTime() - 7 * 24 * 60 * 60 * 1000;
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    // 7 日は先月にまたがることがある
    const files = [monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1)), monthKey(now)];
    const out: Record<string, UsageSummary> = {};
    for (const f of files) {
      let text = '';
      try {
        text = fs.readFileSync(path.join(this.dir, `${f}.jsonl`), 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        if (!line) continue;
        let e: UsageEntry;
        try {
          e = JSON.parse(line) as UsageEntry;
        } catch {
          continue;
        }
        const at = Date.parse(e.at);
        if (!e.connection || Number.isNaN(at)) continue;
        const s = (out[e.connection] ??= { today: empty(), week: empty(), month: empty() });
        const add = (tot: UsageTotals) => {
          tot.calls++;
          tot.input += e.input || 0;
          tot.output += e.output || 0;
          tot.cacheRead += e.cacheRead || 0;
        };
        if (at >= dayStart) add(s.today);
        if (at >= weekStart) add(s.week);
        if (at >= monthStart) add(s.month);
      }
    }
    return out;
  }
}
