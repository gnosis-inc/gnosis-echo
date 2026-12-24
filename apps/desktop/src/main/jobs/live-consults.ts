import type { LoginInput } from '@gnosis-echo/core';
import type { ExploreSession } from '../browser/explore-session.ts';

/**
 * 相談のあいだ開いたまま待っている仕事のブラウザ。
 *
 * 相談は「いまの画面でこれが分からない」を、その画面を echo の中に映して見せながらする。利用者はその場で操作もできる。
 * 待っている仕事は席を返すので（他の仕事は止めない）、開いたままのブラウザが増えすぎないように:
 * - 開いたまま待つのは max 件まで。超えたら古いものから閉じる
 * - idleMs のあいだ答えが無ければ閉じる
 * 閉じた相談に答えが来たら、仕事の側で開き直して下書きを再生してから続ける（履歴は残っているのでやり直しにはならない）。
 * electron に依存しない。
 */

type Entry = {
  session: ExploreSession;
  since: number;
  timer: NodeJS.Timeout;
  /** 閉じたことを仕事に知らせる */
  evicted: () => void;
  watching: boolean;
};

export type LiveConsultsOptions = {
  max: number;
  idleMs: number;
  /** 映している画面の 1 コマを renderer へ */
  emitFrame: (jobId: string, frame: { data: string; width: number; height: number }) => void;
  /** 閉じた（上限・時間切れ）ことを renderer へ（相談の「映す」を消す） */
  changed: () => void;
};

export class LiveConsults {
  private readonly open = new Map<string, Entry>();
  private readonly opts: LiveConsultsOptions;

  constructor(opts: LiveConsultsOptions) {
    this.opts = opts;
  }

  has(jobId: string): boolean {
    return this.open.has(jobId);
  }

  /** 相談を出した仕事のブラウザを預かる。多すぎれば古いものから閉じる */
  add(jobId: string, session: ExploreSession, evicted: () => void): void {
    this.remove(jobId);
    const timer = setTimeout(() => this.evict(jobId), this.opts.idleMs);
    timer.unref?.();
    session.waitingForHuman(true);
    this.open.set(jobId, { session, since: Date.now(), timer, evicted, watching: false });
    while (this.open.size > this.opts.max) {
      const oldest = [...this.open.entries()].filter(([, e]) => !e.watching).sort((a, b) => a[1].since - b[1].since)[0];
      if (!oldest) break;
      this.evict(oldest[0]);
    }
  }

  /** 答えが来た・仕事が終わった。ブラウザは仕事が使い続けるので閉じない */
  remove(jobId: string): void {
    const e = this.open.get(jobId);
    if (!e) return;
    clearTimeout(e.timer);
    e.session.waitingForHuman(false);
    if (e.watching) void e.session.watchFrames('consult', null).catch(() => undefined);
    this.open.delete(jobId);
  }

  private evict(jobId: string): void {
    const e = this.open.get(jobId);
    if (!e) return;
    this.remove(jobId);
    e.session.close();
    e.evicted();
    this.opts.changed();
  }

  /** 利用者が相談の画面を開いた・閉じた（映すのはその間だけ） */
  async watch(jobId: string, on: boolean): Promise<boolean> {
    const e = this.open.get(jobId);
    if (!e) return false;
    e.watching = on;
    // 見ている間は時間切れにしない。閉じたらまた数え直す
    clearTimeout(e.timer);
    if (!on) {
      e.timer = setTimeout(() => this.evict(jobId), this.opts.idleMs);
      e.timer.unref?.();
    }
    await e.session.watchFrames('consult', on ? (f) => this.opts.emitFrame(jobId, f) : null);
    return true;
  }

  input(jobId: string, input: LoginInput): void {
    this.open.get(jobId)?.session.input(input);
  }

  /** プロジェクトを閉じる時: 全部閉じる */
  closeAll(): void {
    for (const id of [...this.open.keys()]) this.evict(id);
  }
}
