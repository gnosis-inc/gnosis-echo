import { freshSessionIdOf, keepTabUrl, type BrowserLog, type ControlLoginResult, type BrowserPaneLayout, type HistoryEntry, type Step } from '@gnosis-echo/core';
import type { WebContents } from 'electron';
import type { AiTabLease, BrowserHost, BrowserHostDeps, BrowserIdentity, BrowserOpenArgs, BrowserState, ReviewTabMark } from './browser-host';
import type { PageView } from './page-driver';
import { t } from '../i18n.ts';
import { planSessionMove } from './tab-order.ts';
import { waitLoggedIn, type LoginRef } from './browser-login.ts';

/**
 * セッションの鍵。新しいセッション（fresh）は番号ごとに別、ほかはアカウント×端末で 1 つ（echo 共通のセッションは別の名前空間）。
 * テスト先のセッションはテスト先のフォルダを頭に付ける（全部のテスト先のタブを 1 列に並べるので、別のテスト先の同じアカウントと分ける #1346）。
 * root か開き方の projectRoot が無ければ付けない（前の並びの鍵・テスト先を持たない呼び出し）
 */
export const identityKey = (i: BrowserIdentity & { projectRoot?: string }): string => {
  const base = i.fresh ? `new-${i.fresh}@${i.device}` : i.common ? `common:${i.account}@${i.device}` : `${i.account}@${i.device}`;
  const root = i.common ? undefined : (i.root ?? i.projectRoot);
  return root ? `${root}|${base}` : base;
};

/** テスト先を外した鍵（前の並びに書く・並びと照らす） */
const localKey = (i: BrowserIdentity): string => identityKey({ ...i, root: undefined });

export type SessionPaneDeps = BrowserHostDeps & {
  /** セッション（BrowserHost）を作る。Electron に依らないよう外から渡す（テストでは偽物） */
  makeHost: (deps: BrowserHostDeps) => BrowserHost;
  /** 新しいセッションのログイン状態の一時の置き場を 1 つ作る（ファイルのパス）。無ければメモリだけ */
  newStash?: () => string;
  /** 裏に回したテスト先のページの履歴（そのテスト先の遷移図へ。いま見ているテスト先の履歴・遷移図には流さない） */
  emitParkedHistory?: (entry: HistoryEntry, projectRoot: string) => void;
  /**
   * 前に出ているページで人がした手のうち、いまのテスト先のものでないもの（並べた右に残した別のテスト先のページ #1346）。
   * 遷移図・記録には流さず、入力の同期だけに使う
   */
  mirrorStep?: (step: Step) => void;
  /** 残した新しいアカウント（そのテスト先の。null = いまのテスト先）。左の欄に出す・番号を重ねない・開き直すときに置き場を使う */
  keptAccounts?: (root: string | null) => Array<{ fresh: number; device: string; stash: string }>;
  /**
   * 新しいアカウントの置き場を消す（台帳から外し、置き場・手順・キーチェーンの値も消す）。人が閉じた新しいアカウントは、
   * ⌘⇧T で開き直せる間（閉じたタブの控えにある間）だけ置き場を残し、控えから外れたら・終えるときにこれで消す
   */
  forgetKept?: (root: string | null, stash: string) => void;
  /** 残した台帳の置き場の id → ファイルのパス（空なら null） */
  keptStashPath?: (id: string) => string | null;
  /** 作った新しいアカウントの置き場を、このテスト先・番号・端末のものとして台帳に結びつける */
  claimFresh?: (root: string | null, s: { fresh: number; device: string; stash: string }) => void;
};

const EMPTY: BrowserState = { open: false, account: '', device: 'pc', url: '', title: '', favicon: null, loading: false, canGoBack: false, canGoForward: false, consoleErrors: 0, failedRequests: 0, tabs: [], verify: null, conditions: {}, autoLogin: null, savedLogin: null, codeNeed: false, savePrompt: null, netRules: 0, zoom: 100, find: null, passkey: null };

/** fresh を除いた開き方（新しいセッションの番号はペインが振る） */
export type FreshOpenArgs = Omit<BrowserOpenArgs, 'fresh'>;

/** 人のタブ・テストの実行が残したタブを、誰も使わなくなってから閉じるまで（既定。設定 → ブラウザで変えられる） */
export const DEFAULT_TAB_IDLE_HOURS = 4;
/** AI・CLI が立てたタブを、誰も使わなくなってから閉じるまで */
export const AI_TAB_IDLE_MS = 30 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** 前の並びから戻す新しいセッションの番号の上限（それより大きい・整数でないものは次の番号を振る） */
const FRESH_MAX = 999;

/**
 * ブラウザの枠（ペイン）1 つ。アカウント×端末ごとのセッション（BrowserHost）を何個も持ち、タブの列にまとめて出す。
 *
 * セッション = Cookie を共有しない別のブラウザ。管理者と一般の両方でログインしたまま、タブで行き来できる。
 * 見えるのは 1 つのセッションの 1 つのタブだけで、ほかは隠す。アカウント・端末を替える（札のメニュー）は
 * そのセッションのタブへ移るか無ければ作ること。セッションの最後のタブを閉じたら、そのセッションごと閉じる
 * （ほかにセッションが無ければ対象の URL で開き直す = 今まで通り）。
 *
 * 「新しいセッション」（openFresh）はアカウントの保存ファイルを読まず・書かない、毎回別の Cookie 空間。何個でも作れる。
 * ログイン状態は一時の置き場（newStash）に書き戻し、更新・終了のあとも開き直せる。人が閉じたら左の欄から消える
 * （名前の無いブラウザは残さない #1346）。置き場は閉じたタブの控えにある間だけ残し、⌘⇧T でログインごと開き直せる。
 * 残したいなら saveAs で名前を付けてアカウントとして保存する（そのアカウントのセッションになる）。
 * echo 共通のセッション（common。端末に 1 つ）も同じ枠に並ぶ。ログイン状態の置き場が echo 本体で、操作を履歴に残さないだけが違う。
 */
export class SessionPane {
  private hosts = new Map<string, BrowserHost>();
  /** テスト先ごとに最後に前に出ていたセッションの鍵（テスト先を替えたら、そのテスト先のこのセッションを前に出す） */
  private lastActive = new Map<string, string>();
  /** テスト先の切り替えで閉じ始めたセッションの書き戻し。次に開くときはこれを待つ（古いログイン状態を読まない・上書きされない） */
  private closing: Promise<unknown> = Promise.resolve();
  /** テスト先を替えた回数（書き戻しを待つ間に替わったら、前のテスト先の開く頼みは捨てる） */
  private gen = 0;
  /** いま見ているテスト先のフォルダ（履歴の振り分け。null = まだ替えていない） */
  private currentRoot: string | null = null;
  /** ペインごと裏に回している（B を別のテスト先に置いてきた）。見せない・履歴は裏として流す */
  private suspended = false;
  /** 並びを戻す途中でテスト先が替わって、戻し切れていないテスト先（戻ったら残りを戻す） */
  private incomplete = new Set<string>();
  /** 並びを戻した進み具合（テスト先のフォルダ → 並びの鍵ごと）。戻し切れなかった残りを戻すときに使う */
  private progress = new Map<string, Map<string, { key: string; done: boolean }>>();
  /** 新しいセッションの番号（ペインの中で 1 から） */
  private lastFresh = 0;
  /** 閉じて残すか決めている途中の新しいアカウント（鍵 → 終わり）。その間に同じ番号を開くなら待つ・新しい番号に使わない */
  private retiring = new Map<string, Promise<void>>();
  /** 閉じたタブ（新しい順。⌘⇧T で開き直す）。新しいアカウントの分は、ここにある間その置き場を消さない */
  private closed: Array<{ args: BrowserOpenArgs; url: string }> = [];
  /** 閉じて書き戻している途中の新しいアカウントの置き場（その間は消さない。書き戻しが終わってから決める） */
  private retiringStash = new Set<string>();
  /** 人が最後のブラウザの最後のタブを閉じた（開いているブラウザが無い間、画面に開き直させない。開く・テスト先を替える・全部閉じるで戻す） */
  private shutByHuman = false;
  private activeKey: string | null = null;
  private visible = true;
  /** URL 欄の予測を出している間は view を隠して写しを出す（DOM は view の上に重ねられない） */
  private covered = false;
  private bounds = { x: 0, y: 0, width: 0, height: 0 };
  private readonly deps: SessionPaneDeps;

  constructor(deps: SessionPaneDeps) {
    this.deps = deps;
  }

  // ---- セッション ----

  /** 見えているセッション */
  get host(): BrowserHost | null {
    return (this.activeKey && this.hosts.get(this.activeKey)) || null;
  }

  get isOpen(): boolean {
    return [...this.hosts.values()].some((h) => h.isOpen);
  }

  get isVisible(): boolean {
    return this.visible && this.isOpen;
  }

  get identity(): BrowserIdentity | null {
    return this.host?.identity ?? null;
  }

  /** いまのテスト先のセッション全部（と共通のセッション）。CLI の通信の一覧・消去などはこれだけを扱う */
  allHosts(): BrowserHost[] {
    return [...this.hosts.values()].filter((h) => this.inCurrent(h));
  }

  /** ほかのテスト先のセッションも含めた全部（計測の送信・通信の細工の設定を当て直す、送り主の振り分け） */
  everyHost(): BrowserHost[] {
    return [...this.hosts.values()];
  }

  /** いまのテスト先のセッションか共通のセッション（まだテスト先を替えていなければ全部） */
  private inCurrent(h: BrowserHost): boolean {
    const root = h.identity?.common ? null : h.openArgs?.projectRoot;
    return this.currentRoot === null || !root || root === this.currentRoot;
  }

  /** 共通のセッションを閉じる（B を裏へ置いてくる前。共通のログイン状態を書き戻すブラウザを 2 つにしない） */
  closeCommon(): Promise<unknown> {
    const hs = [...this.hosts].filter(([, h]) => h.identity?.common);
    for (const [k] of hs) this.hosts.delete(k);
    if (this.activeKey && !this.hosts.has(this.activeKey)) this.activeKey = [...this.hosts.keys()][0] ?? null;
    return Promise.all(hs.map(([, h]) => h.close()));
  }

  /** 次に開く前に、この書き戻し（ほかのペインで閉じ始めたセッション）も待つ */
  holdOpenUntil(p: Promise<unknown>): void {
    this.closing = Promise.all([this.closing, p]).catch(() => undefined);
  }

  /** ペインごと裏へ回す・戻す（B を別のテスト先に置いてくる）。裏の間は見せず、履歴はそのテスト先へ */
  setSuspended(on: boolean): void {
    this.suspended = on;
    // 裏へ回すとき、戻している途中・開く途中の頼みは捨てる（裏のペインに前のテスト先のページを開き続けない）
    if (on) this.gen++;
    if (on) for (const h of this.hosts.values()) h.setVisible(false);
    else this.host?.setVisible(this.visible && !this.covered);
  }

  /**
   * いま見ているテスト先をまだ知らなければ覚える（起動したときは替える前の前の並びから開くので、switchProject が来ていない）。
   * 知らないままだと全部のテスト先のタブを「いまのテスト先」として並びに書く。ほかのテスト先を裏で開き直す前に呼ぶ（#1513）
   */
  adoptRoot(root: string): void {
    this.currentRoot ??= root;
  }

  /** 全部閉じた回数（人の「閉じる」・終了。裏で開き直している途中なら、そこでやめる #1513） */
  private closeCount = 0;
  /** テスト先ごとに、1 つだけ閉じた回数（closeRoot）。裏で開き直している途中に閉じられたかを見る */
  private rootCloseCount = new Map<string, number>();

  get closedTimes(): number {
    return this.closeCount;
  }

  /** いま見ているテスト先のフォルダ */
  get root(): string | null {
    return this.currentRoot;
  }

  /** いまのテスト先の並びを戻し切れていない（戻ったら残りを戻す） */
  get resuming(): boolean {
    return this.currentRoot !== null && this.incomplete.has(this.currentRoot);
  }

  /** そのテスト先の並びを戻し切れていない（戻ったら残りを戻す）。並べた B を戻す前に替わったときにも呼ぶ */
  markIncomplete(root: string | null = this.currentRoot): void {
    if (root) this.incomplete.add(root);
  }

  /** いま見ているテスト先のページか（ほかのテスト先・閉じている途中・置いてきたペインのものでない） */
  private isHere(host: BrowserHost | null): boolean {
    if (this.suspended || !host || !this.has(host)) return false;
    return this.inCurrent(host);
  }

  /** 閉じ始めたセッションの書き戻し（ほかのペインが開く前に待つ） */
  get closingNow(): Promise<unknown> {
    return this.closing;
  }

  has(host: BrowserHost): boolean {
    return [...this.hosts.values()].includes(host);
  }

  owns(wc: WebContents): boolean {
    return this.ownerOf(wc) !== null;
  }

  /** 送り主のページを持つセッション（ログイン状態の復元・ログイン画面・パスキーの振り分け）。裏のセッションも探す */
  ownerOf(wc: WebContents): BrowserHost | null {
    for (const h of this.everyHost()) if (h.owns(wc)) return h;
    return null;
  }

  private keyOf(host: BrowserHost): string | null {
    for (const [k, h] of this.hosts) if (h === host) return k;
    return null;
  }

  private make(): BrowserHost {
    // 状態の知らせは送り主の host で受ける（鍵で受けると、閉じ終わった前のセッションの知らせで同じ鍵の新しいセッションを外してしまう）
    let host: BrowserHost | null = null;
    const deps: BrowserHostDeps = {
      win: this.deps.win,
      preload: this.deps.preload,
      // 裏に回したテスト先のページの移動・操作は、いま見ているテスト先の履歴・遷移図へ流さない（履歴のファイルはそのテスト先に書く）
      // 履歴はページが属するテスト先で振り分ける。いま見ているテスト先のものだけ画面と遷移図へ、
      // それ以外（裏に回した・閉じている途中・置いてきた B）はそのテスト先の遷移図へ
      emitHistory: (e) => {
        if (this.isHere(host)) return this.deps.emitHistory(e);
        const root = host?.openArgs?.projectRoot;
        if (root) this.deps.emitParkedHistory?.(e, root);
      },
      // 裏のページ（裏に回した・閉じている途中）の読み込みの失敗・自動ログインの知らせは、いまのテスト先の実行ログに出さない
      log: (m) => {
        if (this.isHere(host)) this.deps.log(m);
      },
      syncSessionLogout: this.deps.syncSessionLogout,
      onFilesChanged: this.deps.onFilesChanged,
      net: this.deps.net,
      onStep: (step, h, tabId) => {
        if (this.isHere(host)) this.deps.onStep?.(step, h, tabId);
        else if (!this.suspended && host && host === this.host) this.deps.mirrorStep?.(step);
      },
      onKey: this.deps.onKey,
      onPageLink: this.deps.onPageLink,
      onPageReady: this.deps.onPageReady,
      onDevTools: this.deps.onDevTools,
      sharedLogins: this.deps.sharedLogins,
      loginsFor: this.deps.loginsFor,
      onAccountsChanged: this.deps.onAccountsChanged,
      onVisit: this.deps.onVisit,
      onTitle: this.deps.onTitle,
      onFavicon: this.deps.onFavicon,
      emitState: (s) => this.onHostState(host, s),
    };
    host = this.deps.makeHost(deps);
    return host;
  }

  private onHostState(h: BrowserHost | null, s: BrowserState): void {
    const key = h && this.keyOf(h);
    if (h && key && !s.open && !h.isOpen && this.hosts.size > 1) {
      // 自分で閉じた以外で空になった（落ちた等）セッションは外す
      this.drop(key);
    }
    this.emit();
  }

  private drop(key: string): void {
    this.hosts.delete(key);
    if (this.activeKey === key) {
      this.activeKey = null;
      const next = [...this.hosts.keys()][0];
      if (next) this.activate(next);
    }
  }

  private activate(key: string): void {
    if (this.activeKey === key) return;
    // ほかのテスト先のセッションへ移る: いまのテスト先で最後に前に出ていたものとして覚える（戻ってきたときに前に出す）
    const prev = this.host;
    const root = prev?.openArgs?.projectRoot;
    if (this.activeKey && root && !prev?.identity?.common && root !== this.hosts.get(key)?.openArgs?.projectRoot) this.lastActive.set(root, this.activeKey);
    this.host?.setVisible(false);
    this.activeKey = key;
    this.host?.setVisible(this.visible && !this.covered && !this.suspended);
  }

  /**
   * 開く。そのアカウント×端末のセッションがあればそれを見せる（url があればそこへ）、無ければ作る。
   * ほかのセッションは開いたまま隠す
   */
  async open(args: BrowserOpenArgs): Promise<BrowserState> {
    const gen = this.gen;
    await this.closing;
    // 書き戻しを待つ間にテスト先が替わった: 前のテスト先の頼みなので開かない（替えた先の同じアカウントのセッションを開き直さない）
    if (gen !== this.gen) return this.state();
    // 共通のセッションは番号を持たない（持つと共通の置き場でなく一時の置き場に読み書きする、見た目だけ共通の別のセッションになる）
    if (args.common && (args.fresh || args.stash)) args = { ...args, fresh: undefined, stash: undefined };
    const key = identityKey(args);
    let h = this.hosts.get(key);
    // 閉じて残すか決めている途中なら、決まるまで待つ（台帳に載る前に、別の置き場で開いてしまわない）
    const pending = this.retiring.get(key);
    if (pending) await pending.catch(() => undefined);
    const n = args.fresh;
    // レビューのセッションは、同じ番号で開き直しても共通のログインを入れない
    if (n && this.isolatedFresh.has(n)) args = { ...args, isolated: true };
    if (n && !args.stash && !h?.isOpen) {
      // 残した新しいアカウントを開き直す: 前の置き場から（ログインしたまま）
      const kept = this.keptOf(n, args.device);
      const reuse = kept && this.deps.keptStashPath?.(kept.stash);
      const stash = reuse || this.deps.newStash?.();
      args = { ...args, stash };
      // 作った置き場は、このテスト先・番号・端末のもの（並びから開き直すときに照合する）
      if (!reuse && stash) this.deps.claimFresh?.(args.projectRoot || this.currentRoot, { fresh: n, device: args.device, stash });
    }
    if (!h) {
      h = this.make();
      this.hosts.set(key, h);
      h.setBounds(this.bounds);
    }
    this.shutByHuman = false;
    this.activate(key);
    await h.open(args);
    this.emit();
    return this.state();
  }

  /**
   * アカウントのブラウザを、ログインしてもらうために開く。
   * もう開いていて、見えているタブがログイン画面でなければ、最初の URL を新しいタブで開く。切れる前に開いたページのままだと
   * ログイン画面が出ず、自動ログインも始まらない。見ていたタブは書きかけがあるかもしれないので移さない
   */
  async openForLogin(args: BrowserOpenArgs): Promise<void> {
    const gen = this.gen;
    const existed = this.hosts.get(identityKey(args))?.isOpen ?? false;
    await this.open(args);
    if (!existed || gen !== this.gen) return;
    const host = this.host;
    if (host && !(await host.showsLogin()) && gen === this.gen && this.host === host) host.newTab();
  }

  /** そのアカウント×端末で新しいタブ（セッションが無ければ作る = 最初のタブ） */
  async openTab(args: BrowserOpenArgs, group?: string): Promise<boolean> {
    // url があればその新しいタブで開く（ヘルプ → echo を試す）。無ければセッションの最初の URL
    const gen = this.gen;
    const existed = this.hosts.get(identityKey(args))?.isOpen ?? false;
    await this.open({ ...args, url: existed ? undefined : args.url, ...(group && !existed ? { group } : {}) });
    // 開く途中でテスト先が替わった: 替えた先のセッションにタブを足さない。false で呼び出し元もやめる
    if (gen !== this.gen) return false;
    if (existed) this.host?.newTab(args.url, group);
    return true;
  }

  /**
   * そのアカウント×端末のセッションに新しいタブを裏で開く（CLI のタブ）。見えているセッション・タブは替えない。
   * セッションが無ければ隠したまま作る。何も見えていなければ、ふつうに開いて見せる（邪魔するものが無い）。
   * 開いたタブの id。開く途中でテスト先が替わったら null
   */
  async openTabBehind(args: BrowserOpenArgs, group?: string): Promise<string | null> {
    if (!this.host?.isOpen) return (await this.openTab(args, group)) ? this.activeTabId : null;
    const gen = this.gen;
    await this.closing;
    if (gen !== this.gen) return null;
    if (args.common && (args.fresh || args.stash)) args = { ...args, fresh: undefined, stash: undefined };
    const key = identityKey(args);
    let h = this.hosts.get(key);
    if (h?.isOpen) {
      const id = h.backgroundTab(args.url, group);
      this.emit();
      return id;
    }
    if (!h) {
      h = this.make();
      this.hosts.set(key, h);
      h.setBounds(this.bounds);
    }
    if (this.activeKey !== key) h.setVisible(false);
    await h.open({ ...args, ...(group ? { group } : {}) });
    if (gen !== this.gen) return null;
    this.emit();
    return h.activeTabId;
  }

  /** そのタブと同じセッションに新しいタブを裏で開く（CLI の --in）。開いたタブの id */
  newTabBehind(beside: string, url: string, group?: string): string | null {
    const id = this.hostOfTab(beside)?.backgroundTab(url, group) ?? null;
    if (id) this.emit();
    return id;
  }

  /** AI のタブを開く順番（まだ無いセッションに 2 つの仕事が同時に来ても、セッションは 1 つ） */
  private aiChain: Promise<unknown> = Promise.resolve();

  /**
   * AI のタブを、そのアカウント×端末のセッションに裏で開く（AI のブラウザ = echo のタブ）。セッションが無ければ
   * 隠したまま作る（見えているセッションは替えない）。人と同じ Cookie を使う
   */
  openAi(args: BrowserOpenArgs, lease: AiTabLease): Promise<{ tabId: string; wc: WebContents }> {
    const gen = this.gen;
    const run = async () => {
      await this.closing;
      if (gen !== this.gen) throw new Error(t('テスト先が替わったので、AI のタブを開きませんでした'));
      const key = identityKey(args);
      let h = this.hosts.get(key);
      if (h?.isOpen) {
        // 開いた後に「VPN 接続」を変えていれば、テストや AI に貸す前に合わせる（開けなければ理由を言って断る）
        await h.useNet(args.net);
        const r = h.openAiTab(args.url ?? args.baseUrl, lease);
        this.emit();
        return r;
      }
      if (!h) {
        h = this.make();
        this.hosts.set(key, h);
        h.setBounds(this.bounds);
      }
      this.shutByHuman = false;
      if (this.activeKey !== key) h.setVisible(false);
      await h.open({ ...args, ai: lease });
      const tabId = h.aiTabs(lease.id)[0];
      const wc = tabId ? h.webContentsOf(tabId) : null;
      if (!tabId || !wc) throw new Error(t('AI のタブを開けませんでした'));
      this.emit();
      return { tabId, wc };
    };
    const p = this.aiChain.catch(() => undefined).then(run);
    this.aiChain = p;
    return p;
  }

  /** AI の仕事が終わった: 人が見なかったタブを閉じる。AI のタブしか無かったセッションは閉じる */
  async endAi(id: string): Promise<void> {
    for (const [key, h] of [...this.hosts]) {
      if (h.aiTabs(id).length === 0) continue;
      // 閉じる前に、そのタブで変わったログイン状態を保存へ（人が別のサイトを見ていても）
      await h.flushState();
      if (h.endAi(id) === 'last') await this.closeSession(key, { byAi: true });
    }
    this.emit();
  }

  /** 中継がこのタブにテストのマウスを通し始めた・終えた */
  aiInput(wc: WebContents, on: boolean, kind: 'pointer' | 'text'): void {
    this.ownerOf(wc)?.aiInput(wc, on, kind);
  }

  /** AI が自分で閉じたタブ（別窓） */
  closeAiTab(wc: WebContents): void {
    this.ownerOf(wc)?.closeAiTab(wc);
  }

  /** 開いているセッション（並び順） */
  sessions(): Array<BrowserIdentity & { login?: boolean }> {
    return [...this.hosts.values()].filter((h) => h.isOpen).flatMap((h) => (h.identity ? [{ ...h.identity, ...(h.openArgs?.login ? { login: true } : {}) }] : []));
  }

  /** そのセッションの前に出ているタブの URL（無ければ空） */
  urlOf(key: string): string {
    return this.hosts.get(key)?.state().url ?? '';
  }

  /** 新しいセッション（何も持たない）を作って見せる */
  async openFresh(args: FreshOpenArgs): Promise<BrowserState> {
    // 共通のログイン（Google・Vercel など）は、開くときに BrowserHost が共通の分で始める
    return this.open({ ...args, fresh: this.nextFresh() });
  }

  /** Return the allocated identity even if another tab is selected during navigation. */
  async openReviewSession(args: FreshOpenArgs, mark?: ReviewTabMark): Promise<{ state: BrowserState; fresh: number }> {
    const fresh = this.nextFresh();
    // レビューのセッションは共通のログインも入れない（本番のアカウントも人の Google なども写さない）
    this.isolatedFresh.add(fresh);
    const state = await this.open({ ...args, fresh, isolated: true });
    if (!mark) return { state, fresh };
    return { state: this.markActive(mark) ?? state, fresh };
  }

  /**
   * 新しいブラウザを裏で開き、args.login のログイン情報でログインし終えてから返す（#1705。変更の調査・テストごとのブラウザ）。
   * 見えているブラウザは替えない。ログインできなければ閉じて null（呼ぶ側はアカウントのブラウザを使う）
   */
  async openLoggedIn(args: FreshOpenArgs & { login: LoginRef }, opts: { lease?: AiTabLease; loginUrl?: string; wait?: Parameters<typeof waitLoggedIn>[2] } = {}): Promise<{ tabId: string; wc: WebContents } | null> {
    const gen = this.gen;
    await this.closing;
    if (gen !== this.gen) return null;
    const fresh = this.nextFresh();
    const stash = this.deps.newStash?.();
    const root = args.projectRoot || this.currentRoot;
    if (stash) this.deps.claimFresh?.(root, { fresh, device: args.device, stash });
    const openArgs: BrowserOpenArgs = { ...args, fresh, quiet: true, ...(stash ? { stash } : {}), ...(opts.lease ? { ai: opts.lease } : {}) };
    const key = identityKey(openArgs);
    const h = this.make();
    this.hosts.set(key, h);
    h.setBounds(this.bounds);
    h.setVisible(false);
    try {
      await h.open(openArgs);
      const read = () => {
        if (this.hosts.get(key) !== h || !h.isOpen) return null;
        const { autoLogin, loading } = h.state();
        return { loggedIn: h.loggedIn, autoLogin, loading };
      };
      if (await waitLoggedIn(read, () => void (opts.loginUrl && h.go(opts.loginUrl)), opts.wait)) {
        const tabId = h.activeTabId;
        // ログインの後に着く先はサイトしだい。頼まれたページから始める
        if (tabId) await h.goTab(tabId, args.url ?? args.baseUrl);
        this.emit();
        const wc = tabId ? h.webContentsOf(tabId) : null;
        if (tabId && wc) return { tabId, wc };
      }
    } catch (e) {
      this.deps.log(t('新しいブラウザを開けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
    if (this.hosts.get(key) === h) await this.closeSession(key, { byAi: true });
    return null;
  }

  /** その印の PR 用のタブ（開いているセッションの中）。無ければ null */
  reviewTab(key: string): string | null {
    for (const h of this.hosts.values()) {
      if (!h.isOpen) continue;
      const tab = h.state().tabs.find((t) => t.review?.key === key);
      if (tab) return tab.id;
    }
    return null;
  }

  /**
   * PR 用のタブを見せる。同じ印のタブがあれば読み直さずにそこへ移り、無ければ args のセッションに新しいタブで開いて印を付ける。
   * 移っただけなら false（人が確かめている途中のページを動かさない）
   */
  async openReviewTab(args: BrowserOpenArgs, mark: ReviewTabMark): Promise<boolean> {
    const found = this.reviewTab(mark.key);
    if (found) { this.activateTab(found); return false; }
    if (await this.openTab(args)) this.markActive(mark);
    return true;
  }

  /** そのタブに PR の確認の印を付ける（付け替える） */
  markTab(id: string, mark: ReviewTabMark): void {
    this.hostOfTab(id)?.markReview(id, mark);
  }

  /** 自動の確認が裏で開いたタブだと覚える（終わったら endAutoReview で閉じる） */
  beginAutoReview(id: string): void {
    this.hostOfTab(id)?.beginAutoReview(id);
  }

  /**
   * 自動の確認が終わったタブを閉じる。変更（MR）の数だけタブが積み上がらないように。結果は変更の一覧に残る。
   * 人が前に出したタブ・いま選ばれているタブ・そのセッションの最後の 1 枚は残す（使われなければ放置の決まりで閉じる）。
   * 人が閉じたのではないので、⌘⇧T の控えには入れない
   */
  endAutoReview(id: string): boolean {
    const h = this.hostOfTab(id);
    if (!h?.endAutoReview(id) || id === this.activeTabId) return false;
    if (h.state().tabs.length <= 1) {
      // 調査のために開いたブラウザは、ブラウザごと閉じる（アカウントのブラウザの最後の 1 枚は残す）
      const key = h.openArgs?.login ? this.keyOf(h) : null;
      if (!key) return false;
      void this.closeSession(key, { byAi: true });
      return true;
    }
    h.closeTab(id);
    return true;
  }

  /** AI の確認が使っているタブの隣に、同じセッションのタブを裏で足す（endAutoReview で閉じる）。開いたタブの id */
  reviewTabBeside(beside: string, url: string): string | null {
    const id = this.hostOfTab(beside)?.siblingTab(beside, url) ?? null;
    if (id) this.beginAutoReview(id);
    return id;
  }

  /** 見えているタブに PR の確認の印を付ける */
  private markActive(mark: ReviewTabMark): BrowserState | null {
    const h = this.host, id = h?.state().tabs.find((t) => t.active)?.id;
    if (!h || !id) return null;
    h.markReview(id, mark);
    return this.state();
  }

  /** 残した新しいアカウント（いまのテスト先） */
  private kept(): Array<{ fresh: number; device: string; stash: string }> {
    return this.deps.keptAccounts?.(this.currentRoot) ?? [];
  }

  private keptOf(fresh: number, device: string): { fresh: number; device: string; stash: string } | null {
    return this.kept().find((k) => k.fresh === fresh && k.device === device) ?? null;
  }

  /** レビューのセッションの番号（共通のログインを入れない） */
  private isolatedFresh = new Set<number>();

  /** 次の新しいセッションの番号（残した新しいアカウントの番号は使わない） */
  private nextFresh(): number {
    const used = new Set([...this.kept().map((k) => k.fresh), ...[...this.retiring.keys()].map((k) => Number(/(?:^|\|)new-(\d+)@/.exec(k)?.[1] ?? 0))]);
    do this.lastFresh++;
    while (used.has(this.lastFresh));
    return this.lastFresh;
  }

  /**
   * 人が閉じたセッションを閉じる。新しいアカウントは置き場を残して閉じ（書き戻す）、閉じたタブの控えに無ければそこで消す。
   * 控えにあれば ⌘⇧T で開き直せるよう残し、控えから外れたとき（setClosed）・終えるとき（forgetClosed）に消す。
   * 消す先が無ければ今まで通り（閉じるときに置き場ごと消える）
   */
  private retire(h: BrowserHost): Promise<void> {
    const id = h.identity;
    const stash = h.stash;
    // 置き場はそのセッションのテスト先のもの（いま見ているテスト先とは限らない）
    const root = h.openArgs?.projectRoot ?? this.currentRoot;
    const forget = this.deps.forgetKept;
    if (!id?.fresh || id.common || !stash || !forget) return h.close({ forget: true });
    const key = identityKey(id);
    this.retiringStash.add(stash);
    const run = (async () => {
      try {
        await h.close();
      } finally {
        this.retiringStash.delete(stash);
      }
      if (!this.holdsStash(stash)) forget(root, stash);
    })().finally(() => {
      if (this.retiring.get(key) === run) this.retiring.delete(key);
    });
    this.retiring.set(key, run);
    return run;
  }

  /** その置き場を、開いているセッション・閉じている途中・閉じたタブの控えのどれかがまだ使っている */
  private holdsStash(stash: string): boolean {
    return this.retiringStash.has(stash) || this.closed.some((c) => c.args.stash === stash) || [...this.hosts.values()].some((h) => h.stash === stash);
  }

  /**
   * 閉じたタブの控えを入れ替える。release なら（Set なら、その置き場を除いて）、控えから外れた新しいアカウントの置き場のうち、もう誰も使っていないものを消す
   *（人が閉じた新しいアカウントは、⌘⇧T で開き直せなくなった時点で消える）
   */
  private setClosed(next: Array<{ args: BrowserOpenArgs; url: string }>, release: boolean | Set<string> = true): void {
    const dropped = this.closed.filter((c) => !next.includes(c));
    this.closed = next;
    if (!release || !this.deps.forgetKept) return;
    // Set = その置き場は残す（閉じても次に開き直すもの）
    const stays = release instanceof Set ? release : new Set<string>();
    const seen = new Set<string>();
    for (const c of dropped) {
      const stash = c.args.stash;
      if (!c.args.fresh || c.args.common || !stash || seen.has(stash) || stays.has(stash)) continue;
      seen.add(stash);
      if (!this.holdsStash(stash)) this.deps.forgetKept(c.args.projectRoot ?? this.currentRoot, stash);
    }
  }

  /** 終えるとき: 閉じたタブの控えを空にし、人が閉じた新しいアカウントの置き場を消す（開いているセッションの置き場は残す） */
  forgetClosed(): void {
    this.setClosed([]);
  }

  /** いまのテスト先の、その番号・端末の新しいアカウントのセッションの鍵（開いていなければ null） */
  private freshKey(fresh: number, device: string): string | null {
    for (const [k, h] of this.hosts) {
      const id = h.identity;
      if (id?.fresh === fresh && id.device === device && !id.common && this.inCurrent(h)) return k;
    }
    return null;
  }

  /** 新しいアカウントの置き場（開いていればそのもの、閉じていれば残した台帳から）。無ければ null */
  freshStash(fresh: number, device: string): string | null {
    const key = this.freshKey(fresh, device);
    const h = key ? this.hosts.get(key) : undefined;
    return h?.stash ?? this.deps.keptStashPath?.(this.keptOf(fresh, device)?.stash ?? '') ?? null;
  }

  /** 残した新しいアカウントを消す（開いていれば閉じてから。置き場・手順・キーチェーンの値ごと） */
  async forgetFresh(fresh: number, device: string): Promise<void> {
    const key = this.freshKey(fresh, device);
    const h = key ? this.hosts.get(key) : undefined;
    const stash = h?.stash ?? this.keptOf(fresh, device)?.stash ?? null;
    if (key && h) {
      this.drop(key);
      await h.close({ forget: true });
    }
    if (stash) this.deps.forgetKept?.(this.currentRoot, stash);
    this.emit();
  }

  /**
   * 前の並びの新しいセッションを、前と同じ番号で開き直す（テスト先の行き来・更新のたびに番号が増えないように）。
   * その番号がもう使われていれば次の番号
   */
  private reopenFresh(args: FreshOpenArgs, n: number): Promise<BrowserState> {
    return this.open({ ...args, fresh: this.freshNumber(args, n) });
  }

  /** 前の番号 n で開き直すときの番号（使えなければ次の番号） */
  private freshNumber(args: FreshOpenArgs, n: number): number {
    // 並びはテスト先のフォルダの中（信頼できない入力）。小さな正の整数だけを前の番号として使う
    if (!Number.isInteger(n) || n < 1 || n > FRESH_MAX) return this.nextFresh();
    const taken = this.hosts.has(identityKey({ account: args.account, device: args.device, fresh: n, projectRoot: args.projectRoot }));
    // 同じ番号の残した新しいアカウントが別の置き場なら、その番号は使わない
    const kept = this.kept().find((k) => k.fresh === n);
    if (taken || (kept && (kept.device !== args.device || (args.stash && !args.stash.endsWith(`${kept.stash}.json`))))) return this.nextFresh();
    this.lastFresh = Math.max(this.lastFresh, n);
    return n;
  }

  /**
   * 新しいセッションをアカウントとして保存する（ふつうのセッションにする）。そのアカウント×端末のセッションが
   * 既に開いていれば、先に閉じてから（閉じるときの書き戻しで上書きされないように）
   */
  async saveAs(key: string, account: string, storagePath: string): Promise<boolean> {
    const h = this.hosts.get(key);
    const id = h?.identity;
    if (!h || !id?.fresh) return false;
    const stash = h.stash;
    const next = identityKey({ account, device: id.device, ...(id.root ? { root: id.root } : {}) });
    const old = this.hosts.get(next);
    if (old && old !== h) {
      this.hosts.delete(next);
      await old.close();
    }
    if (!(await h.saveAs(account, storagePath))) {
      this.emit();
      return false;
    }
    // 名前の付いたアカウントになった: 残した新しいアカウントの台帳から外す（置き場は host が消した）
    if (stash) this.deps.forgetKept?.(id.root ?? this.currentRoot, stash);
    // 鍵を付け替える（並びの順は保つ）
    this.hosts = new Map([...this.hosts].map(([k, v]) => (k === key ? [next, v] : [k, v])));
    if (this.activeKey === key) this.activeKey = next;
    this.emit();
    return true;
  }

  /**
   * 1 つのセッションを閉じる（書き戻してから）。最後の 1 つでも閉じる。
   * 人が閉じた新しいアカウントは置き場ごと消える。AI の仕事の後片付け（byAi）は今まで通り置き場ごと消す
   */
  async closeSession(key: string, opts: { byAi?: boolean } = {}): Promise<void> {
    const h = this.hosts.get(key);
    if (!h) return;
    this.drop(key);
    const { stash } = h;
    const root = h.openArgs?.projectRoot ?? this.currentRoot;
    await (opts.byAi ? h.close({ forget: true }) : this.retire(h));
    if (opts.byAi && stash) this.deps.forgetKept?.(root, stash);
    this.emit();
  }

  /**
   * 全部閉じる（ログイン状態は各セッションが書き戻す）。forget = 人が閉じた（新しいセッションの一時の置き場も消す）。
   * keepCommon = 共通のセッションはタブごと残す（プロジェクトの切り替え。共通のセッションはプロジェクトに属さない）
   */
  async close(opts: { forget?: boolean; keepCommon?: boolean } = {}): Promise<void> {
    const hs = [...this.hosts].filter(([, h]) => !(opts.keepCommon && h.identity?.common));
    for (const [k] of hs) this.hosts.delete(k);
    this.shutByHuman = false;
    this.closeCount++;
    this.lastActive.clear();
    if (this.activeKey && !this.hosts.has(this.activeKey)) this.activeKey = null;
    // 閉じたセッションの「閉じたタブ」も忘れる（テスト先を替えたあと、同じ番号・アカウントの別のセッションで開き直さない）
    this.incomplete.clear();
    this.progress.clear();
    // 人が閉じた（forget）のはいまのテスト先。ほかのテスト先の新しいセッションの一時の置き場は消さない
    const retired = (h: BrowserHost) => Boolean(opts.forget && this.inCurrent(h));
    // 置き場を残して閉じるもの（終了・ほかのテスト先。次に並びから開き直す）
    const stays = new Set(hs.flatMap(([, h]) => (!retired(h) && h.stash ? [h.stash] : [])));
    await Promise.all(hs.map(([, h]) => (retired(h) ? this.retire(h) : h.close())));
    // 控えは書き戻しが済んでから外す（書き戻しの途中に置き場を消すと、書き戻しが作り直す）。外れた控えのうち、
    // もう閉じている名前の無いブラウザ（人が閉じて ⌘⇧T のために残していた）の置き場は消す。残して閉じたものは消さない
    this.setClosed(opts.keepCommon ? this.closed.filter((c) => c.args.common) : [], stays);
    this.emit();
  }

  /** ブラウザ（共通のもの以外）を開いているテスト先 */
  openRoots(): string[] {
    return [...new Set([...this.hosts.values()].flatMap((h) => (h.isOpen && h.identity?.root ? [h.identity.root] : [])))];
  }

  /**
   * そのテスト先のセッションだけを閉じる（#1555）。ほかのテスト先・共通のセッションはそのまま。
   * 新しいアカウントの置き場は残す（開き直せばログインしたまま）。返すのは書き戻しの終わり
   */
  closeRoot(root: string): Promise<unknown> {
    this.rootCloseCount.set(root, (this.rootCloseCount.get(root) ?? 0) + 1);
    const hs = [...this.hosts].filter(([, h]) => h.identity?.root === root);
    if (hs.length === 0) return Promise.resolve();
    // 先に全部外してから次を前に出す（これから閉じるセッションを挟まない）
    for (const [k] of hs) this.hosts.delete(k);
    this.lastActive.delete(root);
    this.incomplete.delete(root);
    this.progress.delete(root);
    if (this.activeKey && !this.hosts.has(this.activeKey)) {
      this.activeKey = null;
      const next = [...this.hosts].find(([, h]) => this.inCurrent(h))?.[0] ?? [...this.hosts.keys()][0];
      if (next) this.activate(next);
    }
    // 人が閉じて空になった: 画面に開き直させない
    if (this.hosts.size === 0) this.shutByHuman = true;
    const failed = (e: unknown) => this.deps.log(t('セッションを閉じられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    const done = Promise.all(hs.map(([, h]) => h.close().catch(failed)));
    this.emit();
    return done;
  }

  /**
   * テスト先を替える: どのテスト先のセッションも閉じず、タブは 1 列に並んだまま（#1346）。替えた先のセッションがあれば、
   * そのテスト先で最後に前に出ていたものを前に出す。あれば true。
   * 同じリポジトリのブランチ同士（ログイン状態の保存ファイルを共有する）も閉じない。書き戻しは、そのブラウザが変えた分だけを
   * ファイルの今に重ねる（state-merge.ts）ので、古い方を後で閉じても新しいログイン状態を上書きしない
   */
  switchProject(from: string | null, to: string): boolean {
    if (from !== to) this.gen++;
    if (from && this.activeKey && this.hosts.get(this.activeKey)?.openArgs?.projectRoot === from && !this.host?.identity?.common) this.lastActive.set(from, this.activeKey);
    this.currentRoot = to;
    this.shutByHuman = false;
    // 「閉じたタブ」はいまのテスト先のもの。替えた先の同じ番号・アカウントのセッションで開き直さない（共通のセッションの分は残す）
    if (from && from !== to) this.setClosed(this.closed.filter((c) => c.args.common));
    const mine = [...this.hosts].filter(([, h]) => !h.identity?.common && h.openArgs?.projectRoot === to);
    const last = this.lastActive.get(to);
    // 左の欄で替えた先のタブを先に前に出してから替える（App の onTab）: 前に出ているものをそのまま使い、別のセッションを挟まない
    const current = this.activeKey && mine.some(([k]) => k === this.activeKey) ? this.activeKey : null;
    const key = current ?? (last && mine.some(([k]) => k === last) ? last : mine[0]?.[0]);
    if (key) this.activate(key);
    else if (this.host && !this.host.identity?.common) {
      // 替えた先のセッションが無い: いったん共通のセッションを前に（すぐ renderer が替えた先のセッションを開く）
      const common = [...this.hosts].find(([, h]) => h.identity?.common)?.[0];
      if (common) this.activate(common);
    }
    this.emit();
    return Boolean(key);
  }

  /** 前に出ているのが共通のセッションなら、テスト先のセッション（あれば）を前に出す。出せたら true */
  showProjectSession(): boolean {
    if (this.host && !this.host.identity?.common && this.inCurrent(this.host)) return true;
    const key = [...this.hosts].find(([, h]) => h.isOpen && !h.identity?.common && this.inCurrent(h))?.[0];
    if (!key) return false;
    this.activate(key);
    this.emit();
    return true;
  }

  /** プロジェクトのセッション（共通のセッション以外）が開いているか */
  get hasProjectSession(): boolean {
    // 戻し切れていないテスト先は、まだ開いていない扱い（残りを前の並びから戻す。途中の並びで前の並びを上書きしない）
    if (this.resuming) return false;
    return [...this.hosts.values()].some((h) => h.isOpen && !h.identity?.common && this.inCurrent(h));
  }

  /** 残した共通のセッションを、替えた先のプロジェクトのものとして扱う（通信の細工など） */
  moveCommonTo(projectRoot: string, projectKey: string): void {
    for (const h of this.hosts.values()) if (h.identity?.common) h.moveTo(projectRoot, projectKey);
  }

  // ---- 並び（更新・終了のあとに開き直す） ----

  /** いまの並び。開いていなければ null */
  layout(): BrowserPaneLayout | null {
    return this.layoutOf((h) => this.inCurrent(h), this.host && this.inCurrent(this.host) ? this.identity : null);
  }

  /** いま見ていないテスト先のうち、タブを開いているもの（左の欄の並び順） */
  otherRoots(): string[] {
    const roots: string[] = [];
    for (const h of this.hosts.values()) {
      const root = h.identity?.common ? undefined : h.openArgs?.projectRoot;
      if (h.isOpen && root && root !== this.currentRoot && !roots.includes(root)) roots.push(root);
    }
    return roots;
  }

  /** 見ていないテスト先の並び（#1513。echo 本体に書いて、起動したとき裏で開き直す）。開いていなければ null */
  layoutOfRoot(root: string): BrowserPaneLayout | null {
    const last = this.lastActive.get(root);
    const active = last ? (this.hosts.get(last)?.identity ?? null) : null;
    return this.layoutOf((h) => !h.identity?.common && h.openArgs?.projectRoot === root, active);
  }

  private layoutOf(include: (h: BrowserHost) => boolean, active: BrowserIdentity | null): BrowserPaneLayout | null {
    const sessions: BrowserPaneLayout['sessions'] = [];
    for (const h of this.hosts.values()) {
      // 並びはテスト先ごとに書く（ほかのテスト先のセッションは、そのテスト先の並びに書いてある）
      if (!h.isOpen || !include(h)) continue;
      const s = h.state();
      // お気に入りの常駐タブは戻さない（押したときに開く）。AI が操作しているタブも戻さない（仕事は仕事の側で続きから）
      const kept = s.tabs.filter((t) => keepTabUrl(t.url) && !t.favorite && !t.ai);
      if (kept.length === 0) continue;
      const common = h.identity?.common;
      const fresh = common ? undefined : h.identity?.fresh;
      const stash = fresh && h.stash ? freshSessionIdOf(h.stash) : null;
      sessions.push({ account: s.account, device: s.device, ...(fresh ? { fresh } : {}), ...(stash ? { stash } : {}), ...(fresh && h.openArgs?.login ? { login: true } : {}), ...(common ? { common } : {}), tabs: kept.map((t) => t.url), active: Math.max(0, kept.findIndex((t) => t.active)) });
    }
    if (sessions.length === 0) return null;
    const first = sessions[0];
    return { sessions, active: localKey(active ?? { account: first.account, device: first.device as BrowserIdentity['device'], fresh: first.fresh, common: first.common }) };
  }

  /**
   * 前の並びで開き直す（セッションごとに最初のタブで開き、残りのタブを足し、前に出ていたタブ・セッションを戻す）。
   * argsFor はそのアカウント×端末の開き方（開けない組 = 消したアカウント等は null で飛ばす）。
   * 新しいセッションは一時の置き場（argsFor が stash に渡す）からログイン状態を戻す。番号は前のまま（使われていれば次の番号）
   */
  async restore(layout: BrowserPaneLayout, argsFor: (s: BrowserIdentity & { url: string; stash?: string; login?: boolean }) => BrowserOpenArgs | null, resume = false): Promise<boolean> {
    let opened = false;
    let activeKey: string | null = null;
    // 戻している途中にテスト先が替わったら、そこでやめる（前のテスト先のセッションを今のペインに開かない）
    const gen = this.gen;
    const root = this.currentRoot;
    // 前に戻し切れなかったテスト先の残りを戻す
    // resume = 並べた B の残りを戻す（B はテスト先を持たないので、A の印で呼ぶ側が渡す）
    const resuming = resume || this.resuming;
    // どのセッションをどこまで戻したか（並びの鍵 → 開いたセッションの鍵・残りのタブまで戻したか）。最初から戻すなら忘れる
    const progress = this.progress.get(root ?? '') ?? new Map<string, { key: string; done: boolean }>();
    if (!resuming) progress.clear();
    this.progress.set(root ?? '', progress);
    for (const s of layout.sessions) {
      // 前の版の「新しい共通のセッション」は番号と一時の置き場を持っていた。共通のセッション 1 つとして開く
      const fresh = s.common ? undefined : s.fresh;
      const id: BrowserIdentity = { account: s.account, device: s.device as BrowserIdentity['device'], ...(fresh ? { fresh } : {}), ...(s.common ? { common: true } : {}) };
      const args = argsFor({ ...id, url: s.tabs[0], ...(fresh && s.stash ? { stash: s.stash } : {}), ...(fresh && s.login ? { login: true } : {}) });
      if (!args) continue;
      const before = identityKey(id);
      // 共通のセッションはプロジェクトを替えても開いたまま（並びに残っている前のタブは足さない）
      if (s.common && this.hosts.get(before)?.isOpen) {
        if (layout.active === before) activeKey = before;
        continue;
      }
      // 前に戻し切れなかったテスト先の残りを戻す: もう開いたセッションは開き直さず、残りのタブまで戻していなければ足す
      const was = resuming ? progress.get(before) : undefined;
      let h = was ? (this.hosts.get(was.key) ?? null) : null;
      let key: string | null;
      if (was && h?.isOpen) {
        opened = true;
        if (layout.active === before) activeKey = was.key;
        if (was.done) continue;
        key = was.key;
      } else {
        const n = fresh ? this.freshNumber(args, fresh) : undefined;
        // 番号を振り直したら、前の番号に結びついた置き場では開かない（同じ置き場を 2 つの節で開かない）
        const openArgs = fresh ? { ...args, fresh: n, ...(n !== fresh ? { stash: undefined } : {}) } : args;
        key = identityKey(openArgs);
        // 開く前に記録する（開いた直後に替わっても、戻ったらこのセッションを使う。同じ一時の置き場で 2 つ目を作らない）
        progress.set(before, { key, done: false });
        await this.open(openArgs);
        if (gen !== this.gen) {
          this.markIncomplete(root);
          return opened;
        }
        opened = true;
        if (layout.active === before) activeKey = key;
        h = this.hosts.get(key) ?? null;
        if (!h) continue;
      }
      for (const url of s.tabs.slice(1)) h.newTab(url);
      const tab = h.state().tabs[s.active];
      if (tab) h.activateTab(tab.id);
      progress.set(before, { key, done: true });
    }
    // 進み具合は残す（戻し切ったあとに残りを戻す頼みが来ても、タブを二重に足さない）。次に最初から戻すときに忘れる
    if (root) this.incomplete.delete(root);
    if (activeKey && this.hosts.has(activeKey)) this.activate(activeKey);
    this.emit();
    return opened;
  }

  /**
   * 見ていないテスト先の前の並びを、裏で開き直す（#1513。起動したとき、終了前に開いていたほかのテスト先のタブも左の欄に戻す）。
   * 前には出さず・見せない。もう開いているセッションは開き直さない（人がそのテスト先へ替えて開いた等）。
   * 前に出ていたセッションは、そのテスト先へ替えたときに前に出すものとして覚える
   */
  async restoreParked(root: string, layout: BrowserPaneLayout, argsFor: (s: BrowserIdentity & { url: string; stash?: string; login?: boolean }) => BrowserOpenArgs | null): Promise<boolean> {
    let opened = false;
    // 途中で全部閉じた（人の「閉じる」・終了）・このテスト先を閉じた（#1555）: 残りは開かない
    const closes = () => this.closeCount + (this.rootCloseCount.get(root) ?? 0);
    const closed = closes();
    for (const s of layout.sessions) {
      if (s.common) continue;
      if (closes() !== closed) break;
      const id: BrowserIdentity = { account: s.account, device: s.device as BrowserIdentity['device'], ...(s.fresh ? { fresh: s.fresh } : {}) };
      // 新しいセッションの番号は、鍵（テスト先つき）が空いていればそのまま。おかしな番号・使われている番号は飛ばす（同じ置き場を 2 つで開かない）
      if (s.fresh !== undefined && (!Number.isInteger(s.fresh) || s.fresh < 1 || s.fresh > FRESH_MAX)) continue;
      const base = argsFor({ ...id, url: s.tabs[0], ...(s.fresh && s.stash ? { stash: s.stash } : {}), ...(s.fresh && s.login ? { login: true } : {}) });
      if (!base || base.projectRoot !== root) continue;
      const args: BrowserOpenArgs = s.fresh ? { ...base, fresh: s.fresh } : base;
      const key = identityKey(args);
      // もう開いている（人がそのテスト先へ替えて開いた等）: 開き直さない。残りのセッションは続けて戻す
      // （戻している途中にそのテスト先へ替えても、開く頼みはこの戻しが終わるのを待つので、残りもここで戻す）
      if (this.hosts.has(key)) continue;
      await this.closing;
      if (closes() !== closed) break;
      if (this.hosts.has(key)) continue;
      const h = this.make();
      h.setVisible(false);
      h.setBounds(this.bounds);
      this.hosts.set(key, h);
      if (args.fresh) this.lastFresh = Math.max(this.lastFresh, args.fresh);
      try {
        await h.open(args);
      } catch (e) {
        this.hosts.delete(key);
        this.deps.log(t('前に開いていたタブを開き直せませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
        continue;
      }
      // 開いている間に閉じられた
      if (this.hosts.get(key) !== h) continue;
      opened = true;
      for (const url of s.tabs.slice(1)) h.backgroundTab(url);
      const tab = h.state().tabs[s.active];
      // activateTab は host の中で前に出すだけ（host は見せないまま）
      if (tab) h.activateTab(tab.id);
      if (layout.active === localKey(id) && !this.lastActive.has(root)) this.lastActive.set(root, key);
      // 前に出ているのはほかのセッション: 裏の host は見せない
      if (this.activeKey !== key) h.setVisible(false);
      this.emit();
    }
    return opened;
  }

  // ---- 状態 ----

  state(): BrowserState {
    const active = this.host;
    const base = active ? active.state() : EMPTY;
    const tabs: BrowserState['tabs'] = [];
    for (const h of this.hosts.values()) {
      const s = h.state();
      const root = h.identity?.root;
      for (const t of s.tabs) tabs.push({ ...t, account: s.account, device: s.device, ...(root ? { root } : {}), active: h === active && t.active });
    }
    // 残した新しいアカウントのうち開いていないもの（左の欄にタブの無い節で出す）
    const kept = this.kept()
      .filter((k) => this.freshKey(k.fresh, k.device) === null)
      .map((k) => ({ fresh: k.fresh, device: k.device as BrowserIdentity['device'], ...(this.currentRoot ? { root: this.currentRoot } : {}) }));
    const closed = this.shutByHuman && this.hosts.size === 0;
    return { ...base, open: this.isOpen, tabs, ...(kept.length > 0 ? { kept } : {}), ...(closed ? { closed: true as const } : {}) };
  }

  private emit(): void {
    this.deps.emitState(this.state());
  }

  // ---- タブ（セッションをまたいで 1 列） ----

  get activeTabId(): string | null {
    return this.host?.activeTabId ?? null;
  }

  /** そのタブを持つセッション（見えていないセッションでも）。AI の確認が PR 用のタブだけを操作する（#733） */
  hostOfTab(id: string): BrowserHost | null {
    for (const h of this.hosts.values()) if (h.state().tabs.some((t) => t.id === id)) return h;
    return null;
  }

  /** そのタブの状態（URL・読み込み中・アカウントはそのタブのもの）。閉じていれば null */
  tabState(id: string): BrowserState | null {
    return this.hostOfTab(id)?.tabState(id) ?? null;
  }

  hasTab(id: string): boolean {
    return this.hostOfTab(id) !== null;
  }

  tabUrl(id: string): string | null {
    return this.hostOfTab(id)?.state().tabs.find((t) => t.id === id)?.url ?? null;
  }

  /** そのタブだけを移す（同期している並べたペインも動かさない） */
  async goTab(id: string, url: string): Promise<void> {
    await this.hostOfTab(id)?.goTab(id, url);
  }

  activateTab(id: string): void {
    const h = this.hostOfTab(id);
    const key = h && this.keyOf(h);
    if (!h || !key) return;
    this.activate(key);
    h.activateTab(id);
    this.emit();
  }

  closeTab(id: string): void {
    const h = this.hostOfTab(id);
    const key = h && this.keyOf(h);
    if (!h || !key) return;
    // セッションの最後のタブ。ほかにブラウザが無くても閉じる（開き直すと閉じられないように見える #1320）
    const last = h.state().tabs.length <= 1;
    const tab = h.state().tabs.find((t) => t.id === id);
    // お気に入りの常駐タブは開き直す先が無いので覚えない。新しいアカウントごと閉じたものは、控えにある間だけ置き場が残る
    if (tab && !tab.favorite && /^https?:/.test(tab.url) && h.openArgs) {
      this.setClosed([{ args: h.openArgs, url: tab.url }, ...this.closed].slice(0, 25));
    }
    if (last) {
      // セッションの最後のタブ → セッションごと閉じる（新しいアカウントも左の欄から消える。⌘⇧T で開き直せる）
      this.drop(key);
      if (this.hosts.size === 0) this.shutByHuman = true;
      void this.retire(h)
        .catch((e: unknown) => this.deps.log(t('セッションを閉じられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })))
        .then(() => this.emit());
      this.emit();
      return;
    }
    h.closeTab(id);
    // 人のタブがどのブラウザにも残っていない（AI のタブだけ）: AI が終わってセッションが閉じても、画面に開き直させない
    if (!tab?.ai && [...this.hosts.values()].every((x) => x.onlyAiTabs)) this.shutByHuman = true;
  }

  /**
   * 誰も idleHours 時間使っていないタブを閉じる（放っておくとタブが増え続ける。0 なら閉じない）。AI・CLI が立てたタブは AI_TAB_IDLE_MS。
   * 人が閉じたのと同じ扱い（⌘⇧T で開き直せる・最後のタブならセッションごと閉じる）。見えているタブと、セッションごとに人が最後に使った 1 枚は閉じない。閉じたタブの id を返す
   */
  releaseIdleTabs(idleHours: number, now = Date.now()): string[] {
    if (this.suspended) return [];
    const shown = this.host?.state().tabs.find((t) => t.active)?.id;
    const before = idleHours > 0 ? now - idleHours * HOUR_MS : -Infinity;
    const ids = [...this.hosts.values()].flatMap((h) => h.idleTabs(before, now - AI_TAB_IDLE_MS)).filter((id) => id !== shown);
    const closed: string[] = [];
    for (const id of ids) {
      const h = this.hostOfTab(id);
      // ほかにタブもセッションも無い: 閉じると対象の URL で開き直すだけなので残す
      if (!h || (this.hosts.size === 1 && h.state().tabs.length <= 1)) continue;
      this.closeTab(id);
      closed.push(id);
    }
    return closed;
  }

  /** タブを並べ替える（同じセッションの中だけ。ログイン状態はセッションのものなので、別のセッションへは移さない） */
  moveTab(id: string, target: string | null, after = false): boolean {
    const h = this.hostOfTab(id);
    if (!h || (target !== null && h !== this.hostOfTab(target))) return false;
    return h.moveTab(id, target, after);
  }

  /**
   * ブラウザ（セッションの節）ごと並べ替える（左の欄のドラッグ＆ドロップ）。節はそのタブ（tabId）で指す。
   * target が null なら最後へ。共通のブラウザは動かさず、並びの中の位置もそのまま（左の欄では一番下・CLI の番号では先頭に出る）
   */
  moveSession(tabId: string, target: string | null, after = false): boolean {
    const from = this.hostOfTab(tabId);
    const to = target === null ? null : this.hostOfTab(target);
    if (!from || from.identity?.common || (target !== null && (!to || to.identity?.common))) return false;
    const fromKey = this.keyOf(from);
    const toKey = to ? this.keyOf(to) : null;
    if (!fromKey || (to && !toKey)) return false;
    const all = [...this.hosts].map(([key, host]) => ({ key, host, tabs: host.state().tabs }));
    const plan = planSessionMove(all, fromKey, toKey, after, (x) => !!x.host.identity?.common);
    if (!plan) return false;
    this.hosts = new Map(plan.map((x) => [x.key, x.host]));
    this.emit();
    return true;
  }

  /** 閉じたタブを開き直す（そのセッションが閉じていれば開き直す） */
  async reopenClosed(): Promise<void> {
    const c = this.closed[0];
    if (!c) return;
    // 閉じて書き戻している途中なら、終わるまで控えに置いたまま待つ（先に外すと、書き戻しの後で置き場を消してしまう）
    const pending = this.retiring.get(identityKey(c.args));
    if (pending) await pending.catch(() => undefined);
    // 待つ間に控えから外れた（置き場はもう消えた）・別の ⌘⇧T が開いた
    if (!this.closed.includes(c)) return;
    // 控えから外すだけ（開き直すので置き場は消さない）
    this.setClosed(this.closed.filter((x) => x !== c), false);
    const { favorite: _f, ...rest } = c.args;
    let args: BrowserOpenArgs = rest;
    const key = identityKey(args);
    const h = this.hosts.get(key);
    // 閉じた新しいアカウントの番号が、もう別の新しいアカウント（別の置き場）に使われている: 次の番号で、前の置き場から開く
    if (h && args.fresh && args.stash && h.stash !== args.stash) {
      args = { ...args, fresh: this.nextFresh() };
    } else if (h?.isOpen) {
      this.activate(key);
      h.newTab(c.url);
      this.emit();
      return;
    }
    await this.open({ ...args, url: c.url });
  }

  /** 左の欄の並び（CLI の browser tabs の並び。CLI はタブを id で指す） */
  listTabs(): BrowserState['tabs'] {
    return this.listedTabs();
  }

  /** 左の欄の並び（共通のセッションが先・セッションごと。お気に入りの常駐タブは出さない） */
  private listedTabs(keepActive = false): BrowserState['tabs'] {
    const tabs = this.state().tabs.filter((t) => !t.favorite || (keepActive && t.active));
    return [...tabs.filter((t) => t.common), ...tabs.filter((t) => !t.common)];
  }

  /** n 番目のタブへ（⌘1〜⌘8。9 は最後のタブ） */
  selectTab(n: number): void {
    const tabs = this.listedTabs();
    const t = n >= 9 ? tabs[tabs.length - 1] : tabs[n - 1];
    if (t) this.activateTab(t.id);
  }

  nextTab(delta: 1 | -1): void {
    const tabs = this.listedTabs(true);
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.active);
    const next = tabs[(Math.max(i, 0) + delta + tabs.length) % tabs.length];
    if (next) this.activateTab(next.id);
  }

  /**
   * AI のタブグループを解く。session（セッションの鍵）があればその節のグループだけ（見出しの ×。CLI のグループは節ごとに別）、
   * 無ければ裏に回したテスト先のセッションも全部（AI の行が消えた）
   */
  ungroup(group: string, session?: string): void {
    const hosts = session ? [this.hosts.get(session)].filter((h): h is BrowserHost => !!h) : this.everyHost();
    for (const h of hosts) h.ungroup(group);
  }

  newTab(url?: string, group?: string): void {
    this.host?.newTab(url, group);
  }

  // ---- お気に入り（共通のセッションの中の常駐タブ） ----

  /** そのお気に入りのタブを持っているセッション */
  private favoriteHost(id: string): [string, BrowserHost] | null {
    for (const [k, h] of this.hosts) if (h.state().tabs.some((t) => t.favorite === id)) return [k, h];
    return null;
  }

  /**
   * お気に入りを見せる。そのお気に入りのタブがあればそこへ切り替えるだけ（読み直さない）。無ければ args の共通のセッションに
   * 元のページで作る（セッションが無ければ、そのタブを最初のタブにして開く）
   */
  async openFavorite(args: BrowserOpenArgs, id: string, url: string): Promise<void> {
    const found = this.favoriteHost(id);
    if (found) {
      const [k, h] = found;
      this.activate(k);
      h.showFavorite(id, url);
      this.emit();
      return;
    }
    const key = identityKey(args);
    const h = this.hosts.get(key);
    if (h?.isOpen) {
      this.activate(key);
      h.showFavorite(id, url);
      this.emit();
      return;
    }
    await this.open({ ...args, url, favorite: id });
  }

  /** お気に入りのタブのいまの URL（読み込んでいなければ null） */
  favoriteUrl(id: string): string | null {
    return this.favoriteHost(id)?.[1].favoriteUrl(id) ?? null;
  }

  resetFavorite(id: string, url: string): void {
    this.favoriteHost(id)?.[1].resetFavorite(id, url);
  }

  /** お気に入りのタブを閉じる（お気に入りは残る。次に押すと元のページで開く） */
  unloadFavorite(id: string): void {
    const tab = this.state().tabs.find((t) => t.favorite === id);
    if (tab) this.closeTab(tab.id);
  }

  /** タブをお気に入りの常駐タブにする */
  markFavorite(tabId: string, id: string): void {
    this.hostOfTab(tabId)?.markFavorite(tabId, id);
  }

  /** タブがどのセッションのものか・URL・題・favicon */
  tabInfo(tabId: string): { identity: BrowserIdentity; url: string; title: string; favicon: string | null; fetchIcon: (url: string) => ReturnType<BrowserHost['fetchIcon']> } | null {
    const h = this.hostOfTab(tabId);
    const info = h?.tabInfo(tabId);
    if (!h || !info || !h.identity) return null;
    return { ...info, identity: h.identity, fetchIcon: (u) => h.fetchIcon(u) };
  }

  // ---- 枠・見える／隠す ----

  setBounds(rect: { x: number; y: number; width: number; height: number }): void {
    this.bounds = rect;
    for (const h of this.hosts.values()) h.setBounds(rect);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    for (const [k, h] of this.hosts) h.setVisible(visible && !this.covered && !this.suspended && k === this.activeKey);
  }

  /** cover の頼みの番号。写しを待つ間に次の頼みが来たら、前の頼みでは隠さない */
  private coverSeq = 0;

  /** 枠の DOM をページの上に出す間、view を隠す。隠す前の写し（JPEG の data URL）を返す */
  async cover(on: boolean): Promise<string | null> {
    const seq = ++this.coverSeq;
    const shot = on && !this.covered ? await this.screenshot().catch(() => null) : null;
    // 写しを撮る間に外された（URL 欄に打ってすぐ Enter・更新）: いま隠すと、外す頼みはもう来ないのでページが消えたままになる
    if (seq !== this.coverSeq) return shot;
    this.covered = on;
    this.host?.setVisible(this.visible && !on && !this.suspended);
    return shot;
  }

  // ---- 見えているセッションへの委譲 ----

  navigate(action: 'back' | 'forward' | 'reload' | 'stop'): void {
    this.host?.navigate(action);
  }

  zoom(dir: 1 | -1 | 0): void {
    this.host?.zoom(dir);
  }

  /** 共通のセッション: 保存したログインを入れる・案内を閉じる */
  fillSavedLogin(): void {
    void this.host?.fillSavedLogin();
  }

  /** 名前の無いブラウザのログイン画面で、使うログイン情報を選んだ */
  chooseLogin(account: string): void {
    void this.host?.chooseLogin(account);
  }

  /** AI・CLI から: 見えているタブに保存したログインを入れ、ログインできたかまで待って返す */
  async fillSavedLoginFor(by: string, stopped: () => boolean): Promise<{ result: ControlLoginResult; page: PageView | null }> {
    const host = this.host;
    if (!host) return { result: { kind: 'none', reason: t('ブラウザが開いていません') }, page: null };
    const r = await host.fillSavedLoginFor(by, stopped);
    // 途中で人が別のセッションのタブに切り替えた（同じセッションの中での切り替えは host が印を付ける）
    if (r.page && this.host !== host) return { ...r, page: { ...r.page, outline: `${t('（このタブは見えていません。人が別のタブに切り替えました）')}\n${r.page.outline}` } };
    return r;
  }

  /** 見えているタブで使える保存したログインのサイト（無ければ null） */
  savedLoginHere(): Promise<string | null> {
    return this.host?.savedLoginHere() ?? Promise.resolve(null);
  }

  hideSavedLogin(): void {
    this.host?.hideSavedLogin();
  }

  /** メールのコードを任せる: 選べる受信口・結びつけてその場で続ける（人が画面で選んだときだけ） */
  mailCodeChoices() {
    return this.host?.mailCodeChoices() ?? null;
  }

  tryMailCode(inbox: string): Promise<void> {
    return this.host?.tryMailCode(inbox) ?? Promise.resolve();
  }

  /** 共通のセッション: ログインできたあとの「保存しますか」に答える */
  answerSavePrompt(save: boolean): void {
    this.host?.answerSavePrompt(save);
  }

  find(text: string, opts?: { forward?: boolean; next?: boolean }): void {
    this.host?.find(text, opts);
  }

  stopFind(focusPage = false): void {
    this.host?.stopFind(focusPage);
  }

  reloadHard(): void {
    this.host?.reloadHard();
  }

  print(): void {
    this.host?.print();
  }

  /** 人が URL 欄から開く（AI・CLI は host.go を直に呼ぶ） */
  go(input: string): Promise<void> {
    this.host?.noteHumanNavigation();
    return this.host?.go(input) ?? Promise.resolve();
  }

  screenshot(): Promise<string | null> {
    return this.host?.screenshot() ?? Promise.resolve(null);
  }

  mark(title: string): HistoryEntry | null {
    return this.host?.mark(title) ?? null;
  }

  logs(from: string, to: string): BrowserLog[] {
    return [...this.hosts.values()].flatMap((h) => h.logs(from, to)).sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
  }

  // ---- ログイン待ち（待っているセッションへ） ----

  private get waiting(): BrowserHost | null {
    return [...this.hosts.values()].find((h) => h.waitingLogin) ?? null;
  }

  get waitingLogin(): boolean {
    return this.waiting !== null;
  }

  /** 見えているセッション（開いた直後 = 頼まれたアカウント）で人のログインを待つ */
  waitForLogin(): Promise<{ saved: boolean }> {
    return this.host?.waitForLogin() ?? Promise.resolve({ saved: false });
  }

  markLoginDone(): Promise<void> {
    return this.waiting?.markLoginDone() ?? Promise.resolve();
  }

  cancelLogin(): void {
    this.waiting?.cancelLogin();
  }
}
