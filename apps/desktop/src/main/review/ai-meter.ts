import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * AI の確認 1 件が使ったトークンを数える。確認を始める所を run で包むと、その中（後から続く分も）で呼んだ AI の量だけを鍵ごとに足す。
 * 同時に動いている会話などの分は混ざらない
 */
export class AiMeter {
  private readonly scope = new AsyncLocalStorage<string>();
  private readonly sums = new Map<string, number>();
  run<T>(key: string, work: () => T): T { return this.scope.run(key, work); }
  /** AI を 1 回呼び終えた。確認の中でなければ数えない */
  add(u: { input: number; output: number }): void {
    const key = this.scope.getStore();
    if (key) this.sums.set(key, (this.sums.get(key) ?? 0) + (u.input || 0) + (u.output || 0));
  }
  /** たまった分を取り出す（次は 0 から） */
  take(key: string): number {
    const n = this.sums.get(key) ?? 0;
    this.sums.delete(key);
    return n;
  }
}
