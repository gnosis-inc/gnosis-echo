import type { BrowserContext, Page } from 'playwright';

/** 新しいタブが開きそうなことをページから知らせる関数名（exposeBinding）。 */
const OPEN_BINDING = '__echoTabOpening';

/**
 * window.open と target="_blank" のリンクを捕まえて、新しいタブが開く前に親へ知らせる。
 * Playwright の page イベントはタブの初期化（最初の読み込み）が済んでから届くので、
 * それを待っていると、その間の手順が元のタブで通ってしまう（管理画面を別タブで開くサービスで実測 1.5 秒）。
 * ブラウザ内で評価する文字列（この tsconfig に dom は無い）。
 */
const OPEN_HOOK_JS = `(() => {
  const notify = () => { try { window.${OPEN_BINDING} && window.${OPEN_BINDING}(); } catch (e) {} };
  const sameTab = (t) => typeof t === 'string' && /^_(self|parent|top)$/i.test(t);
  const open = window.open;
  window.open = function (url, target) {
    if (!sameTab(target)) notify();
    return open.apply(this, arguments);
  };
  document.addEventListener('click', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('a[target]') : null;
    if (el && /^_blank$/i.test(el.getAttribute('target') || '')) notify();
  }, true);
})();`;

/**
 * 操作対象のタブ。
 *
 * 対象サービスが window.open や target="_blank" で新しいタブを開くと、人はそのタブで
 * 操作を続ける。ランナーも同じように新しいタブへ移り、閉じられたら残っているタブの
 * うち最後に開いたものへ戻る。操作・画面の写し・ログイン画面の見立てはすべて
 * 「いまのタブ」に対して行う（「管理者画面を開く ↗」のようなリンクで、操作も写しも
 * 元のタブに残ったままになっていた）。
 */
export class TabTracker {
  private pages: Page[] = [];
  private last: Page;
  /** 新しいタブが開く前触れがあってから、そのタブが届く（読み込まれる）までの待ち */
  private pending: Promise<unknown> = Promise.resolve();
  private arrive: (() => void) | null = null;

  private constructor(
    first: Page,
    private readonly loadTimeoutMs: number,
    private readonly onAllClosed?: () => void,
  ) {
    this.last = first;
    this.track(first);
  }

  /** context に仕掛けを入れて追跡を始める。first はすでに開いているタブ。 */
  static async attach(context: BrowserContext, first: Page, loadTimeoutMs: number, onAllClosed?: () => void): Promise<TabTracker> {
    const tracker = new TabTracker(first, loadTimeoutMs, onAllClosed);
    context.on('page', (p) => tracker.track(p));
    await context.exposeBinding(OPEN_BINDING, () => tracker.expect());
    await context.addInitScript(OPEN_HOOK_JS);
    return tracker;
  }

  /**
   * 1 つの窓に留まる（Electron のアプリ）。アプリの中の埋め込み（WebContentsView など）も context には
   * 新しいページとして届くので、追いかけると本体の窓を離れてしまう
   */
  static fixed(first: Page, loadTimeoutMs: number): TabTracker {
    return new TabTracker(first, loadTimeoutMs);
  }

  /** 新しいタブが開きそう。届くまで（上限つきで）次の操作を待たせる */
  private expect(): void {
    if (this.arrive) return;
    this.pending = new Promise<void>((resolve) => {
      const timer = setTimeout(done, this.loadTimeoutMs);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.arrive = done;
    }).finally(() => {
      this.arrive = null;
    });
  }

  private track(p: Page): void {
    if (this.pages.includes(p)) return;
    this.pages.push(p);
    this.last = p;
    p.on('close', () => {
      this.pages = this.pages.filter((x) => x !== p);
      if (this.pages.length === 0) this.onAllClosed?.();
      else this.last = this.pages[this.pages.length - 1];
    });
    if (this.arrive) {
      // 待っていたタブが届いた。about:blank から始まるので、最初の読み込みまで待ってから操作する
      const arrived = this.arrive;
      this.arrive = null;
      this.pending = p
        .waitForLoadState('domcontentloaded', { timeout: this.loadTimeoutMs })
        .catch(() => undefined)
        .finally(arrived);
    }
  }

  /** いま操作すべきタブ。新しいタブが開く途中なら（上限つきで）待ってから返す */
  async current(): Promise<Page> {
    await this.pending;
    return this.last;
  }

  /** 待たずに今のタブを返す（写し・URL など、失敗しても構わない用途） */
  peek(): Page {
    return this.last;
  }

  /** 開いているタブをすべて閉じる（中止用。context は残して録画・trace を確定させる） */
  closeAll(): void {
    for (const p of [...this.pages]) void p.close().catch(() => undefined);
  }
}

/**
 * アプリの中のページ（埋め込みの WebContentsView・別の窓）のうち、URL に part を含むもの。複数あれば最後に開いたもの。
 * 本体の窓に固定した Electron のテストで、手に page を書いたときだけ使う（#999）。出るまで timeoutMs 待つ（中止されたら null）
 */
export async function pageWithUrl(context: BrowserContext, part: string, timeoutMs: number, opts: { intervalMs?: number; isCancelled?: () => boolean } = {}): Promise<Page | null> {
  const until = Date.now() + timeoutMs;
  const intervalMs = opts.intervalMs ?? 100;
  for (;;) {
    const hit = [...context.pages()].reverse().find((p) => !p.isClosed() && urlHas(p.url(), part));
    if (hit) return hit;
    // 中止されたら待ち上限を待たずにやめる
    if (Date.now() >= until || opts.isCancelled?.()) return null;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** URL に part を含むか。日本語などは % の形で入るので、戻した形でも見る */
function urlHas(url: string, part: string): boolean {
  if (url.includes(part)) return true;
  try {
    return decodeURI(url).includes(part);
  } catch {
    return false;
  }
}
