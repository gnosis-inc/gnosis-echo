import { t } from '../i18n.ts';

type Entry = { key: string; working: boolean; stop: boolean; wake: () => void };

/** 並んでいる間に人が止めた（失敗ではない） */
export class TurnCancelled extends Error {}

/**
 * AI の確認の順番待ち（#1559）。AI の確認は同時に 1 件だけ動かす: 同じログインとデータを使う確認を並べると、片方の操作がもう片方のデグレに見える。
 * 動いている間に頼まれたものは断らずに並べ、前が終わったら頼まれた順に始める。列はメモリだけに持つ（アプリを閉じたら消える）
 */
export class ReviewTurns {
  private line: Entry[] = [];
  private readonly busy: () => boolean;
  /** 空いたかを見る間隔（テストで短くする） */
  pollMs = 500;
  /** busy = ほかの AI・テストが動いていて、まだ始められない */
  constructor(busy: () => boolean) { this.busy = busy; }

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
   * 順番が来たら work を始める（空いていればその場で）。work が返るまで次は始めない。
   * check = 待っている間に見る。投げたら（テスト先が替わった等）待つのをやめて、そのまま投げる
   */
  async take<T>(key: string, work: () => Promise<T>, check?: () => void): Promise<T> {
    if (this.line.some((x) => x.key === key)) throw new Error(t('この確認はもう順番を待っています'));
    const entry: Entry = { key, working: false, stop: false, wake: () => { /* まだ待っていない */ } };
    this.line.push(entry);
    try {
      while (this.line[0] !== entry || this.busy()) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.pollMs);
          entry.wake = () => { clearTimeout(timer); resolve(); };
        });
        if (entry.stop) throw new TurnCancelled(t('自動確認を停止しました'));
        check?.();
      }
      entry.working = true;
      return await work();
    } finally { this.line = this.line.filter((x) => x !== entry); }
  }
}
