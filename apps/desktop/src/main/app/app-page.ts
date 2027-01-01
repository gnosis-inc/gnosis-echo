import { RECORDER_JS, appUrl } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import { hideWhile } from '../browser/ai-pointer.ts';
import { drivePage, readPage, type DrivenPage, type DriveResult, type DriveStep, type PageView } from '../browser/page-driver.ts';
import { PAGE_TEXT_JS } from '../browser/totp-qr.ts';
import type { AppPage } from './app-mirror.ts';

/**
 * 会話の AI が、echo に映しているアプリの窓を読む・操作する口。
 *
 * 読み方・押し方はブラウザのタブと同じ page-driver を使う（要素を role と名前で指すので、座標の取り違えが起きない）。
 * アプリは別のプロセスで WebContents が無いので、page-driver が使う分だけを CDP の上に作る。
 * 画面を読む道具（記録スクリプト）はページの JS から見えない別の世界に入れ、アプリの動きは変えない。
 */

/** CDP の返事を待つ上限。アプリが確認の窓（alert 等）を出すとページが止まり、返事が来ない */
const REPLY_MS = 10_000;
/** アプリに無い手。URL・履歴・echo のファイルの置き場を前提にしている */
export const APP_PAGE_ACTIONS = ['click', 'fill', 'select', 'press', 'hover', 'scroll', 'reload'];

type Reply = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
type Evaluated = { result?: { value?: unknown }; exceptionDetails?: { text?: string } };

export class AppPageTab implements DrivenPage {
  readonly id: string;
  private ws: WebSocket;
  private seq = 0;
  private replies = new Map<number, Reply>();
  private world: number | null = null;
  private mainFrame = '';
  private loading = false;
  private gone = false;
  private url: string;
  private title: string;
  private replyMs: number;
  readonly debugger: DrivenPage['debugger'];

  private constructor(page: AppPage, replyMs: number) {
    this.id = page.id;
    this.url = page.url;
    this.title = page.title;
    this.replyMs = replyMs;
    this.ws = new WebSocket(page.ws);
    this.ws.addEventListener('message', (e) => this.message(String(e.data)));
    this.ws.addEventListener('close', () => this.end());
    this.ws.addEventListener('error', () => this.end());
    this.debugger = { isAttached: () => !this.gone, attach: () => undefined, sendCommand: (method, params) => this.send(method, params) };
  }

  static async connect(page: AppPage, replyMs = REPLY_MS): Promise<AppPageTab> {
    const tab = new AppPageTab(page, replyMs);
    try {
      await new Promise<void>((resolve, reject) => {
        const failed = () => reject(new Error(t('アプリの窓につなげませんでした')));
        const timer = setTimeout(failed, replyMs);
        tab.ws.addEventListener('open', () => (clearTimeout(timer), resolve()));
        tab.ws.addEventListener('close', () => (clearTimeout(timer), failed()));
      });
      await tab.send('Page.enable');
      // 窓は見えなくしてあるので、フォーカスがある振りをさせる（無いと入力欄が反応しないアプリがある）
      await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      return tab;
    } catch (e) {
      tab.close();
      throw e;
    }
  }

  private end(): void {
    this.gone = true;
    for (const r of this.replies.values()) {
      clearTimeout(r.timer);
      r.reject(new Error(t('アプリの窓が閉じました')));
    }
    this.replies.clear();
  }

  private send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.gone) return Promise.reject(new Error(t('アプリの窓が閉じました')));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.replies.delete(id);
        reject(new Error(t('アプリが応えませんでした（確認の窓が出て止まっているかもしれません）')));
      }, this.replyMs);
      this.replies.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  private message(raw: string): void {
    let m: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: { frameId?: string; frame?: { id?: string; parentId?: string; url?: string }; url?: string } };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof m.id === 'number') {
      const r = this.replies.get(m.id);
      if (!r) return;
      this.replies.delete(m.id);
      clearTimeout(r.timer);
      if (m.error) r.reject(new Error(m.error.message ?? 'CDP error'));
      else r.resolve(m.result);
      return;
    }
    const main = m.params?.frameId === this.mainFrame;
    if (m.method === 'Page.frameStartedLoading' && main) this.loading = true;
    else if (m.method === 'Page.frameStoppedLoading' && main) this.loading = false;
    else if (m.method === 'Page.frameNavigated' && m.params?.frame && !m.params.frame.parentId) {
      // 別の文書に移ったので、入れた道具は無くなった
      this.world = null;
      this.mainFrame = m.params.frame.id ?? this.mainFrame;
      this.url = m.params.frame.url ?? this.url;
    } else if (m.method === 'Page.navigatedWithinDocument' && main) this.url = m.params?.url ?? this.url;
  }

  /** 道具を入れた世界（無ければ作る） */
  private async tools(): Promise<number> {
    if (this.world !== null) return this.world;
    const { frameTree } = (await this.send('Page.getFrameTree')) as { frameTree: { frame: { id: string; url: string } } };
    this.mainFrame = frameTree.frame.id;
    this.url = frameTree.frame.url;
    const { executionContextId } = (await this.send('Page.createIsolatedWorld', { frameId: this.mainFrame, worldName: 'gnosis-echo' })) as { executionContextId: number };
    await this.evaluate(executionContextId, RECORDER_JS, false);
    this.world = executionContextId;
    return executionContextId;
  }

  private async evaluate(contextId: number, expression: string, userGesture: boolean): Promise<unknown> {
    const r = (await this.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true, userGesture })) as Evaluated;
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'evaluate failed');
    return r.result?.value;
  }

  async executeJavaScriptInIsolatedWorld(_world: number, scripts: { code: string }[], userGesture = false): Promise<unknown> {
    try {
      const world = await this.tools();
      let value: unknown;
      for (const s of scripts) value = await this.evaluate(world, s.code, userGesture);
      const title = await this.evaluate(world, 'document.title', false);
      if (typeof title === 'string') this.title = title;
      return value;
    } catch (e) {
      // 途中で画面が移ると世界ごと無くなる。次は作り直す
      this.world = null;
      throw e;
    }
  }

  getURL(): string {
    return this.url;
  }
  getTitle(): string {
    return this.title;
  }
  isLoading(): boolean {
    return this.loading;
  }
  isDestroyed(): boolean {
    return this.gone;
  }

  async read(): Promise<PageView> {
    const v = await readPage(this);
    if (this.gone) throw new Error(t('アプリの窓が閉じました'));
    return { ...v, url: appUrl(v.url) };
  }

  /** いまの画面の写し（JPEG の base64）と、写っている文 */
  async shot(): Promise<{ data: string; text: string }> {
    const { data } = (await hideWhile(this, () => this.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }))) as { data: string };
    const text = await this.executeJavaScriptInIsolatedWorld(0, [{ code: PAGE_TEXT_JS }]);
    return { data, text: typeof text === 'string' ? text : '' };
  }

  async act(step: DriveStep, stopped: () => boolean): Promise<DriveResult> {
    if (!APP_PAGE_ACTIONS.includes(step.action)) return { ok: false, reason: t('「{action}」はアプリではできません（{actions}）', { action: step.action, actions: APP_PAGE_ACTIONS.join(' / ') }) };
    return drivePage(this, step, { baseUrl: '', go: async () => undefined, navigate: () => void this.send('Page.reload').catch(() => undefined) }, stopped);
  }

  close(): void {
    this.end();
    this.ws.close();
  }
}

/** 会話の 1 つの番の間、映しているアプリの窓につなぐ。窓が替わった・閉じたらつなぎ直す */
export class AppPageLink {
  private tab: AppPageTab | null = null;
  /** AI が最後に読んだ窓 */
  private seen: string | null = null;
  private page: () => Promise<AppPage | null>;
  constructor(page: () => Promise<AppPage | null>) {
    this.page = page;
  }
  /** 開いていなければ null */
  async current(): Promise<AppPageTab | null> {
    const page = await this.page();
    if (this.tab && !this.tab.isDestroyed() && this.tab.id === page?.id) return this.tab;
    this.close();
    if (page) this.tab = await AppPageTab.connect(page);
    return this.tab;
  }
  async read(): Promise<PageView | null> {
    const tab = await this.current();
    this.seen = tab?.id ?? null;
    return tab ? tab.read() : null;
  }
  /** 読んだ後に窓が替わっていたら、見ていない窓の同じ名前のボタンを押さないよう断る */
  async act(step: DriveStep, stopped: () => boolean): Promise<DriveResult> {
    try {
      const tab = await this.current();
      if (!tab) return { ok: false, reason: t('アプリが開いていません') };
      if (this.seen !== null && this.seen !== tab.id) return { ok: false, reason: t('映しているアプリの窓が替わりました。読み直してから操作してください') };
      this.seen = tab.id;
      return await tab.act(step, stopped);
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  }
  /** 最後に読んだ窓の写し。窓が替わっていれば null */
  async shot(): Promise<{ data: string; text: string } | null> {
    const tab = await this.current();
    return tab && tab.id === this.seen ? tab.shot() : null;
  }
  close(): void {
    this.tab?.close();
    this.tab = null;
  }
}
