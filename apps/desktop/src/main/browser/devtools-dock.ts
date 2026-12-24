import { WebContentsView, type BrowserWindow, type WebContents } from 'electron';
import { addToolContent } from '../app/over-views';

export type DockRect = { x: number; y: number; width: number; height: number };
/** 道具の窓の頭に出す、いま調べているページ */
export type DockTarget = { title: string; url: string };

export type DevToolsDockDeps = {
  win: () => BrowserWindow | null;
  /** いま調べる対象のページ（見えているタブ）。無ければ null */
  target: () => WebContents | null;
  /** 調べているページが替わった（道具の窓の頭に出す） */
  onTarget?: (target: DockTarget | null) => void;
};

/** devtools = view の webContents（view が閉じると view.webContents は undefined になるので、作ったときに持っておく） */
type Entry = { target: WebContents; view: WebContentsView; devtools: WebContents };

/**
 * ページの開発者ツール（Chrome の DevTools）を、別窓でなく道具の窓の「開発者ツール」に据える。
 * DevTools は native の view（WebContentsView）に出し、renderer が測った道具の窓の場所に重ねる（ページと同じ作り）。
 * Electron の決まりで DevTools を出す view は一度も読み込んでいないものでなければならないので、ページごとに 1 つ作る。
 * タブを替えたら前のページの DevTools は隠すだけで、そのタブを閉じるまで開いたまま（戻ったときに console・通信の記録が残っている）。
 * 道具の窓で他のタブを見ている間も隠すだけ。
 */
export class DevToolsDock {
  /** 開いている DevTools（ページごと） */
  private entries: Entry[] = [];
  private shown: Entry | null = null;
  /** 道具の窓の場所。null = 道具の窓に出していない（他のタブ・畳んだ・ダイアログが上にある） */
  private rect: DockRect | null = null;
  /** 見えている view に当てた場所（同じなら当て直さない） */
  private applied = '';
  /** 道具の窓が出たら選ぶ要素の場所（「検証」を押した時点でまだ出ていなかった） */
  private pendingInspect: { x: number; y: number } | null = null;
  private lastTarget = '';

  constructor(private readonly deps: DevToolsDockDeps) {}

  /** renderer から: 道具の窓の場所（出していなければ null） */
  setRect(rect: DockRect | null): void {
    // 道具の窓に出し直した（renderer を読み直した後も）ときは、調べているページを知らせ直す
    if (!this.rect && rect) this.lastTarget = '';
    this.rect = rect && rect.width > 0 && rect.height > 0 ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : null;
    this.sync();
  }

  /** 見えているタブが替わった・閉じた・題が変わった（ブラウザの状態が変わるたびに呼ぶ） */
  sync(): void {
    const target = this.liveTarget();
    let entry = target ? (this.entries.find((e) => e.target === target) ?? null) : null;
    // 道具の窓に出していないうちは作らない（使っていないページに DevTools をつながない）
    if (target && !entry && this.rect) entry = this.attach(target);
    if (entry !== this.shown) {
      this.shown?.view.setVisible(false);
      this.shown = entry;
      this.applied = '';
    }
    this.report(target);
    if (!entry) return;
    // ブラウザの状態は細かく何度も変わるので、場所が変わったときだけ当てる
    const key = JSON.stringify(this.rect);
    if (key === this.applied) return;
    this.applied = key;
    if (this.rect) entry.view.setBounds(this.rect);
    entry.view.setVisible(this.rect !== null);
  }

  /** ページの「検証」: 道具の窓に出してから、その場所の要素を DevTools で選ぶ */
  inspect(x: number, y: number): void {
    this.sync();
    // 道具の窓がまだ出ていなければ、出て DevTools をつないでから選ぶ（先に呼ぶと別の場所に DevTools が開く）
    if (this.shown) this.shown.target.inspectElement(x, y);
    else this.pendingInspect = { x, y };
  }

  /** 閉じる（窓を閉じる・アプリを終える） */
  dispose(): void {
    this.rect = null;
    this.pendingInspect = null;
    for (const e of [...this.entries]) this.drop(e);
    this.shown = null;
  }

  private liveTarget(): WebContents | null {
    const wc = this.deps.target();
    return wc && !wc.isDestroyed() ? wc : null;
  }

  /** 道具の窓の頭に出すページ（題か URL が変わったときだけ知らせる） */
  private report(target: WebContents | null): void {
    const info = target ? { title: target.getTitle(), url: target.getURL() } : null;
    const key = JSON.stringify(info);
    if (key === this.lastTarget) return;
    this.lastTarget = key;
    this.deps.onTarget?.(info);
  }

  private attach(target: WebContents): Entry | null {
    const win = this.deps.win();
    if (!win || win.isDestroyed()) return null;
    const view = new WebContentsView();
    const devtools = view.webContents;
    view.setVisible(false);
    addToolContent(win, view);
    target.setDevToolsWebContents(devtools);
    // 渡した view に出す（mode は別窓を作らせないための指定。activate しない = ページの焦点を奪わない）
    target.openDevTools({ mode: 'detach', activate: false });
    if (this.pendingInspect) target.inspectElement(this.pendingInspect.x, this.pendingInspect.y);
    this.pendingInspect = null;
    const entry: Entry = { target, view, devtools };
    // DevTools 側で閉じた・ページを閉じた: 並びから外し、次に道具の窓に出すとき作り直す（同じページで開き直せる）。
    // 閉じる途中の知らせの中で閉じ直すと固まるので、知らせの中では並びから外して窓から外すだけ
    const forget = () => {
      if (!this.entries.includes(entry)) return;
      this.drop(entry, false);
      if (this.shown === entry) this.shown = null;
    };
    target.once('devtools-closed', forget);
    // ページが閉じたら DevTools の view も閉じる（閉じる途中の view をもう一度閉じると固まるので、知らせの後に）
    target.once('destroyed', () => {
      forget();
      setImmediate(() => {
        if (!devtools.isDestroyed()) devtools.close();
      });
    });
    this.entries.push(entry);
    return entry;
  }

  /** close = DevTools とその view を閉じる（もう閉じた・閉じる途中の知らせからは false） */
  private drop(entry: Entry, close = true): void {
    this.entries = this.entries.filter((e) => e !== entry);
    const { view, target, devtools } = entry;
    const win = this.deps.win();
    if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
    if (!close) return;
    // view を渡した DevTools は isDevToolsOpened() が false を返すので、確かめずに閉じる（閉じていれば何もしない）
    if (!target.isDestroyed()) target.closeDevTools();
    if (!devtools.isDestroyed()) devtools.close();
  }
}
