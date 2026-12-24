/**
 * 追うブランチへ自動で追いつく（#1468）。裏の取得が済んだとき・テストの実行が終わったときに呼ぶ。
 *
 * - 遅れていて早送りできるときだけ追いつく（マージ・rebase・手元の変更の退避はしない。止まっている理由は札のまま）
 * - テストの実行中・組み立て中・git の操作中は何もしない（流しているテストのファイルを入れ替えない）。次のきっかけでまた試す
 * - 同時には 1 回だけ。同じ遅れ（手元と相手の先頭が同じ）で断られたら、どちらかが動くまで試し直さない
 */
export type AutoCatchUpDeps = {
  /** 今の遅れ。早送りできるか・手元と相手の先頭 */
  state: () => Promise<{ behind: number; canFastForward: boolean; head: string | null; targetHead: string | null } | null>;
  /** 入れ替えられない理由（実行中・組み立て中・git の操作中）。無ければ null */
  busy: () => string | null;
  /** 早送りする。投げたら（git の操作が重なった等）次のきっかけでまた試す */
  catchUp: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** 追いついた（画面に知らせる） */
  onCaughtUp: () => void;
};

export class AutoCatchUp {
  private running: Promise<boolean> | null = null;
  private refused: string | null = null;
  private readonly deps: AutoCatchUpDeps;

  constructor(deps: AutoCatchUpDeps) {
    this.deps = deps;
  }

  /** 前に断られたことを忘れる（人が「もう一度取得」を押した） */
  forget(): void {
    this.refused = null;
  }

  /** 追いつけるなら追いつく。追いついたら true */
  tryNow(): Promise<boolean> {
    if (this.running) return this.running;
    const p = this.run().finally(() => {
      this.running = null;
    });
    this.running = p;
    return p;
  }

  private async run(): Promise<boolean> {
    if (this.deps.busy()) return false;
    const s = await this.deps.state().catch(() => null);
    if (!s || s.behind <= 0 || !s.canFastForward) return false;
    const key = `${s.head}:${s.targetHead}`;
    if (this.refused === key) return false;
    // 確かめている間に実行が始まったら入れ替えない
    if (this.deps.busy()) return false;
    let r: Awaited<ReturnType<AutoCatchUpDeps['catchUp']>>;
    try {
      r = await this.deps.catchUp();
    } catch {
      return false;
    }
    if (!r.ok) {
      // 入れ替えの直前に実行が始まった（busy）なら、また試す。それ以外（重なり等）は同じ遅れのあいだ試し直さない
      if (r.reason !== 'busy') this.refused = key;
      return false;
    }
    this.refused = null;
    this.deps.onCaughtUp();
    return true;
  }
}
