import { t } from '../i18n.ts';

type Entry = { key: string; working: boolean; /** 動いている数（running）の側に数えられるようになった */ claimed: boolean; stop: boolean; wake: () => void };

/** 並んでいる間に人が止めた（失敗ではない） */
export class TurnCancelled extends Error {}

/** 同時に動かす AI の確認の数（#1701）。増やすほど、開いておくページ（PC の重さ）と、同じ時間に使う AI の量が増える */
export const REVIEW_LANES = 3;

/**
 * AI の確認の順番待ち（#1559）。同時に動かすのは limit 件まで（互いの操作が混ざらない分け方は data-gate.ts）。
 * いっぱいの間に頼まれたものは断らずに並べ、空いたら頼まれた順に始める。列はメモリだけに持つ（変更の確認は、変更の行の pending から並べ直す）
 */
export class ReviewTurns {
  private line: Entry[] = [];
  private readonly busy: () => boolean;
  private readonly limit: number;
  private readonly running: () => number;
  /** 空いたかを見る間隔（テストで短くする） */
  pollMs = 500;
  /** busy = ほかの AI・テストが動いていて、まだ始められない。running = いま動いている確認の数 */
  constructor(busy: () => boolean, limit = 1, running: () => number = () => 0) { this.busy = busy; this.limit = limit; this.running = running; }

  /** 次に始めてよいか: 並んでいる中で先頭で、動いている確認と始めている最中のものを合わせて上限に届いていない */
  private free(entry: Entry): boolean {
    return this.line.find((x) => !x.working) === entry && !this.busy()
      && this.running() + this.line.filter((x) => x.working && !x.claimed).length < this.limit;
  }

  /** 並んでいて、まだ始まっていない */
  waiting(key: string): boolean { return this.line.some((x) => x.key === key && !x.working); }

  /** 並んでいるか、順番が来て始めている最中 */
  has(key: string): boolean { return this.line.some((x) => x.key === key); }

  /** 並んでいるものを列から外す。動いている確認には触らない。並んでいなければ false */
  cancel(key: string): boolean {
    const entry = this.line.find((x) => x.key === key && !x.working);
    if (!entry) return false;
    entry.stop = true;
    entry.wake();
    this.line = this.line.filter((x) => x !== entry);
    return true;
  }

  /**
   * 順番が来たら work を始める（空いていればその場で）。work の間は 1 件と数える。claimed を呼ぶと、そこからは running の側で数える（二重に数えない）。
   * check = 待っている間に見る。投げたら（テスト先が替わった等）待つのをやめて、そのまま投げる
   */
  async take<T>(key: string, work: (claimed: () => void) => Promise<T>, check?: () => void): Promise<T> {
    if (this.line.some((x) => x.key === key)) throw new Error(t('この確認はもう順番を待っています'));
    const entry: Entry = { key, working: false, claimed: false, stop: false, wake: () => { /* まだ待っていない */ } };
    this.line.push(entry);
    try {
      while (!this.free(entry)) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.pollMs);
          entry.wake = () => { clearTimeout(timer); resolve(); };
        });
        if (entry.stop) throw new TurnCancelled(t('自動確認を停止しました'));
        check?.();
      }
      entry.working = true;
      return await work(() => { entry.claimed = true; });
    } finally { this.line = this.line.filter((x) => x !== entry); }
  }
}
