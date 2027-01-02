type Deps = {
  /** 控えた分を送る。送れなければ error に理由 */
  send: (root: string) => Promise<{ sent: number; error?: string }>;
  /** 送れなかった（同じ理由が続く間は 1 度だけ） */
  onError: (root: string, error: string) => void;
};

/**
 * 終わった実行を、結果の保存先へ裏で送る係（中身は core の result-send）。
 * 同じテスト先の分は 1 つずつ。送っている間に頼まれたら、終わってからもう一度見る。送れなくてもテストの結果は変えない。
 */
export class ResultSender {
  private readonly busy = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  private readonly failed = new Map<string, string>();

  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  /** 送り終わる（か、送れずに終わる）まで待てる。throw しない */
  send(root: string): Promise<void> {
    const now = this.busy.get(root);
    if (now) {
      this.again.add(root);
      return now;
    }
    const p = this.drain(root).finally(() => this.busy.delete(root));
    this.busy.set(root, p);
    return p;
  }

  private async drain(root: string): Promise<void> {
    do {
      this.again.delete(root);
      const r = await this.deps.send(root).catch((e: unknown) => ({ sent: 0, error: e instanceof Error ? e.message : String(e) }));
      if (!r.error) this.failed.delete(root);
      else if (this.failed.get(root) !== r.error) {
        this.failed.set(root, r.error);
        this.deps.onError(root, r.error);
      }
    } while (this.again.has(root));
  }
}
