import { t, tc } from '../i18n.ts';

/**
 * AI が裏で動かしているブラウザの帳簿（echo-browser の左の欄「AI」に出す）。
 *
 * - 探検・会話の仕事・作ったテストの確かめ・会話の画面読み・遷移図の移し替え・テストの実行が、ブラウザを開くたびに登録する
 * - 1 行 = 1 つの鍵（仕事なら仕事 1 件）。同じ鍵で開き直したら同じ行に続けて積む（アカウントを替えた・閉じて開き直した）
 * - 行は AI がした操作の列（押した・入れた・読んだと、その結果）を持つ。保存はしない
 * - 画面は人が見ている行だけ映す（watch。持ち主の映す口を呼ぶ）。届いたコマは見ている行の分だけ流す
 * - 終わった行は人が閉じるまで残す（古いものから KEEP_ENDED を超えた分は落とす）
 * electron に依存しない。
 */

export type AiBrowserKind = 'explore' | 'job' | 'check' | 'look' | 'import' | 'run';

/** 結果の色分け: new = 新しく見つけた / ok = 通った / fail = 止まった / skip = 飛ばした / same = 変わらなかった */
export type AiOpKind = 'new' | 'known' | 'ok' | 'fail' | 'skip' | 'same';
/** human = テストの途中で人が操作した手（結果を待たない行） */
export type AiOp = { at?: string; label: string; result?: string; kind?: AiOpKind; human?: true };

export type AiBrowserView = {
  id: string;
  kind: AiBrowserKind;
  title: string;
  /** 誰として（アカウント id） */
  account?: string;
  /** どの端末で。無ければ主の端末 */
  device?: string;
  /** どのテスト先で動いているか（左の欄は今のテスト先のものだけ出す）。無ければどのテスト先でも出す */
  project?: string;
  /** echo のタブで動いているならそのタブ（左の欄ではタブの行がこの行を兼ねる） */
  tabId?: string;
  /** 今操作しているブラウザの借り主。そのタブが開いた別窓も同じ借り主で、今操作している側として出す */
  lease?: string;
  running: boolean;
  /** 人の手を待っている（相談・ログイン） */
  waiting?: boolean;
  /** 画面を映せるか（移し替えのように映す口が無いものは false） */
  canWatch: boolean;
  /** 仕事なら仕事の id（相談の画面につなぐ） */
  jobId?: string;
  startedAt: string;
  ops: AiOp[];
  /** 見つけた画面の数など、頭に出す数（探検） */
  count?: string;
  /** 必ず終わるまでの時間があるもの（探検・移し替え）。始めた時刻と上限。どちらも AI を呼ばない */
  limit?: AiLimit;
  /** 終わった時刻 */
  endedAt?: string;
};

export type AiLimit = { startedAt: string; ms: number };

export type AiFrame = { data: string; width: number; height: number };

export type AiBrowserInput = {
  key: string;
  kind: AiBrowserKind;
  title: string;
  account?: string;
  device?: string;
  /** 無ければ開いた時のテスト先（currentProject） */
  project?: string;
  tabId?: string;
  jobId?: string;
  limit?: AiLimit;
  /** 人が見ている間だけ映す（on/off）。無ければ映せない */
  watch?: (on: boolean) => void | Promise<void>;
};

const KEEP_OPS = 300;
const KEEP_ENDED = 8;

/** handles = いま開いているブラウザ（同じ鍵で同時に開くこともある）ごとの映す口 */
type Entry = AiBrowserView & { handles: Map<number, ((on: boolean) => void | Promise<void>) | undefined>; seq: number };

export class AiBrowserHandle {
  private readonly book: AiBrowsers;
  readonly id: string;
  private readonly n: number;

  constructor(book: AiBrowsers, id: string, n: number) {
    this.book = book;
    this.id = id;
    this.n = n;
  }

  /** このブラウザで操作している（1 件の仕事が複数のアカウントのタブを持つとき、行が指すのは今操作しているタブ） */
  using(where: { tabId?: string; lease?: string; account?: string }): void {
    this.book.mutate(this.id, (e) => {
      if (where.tabId) e.tabId = where.tabId;
      if (where.lease) e.lease = where.lease;
      if (where.account) e.account = where.account;
    });
  }

  /** これからする操作を 1 行足す（結果は settle で） */
  op(label: string, at?: string): void {
    this.book.mutate(this.id, (e) => {
      const prev = e.ops[e.ops.length - 1];
      if (prev && !prev.result) prev.result = '…';
      e.ops.push({ label, ...(at ? { at } : {}) });
      if (e.ops.length > KEEP_OPS) e.ops.splice(0, e.ops.length - KEEP_OPS);
    });
  }

  /** いちばん新しい行に結果を入れる */
  settle(result: string, kind?: AiOpKind): void {
    this.book.mutate(this.id, (e) => {
      const last = e.ops[e.ops.length - 1];
      if (!last) return;
      last.result = result;
      if (kind) last.kind = kind;
    });
  }

  /** 結果つきの行をまとめて足す（手を何本も走らせた後） */
  push(ops: AiOp[]): void {
    if (ops.length === 0) return;
    this.book.mutate(this.id, (e) => {
      e.ops.push(...ops);
      if (e.ops.length > KEEP_OPS) e.ops.splice(0, e.ops.length - KEEP_OPS);
    });
  }

  /** 結果待ちの行（いま走っている手）の手前に行を挟む（テストの途中で人が操作した手。結果は待っている行に付けたまま） */
  interject(ops: AiOp[]): void {
    if (ops.length === 0) return;
    ops = ops.map((o) => ({ ...o, human: true as const }));
    this.book.mutate(this.id, (e) => {
      const last = e.ops[e.ops.length - 1];
      if (last && !last.result && !last.human) e.ops.splice(e.ops.length - 1, 0, ...ops);
      else e.ops.push(...ops);
      if (e.ops.length > KEEP_OPS) e.ops.splice(0, e.ops.length - KEEP_OPS);
    });
  }

  /** 最後の n 行に結果を入れる（push で先に並べた手の結果） */
  settleLast(results: Array<{ result: string; kind?: AiOpKind }>): void {
    this.book.mutate(this.id, (e) => {
      const from = e.ops.length - results.length;
      results.forEach((r, i) => {
        const o = e.ops[from + i];
        if (!o) return;
        o.result = r.result;
        if (r.kind) o.kind = r.kind;
      });
    });
  }

  /** 列ごと入れ替える（探検は自分で列を組み立てる） */
  setOps(ops: AiOp[], count?: string): void {
    this.book.mutate(this.id, (e) => {
      e.ops = ops.slice(-KEEP_OPS);
      if (count !== undefined) e.count = count;
    });
  }

  waiting(on: boolean): void {
    this.book.mutate(this.id, (e) => {
      e.waiting = on || undefined;
    });
  }

  frame(f: AiFrame): void {
    this.book.frameOf(this.id, f);
  }

  /** ブラウザを閉じた。同じ鍵で開き直せば同じ行が続く */
  end(): void {
    this.book.end(this.id, this.n);
  }
}

export class AiBrowsers {
  private readonly entries = new Map<string, Entry>();
  private readonly watched = new Set<string>();
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  /** 行が変わった（まとめて流す） */
  onChange: ((views: AiBrowserView[]) => void) | null = null;
  /** 行が消えた（人が閉じた・プロジェクトを替えた・古い終わった行を落とした）。その AI のタブグループを解くのに使う */
  onDrop: ((id: string) => void) | null = null;
  /** 見ている行のコマ */
  onFrame: ((id: string, frame: AiFrame) => void) | null = null;
  /** 今開いているテスト先（行に project が無いときに付ける） */
  currentProject: (() => string | null) | null = null;

  /** ブラウザを開いた。同じ鍵の行があればそこへ続ける */
  open(input: AiBrowserInput): AiBrowserHandle {
    const id = input.key;
    const prev = this.entries.get(id);
    const n = ++this.seq;
    const handles = prev?.running ? prev.handles : new Map<number, ((on: boolean) => void | Promise<void>) | undefined>();
    handles.set(n, input.watch);
    // 走っている行に続けるなら、始めた時のテスト先のまま（途中でテスト先を替えても移さない）
    const project = input.project ?? (prev?.running ? prev.project : undefined) ?? this.currentProject?.() ?? undefined;
    const e: Entry = {
      id,
      kind: input.kind,
      title: input.title,
      ...(input.account ? { account: input.account } : {}),
      ...(input.device ? { device: input.device } : {}),
      ...(project ? { project } : {}),
      ...(input.tabId ? { tabId: input.tabId } : {}),
      ...(input.jobId ? { jobId: input.jobId } : {}),
      ...(input.limit ? { limit: input.limit } : {}),
      running: true,
      canWatch: [...handles.values()].some(Boolean),
      startedAt: prev?.startedAt ?? new Date().toISOString(),
      ops: prev?.ops ?? [],
      ...(prev?.count ? { count: prev.count } : {}),
      handles,
      seq: n,
    };
    this.entries.set(id, e);
    // 見ている行が開き直されたら、新しいブラウザも映す
    if (this.watched.has(id)) void Promise.resolve(input.watch?.(true)).catch(() => undefined);
    this.changed();
    return new AiBrowserHandle(this, id, n);
  }

  list(): AiBrowserView[] {
    return [...this.entries.values()]
      .sort((a, b) => Number(b.running) - Number(a.running) || b.seq - a.seq)
      .map(({ handles: _h, seq: _s, ...v }) => ({ ...v, ops: v.ops.map((o) => ({ ...o })) }));
  }

  /** 人が見始めた・やめた */
  watch(id: string, on: boolean): void {
    if (on) this.watched.add(id);
    else this.watched.delete(id);
    const e = this.entries.get(id);
    if (!e?.running) return;
    for (const fn of e.handles.values()) void Promise.resolve(fn?.(on)).catch(() => undefined);
  }

  /** 終わった行を閉じる（走っている行は消さない） */
  clear(id: string): void {
    const e = this.entries.get(id);
    if (!e || e.running) return;
    this.drop(id);
    this.changed();
  }

  /** プロジェクトを替えた: 終わった行は全部消す */
  clearEnded(): void {
    for (const [id, e] of this.entries) if (!e.running) this.drop(id);
    this.changed();
  }

  /**
   * 終わったテストの実行の行のうち、echo のタブで走ったのにそのタブがもう無いもの（人が閉じた・放置で閉じた）を消す。
   * 中身は結果の画面（録画・trace）で見られるので、空の写しを残さない。自前のブラウザで走った行（tabId が無い）は残す
   */
  clearRunsWithoutTabs(tabs: ReadonlyArray<{ id: string; aiGroup?: string }>): void {
    let changed = false;
    for (const [id, e] of this.entries) {
      if (e.kind !== 'run' || e.running || !e.tabId) continue;
      if (tabs.some((t) => t.id === e.tabId || t.aiGroup === id)) continue;
      this.drop(id);
      changed = true;
    }
    if (changed) this.changed();
  }

  /** @internal */
  mutate(id: string, f: (e: Entry) => void): void {
    const e = this.entries.get(id);
    if (!e) return;
    f(e);
    this.changed();
  }

  /** @internal */
  frameOf(id: string, frame: AiFrame): void {
    if (this.watched.has(id)) this.onFrame?.(id, frame);
  }

  /** @internal */
  end(id: string, n: number): void {
    const e = this.entries.get(id);
    if (!e || !e.running || !e.handles.delete(n)) return;
    // 同じ鍵のブラウザがまだ開いていれば走ったまま
    if (e.handles.size > 0) {
      e.canWatch = [...e.handles.values()].some(Boolean);
      this.changed();
      return;
    }
    e.running = false;
    e.endedAt = new Date().toISOString();
    e.waiting = undefined;
    const last = e.ops[e.ops.length - 1];
    if (last && !last.result) last.result = '…';
    const ended = [...this.entries.values()].filter((x) => !x.running).sort((a, b) => b.seq - a.seq);
    for (const x of ended.slice(KEEP_ENDED)) this.drop(x.id);
    this.changed();
  }

  private drop(id: string): void {
    this.entries.delete(id);
    this.watched.delete(id);
    this.onDrop?.(id);
  }

  private changed(): void {
    if (this.timer) return;
    // 操作は速いと 1 秒に何十回も変わる。画面への知らせは間引く
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onChange?.(this.list());
    }, 100);
    this.timer.unref?.();
  }
}

/** アプリに 1 つの帳簿。main の各所（探検・仕事・会話・実行）が開くたびに登録する */
export const aiBrowsers = new AiBrowsers();

/** 手（Step や AI の手）を 1 行の文に。describe があればそれ */
export function stepLabel(step: Record<string, unknown>): string {
  const d = step.describe;
  if (typeof d === 'string' && d.trim()) return d.trim();
  const action = typeof step.action === 'string' ? step.action : tc('ai-kind', '操作');
  const target = [step.name, step.text, step.label, step.path, step.url, step.selector, step.ref].find((x) => typeof x === 'string' && x) as string | undefined;
  return target ? t('{action} 「{target}」', { action, target }) : action;
}

/** 手の列を走らせた結果を、並べた行ごとの結果に（止まった手から先は走らせていない） */
export function actResults(n: number, r: { ok: boolean; index?: number; error?: string }): Array<{ result: string; kind: AiOpKind }> {
  const stop = r.ok ? n : (r.index ?? 0);
  return Array.from({ length: n }, (_, i) =>
    i < stop ? { result: t('通った'), kind: 'ok' as const } : i === stop ? { result: r.error || t('止まった'), kind: 'fail' as const } : { result: t('走らせず'), kind: 'skip' as const },
  );
}
