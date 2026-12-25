/**
 * 右上の「Issue」に重ねている間に、先に撮っておくページの写し（#1664）。
 * ボタンを押すとページから焦点が外れ、開いていたメニューなどをページが閉じてしまう。押す前の見た目をここに持っておく。
 * 焦点の無いページは、押しても見た目が変わらないので撮らない。写しはメモリにだけ置き、離れたら捨てる
 */
export type AheadPage = {
  /** 同じ画面かを見る印（タブ・URL・枠の大きさ） */
  key: () => string;
  /** ページに焦点があるか */
  focused: () => boolean;
  /** 写しを撮る。撮らせないページ（認証アプリの鍵が出ている）は投げる */
  shoot: () => Promise<string | null>;
};

export class AheadShots {
  private kept: { key: string; shot: string } | null = null;
  private shooting: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 始める・やめるたびに変わる。やめた後に撮れたものを残さない */
  private turn = 0;
  private readonly page: () => AheadPage | null;
  private readonly everyMs: number;

  constructor(page: () => AheadPage | null, everyMs = 1000) {
    this.page = page;
    this.everyMs = everyMs;
  }

  /** ボタンに重ねた。離れる（stop）まで、古くならないよう撮り直す */
  start(): void {
    this.stop();
    this.next(this.turn);
  }

  stop(): void {
    this.turn++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.kept = null;
    this.shooting = null;
  }

  /** 押したときに使う写し。撮っている途中なら待つ。画面が変わっていれば null（呼ぶ側が撮り直す） */
  async take(): Promise<{ key: string; shot: string } | null> {
    if (!this.kept) await this.shooting;
    const kept = this.kept;
    this.stop();
    return kept && this.page()?.key() === kept.key ? kept : null;
  }

  private next(turn: number): void {
    const run = this.shootOnce(turn);
    this.shooting = run;
    void run.then(() => {
      if (turn !== this.turn) return;
      this.shooting = null;
      this.timer = setTimeout(() => this.next(turn), this.everyMs);
    });
  }

  private async shootOnce(turn: number): Promise<void> {
    const page = this.page();
    if (!page?.focused()) return;
    const key = page.key();
    const shot = await page.shoot().catch(() => null);
    if (turn !== this.turn) return;
    // 撮れない・撮らせない画面になった: 前の写しも使わない
    if (!shot) {
      this.kept = null;
      return;
    }
    // 撮っている間に焦点が外れた: メニューが閉じた後かもしれないので、前の写しがあればそちらを残す
    if (this.kept?.key === key && !page.focused()) return;
    this.kept = page.key() === key ? { key, shot } : null;
  }
}
