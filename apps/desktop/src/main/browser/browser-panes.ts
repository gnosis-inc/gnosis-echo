import type { BrowserLayout, BrowserLayoutSession, BrowserLog, BrowserPaneLayout, HistoryEntry, OtherTargetLayout, Step } from '@gnosis-echo/core';
import type { WebContents } from 'electron';
import { BrowserHost, type BrowserHostDeps, type BrowserIdentity, type BrowserOpenArgs, type BrowserState } from './browser-host';
import { DEFAULT_TAB_IDLE_HOURS, SessionPane, type SessionPaneDeps } from './browser-pane';
import { t } from '../i18n.ts';

export type PaneId = 'a' | 'b';

/** 2 つ目のペイン（B）の様子。renderer が左右に並べるのに使う */
export type PaneState = { state: BrowserState | null; sync: boolean };

type PanesDeps = Omit<BrowserHostDeps, 'emitState' | 'onStep'> & {
  syncBlocked?: () => boolean;
  observeStep?: (step: Step, host: BrowserHost, tabId: string) => void;
  /** ペイン A の状態（今まで通り） */
  emitState: (state: BrowserState) => void;
  /** ペイン B の状態と「入力の同期」の on/off */
  emitPane: (pane: PaneState) => void;
  /** 並びを書く（null = 人が閉じたので消す）。更新・終了のあと同じ並びで開き直すため */
  saveLayout?: (layout: BrowserLayout | null) => void;
  /** 共通のセッションの並びを書く（空 = 人が共通のタブを全部閉じた）。プロジェクトの並びとは別に echo 本体へ */
  saveCommonLayout?: (sessions: BrowserLayoutSession[]) => void;
  /** 見ていないテスト先の並びを書く（#1513。毎回全部。空 = ほかのテスト先のタブは無い）。echo 本体へ */
  saveOtherLayouts?: (targets: OtherTargetLayout[]) => void;
  /** 新しいセッションのログイン状態の一時の置き場を 1 つ作る（ファイルのパス） */
  newStash?: () => string;
  /** 裏に回したテスト先のページの履歴（そのテスト先の遷移図へ） */
  emitParkedHistory?: (entry: HistoryEntry, projectRoot: string) => void;
  /** 使われていないタブを閉じるまでの時間（時間。0 = 閉じない）。無ければ既定 */
  tabIdleHours?: () => number;
} & Pick<SessionPaneDeps, 'keptAccounts' | 'forgetKept' | 'keptStashPath' | 'claimFresh'>;

/** 手を起こしてから、その結果として向こうで記録された手を同期し返さない時間 */
const MIRROR_MUTE_MS = 1500;
/** 放ってあるタブを見回る間隔 */
const IDLE_SWEEP_MS = 60 * 1000;
const RELEASED_KEEP = 200;
/** 並びを書くまで待つ時間（読み込み中は状態が細かく何度も来る） */
const LAYOUT_SAVE_MS = 400;

/**
 * アプリの中のブラウザを 2 つまで並べる（A/B）。A は常にある。B は「並べる」で作り、閉じれば無くなる。
 * 各ペインはセッション（アカウント×端末）を何個も持つ（SessionPane）。
 * 「入力の同期」が on の間、片方で人がした手（click / fill / select / press）と URL 欄・戻る・進む・再読み込みを
 * もう片方の見えているセッションにも入れる。同期で起きた手は向こうの履歴にも残るが、同期し返さない。
 */
export class BrowserPanes {
  readonly a: SessionPane;
  private b: SessionPane | null = null;
  private syncOn = false;
  /** 同期で手を起こした直後（この間に届いた手は同期し返さない） */
  private muteUntil = new Map<SessionPane, number>();
  /** 閉じている・開き直している最中は並びを書かない（途中の並びで上書きしない） */
  private holdLayout = 0;
  private layoutTimer: NodeJS.Timeout | null = null;
  /** 使われずに閉じたタブの id（CLI がその id で戻ってきたとき、閉じたわけを答える） */
  readonly released = new Set<string>();

  constructor(private readonly deps: PanesDeps) {
    this.a = this.make('a');
    // 放ってあるタブを閉じる（見ているテスト先の分。裏に回したものは戻ったときに）
    setInterval(() => {
      const hours = this.deps.tabIdleHours?.() ?? DEFAULT_TAB_IDLE_HOURS;
      for (const p of [this.a, this.b]) for (const id of p?.releaseIdleTabs(hours) ?? []) this.released.add(id);
      // 覚えるのは新しい方から RELEASED_KEEP まで
      for (const id of [...this.released].slice(0, Math.max(0, this.released.size - RELEASED_KEEP))) this.released.delete(id);
    }, IDLE_SWEEP_MS).unref();
  }

  private make(pane: PaneId): SessionPane {
    const sp: SessionPane = new SessionPane({
      win: this.deps.win,
      preload: this.deps.preload,
      emitHistory: this.deps.emitHistory,
      log: this.deps.log,
      syncSessionLogout: this.deps.syncSessionLogout,
      onFilesChanged: this.deps.onFilesChanged,
      onAccountsChanged: this.deps.onAccountsChanged,
      onVisit: this.deps.onVisit,
      onTitle: this.deps.onTitle,
      onFavicon: this.deps.onFavicon,
      net: this.deps.net,
      emitState: (state) => {
        if (pane === 'a') this.deps.emitState(state);
        // 裏に置いてきた B（別のテスト先）の知らせは画面に出さない
        else if (sp === this.b) this.emitPane(state);
        else return;
        this.scheduleLayout();
      },
      onStep: (step, host, tabId) => { this.deps.observeStep?.(step, host, tabId); this.onStep(sp, step); },
      mirrorStep: (step) => this.onStep(sp, step),
      onKey: this.deps.onKey,
      onPageLink: this.deps.onPageLink,
      onPageReady: this.deps.onPageReady,
      onDevTools: this.deps.onDevTools,
      sharedLogins: this.deps.sharedLogins,
      loginsFor: this.deps.loginsFor,
      makeHost: (deps) => new BrowserHost(deps),
      newStash: this.deps.newStash,
      emitParkedHistory: this.deps.emitParkedHistory,
      keptAccounts: this.deps.keptAccounts,
      forgetKept: this.deps.forgetKept,
      keptStashPath: this.deps.keptStashPath,
      claimFresh: this.deps.claimFresh,
    });
    return sp;
  }

  private emitPane(state: BrowserState | null = this.b?.state() ?? null): void {
    this.deps.emitPane({ state: state && state.open ? state : null, sync: this.syncOn && this.b !== null && !this.deps.syncBlocked?.() });
  }

  get split(): boolean {
    return this.b !== null && this.b.isOpen;
  }

  get sync(): boolean {
    return this.syncOn && this.split && !this.deps.syncBlocked?.();
  }

  pane(id: PaneId | undefined): SessionPane | null {
    return id === 'b' ? this.b : this.a;
  }

  /** そのペインの見えているセッション */
  host(pane: PaneId | undefined): BrowserHost | null {
    return this.pane(pane)?.host ?? null;
  }

  /** 両方のペインの、いまのテスト先のセッション全部（CLI の通信・画面の操作が扱うもの） */
  allHosts(): BrowserHost[] {
    return [...this.a.allHosts(), ...(this.b?.allHosts() ?? [])];
  }

  /** 裏に回したテスト先（A の裏・置いてきた B）も含めた全部（計測の送信・通信の細工の設定を当て直す） */
  everyHost(): BrowserHost[] {
    return [...this.a.everyHost(), ...(this.b?.everyHost() ?? [])];
  }

  /** このセッションを持つペイン */
  paneOf(host: BrowserHost): SessionPane | null {
    if (this.a.has(host)) return this.a;
    if (this.b?.has(host)) return this.b;
    return null;
  }

  /** 送り主のページを持つセッション（browser:step / browser:seed の振り分け） */
  ownerOf(wc: WebContents): BrowserHost | null {
    if (this.a.ownerOf(wc)) return this.a.ownerOf(wc);
    if (this.b?.ownerOf(wc)) return this.b.ownerOf(wc);
    return null;
  }

  /** ペイン B を開く（無ければ作る）。A と同じ対象で、別のアカウントや端末 */
  async openB(args: BrowserOpenArgs): Promise<BrowserState> {
    // テスト先の切り替えで閉じ始めた B の書き戻しを待ってから（同じ保存ファイルを古いまま読まない）
    const gen = this.gen;
    // A・B どちらで閉じ始めた書き戻しも待つ（同じアカウントを B で開くこともある）
    await this.a.closingNow;
    if (gen !== this.gen) throw new Error(t('テスト先が替わったので、右のブラウザを開きませんでした'));
    const b = (this.b ??= this.make('b'));
    await b.open(args);
    // 開く間にテスト先が替わった（この B は裏へ置いてきた・閉じた）: 替えた先の B として見せない
    if (gen !== this.gen || this.b !== b) throw new Error(t('テスト先が替わったので、右のブラウザを開きませんでした'));
    this.emitPane();
    return b.state();
  }

  /** ペイン B を閉じる（並べるのをやめる）。既定は人が閉じた（新しいセッションの一時の置き場も消す） */
  /** 終えるとき: 両方の枠の閉じたタブの控えを空にし、人が閉じた新しいアカウントの置き場を消す */
  forgetClosed(): void {
    this.a.forgetClosed();
    this.b?.forgetClosed();
  }

  async closeB(opts: { forget?: boolean } = { forget: true }): Promise<void> {
    const b = this.b;
    if (!b) return;
    this.b = null;
    this.syncOn = false;
    await b.close(opts);
    // 閉じ終わるまでに裏から戻した B があれば、それを見せたまま（閉じた古い B の知らせで消さない）
    this.emitPane();
    // 並べるのをやめたことも並びに書く（書かないと、終了で書き直さないまま落ちたとき、次の起動で閉じた B が戻る）。
    // 全部閉じる間（closeAll）は holdLayout で書かない
    this.scheduleLayout();
  }

  /** 右のペイン（B）のいまの状態（画面がテスト先の切り替えで B を空にしたあと読み直す） */
  paneState(): PaneState {
    const state = this.b?.state() ?? null;
    return { state: state && state.open ? state : null, sync: this.syncOn && this.b !== null && !this.deps.syncBlocked?.() };
  }

  setSync(on: boolean): void {
    this.syncOn = on && !this.deps.syncBlocked?.();
    this.emitPane();
    this.scheduleLayout();
  }

  /** そのペインの view を隠して写しを返す（URL 欄の予測をページの上に出す間） */
  cover(on: boolean, pane: PaneId | undefined): Promise<string | null> {
    return this.pane(pane)?.cover(on) ?? Promise.resolve(null);
  }

  /** 両方を見せる／隠す */
  setVisible(visible: boolean): void {
    this.a.setVisible(visible);
    this.b?.setVisible(visible);
  }

  /** 両方のペインの console・通信の失敗（時刻順） */
  logs(from: string, to: string): BrowserLog[] {
    return [...this.a.logs(from, to), ...(this.b?.logs(from, to) ?? [])].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
  }

  /**
   * 全部閉じる。forget = 人が閉じた（並びを消す）。それ以外（終了・プロジェクトの切り替え）は
   * いまの並びを書いてから閉じ、次に開くときその並びで開き直す。keepCommon = A の共通のセッションは残す（プロジェクトの切り替え）
   */
  async closeAll(opts: { forget?: boolean; keepCommon?: boolean } = {}): Promise<void> {
    if (this.layoutTimer) {
      clearTimeout(this.layoutTimer);
      this.layoutTimer = null;
    }
    if (opts.forget) {
      // 人が閉じた: ほかのテスト先のタブも一緒に閉じるので、その並びも消す
      this.deps.saveLayout?.(null);
      this.deps.saveOtherLayouts?.([]);
    } else if (this.holdLayout === 0 && this.a.isOpen) this.saveLayoutNow();
    this.holdLayout++;
    try {
      // A と B は同時に閉じ始める（B の書き戻しを待つ間に A のセッションを開き直されて、古い保存を読まれないように）。
      // 裏に置いてきた B も閉じる（人が閉じたのはいまのテスト先なので、そちらの一時の置き場は消さない）
      await Promise.all([this.closeB({ forget: opts.forget }), this.a.close(opts)]);
    } finally {
      this.holdLayout--;
    }
  }

  /** ブラウザを開いているテスト先（左右とも） */
  openRoots(): string[] {
    return [...new Set([...this.a.openRoots(), ...(this.b?.openRoots() ?? [])])];
  }

  /** そのテスト先のブラウザだけを左右とも閉じる（#1555）。すぐ開き直しても、書き戻しが終わるまで待たせる */
  closeRoot(root: string): Promise<unknown> {
    const done = Promise.all([this.a.closeRoot(root), this.b?.closeRoot(root)]);
    this.a.holdOpenUntil(done);
    this.b?.holdOpenUntil(done);
    return done;
  }

  /**
   * テスト先を替える（projectPath を替える前に呼ぶ）。いまの並びを書く。A・B とも、どのテスト先のセッションも閉じず・裏へ回さず、
   * 替えた先のセッションがあれば前に出す（#1346 段 4）。A に替えた先のセッションがあれば true（ページを読み直さない）
   */
  switchProject(from: string | null, to: string): boolean {
    if (this.layoutTimer) {
      clearTimeout(this.layoutTimer);
      this.layoutTimer = null;
    }
    if (this.holdLayout === 0 && this.a.isOpen) this.saveLayoutNow();
    if (from !== to) this.gen++;
    this.b?.switchProject(from, to);
    this.emitPane();
    return this.a.switchProject(from, to);
  }


  // ---- 並び ----

  /** いまの並び。A が開いていなければ null */
  layout(): BrowserLayout | null {
    const a = this.a.layout();
    if (!a) return null;
    const b = this.b?.layout() ?? null;
    return { a, ...(b ? { b, sync: this.syncOn } : {}), t: new Date().toISOString() };
  }

  /** 少し待って並びを書く（ほかのテスト先を裏で開き直し終えたあと） */
  saveLayoutSoon(): void {
    this.scheduleLayout();
  }

  private scheduleLayout(): void {
    if (!this.deps.saveLayout || this.holdLayout > 0) return;
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    this.layoutTimer = setTimeout(() => {
      this.layoutTimer = null;
      if (this.holdLayout === 0) this.saveLayoutNow();
    }, LAYOUT_SAVE_MS);
  }

  private saveLayoutNow(): void {
    try {
      // 見ていないテスト先のタブ（左の欄に 1 列に並ぶ #1346）。いまのテスト先のタブが無くても書く
      this.deps.saveOtherLayouts?.(this.a.otherRoots().flatMap((root) => {
        const a = this.a.layoutOfRoot(root);
        return a ? [{ root, a }] : [];
      }));
    } catch (e) {
      this.deps.log(t('ブラウザの並びを書けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
    const layout = this.layout();
    // A が閉じて空になった（落ちた等）だけでは消さない。消すのは人が閉じたとき（closeAll の forget・最後のタブを閉じた closed）
    if (!layout) {
      if (this.a.state().closed) {
        this.deps.saveCommonLayout?.([]);
        this.deps.saveLayout?.(null);
      }
      return;
    }
    try {
      // 共通のセッションの並びは echo 本体へ（プロジェクトに属さない。どのプロジェクトで開いても再開する）
      this.deps.saveCommonLayout?.(layout.a.sessions.filter((s) => s.common));
      // 共通のセッションだけ = プロジェクトを替えて開き直す前。前に書いたプロジェクトの並びを消さない
      if (!this.a.hasProjectSession) return;
      this.deps.saveLayout?.({ ...layout, a: { ...layout.a, sessions: layout.a.sessions.filter((s) => !s.common) } });
    } catch (e) {
      this.deps.log(t('ブラウザの並びを書けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /**
   * 前の並びで開き直す（A のセッションとタブ、並べた B と入力の同期）。開けたセッションが 1 つも無ければ false
   * （呼ぶ側が既定の開き方にする）
   */
  restore(layout: BrowserLayout, argsFor: (s: BrowserIdentity & { url: string; stash?: string; login?: boolean }) => BrowserOpenArgs | null): Promise<boolean> {
    // 開き直している最中にもう一度頼まれても（renderer の開くが重なる）、タブを二重に足さない
    this.restoring ??= this.restoreNow(layout, argsFor).finally(() => {
      this.restoring = null;
    });
    return this.restoring;
  }

  private restoring: Promise<boolean> | null = null;

  /** いま見ているテスト先をまだ知らなければ覚える（SessionPane.adoptRoot） */
  adoptRoot(root: string): void {
    this.a.adoptRoot(root);
    this.b?.adoptRoot(root);
  }

  /**
   * 見ていないテスト先の前の並びを、A に裏で開き直す（#1513）。開き直している間は並びを書かない（途中の並びで上書きしない）
   */
  async restoreParked(root: string, layout: BrowserPaneLayout, argsFor: (s: BrowserIdentity & { url: string; stash?: string; login?: boolean }) => BrowserOpenArgs | null): Promise<boolean> {
    this.holdLayout++;
    try {
      return await this.a.restoreParked(root, layout, argsFor);
    } finally {
      this.holdLayout--;
      this.scheduleLayout();
    }
  }
  /** テスト先を替えた回数（B の書き戻しを待つ間に替わったら、前のテスト先の B を開かない） */
  private gen = 0;

  get isRestoring(): boolean {
    return this.restoring !== null;
  }

  private async restoreNow(layout: BrowserLayout, argsFor: (s: BrowserIdentity & { url: string; stash?: string; login?: boolean }) => BrowserOpenArgs | null): Promise<boolean> {
    this.holdLayout++;
    // 戻し始めた時のテスト先。途中で替わったら、前のテスト先の B は戻さない
    const gen = this.gen;
    const root = this.a.root;
    // 前に戻し切れなかった残りを戻す: もう開いている B のセッションは開き直さない（タブを二重に足さない）
    const resume = this.a.resuming;
    try {
      if (!(await this.a.restore(layout.a, argsFor))) return false;
      // 並べた B を戻す前に替わった: 戻ったら B を戻す（A はもう開いているので、そのままだと B を戻しに来ない）
      if (gen !== this.gen) {
        if (layout.b) this.a.markIncomplete(root);
        return true;
      }
      // B にこのテスト先のセッションがもう開いている（戻し切れなかったのは A だけ）: B は戻し直さない。
      // B に開いているのが別のテスト先のセッションだけなら、このテスト先の B は戻す（#1346）
      if (layout.b && !(this.b?.hasProjectSession && !resume)) {
        await this.a.closingNow;
        if (gen !== this.gen) {
          this.a.markIncomplete(root);
          return true;
        }
        if (!this.b) this.b = this.make('b');
        const b = this.b;
        const ok = await b.restore(layout.b, argsFor, resume);
        // 戻している間にテスト先が替わった（B は裏へ置いてきた）: 同期の設定を今のテスト先に当てない
        if (gen !== this.gen) {
          this.a.markIncomplete(root);
          return true;
        }
        if (ok) this.syncOn = layout.sync === true;
        else if (this.b === b) this.b = null;
        this.emitPane();
      }
      return true;
    } finally {
      this.holdLayout--;
      this.scheduleLayout();
    }
  }

  private targets(from: SessionPane): SessionPane[] {
    return this.sync ? [this.a, this.b].filter((p): p is SessionPane => p !== null) : [from];
  }

  /** URL 欄から（同期が on なら両方へ） */
  async go(url: string, pane: PaneId | undefined): Promise<void> {
    const from = this.pane(pane);
    if (!from) return;
    await Promise.all(this.targets(from).map((p) => p.go(url)));
  }

  /** 戻る・進む・再読み込み（同期が on なら両方へ） */
  navigate(action: 'back' | 'forward' | 'reload' | 'stop', pane: PaneId | undefined): void {
    const from = this.pane(pane);
    if (!from) return;
    for (const p of this.targets(from)) p.navigate(action);
  }

  private onStep(from: SessionPane, step: Step): void {
    if (!this.sync) return;
    const other = from === this.a ? this.b : this.a;
    const target = other?.host;
    if (!other || !target || !target.isOpen) return;
    if ((this.muteUntil.get(from) ?? 0) > Date.now()) return;
    this.muteUntil.set(other, Date.now() + MIRROR_MUTE_MS);
    void target.mirror(step).then((r) => {
      if (r === 'not-found') this.deps.log(t('同期先に同じ要素が見つかりませんでした: {step}', { step: step.describe }));
    });
  }
}
