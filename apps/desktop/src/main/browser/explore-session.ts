import { spawn, type ChildProcess } from 'node:child_process';
import {
  createLineSplitter,
  encodeLine,
  type ExploreActResult,
  type ExploreBox,
  type ExploreOp,
  type ExploreReply,
  type ExploreStep,
  type ExploreView,
  type LoginInput,
  type Project,
  type ProjectTarget,
  type RunnerEvent,
  type Step,
} from '@gnosis-echo/core';
import { resolveRunnerEntry, runnerEnv } from './runner-path';
import { netEnvFor } from './net-relays';
import { actResults, aiBrowsers, stepLabel, type AiBrowserHandle, type AiBrowserInput } from './ai-browsers';
import { CdpRelay, type RelayTab } from './cdp-relay';
import { t } from '../i18n.ts';

export type Snapshot = { aria: string; url: string; login: boolean; shot?: string };

/**
 * AI のタブ（echo のタブ）を借りる口。アプリ（index.ts）が渡す。key は AI のブラウザの帳簿の行。
 * onPopup = AI のタブが開いた別窓。end = 仕事が終わった（人が見なかったタブを閉じる）
 */
export type EchoTabLease = { id: string; tabId: string; tab: RelayTab; end: () => void; closeTab: (tab: RelayTab) => void };
/** projectRoot: このブラウザを使う AI のテスト先（画面に出ているテスト先と違えば、echo のタブは借りない） */
export type EchoTabProvider = (input: { key: string; account: string; projectRoot: string; onPopup: (tab: RelayTab) => void }) => Promise<EchoTabLease | null>;

/**
 * ランナーの試し走りモード（--explore）= AI が操作するブラウザとの対話。
 *
 * 開いたまま「画面を読んで・この手を走らせて・映して」を何度でも頼める。頼みは 1 つずつ順に処理される
 * （ランナー側が順番を守る）。人の操作（相談中に画面を映して操作してもらう）は頼みとは別に流す。
 * activity を渡すと AI のブラウザの帳簿（echo-browser の左の欄「AI」）に載り、読む・走らせるのたびに 1 行ずつ積む。
 * 画面を映すのは、見ている所（相談の画面・AI の欄）が 1 つでもある間だけ。
 * electron に依存しない。
 */
export class ExploreSession {
  private child: ChildProcess | undefined;
  private readonly logs: string[] = [];
  private closed = false;
  private seq = 0;
  private readonly waiting = new Map<string, { resolve: (r: ExploreReply) => void; reject: (e: Error) => void }>();
  private first: { resolve: (s: Snapshot) => void; reject: (e: Error) => void } | null = null;
  /** 映している画面の 1 コマを受け取る所（鍵ごと。1 つでもあれば映す） */
  private readonly frameListeners = new Map<string, (frame: { data: string; width: number; height: number }) => void>();
  private liveChain: Promise<void> = Promise.resolve();
  /** AI のブラウザの帳簿の行 */
  private activity: AiBrowserHandle | null = null;
  /** 人の操作から取れたステップ */
  onHumanStep: ((step: Step) => void) | null = null;
  /** ブラウザが終わった（閉じた・落ちた） */
  onExit: (() => void) | null = null;
  /**
   * 対象の重い処理（AI の分析・生成など、project の stepTimeoutMs より長い timeoutMs を付けた手）を待って通った時間を知らせる所。
   * 「AI で作成」はこの時間を仕事の時間の上限に数えない（対象が遅いのは AI の考えすぎではない #495）
   */
  onTargetWait: ((ms: number) => void) | null = null;
  /** いま対象の重い処理を待つ手の列を流している（止める依頼で切ってよいのはこの間だけ） */
  waitingForTarget = false;
  /** project.yaml の stepTimeoutMs（これより長い timeoutMs の手が対象の処理待ち） */
  private stepTimeoutMs = Infinity;
  /** echo のタブを借りているとき: 中継と、借りたタブ */
  private relay: CdpRelay | null = null;
  private lease: EchoTabLease | null = null;
  private account: string | undefined;

  /** アカウントを持つ AI の仕事は echo のタブで動かす（アプリが入れる。無ければ裏の Chromium を自分で立てる） */
  static echoTabs: EchoTabProvider | null = null;
  /**
   * Electron のアプリを、この PC で起動してよいと人が確かめたか（アプリが入れる。無ければ起動しない）。
   * 会話の AI・裏の仕事のどこから来ても、確かめていないアプリはここで止まる
   */
  static appAllowed: ((root: string, target: Extract<ProjectTarget, { kind: 'electron' }>) => boolean) | null = null;

  private constructor() {}

  /** 起動して、開始状態（経路を再生した後）の画面が撮れるまで待つ。 */
  static async start(
    project: Project,
    target: { fromId?: string; storageState?: string },
    activity?: Omit<AiBrowserInput, 'watch'>,
  ): Promise<{ session: ExploreSession; snapshot: Snapshot }> {
    const session = new ExploreSession();
    let app: Extract<ProjectTarget, { kind: 'electron' }> | null = null;
    try {
      const config = project.readConfig();
      session.stepTimeoutMs = config.stepTimeoutMs;
      if (config.target.kind === 'electron') app = config.target;
    } catch {
      /* 設定が読めなければ処理待ちを見分けない（ランナー側が読めずに落ちる） */
    }
    if (app && !ExploreSession.appAllowed?.(project.root, app)) throw new Error(t('このアプリの起動を確かめていません。一度、手で実行してください'));
    // テスト先が接続（project.yaml の net）を使うなら、自前のブラウザもその中継口を通す（#1141）。
    // タブを借りる前に開く（開けなければ、借りたタブを返し忘れずに理由を言って止まる）
    const netEnv = await netEnvFor(project);
    // AI のブラウザ = そのアカウントのセッションの echo のタブ（人と同じ Cookie）
    const relayed: RelayTab[] = [];
    const lease =
      !app && activity?.account && ExploreSession.echoTabs
        ? await ExploreSession.echoTabs({
            key: activity.key,
            account: activity.account,
            projectRoot: project.root,
            onPopup: (tab) => {
              if (session.relay) session.relay.add(tab);
              else relayed.push(tab);
            },
          })
        : null;
    session.lease = lease;
    session.account = activity?.account;
    if (activity) {
      // 行は実行元のテスト先に付ける（裏に回したテスト先の仕事が、今開いているテスト先の行にならないように）
      session.activity = aiBrowsers.open({ ...activity, project: activity.project ?? project.root, ...(lease ? { tabId: lease.tabId } : {}), watch: (on) => session.watchFrames('ai', on ? (f) => session.activity?.frame(f) : null) });
      session.activity.op(app ? t('アプリを開く') : t('ブラウザを開く'));
    }
    const entry = await resolveRunnerEntry();
    const args = [entry, '--workspace', project.root];
    if (target.fromId) args.push('--from', target.fromId);
    if (target.storageState) args.push('--storage', target.storageState);
    args.push('--explore');
    if (lease) args.push('--attach');
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ...runnerEnv(), ELECTRON_RUN_AS_NODE: '1', ...netEnv, ...(app ? { GNOSIS_ECHO_CONFIRMED_TARGET: JSON.stringify(app) } : {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    session.child = child;
    // ランナーが先に死んだ直後に書くと EPIPE が stdin の 'error' として出て、main の uncaughtException（ダイアログ）になる
    // （map-controller と同じ）。送れなかった知らせは、ランナーが居ないので要らない
    child.stdin?.on('error', () => undefined);
    if (lease) {
      session.relay = new CdpRelay({
        send: (data) => {
          if (!child.stdin?.destroyed) child.stdin?.write(encodeLine({ type: 'cdp:in', data }));
        },
        closeTab: (tab) => lease.closeTab(tab),
      });
      session.relay.add(lease.tab);
      for (const t of relayed) session.relay.add(t);
    }
    child.stdout?.on('data', createLineSplitter((line) => session.onLine(line)));
    child.stderr?.on('data', (c: Buffer) => session.pushLog(c.toString()));
    const fail = (why: string) => {
      session.activity?.end();
      session.releaseTab();
      if (session.closed && !session.first && session.waiting.size === 0) {
        session.onExit?.();
        return;
      }
      session.closed = true;
      session.child = undefined;
      const err = new Error(`${why}: ${session.logs.slice(-3).join(' / ')}`);
      session.first?.reject(err);
      session.first = null;
      for (const w of session.waiting.values()) w.reject(err);
      session.waiting.clear();
      session.onExit?.();
    };
    child.on('error', (e) => fail(t('試し走りを起動できません（{error}）', { error: e.message })));
    child.on('close', () => fail(t('試し走りのブラウザが終了しました')));
    const snapshot = await new Promise<Snapshot>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.first = null;
        session.close();
        reject(new Error(app ? t('アプリの画面の読み取りがタイムアウトしました') : t('対象ページの読み取りがタイムアウトしました')));
      }, 120_000);
      session.first = {
        resolve: (s) => {
          clearTimeout(timer);
          session.activity?.settle(s.login ? t('ログイン画面だった') : s.url, s.login ? 'fail' : 'ok');
          resolve(s);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });
    return { session, snapshot };
  }

  get alive(): boolean {
    return !this.closed;
  }

  private pushLog(s: string): void {
    this.logs.push(s);
    if (this.logs.length > 50) this.logs.splice(0, this.logs.length - 50);
  }

  private onLine(line: string): void {
    let event: RunnerEvent;
    try {
      event = JSON.parse(line) as RunnerEvent;
    } catch {
      this.pushLog(line);
      return;
    }
    switch (event.type) {
      case 'snapshot': {
        const f = this.first;
        this.first = null;
        f?.resolve({ aria: event.aria, url: event.url, login: event.login, shot: event.shot });
        return;
      }
      case 'explore:reply': {
        const w = this.waiting.get(event.id);
        this.waiting.delete(event.id);
        w?.resolve(event.reply);
        return;
      }
      case 'explore:frame': {
        const f = { data: event.data, width: event.width, height: event.height };
        for (const fn of this.frameListeners.values()) fn(f);
        return;
      }
      case 'record:step':
        this.onHumanStep?.(event.step);
        return;
      case 'cdp:out':
        void this.relay?.receive(event.data);
        return;
      case 'log':
        this.pushLog(event.message);
        return;
    }
  }

  private request(op: ExploreOp, timeoutMs: number): Promise<ExploreReply> {
    if (!this.child || this.closed) return Promise.reject(new Error(t('試し走りのブラウザは終了しています')));
    const id = `o${++this.seq}`;
    return new Promise<ExploreReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        // ランナーが固まった。続けても答えは来ないので閉じる（呼び出し側は開き直して再生できる）
        this.close();
        reject(new Error(t('試し走りのブラウザが応答しません（時間切れ）')));
      }, timeoutMs);
      this.waiting.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.child!.stdin?.write(encodeLine({ type: 'explore:op', id, op }));
    });
  }

  private static unwrap(r: ExploreReply): Extract<ExploreReply, { ok: true }> {
    if (!r.ok) throw new Error(r.error);
    return r;
  }

  /** 帳簿の行に「今はこのタブ」と知らせる（仕事はアカウントを替えて前のブラウザへ戻ることがある） */
  private markUsing(): void {
    this.activity?.using({ ...(this.lease ? { tabId: this.lease.tabId, lease: this.lease.id } : {}), ...(this.account ? { account: this.account } : {}) });
  }

  /** いまの画面を読む（ref つきの読み取りと、shot なら写し）。ref でその要素の中だけ */
  async look(opts: { shot?: boolean; ref?: string } = {}): Promise<ExploreView> {
    this.markUsing();
    this.activity?.op(opts.ref ? t('画面の一部を読む') : t('画面を読む'));
    try {
      const r = ExploreSession.unwrap(await this.request({ op: 'look', shot: opts.shot ?? true, ref: opts.ref }, 60_000));
      if (!r.view) throw new Error(t('画面を読めませんでした'));
      this.activity?.settle(r.view.title || r.view.url, 'ok');
      return r.view;
    } catch (e) {
      this.activity?.settle(e instanceof Error ? e.message : String(e), 'fail');
      throw e;
    }
  }

  async zoom(box: ExploreBox): Promise<string> {
    const r = ExploreSession.unwrap(await this.request({ op: 'zoom', box }, 30_000));
    if (!r.image) throw new Error(t('拡大して撮れませんでした'));
    return r.image;
  }

  /** 手を順に走らせる。通った手（ref は長持ちする指定に直したもの）と、止まった位置・理由が返る */
  async act(steps: ExploreStep[]): Promise<ExploreActResult> {
    // 1 手あたりの上限 × 本数 + 余裕。timeoutMs 付きの手（AI の応答待ち等）も考える
    const budget = steps.reduce((t, s) => t + (typeof s.timeoutMs === 'number' ? s.timeoutMs : 30_000), 0) + 60_000;
    this.markUsing();
    this.activity?.push(steps.map((s) => ({ label: stepLabel(s) })));
    const waitsForTarget = steps.some((s) => typeof s.timeoutMs === 'number' && s.timeoutMs > this.stepTimeoutMs);
    const t0 = Date.now();
    this.waitingForTarget = waitsForTarget;
    try {
      const r = ExploreSession.unwrap(await this.request({ op: 'act', steps }, budget).finally(() => (this.waitingForTarget = false)));
      // 通った待ちだけ（落ちた待ちを外すと、外れた名前を長い上限で待ち直す仕事が終わらなくなる）
      if (waitsForTarget && r.act?.ok) this.onTargetWait?.(Date.now() - t0);
      if (!r.act) throw new Error(t('手の結果を受け取れませんでした'));
      this.activity?.settleLast(actResults(steps.length, r.act));
      return r.act;
    } catch (e) {
      this.activity?.settleLast(actResults(steps.length, { ok: false, index: 0, error: e instanceof Error ? e.message : String(e) }));
      throw e;
    }
  }

  /** いま流している act をやめさせる。act は済んだ手を添えて ok: false で返る（仕事を止める依頼で、重い処理の待ちを切る） */
  cancelAct(): void {
    if (this.closed) return;
    this.child?.stdin?.write(encodeLine({ type: 'explore:cancel' }));
  }

  /** 開始状態から、ステップ列をそのまま走らせる（ref を使わない再生用） */
  replay(steps: Step[]): Promise<ExploreActResult> {
    return this.act(steps as unknown as ExploreStep[]);
  }

  private async live(on: boolean): Promise<void> {
    ExploreSession.unwrap(await this.request({ op: 'live', on }, 30_000));
  }

  /**
   * 画面のコマを受け取る所を足す・外す（fn = null で外す）。受け取る所が 0 → 1 で映し始め、1 → 0 でやめる。
   * 相談の画面と AI の欄が同じブラウザを同時に見られる
   */
  watchFrames(key: string, fn: ((frame: { data: string; width: number; height: number }) => void) | null): Promise<void> {
    const before = this.frameListeners.size > 0;
    if (fn) this.frameListeners.set(key, fn);
    else this.frameListeners.delete(key);
    const after = this.frameListeners.size > 0;
    if (before === after || this.closed) return this.liveChain;
    this.liveChain = this.liveChain.catch(() => undefined).then(() => this.live(after));
    return this.liveChain;
  }

  /** 人の手を待っている（相談）。AI の欄に印 */
  waitingForHuman(on: boolean): void {
    this.activity?.waiting(on);
  }

  async record(on: boolean): Promise<void> {
    ExploreSession.unwrap(await this.request({ op: 'record', on }, 30_000));
  }

  /** 映している画面への人の操作 */
  input(input: LoginInput): void {
    if (this.closed) return;
    this.child?.stdin?.write(encodeLine({ type: 'explore:input', input }));
  }

  /** 借りた echo のタブを返す（人が見なかったタブは閉じる） */
  private releaseTab(): void {
    this.relay?.close();
    this.relay = null;
    const lease = this.lease;
    this.lease = null;
    lease?.end();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.activity?.end();
    const child = this.child;
    this.child = undefined;
    for (const w of this.waiting.values()) w.reject(new Error(t('試し走りのブラウザを閉じました')));
    this.waiting.clear();
    if (!child) {
      this.releaseTab();
      return;
    }
    child.stdin?.write(encodeLine({ type: 'explore:end' }));
    child.stdin?.end();
    // 行儀よく終わらなければ殺す
    const timer = setTimeout(() => child.kill(), 10_000);
    child.on('close', () => clearTimeout(timer));
  }
}
