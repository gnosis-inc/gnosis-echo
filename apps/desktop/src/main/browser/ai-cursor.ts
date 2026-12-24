import { screen, WebContentsView, type BrowserWindow } from 'electron';
import { addUnderOverViews } from '../app/over-views.ts';
import { CHIP_HEIGHT, CHIP_MAX, placeCursor, type Point, type Rect } from './ai-cursor-place.ts';

/**
 * AI が触っている所と今の手を、ページの上に重ねて見せる（#1517）。
 *
 * - ページの DOM には何も足さない。小さな透明の view を別に重ねるので、ページからもテストの証拠のスクショからも見えない
 * - AI の入力は CDP でページに直接届くので、上に重ねても邪魔しない。人のマウスが近づいたら退く
 * - 出すのは人の前に出ているタブだけ。操作が止んだら消す（操作の無いときに動きを見せない）
 */

/** 次の操作が無ければ消すまで（AI がまだ働いているなら延ばす） */
const LINGER_MS = 5_000;
const GLIDE_MS = 180;

const HTML = `(() => {
  const style = document.createElement('style');
  style.textContent = 'html,body{margin:0;background:transparent;overflow:hidden;user-select:none;cursor:default}'
    + '#c,#r,#t{position:absolute;display:none}'
    + '#c{width:20px;height:24px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}'
    + '#r{width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;box-sizing:border-box;border:3px solid #e0702a;opacity:0}'
    + '#r.on{animation:p .45s ease-out}@keyframes p{from{transform:scale(.2);opacity:1}to{transform:scale(1);opacity:0}}'
    + '#t{box-sizing:border-box;height:${CHIP_HEIGHT}px;line-height:${CHIP_HEIGHT}px;padding:0 10px;border-radius:12px;background:#e0702a;color:#fff;font:600 12px/${CHIP_HEIGHT}px system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}';
  document.head.append(style);
  document.body.innerHTML = '<div id="r"></div><svg id="c" viewBox="0 0 20 24"><path d="M1 1 L1 18 L5.6 14 L8.6 21 L12 19.6 L9 12.8 L15 12.4 Z" fill="#e0702a" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><div id="t"></div>';
  const [r, c, t] = ['r', 'c', 't'].map((id) => document.getElementById(id));
  const at = (el, p) => { el.style.display = p ? 'block' : 'none'; if (p) { el.style.left = p.x + 'px'; el.style.top = p.y + 'px'; } };
  window.measure = (text, max) => {
    t.textContent = text; t.style.width = 'auto'; t.style.maxWidth = 'none'; t.style.display = 'block'; t.style.left = '0'; t.style.position = 'fixed';
    const w = text ? Math.min(max, Math.ceil(t.getBoundingClientRect().width) + 1) : 0;
    t.style.position = 'absolute'; t.style.width = w + 'px';
    return w;
  };
  window.put = (tip, chip, press) => {
    at(c, tip && { x: tip.x - 1, y: tip.y - 1 }); at(r, tip); at(t, chip);
    if (press) { r.classList.remove('on'); void r.offsetWidth; r.classList.add('on'); }
  };
})()`;

type Shown = { tabId: string; bounds: Rect };

export class AiCursor {
  private readonly win: () => BrowserWindow | null;
  /** このタブで AI がまだ働いている（手と手の間で考えている・次の手を待っている） */
  private readonly working: (tabId: string) => boolean;
  private view: WebContentsView | null = null;
  private ready: Promise<unknown> = Promise.resolve();
  /** 人の前に出ているページ。無ければ出さない */
  private page: Shown | null = null;
  private tabId: string | null = null;
  private point: Point | null = null;
  private text = '';
  private pressed = false;
  private seq = 0;
  private lastTip: Point | null = null;
  private glide: ReturnType<typeof setInterval> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private human: Point = { x: 0, y: 0 };

  constructor(win: () => BrowserWindow | null, working: (tabId: string) => boolean) {
    this.win = win;
    this.working = working;
  }

  /** 人の前に出ているページが変わった（タブの切り替え・枠の大きさ・隠した） */
  show(page: Shown | null): void {
    const was = this.page;
    this.page = page;
    if (this.tabId === null) return;
    if (page?.tabId !== this.tabId) this.hide();
    else if (JSON.stringify(was?.bounds) !== JSON.stringify(page.bounds)) void this.draw();
  }

  /** AI がこの点（ページの CSS px）に触る。press = 押した */
  touch(tabId: string, point: Point, press = false): void {
    if (this.page?.tabId !== tabId || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    const same = this.tabId === tabId && this.point?.x === point.x && this.point.y === point.y;
    this.tabId = tabId;
    this.point = point;
    this.keep();
    if (same && !press) return;
    this.pressed ||= press;
    void this.draw();
  }

  /** 今の手の文。float = 触る点がまだ無くても吹き出しだけ出す */
  say(tabId: string, text: string, float: boolean): void {
    if (this.page?.tabId !== tabId) return;
    if (this.tabId !== tabId) {
      this.tabId = tabId;
      this.point = null;
      this.text = '';
    }
    if (float || this.point) this.keep();
    if (this.text === text) return;
    this.text = text;
    if (float || this.point) void this.draw();
  }

  /** 触っている点を忘れる（次に say した手は吹き出しだけになる） */
  leave(tabId: string): void {
    if (this.tabId !== tabId) return;
    this.point = null;
    this.lastTip = null;
    this.text = '';
  }

  /** 人がページを押した。AI の押下（同じ点）なら退かない */
  pressedAt(x: number, y: number): void {
    if (this.point && Math.abs(this.point.x - x) <= 1.5 && Math.abs(this.point.y - y) <= 1.5) return;
    this.hide();
  }

  hide(): void {
    this.seq++;
    this.tabId = null;
    this.point = null;
    this.text = '';
    this.pressed = false;
    this.lastTip = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stopGlide();
    const wc = this.view?.webContents;
    if (this.view && wc && !wc.isDestroyed()) this.view.setVisible(false);
  }

  /** 持ち主のブラウザを閉じた */
  close(): void {
    this.hide();
    const view = this.view;
    this.view = null;
    if (!view) return;
    const win = this.win();
    if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
    if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close();
  }

  private keep(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.tabId !== null && this.working(this.tabId)) this.keep();
      else this.hide();
    }, LINGER_MS);
    this.timer.unref?.();
  }

  private open(win: BrowserWindow): WebContentsView {
    if (this.view && !this.view.webContents?.isDestroyed()) return this.view;
    // 覚えるものは無い。ページの拡大率が移らないよう、置き場も分ける
    const view = new WebContentsView({ webPreferences: { partition: 'echo-ai-cursor', sandbox: true, contextIsolation: true, nodeIntegration: false } });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('before-mouse-event', (_e, m) => {
      // 人のマウスが来たら退く（下のページを触れるように）。カーソルが動いてきて人のマウスに重なっただけなら残す
      const now = screen.getCursorScreenPoint();
      if (m.type !== 'mouseDown' && now.x === this.human.x && now.y === this.human.y) return;
      this.hide();
    });
    // # の名前は echo のテストが page: で指すため（会話の窓・ペットと同じ）
    this.ready = wc.loadURL('about:blank#echo-cursor').then(() => wc.executeJavaScript(HTML));
    win.contentView.addChildView(view);
    this.view = view;
    return view;
  }

  private async draw(): Promise<void> {
    const seq = ++this.seq;
    const win = this.win();
    if (!win || win.isDestroyed() || !this.page) return;
    try {
      const view = this.open(win);
      const wc = view.webContents;
      await this.ready;
      if (seq !== this.seq) return;
      const max = Math.min(CHIP_MAX, this.page.bounds.width - 8);
      const width = (await wc.executeJavaScript(`measure(${JSON.stringify(this.text)}, ${max})`)) as number;
      if (seq !== this.seq || !this.page) return;
      const p = placeCursor(this.page.bounds, this.point, width);
      if (!p) return view.setVisible(false);
      const press = this.pressed;
      this.pressed = false;
      await wc.executeJavaScript(`put(${JSON.stringify(p.tip)}, ${JSON.stringify(p.chip)}, ${press})`);
      if (seq !== this.seq || win.isDestroyed()) return;
      const tip = p.tip && { x: p.bounds.x + p.tip.x, y: p.bounds.y + p.tip.y };
      const from = this.lastTip;
      this.move(view, p.bounds, from && tip ? { x: from.x - tip.x, y: from.y - tip.y } : null, tip);
      if (!view.getVisible()) {
        this.human = screen.getCursorScreenPoint();
        // 後から足したタブより上、会話の窓・ペットより下
        addUnderOverViews(win, view);
        view.setVisible(true);
      }
    } catch {
      // 見せるためだけのもの。描けなくても操作は止めない
    }
  }

  /** 前の点から滑らせる（押すのは待たせない） */
  private move(view: WebContentsView, to: Rect, off: Point | null, tip: Point | null): void {
    this.stopGlide();
    const start = Date.now();
    const step = () => {
      if (!view.webContents || view.webContents.isDestroyed()) return this.stopGlide();
      const k = off ? Math.max(0, 1 - (Date.now() - start) / GLIDE_MS) ** 2 : 0;
      view.setBounds({ ...to, x: Math.round(to.x + (off?.x ?? 0) * k), y: Math.round(to.y + (off?.y ?? 0) * k) });
      if (tip) this.lastTip = { x: tip.x + (off?.x ?? 0) * k, y: tip.y + (off?.y ?? 0) * k };
      if (k === 0) this.stopGlide();
    };
    if (off && (off.x || off.y)) this.glide = setInterval(step, 16);
    step();
  }

  private stopGlide(): void {
    if (this.glide) clearInterval(this.glide);
    this.glide = null;
  }
}
