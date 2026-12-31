import { autoKind, listChanges, type ChangeAuto } from './changes.ts';

export type BackgroundDeps = {
  /** 裏で確かめてよいテスト先（自動の確認が on で、いま開いていないもの） */
  targets: () => string[];
  /** 設定「自動で確かめる」（取り込み・手元のコミットを別々に） */
  auto: (root: string) => ChangeAuto;
  /** 席を外している（自動の確認は始めず、戻るまで待つ。人が頼んだ分は続ける） */
  absent: () => boolean;
  /** 人の作業（開いているテスト先の確認・テスト・会話）が動いていない */
  ready: () => boolean;
  /** 裏の持ち場。opened = そのテスト先の溜まった確認を並べる、idle = 持ち場で何も動いていない・待っていない */
  station: () => { opened: (root: string) => Promise<void>; idle: () => boolean } | undefined;
  /** 手を離すとき: 裏の確認が流しているテストを止める */
  cancelTests: () => void;
  /** 確かめるテスト先が替わった（左の欄の「作業中」の印） */
  changed: () => void;
};

/** 裏で進める仕事があるか: 前に頼まれて終わっていない確認か、開いていない間に見つけてまだ確かめていない変更（自動が入の種類だけ）。席を外している間は、人が頼んだ分だけ */
export function hasWork(root: string, auto: ChangeAuto, absent = false): boolean {
  try { return listChanges(root).some((c) => !c.superseded && (c.pending ? !(absent && c.pending.auto) : !absent && c.away && !c.run && auto[autoKind(c.label)])); } catch { return false; }
}

/**
 * 開いていないテスト先の AI の確認を裏で進める（#1750）。テスト先は 1 つずつ。人がそのテスト先を開いたら手を離し（release）、
 * 続きは開いた側が変更の行の pending から確かめる（#1701）。どのテスト先を確かめているかと、途中で替わったか（epoch）だけを持つ
 */
export class BackgroundReview {
  private at: string | null = null;
  private count = 0;
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly deps: BackgroundDeps;
  /** 終わったかを見る間隔（テストで短くする） */
  pollMs = 500;
  constructor(deps: BackgroundDeps) { this.deps = deps; }

  /** いま裏で確かめているテスト先。無ければ null */
  get root(): string | null { return this.at; }
  get epoch(): number { return this.count; }

  start(everyMs = 60_000): void {
    this.stop();
    void this.kick();
    this.timer = setInterval(() => void this.kick(), everyMs);
    this.timer.unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 仕事があれば進める。もう動いていれば、それを待つ */
  kick(): Promise<void> {
    this.running ??= this.round().catch(() => { /* 次の回でまた見る */ }).finally(() => { this.running = null; });
    return this.running;
  }

  /**
   * そのテスト先（省けば全部）から手を離す。確かめていなければ何もしない。裏の片付けは待たない
   * （途中の確認は裏が離すまで開いた側が待ち、確認項目を作っている途中の分は何も書かずに終わる）
   */
  release(root?: string): void {
    if (!this.at || (root !== undefined && this.at !== root)) return;
    this.leave();
    this.deps.cancelTests();
  }

  private leave(): void {
    if (!this.at) return;
    this.at = null;
    this.count++;
    this.deps.changed();
  }
  private async settled(until: () => boolean = () => false): Promise<void> {
    while (!until() && !(this.deps.station()?.idle() ?? true)) await new Promise((r) => setTimeout(r, this.pollMs));
  }

  private async round(): Promise<void> {
    for (const root of this.deps.targets()) {
      const station = this.deps.station();
      if (!station || !this.deps.ready()) return;
      // 前のテスト先の片付けを待つ間に、人が開いた・off にしたかもしれない
      if (!station.idle()) await this.settled();
      if (!this.deps.targets().includes(root) || !hasWork(root, this.deps.auto(root), this.deps.absent())) continue;
      this.at = root;
      const mine = ++this.count;
      this.deps.changed();
      const left = () => this.count !== mine;
      try {
        await station.opened(root);
        await this.settled(left);
      } finally {
        if (!left()) this.leave();
      }
    }
  }
}

/** 裏の確認が使うアカウント: ログインを保存してある最初のもの、無ければ登録してある最初のもの（既定で補われたものは除く）。どちらも無ければ undefined */
export function backgroundAccount(accounts: Array<{ id: string; implicit?: boolean }>, saved: (id: string) => boolean): string | undefined {
  return (accounts.find((a) => saved(a.id)) ?? accounts.find((a) => !a.implicit))?.id;
}

/**
 * 裏の確認が流しているテスト。実行はアプリに 1 つなので、人がテストを始めるときは止めて譲る。
 * 別のテスト先を自前の見えないブラウザで走るので、人の会話・ログイン・切り替えは止めない
 */
export class BackgroundTests {
  private running = false;
  private readonly deps: { busy: () => boolean; cancel: () => void; release: () => void };
  /** 止まったかを見る間隔（テストで短くする） */
  pollMs = 100;
  constructor(deps: { busy: () => boolean; cancel: () => void; release: () => void }) { this.deps = deps; }

  /** 人の作業を断る実行が動いているか */
  get blocksPeople(): boolean { return this.deps.busy() && !this.running; }
  /** 裏の確認のテストだけを止める（人が始めたテストは止めない） */
  cancel(): void { if (this.running) this.deps.cancel(); }
  async run<T>(work: () => Promise<T>): Promise<T> {
    this.running = true;
    try { return await work(); } finally { this.running = false; }
  }
  /** 人の実行に譲る: 裏の確認が手を離し、テストが止まるまで待つ。流していなければ null（続きは空いてから） */
  yield(): Promise<void> | null { return this.running ? this.stopped() : null; }
  private async stopped(): Promise<void> {
    this.deps.release();
    while (this.running) await new Promise((r) => setTimeout(r, this.pollMs));
  }
}

/** 裏の確認が使うタブの片付け。閉じるのは自分で開いたタブだけで、前からあった（人が開いた）その変更のタブは使っても閉じない */
export class BackgroundTabs {
  /** 自分で開いたタブ → アカウントのブラウザに開いたときの片付けの名前（自前のブラウザに開いたものは undefined） */
  private readonly own = new Map<string, string | undefined>();
  private readonly deps: { begin: (id: string) => void; end: (id: string) => void; endLease: (lease: string) => Promise<void> };
  constructor(deps: { begin: (id: string) => void; end: (id: string) => void; endLease: (lease: string) => Promise<void> }) { this.deps = deps; }

  opened(id: string, lease?: string): void { this.own.set(id, lease); }
  begin(id: string): void { if (this.own.has(id)) this.deps.begin(id); }
  async close(id: string): Promise<void> {
    if (!this.own.has(id)) return;
    const lease = this.own.get(id);
    this.own.delete(id);
    if (lease === undefined) this.deps.end(id);
    else await this.deps.endLease(lease);
  }
}
