/**
 * AI（会話・CLI・変更の確認）の操作の、タブごとの順番待ち（#1771）。
 * 同じタブの手は頼まれた順に 1 つずつ、別のタブの手は待たずに並んで動く。electron に依存しない
 */
export class TabTurns {
  private readonly tails = new Map<string, Promise<unknown>>();

  /**
   * where = 操作するタブ（見えているタブを触る頼みは、待つ間に替わりうるので順番が来たときに見直し、替わっていれば新しいタブの列に並び直す）。
   * ready = 触る前に終わるのを待つもの
   */
  async run<T>(where: () => string | null, work: () => Promise<T>, ready?: () => Promise<unknown> | null): Promise<T> {
    for (;;) {
      const key = where() ?? '';
      const before = this.tails.get(key);
      let done = () => { /* すぐ入れ替わる */ };
      const mine = new Promise<void>((resolve) => (done = resolve));
      this.tails.set(key, mine);
      try {
        await before;
        for (let r = ready?.(); r; r = ready?.()) await r.catch(() => undefined);
        if ((where() ?? '') === key) return await work();
      } finally {
        if (this.tails.get(key) === mine) this.tails.delete(key);
        done();
      }
    }
  }
}

/** いま操作しているもの（左の欄「AI」の 1 行）。tabId が無ければ見えているタブ。doing が無ければ手と手の間 */
export type PageAiView = { key: string; now: string; running: boolean; by: string; tabId?: string; doing?: 'act' | 'read' };

/** 並んで動いている操作の表示。片方が終わっても、もう片方の行は消さない */
export class PageAiViews {
  private readonly views = new Map<string, PageAiView>();
  private readonly changed: (views: PageAiView[]) => void;
  constructor(changed: (views: PageAiView[]) => void) {
    this.changed = changed;
  }
  static key(by: string, tabId?: string): string {
    return `${by}:${tabId ?? ''}`;
  }
  get(key: string): PageAiView | undefined {
    return this.views.get(key);
  }
  show(view: Omit<PageAiView, 'key'>): void {
    const key = PageAiViews.key(view.by, view.tabId);
    this.views.set(key, { ...view, key });
    this.changed([...this.views.values()]);
  }
  end(match: (view: PageAiView) => boolean): void {
    const gone = [...this.views.values()].filter(match);
    if (gone.length === 0) return;
    for (const v of gone) this.views.delete(v.key);
    this.changed([...this.views.values()]);
  }
}
