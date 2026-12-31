import type { FetchOutcome } from '@gnosis-echo/core';

/** 取得の中身（テストで差し替える） */
export type FetchFn = (root: string) => Promise<FetchOutcome | null>;

export type RemoteWatchState = {
  /** 直近の取得の結果（ロックが重なった回は前の結果のまま） */
  last: FetchOutcome | null;
  /** 最後に取得できた時刻（このアプリが取れたもの） */
  lastOkAt: string | null;
  /** 取得中か */
  fetching: boolean;
  /** 認証で失敗したので、人が「もう一度」を押すまで自動の取得を休んでいる */
  paused: boolean;
};

/**
 * 開いているテスト先のリモートを、開いたときと決まった間隔で裏から取得する（#989）。
 * 画面の部品ではなくアプリ本体が持つ（git タブを開いていなくても遅れが分かるように）。
 *
 * - 同時には 1 本だけ（重なった呼び出しは走っている回を待つ）
 * - 認証の失敗が続くと鍵の確認やサーバーの失敗が積み上がるので、人が「もう一度」を押すまで自動では休む
 * - 結果が変わるたびに onChange（画面に知らせる）
 */
export class RemoteWatch {
  private root: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<FetchOutcome | null> | null = null;
  private gen = 0;
  private state: RemoteWatchState = { last: null, lastOkAt: null, fetching: false, paused: false };
  private readonly fetchFn: FetchFn;
  private readonly onChange: (root: string) => void;
  private readonly intervalMs: number;

  constructor(fetchFn: FetchFn, onChange: (root: string) => void, intervalMs = 5 * 60_000) {
    this.fetchFn = fetchFn;
    this.onChange = onChange;
    this.intervalMs = intervalMs;
  }

  get current(): RemoteWatchState {
    return { ...this.state };
  }

  /** テスト先を替えたら呼ぶ（null で止める）。開いた直後に 1 回取得する。auto = false（git の追跡が切）なら、人が押したときだけ取得する */
  watch(root: string | null, auto = true): void {
    this.close();
    this.root = root;
    if (!root || !auto) return;
    void this.fetch();
    this.timer = setInterval(() => {
      if (!this.state.paused) void this.fetch();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.root = null;
    this.running = null;
    this.gen++;
    this.state = { last: null, lastOkAt: null, fetching: false, paused: false };
  }

  /** 取得する。manual（人の「もう一度」・fetch のボタン）なら休みを解く */
  fetch(opts: { manual?: boolean } = {}): Promise<FetchOutcome | null> {
    const root = this.root;
    if (!root) return Promise.resolve(null);
    if (opts.manual) this.state.paused = false;
    if (this.running) return this.running;
    const gen = this.gen;
    this.state.fetching = true;
    this.onChange(root);
    const p = this.fetchFn(root)
      .catch((): FetchOutcome | null => null)
      .then((outcome) => {
        if (gen !== this.gen) return outcome;
        this.running = null;
        this.state.fetching = false;
        // ロックが重なった回（ok: null）は失敗として見せない。前の結果のまま次の回に回す
        if (outcome && outcome.ok !== null) {
          this.state.last = outcome;
          if (outcome.ok) this.state.lastOkAt = outcome.at;
          this.state.paused = outcome.ok === false && outcome.failure?.kind === 'auth';
        }
        this.onChange(root);
        return outcome;
      });
    this.running = p;
    return p;
  }
}
