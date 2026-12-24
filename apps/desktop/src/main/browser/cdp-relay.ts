import type { WebContents } from 'electron';
import { t } from '../i18n.ts';
import { deviceCommand } from './device-emulation.ts';
import { hideWhile, pointAt, pointFocused, touched } from './ai-pointer.ts';

/**
 * ランナー（Playwright）と echo のタブのあいだの CDP の中継（AI のブラウザ = echo-browser のタブ）。
 *
 * - ランナーは標準入出力で CDP の言葉をそのまま送ってくる（cdp:out）。ここで許したタブにだけ届け、返事・知らせを返す（cdp:in）
 * - 見せるのは渡されたタブと、そのタブが開いた別窓だけ（add）。echo の画面・人のほかのタブ・別のセッションは見えない
 * - タブのデバッガーは持ち主（BrowserHost。通信の一覧・パスキー・通信の細工）が使っているので、同じデバッガーの中に
 *   Playwright 用のセッションを別に作る（Target.attachToTarget で自分に）。持ち主の Network / Fetch の設定と混ざらない
 * - ブラウザ階層の命令（Playwright の connectOverCDP が送るもの）はここが答える。コンテキストは 1 つ・新しいコンテキストは作れない
 * - Playwright の page の id はトップのフレームの id と同じ前提なので、本物の targetId を使う
 * electron は型だけ（node:test で偽のタブを渡して確かめる）。
 */

type Message = { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string; result?: unknown; error?: unknown };
type Sent = { id: number; sessionId?: string; result?: unknown; error?: { code: number; message: string } } | { method: string; params: unknown; sessionId?: string };

/** 中継が使うタブの形（WebContents の一部。テストでは偽物） */
export type RelayTab = Pick<WebContents, 'id' | 'getURL' | 'getTitle' | 'isDestroyed' | 'once' | 'removeListener'> & {
  debugger: Pick<WebContents['debugger'], 'isAttached' | 'attach' | 'sendCommand' | 'on' | 'removeListener'>;
};

const BROWSER_CONTEXT_ID = 'echo';
/** ページに本物のマウス・タッチとして届く命令（Electron の before-mouse-event が来る） */
const POINTER_INPUT = new Set(['Input.dispatchMouseEvent', 'Input.dispatchTouchEvent', 'Input.dispatchDragEvent', 'Input.emulateTouchFromMouseEvent', 'Input.synthesizeTapGesture', 'Input.synthesizeScrollGesture']);
const POINTER_SETTLE_MS = 100;
/** テストが文字を入れる命令（通したら、それまでに人が打った印は使わない） */
const TEXT_INPUT = new Set(['Input.insertText', 'Input.dispatchKeyEvent', 'Input.imeSetComposition']);

export class CdpRelay {
  private readonly send: (data: string) => void;
  private readonly closeTab: (tab: RelayTab) => void;
  private readonly onInput?: (tab: RelayTab, on: boolean, kind: 'pointer' | 'text') => void;
  /** AI の操作位置をタブの上に枠で出す（ai-pointer.ts） */
  private readonly pointer: boolean;
  private readonly tabs: RelayTab[] = [];
  /** タブごと: 本物の targetId・Playwright 用のセッション・後始末 */
  private readonly attached = new Map<number, { targetId: string; sessionId: string; mine: Set<string>; cleanup: () => void }>();
  /** Playwright のセッション id → そのタブ */
  private readonly sessions = new Map<string, RelayTab>();
  private autoAttach = false;
  private closed = false;

  /** onInput = テストのマウス（Input.dispatchMouseEvent など）をそのタブに通し始めた・終えた（人のマウスと見分ける） */
  constructor(opts: { send: (data: string) => void; closeTab: (tab: RelayTab) => void; onInput?: (tab: RelayTab, on: boolean, kind: 'pointer' | 'text') => void; pointer?: boolean }) {
    this.send = opts.send;
    this.pointer = opts.pointer === true;
    this.closeTab = opts.closeTab;
    this.onInput = opts.onInput;
  }

  /** 見せるタブを足す（最初のタブと、そのタブが開いた別窓） */
  add(tab: RelayTab): void {
    if (this.closed || this.tabs.includes(tab)) return;
    this.tabs.push(tab);
    // 破棄されたあとの WebContents に触らないよう、id は今のうちに取っておく
    const id = tab.id;
    const gone = () => {
      const i = this.tabs.indexOf(tab);
      if (i >= 0) this.tabs.splice(i, 1);
      const a = this.attached.get(id);
      this.attached.delete(id);
      if (!a) return;
      a.cleanup();
      this.sessions.delete(a.sessionId);
      this.out({ method: 'Target.detachedFromTarget', params: { sessionId: a.sessionId, targetId: a.targetId } });
      this.out({ method: 'Target.targetDestroyed', params: { targetId: a.targetId } });
    };
    tab.once('destroyed', gone);
    if (this.autoAttach) void this.attach(tab).catch(() => undefined);
  }

  /** ランナーから 1 通 */
  async receive(data: string): Promise<void> {
    let m: Message;
    try {
      m = JSON.parse(data) as Message;
    } catch {
      return;
    }
    if (typeof m.id !== 'number' || !m.method) return;
    const id = m.id;
    const reply = (result: unknown = {}) => this.out({ id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), result });
    const fail = (message: string) => this.out({ id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), error: { code: -32000, message } });
    if (m.sessionId) {
      const tab = this.sessions.get(m.sessionId);
      if (!tab || tab.isDestroyed()) return fail(t('タブは閉じられました'));
      const pointer = POINTER_INPUT.has(m.method);
      if (pointer) this.onInput?.(tab, true, 'pointer');
      if (TEXT_INPUT.has(m.method)) this.onInput?.(tab, true, 'text');
      const params = m.params ?? {};
      try {
        const run = () => deviceCommand(tab, m.method!, params, m.sessionId);
        reply(await (this.pointer && m.method === 'Page.captureScreenshot' ? hideWhile(tab, run) : run()));
        // 枠は命令を通した後に、待たずに（押す前に枠の命令を待つと、実アプリでテストの押下がページに届かなかった）
        if (this.pointer) void this.point(tab, m.method, params);
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      } finally {
        // 入力の通知は返事より少し遅れて届くことがあるので、少し待ってから外す
        if (pointer) setTimeout(() => this.onInput?.(tab, false, 'pointer'), POINTER_SETTLE_MS);
      }
      return;
    }
    try {
      reply(await this.browserCommand(m.method, m.params ?? {}));
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }

  /** つなぎを切る（タブはそのまま。閉じるかは持ち主が決める） */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    // AI の操作位置の枠は消さない（終わった後のタブで最後に触った所が分かる。人が触ったら browser-host が消す）
    for (const a of this.attached.values()) a.cleanup();
    this.attached.clear();
    this.sessions.clear();
  }

  /** テストの押す・打つの命令から、操作した要素を囲む */
  private async point(tab: RelayTab, method: string, p: Record<string, unknown>): Promise<void> {
    if (method === 'Input.dispatchMouseEvent' && p.type === 'mouseMoved') touched(tab, Number(p.x), Number(p.y));
    else if (method === 'Input.dispatchMouseEvent' && p.type === 'mousePressed') {
      touched(tab, Number(p.x), Number(p.y), true);
      await pointAt(tab, Number(p.x), Number(p.y));
    }
    else if (method === 'Input.dispatchTouchEvent' && p.type === 'touchStart') {
      const first = (p.touchPoints as Array<{ x?: number; y?: number }> | undefined)?.[0];
      if (first) {
        touched(tab, Number(first.x), Number(first.y), true);
        await pointAt(tab, Number(first.x), Number(first.y));
      }
    } else if (method === 'Input.insertText' || (method === 'Input.dispatchKeyEvent' && p.type !== 'keyUp')) void pointFocused(tab);
  }

  private out(m: Sent): void {
    if (!this.closed) this.send(JSON.stringify(m));
  }

  private tabOfTarget(targetId: unknown): RelayTab | undefined {
    return this.tabs.find((t) => this.attached.get(t.id)?.targetId === targetId);
  }

  private info(tab: RelayTab, targetId: string) {
    return { targetId, type: 'page', title: tab.getTitle(), url: tab.getURL(), attached: true, canAccessOpener: false, browserContextId: BROWSER_CONTEXT_ID };
  }

  /** ブラウザ階層の命令 */
  private async browserCommand(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'Browser.getVersion':
        return { protocolVersion: '1.3', product: `Chrome/${process.versions.chrome ?? ''}`, revision: '', userAgent: '', jsVersion: process.versions.v8 ?? '' };
      case 'Target.setAutoAttach':
        // 本物の Chrome と同じく、いまあるタブの attachedToTarget を出してから返事をする
        // （connectOverCDP は返事の時点のページを持って戻る）
        this.autoAttach = true;
        for (const t of [...this.tabs]) await this.attach(t).catch(() => undefined);
        return {};
      case 'Target.setDiscoverTargets':
      case 'Browser.setDownloadBehavior':
      case 'Browser.close':
        return {};
      case 'Target.getTargetInfo':
        return { targetInfo: { targetId: 'browser', type: 'browser', title: '', url: '', attached: true, canAccessOpener: false } };
      case 'Target.getBrowserContexts':
        return { browserContextIds: [] };
      case 'Target.getTargets':
        return { targetInfos: [...this.attached.entries()].flatMap(([id, a]) => {
          const t = this.tabs.find((x) => x.id === id);
          return t ? [this.info(t, a.targetId)] : [];
        }) };
      case 'Target.attachToTarget': {
        // 写しを流す（screencast）など、Playwright が同じタブにもう 1 本セッションを開く
        const tab = this.tabOfTarget(params.targetId);
        if (!tab) throw new Error(t('そのタブは見せていません'));
        const { sessionId } = (await tab.debugger.sendCommand('Target.attachToTarget', { targetId: params.targetId, flatten: true })) as { sessionId: string };
        this.attached.get(tab.id)?.mine.add(sessionId);
        this.sessions.set(sessionId, tab);
        return { sessionId };
      }
      case 'Target.closeTarget': {
        const tab = this.tabOfTarget(params.targetId);
        if (tab) this.closeTab(tab);
        return { success: Boolean(tab) };
      }
      case 'Target.createTarget':
        throw new Error(t('タブは echo が開きます'));
      default:
        throw new Error(t('echo のタブでは使えません: {method}', { method }));
    }
  }

  private async attach(tab: RelayTab): Promise<void> {
    if (this.closed || this.attached.has(tab.id) || tab.isDestroyed()) return;
    if (!tab.debugger.isAttached()) tab.debugger.attach('1.3');
    const { targetInfo } = (await tab.debugger.sendCommand('Target.getTargetInfo')) as { targetInfo: { targetId: string } };
    const targetId = targetInfo.targetId;
    const { sessionId } = (await tab.debugger.sendCommand('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    if (this.closed || tab.isDestroyed()) return;
    // このつなぎのセッション（と、その下の iframe・worker のセッション）の知らせだけ流す
    const mine = new Set([sessionId]);
    const onMessage = (_e: unknown, method: string, p: Record<string, unknown>, from?: string) => {
      if (!from || !mine.has(from)) return;
      if (method === 'Target.attachedToTarget' && typeof p.sessionId === 'string') {
        mine.add(p.sessionId);
        this.sessions.set(p.sessionId, tab);
      }
      if (method === 'Target.detachedFromTarget' && typeof p.sessionId === 'string') {
        mine.delete(p.sessionId);
        this.sessions.delete(p.sessionId);
      }
      this.out({ method, params: p, sessionId: from });
    };
    tab.debugger.on('message', onMessage as never);
    this.sessions.set(sessionId, tab);
    this.attached.set(tab.id, {
      targetId,
      sessionId,
      mine,
      cleanup: () => {
        for (const [sid, t] of this.sessions) if (t === tab) this.sessions.delete(sid);
        // 破棄済みの WebContents は debugger に触っただけで「Object has been destroyed」を投げる（タブを閉じた・
        // アプリを終了した合図 'destroyed' からここに来る）。リスナーは WebContents と一緒に消えるので、何もしない
        if (tab.isDestroyed()) return;
        tab.debugger.removeListener('message', onMessage as never);
        // 写しのセッションなど、このつなぎが開いたものは全部閉じる（iframe の子は親と一緒に閉じる）
        for (const sid of [sessionId, ...[...mine].filter((x) => x !== sessionId)]) void tab.debugger.sendCommand('Target.detachFromTarget', { sessionId: sid }).catch(() => undefined);
      },
    });
    this.out({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo: this.info(tab, targetId), waitingForDebugger: false } });
  }
}
