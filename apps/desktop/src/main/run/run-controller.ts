import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { t } from '../i18n.ts';
import {
  Project,
  createLineSplitter,
  encodeLine,
  latestStatusByCase,
  newRunId,
  newlyFailedCases,
  planHand,
  planTest,
  pruneRuns,
  formatMB,
  summarizeRun,
  warmupTarget,
  deviceLabel,
  type Device,
  type LatestCaseStatus,
  type LoginInput,
  type RunManifest,
  type TaskReply,
  type TaskTurn,
  type RunnerEvent,
  type ControlJudgeVerdict,
  type RunTrigger,
  type WarmupFetch,
  type NetRelay,
  netProxyEnv,
  proxiedFetch,
} from '@gnosis-echo/core';
import type { RelayTab } from '../browser/cdp-relay.ts';
import { tabBridge } from './tab-bridge.ts';

/** 実行中のログイン依頼の行き先（アプリの中のブラウザ）。start は保存できたかを返す */
export type BrowserLogin = {
  start: (project: Project, storagePath: string) => Promise<{ saved: boolean }>;
  cancel: () => void;
};

type LoginReason = 'missing' | 'expired';

/** ランナーから何も届かないまま待つ上限（既定）。ステップの上限（既定 15 秒）の何十倍もある */
const SILENCE_MS = 5 * 60_000;

export type ControllerEvent =
  | Exclude<RunnerEvent, { type: 'run:start' }>
  /** 誰として・どの端末で走らせるかを添える（左の欄でそのセッションの下に置く） */
  | (Extract<RunnerEvent, { type: 'run:start' }> & { account: string; device?: Device })
  | { type: 'run:diagnosis'; runId: string; caseId: string; state: 'running' | 'done' }
  /** そのテストがいま操作している echo のタブ（AI の欄の行がこのタブを指す） */
  | { type: 'run:tab'; runId: string; caseId: string; tabId: string; lease: string; account: string }
  | { type: 'queue:start'; runId: string; caseIds: string[]; projectRoot: string }
  /**
   * ログインの依頼。ログイン用のブラウザを開き、人がログインを終えるまで実行を止める。
   * missing = 保存済みのログイン状態が無い / expired = あったが切れている。
   */
  | { type: 'await:login'; caseId: string; account: string; label: string; reason: LoginReason }
  | { type: 'await:login:end'; caseId: string; saved: boolean }
  /** ログインされなかったので走らせなかったテスト（manifest には載らない）。 */
  | { type: 'run:skipped'; caseId: string; reason: string }
  | {
      type: 'queue:end';
      runId: string;
      passed: number;
      failed: number;
      /** ログインされなかったので走らせなかった件数。 */
      skipped: number;
      /** 人が「中止」を押して終わった。走らなかったテストは manifest に載らない。 */
      cancelled: boolean;
      /** 前回は成功で今回は失敗したテスト（終了通知の本文・一覧の太字に使う）。 */
      newlyFailed: string[];
    };

/** 人がいない前提で走らせる理由（schedule = 時刻のきっかけ、background = 開いていないテスト先を裏で） */
export type Unattended = 'schedule' | 'background';

/** 端末ごとに走らせた 1 件の名前（PC はテストの名前のまま） */
function titleOn(title: string, device: Device | undefined): string {
  return device && device !== 'pc' ? `${title} · ${deviceLabel(device)}` : title;
}

/** テスト（か操作）の題。定義を読めなければ実行の名前 */
function caseTitle(ws: Project, c: RunCase): string {
  try {
    if (!c.graph) return titleOn(ws.flattenTest(c.caseId).title, c.device);
    const id = c.testId ?? c.caseId;
    return titleOn((c.hand ? planHand(ws, id) : planTest(ws, id)).plan?.title ?? c.caseId, c.device);
  } catch {
    return c.caseId;
  }
}

/** 借りた echo のタブ（end = 実行が済んだ。人が前に出さなかったタブは閉じる） */
export type RunTabLease = {
  id: string;
  tabId: string;
  tab: RelayTab;
  /** 頼まれたとおりに開けなかったわけ（実行の記録に残す） */
  note?: string;
  end: () => void | Promise<void>;
  closeTab: (tab: RelayTab) => void;
  /** 中継がそのタブにテストの入力を通した（pointer = マウスを通し始めた・終えた、text = 文字・キー。人の入力と見分ける） */
  aiInput?: (tab: RelayTab, on: boolean, kind: 'pointer' | 'text') => void;
};
/**
 * テストを echo のタブで走らせるときの、タブの借り口（アプリが渡す）。そのアカウント×端末のセッションに裏でタブを開く
 * （人と同じ Cookie。左の欄ではそのセッションのタブとして並ぶ）。key は実行の 1 件（AI の欄の行）
 */
export type RunTabProvider = (input: {
  project: Project;
  key: string;
  account: string;
  device: Device;
  onPopup: (tab: RelayTab) => void;
  /** 人がそのタブ（と別窓）で操作した手。テストの記録に挟む */
  onHumanStep: (step: { action: string; describe: string }) => void;
  /** 新しいブラウザでログインしてから貸す（時間がかかる）と分かったときに知らせる */
  onWaiting?: () => void;
}) => Promise<RunTabLease>;

/**
 * 実行が始まる（queue:start）か、始める前に断られるまで待つ。終わりは finished で待つ。断られたら理由を throw する。
 * begin には、受け取った onStarted を RunController.start まで渡す実行の始め方を渡す
 */
export async function untilStarted(begin: (onStarted: (runId: string) => void) => Promise<string>): Promise<{ runId: string; finished: Promise<string> }> {
  let onStarted!: (runId: string) => void;
  const started = new Promise<string>((resolve) => { onStarted = resolve; });
  const finished = begin(onStarted);
  return { runId: await Promise.race([started, finished]), finished };
}

/** 実行するテスト 1 件と、それを「誰として」走らせるか。 */
export type RunCase = {
  /** 実行の 1 件の名前（テスト × 端末。runItemKey）。結果の置き場・知らせ・記録の鍵 */
  caseId: string;
  /** テスト（か操作）の id。無ければ caseId と同じ */
  testId?: string;
  /** 走らせる端末。無ければ主の端末（端末に依らないテスト・操作・古い形の操作） */
  device?: Device;
  account: { id: string; label: string };
  /** そのアカウントのログイン状態の保存先。まだ無くてもよい（ログインしたらここに保存する）。 */
  storagePath: string;
  /**
   * ログインしていないと走らせられない（名前付きのアカウント）。保存が無ければ始める前に頼む。
   * false（既定アカウント）はログイン不要のサービスかもしれないので、まず走らせて、
   * ログイン画面で止まったら頼む。
   */
  requiresLogin: boolean;
  /** 並列実行で、他のテストと同時に走らせない（core の runsAlone）。 */
  exclusive?: boolean;
  /**
   * テスト（tests/ の操作と確認の DAG）として走らせる。中で使うアカウント全部のログイン状態を渡し、
   * ランナーはアカウントごとにブラウザを持ち回す。account / storagePath は最初のアカウント（表示用）。
   */
  graph?: { accounts: RunAccount[] };
  /** graph のうち、遷移図の操作 1 件だけ（caseId は手の id。ランナーには --hand で渡す） */
  hand?: boolean;
};

/** テストの中で使うアカウント 1 人分 */
export type RunAccount = { id: string; label: string; storagePath: string; requiresLogin: boolean };

/**
 * 実行記録（誰が・どこで・いつ・どの定義で・どの環境に・どうだった）の書き手。
 * 実体は record-writer.ts（SQLite）。ここは形だけを知る。
 */
export type RunRecording = {
  record(input: {
    caseId: string;
    testId: string;
    device?: Device;
    account: string;
    status: 'passed' | 'failed' | 'cancelled' | 'skipped';
    startedAt: string;
    finishedAt?: string;
  }): void;
  finish(finishedAt: string, cancelled: boolean): void;
};
export type RunRecorder = {
  /** 実行の開始。null なら今回は記録しない。 */
  begin(ws: Project, input: { runId: string; baseUrl: string; startedAt: string; trigger: RunTrigger; label?: string }): RunRecording | null;
  /** テストごとの最新結果（「前回成功 → 今回失敗」の前回）。null なら runs/ の manifest から読む。 */
  latest?(ws: Project): Map<string, LatestCaseStatus> | null;
  /** 保持ポリシーが証拠のフォルダを消した。記録は残し、証拠の行だけ落とす。 */
  evidenceDeleted?(ws: Project, runIds: string[]): void;
};

/**
 * 実行の指揮。ケースを子プロセスに投げる。同時に concurrency 件まで並列に走らせる
 * （単独の印があるテストは 1 件だけで走らせる。人の手の待ちは一度に 1 件だけ前に出す）。
 *
 * 1プロセス1ケースにしているのは、ブラウザが固まっても他のケースを巻き込まないため。
 * ブラウザ起動が毎回入るぶん遅いが、Phase 0 では堅さを優先する。
 *
 * ログインは事前の準備にしない。必要になった時点（保存が無い・切れている）で実行を
 * 「対応待ち」にして人に頼み、保存した状態でそのテストを最初からやり直す。
 */
export class RunController {
  /** いま走っているランナー（ケース id → 子プロセス）。並列実行なので複数ある。 */
  private children = new Map<string, ChildProcess>();
  /**
   * 人の手を待っているケース。一度に前に出すのは 1 件だけ（2 段階認証コードの入力や対応待ちを
   * 取り違えないため）。ほかのケースの待ちは順番に並べ、前のが済んだら出す。ほかのテストはその間も走る。
   */
  private human: { caseId: string; event: RunnerEvent; seq: number; at: number }[] = [];
  /** 人の手の待ちの通し番号（スマホの呼び出しの id。同じテストの 2 回目の待ちに 1 回目の答えが入らないように） */
  private humanSeq = 0;
  /** ログインの依頼は一度に 1 つ（ログイン用のブラウザは 1 つ）。同じアカウントは 1 回で済ませる。 */
  private loginChain: Promise<unknown> = Promise.resolve();
  private loginAsked = new Map<string, Promise<boolean>>();
  private currentRunId: string | undefined;
  private warmupAbort: AbortController | undefined;
  private startTarget: string | undefined;
  /** 「中止」が押された。いまのケースを止め、残りのケースは走らせない。 */
  private cancelled = false;
  /** 頼みを受けてから runId が決まるまでの準備中（ランナーの場所・接続を待っている）。この間も busy にして、別の実行を割り込ませない */
  private preparing = false;
  /** ログインの依頼で止まっている。 */
  private waitingLogin = false;
  /** いま人に頼んでいるログイン（会話の AI が、どのアカウントを待っているかに答える） */
  loginWanted: { account: string; label: string; reason: LoginReason; title: string } | null = null;
  /** いまの実行は echo のタブを借りない（裏の実行。人が見ている左の欄にタブを並べない） */
  private ownBrowser = false;

  private readonly emit: (event: ControllerEvent) => void;
  private readonly login: BrowserLogin;
  /**
   * 実行記録（runs/）の合計の上限（バイト）。実行が終わるたびに、超えていれば古いランから消す。
   * 0 以下は消さない。この PC の設定なので、呼ぶたびに読む（実行中に設定が変わってもよい）。
   */
  private readonly runsQuotaBytes: () => number;
  /** 実行記録の書き手。無ければ記録しない（テスト用）。 */
  private readonly recorder?: RunRecorder;
  /** 同時に走らせるテストの数（設定。呼ぶたびに読む） */
  private readonly concurrency: () => number;
  /** ランナーの場所と環境（テストで偽のランナーに差し替える用） */
  private readonly runner: { entry: () => string | Promise<string>; env: () => NodeJS.ProcessEnv };
  /**
   * ランナーから何も届かないまま待つ上限。健全なランナーは実況のコマを 1〜2 秒ごとに流すので、
   * これだけ黙るのはブラウザごと固まったとき（ランナー側にも上限はあるが、その外で固まった場合の最後の保険）。
   * 人の手を待っている間は数えない。
   */
  private readonly silenceMs: number;
  private readonly diagnose?: (project: Project, runId: string, caseId: string, signal: AbortSignal) => Promise<void>;
  /** テスト 1 件の結果が決まった（飛ばしたも含む。中止は含まない）。止まったあと続きから流すときに飛ばす */
  private readonly onCaseDone?: (caseId: string) => void;
  private diagnosisAbort = new AbortController();
  /** テストを echo のタブで走らせる（無ければランナーが自分のブラウザを立てる） */
  private readonly echoTabs?: RunTabProvider;
  private readonly echoTabsReady?: () => boolean;
  /**
   * 実行中は PC を眠らせない（main が powerSaveBlocker を渡す）。true で取り、false で外す。
   * 人の手を待っている間（ログインの依頼・awaitUser・awaitUserInput）は外す（人がいないまま眠れなくならないように）。
   */
  private readonly keepAwake?: (on: boolean) => void;
  private awake = false;
  private readonly judgeProgress?: (project: Project, q: Extract<RunnerEvent, { type: 'judge:progress' }>) => Promise<{ progressing: boolean; reason: string }>;
  private readonly judgeCheck?: (project: Project, q: Extract<RunnerEvent, { type: 'judge:check' }>) => Promise<ControlJudgeVerdict>;
  private readonly taskTurn?: (project: Project, turn: TaskTurn) => Promise<TaskReply>;
  private readonly warmupFetch?: WarmupFetch;
  private readonly openNet?: (name: string) => Promise<NetRelay>;
  /** いまの実行が通す接続の中継口（project.yaml の net。#1141） */
  private net: NetRelay | undefined;

  // 引数で持つ形（private readonly x）は Node の型ストリップで動かないので、明示的に代入する
  constructor(
    emit: (event: ControllerEvent) => void,
    login: BrowserLogin,
    runsQuotaBytes: () => number,
    recorder: RunRecorder | undefined,
    concurrency: () => number,
    // 既定値を持たない: runner-path は electron に依存し、node:test で読めないため（main が渡す）
    runner: { entry: () => string | Promise<string>; env: () => NodeJS.ProcessEnv },
    limits: {
      silenceMs?: number;
      diagnose?: (project: Project, runId: string, caseId: string, signal: AbortSignal) => Promise<void>;
      onCaseDone?: (caseId: string) => void;
      echoTabs?: RunTabProvider;
      /** いま echo のタブを借りられるか（窓を閉じている間は自前のブラウザで） */
      echoTabsReady?: () => boolean;
      /** 実行中に PC を眠らせない印を取る（true）・外す（false）。無ければ何もしない */
      keepAwake?: (on: boolean) => void;
      /** 長い上限の確認が時間切れになったときの、処理が進んでいるかの判断（AI）。無ければ延長しない */
      judgeProgress?: (project: Project, q: Extract<RunnerEvent, { type: 'judge:progress' }>) => Promise<{ progressing: boolean; reason: string }>;
      /** expectAi の判断（AI）。無ければ expectAi は理由つきで失敗 */
      judgeCheck?: (project: Project, q: Extract<RunnerEvent, { type: 'judge:check' }>) => Promise<ControlJudgeVerdict>;
      /** タスクの節の次の手（AI）。無ければタスクの節は「AI につながらない」で失敗 */
      taskTurn?: (project: Project, turn: TaskTurn) => Promise<TaskReply>;
      /** 対象を起こす確認の送り方。main はタブと同じ道（OS のプロキシ・PAC・VPN）を通る net.fetch を渡す。無ければ Node の fetch */
      warmupFetch?: WarmupFetch;
      /**
       * テスト先の接続（project.yaml の net）の中継口を開く（#1141）。開けたらランナーのブラウザと起動の確認がそこを通る。
       * 開けなければテストを始めずに断る。無いのに net を書いたテスト先は断る
       */
      openNet?: (name: string) => Promise<NetRelay>;
    } = {},
  ) {
    this.emit = emit;
    this.login = login;
    this.runsQuotaBytes = runsQuotaBytes;
    this.recorder = recorder;
    this.concurrency = concurrency;
    this.runner = runner;
    this.silenceMs = limits.silenceMs ?? SILENCE_MS;
    this.diagnose = limits.diagnose;
    this.onCaseDone = limits.onCaseDone;
    this.echoTabs = limits.echoTabs;
    this.echoTabsReady = limits.echoTabsReady;
    this.keepAwake = limits.keepAwake;
    this.judgeProgress = limits.judgeProgress;
    this.judgeCheck = limits.judgeCheck;
    this.taskTurn = limits.taskTurn;
    this.warmupFetch = limits.warmupFetch;
    this.openNet = limits.openNet;
  }

  /**
   * 眠らせない印を、いまの状態に合わせる: 実行中で、人の手を待っていないテストが 1 件でも走っていれば取る。
   * 走っているテストの全部が人の手を待っている（ログインの依頼・awaitUser・awaitUserInput）ときだけ外す
   * （人がいないまま眠れなくならないように。1 件が待っているだけで外すと、走っている他のテストが眠りで切れる）。
   * 実行が終わる finally からも呼ぶので、外し忘れは無い。
   */
  private syncAwake(): void {
    const waitingCases = new Set(this.human.map((h) => h.caseId));
    const working = [...this.children.keys()].some((id) => !waitingCases.has(id));
    // 子が 1 つも無い間（対象を起こしている・次のテストの前・AI の判定待ち）は、ログインの依頼で止まっていなければ取ったまま
    const idleWithoutHuman = this.children.size === 0 && !this.waitingLogin && this.human.length === 0;
    const want = this.currentRunId !== undefined && (working || idleWithoutHuman);
    if (want === this.awake) return;
    this.awake = want;
    try {
      this.keepAwake?.(want);
    } catch (e) {
      this.emit({ type: 'log', message: t('眠らせない設定を切り替えられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) });
    }
  }

  get busy(): boolean {
    return this.preparing || this.children.size > 0 || this.currentRunId !== undefined;
  }

  /** いまの実行の id（走っていない・まだ準備中なら undefined） */
  get runId(): string | undefined {
    return this.currentRunId;
  }

  /** 人の手を待っているもの（前に出ている 1 件。ログインの依頼が先）。CLI の app status が見せる */
  get waiting(): { caseId?: string; kind: 'login' | 'continue' | 'input'; text: string; seq?: number; at?: number; timeoutMs?: number } | null {
    if (this.waitingLogin) return { kind: 'login', text: t('ログインを待っています') };
    const front = this.human[0];
    if (!front) return null;
    const { seq, at } = front;
    if (front.event.type === 'await:user') return { caseId: front.caseId, kind: 'continue', text: front.event.message, seq, at };
    if (front.event.type === 'await:input') return { caseId: front.caseId, kind: 'input', text: front.event.prompt, seq, at, timeoutMs: front.event.timeoutMs };
    return null;
  }

  /** 人の手を待っている先頭のケース（awaitUser / awaitUserInput の宛先）。 */
  private humanChild(): ChildProcess | undefined {
    const front = this.human[0];
    return front ? this.children.get(front.caseId) : undefined;
  }

  /** awaitUser で止まっているランナーに続行を伝える。 */
  continueUser(): void {
    this.humanChild()?.stdin?.write(encodeLine({ type: 'user:continue' }));
  }

  /**
   * awaitUserInput で止まっているランナーに値（2段階認証コード等）を渡す。
   * 値は stdin に流すだけで、こちらでは保持もログもしない。
   */
  sendInput(value: string): void {
    this.humanChild()?.stdin?.write(encodeLine({ type: 'user:input', value }));
  }

  /**
   * awaitUser で止まっている間の、実況の画面での操作。ランナーが止まっているタブに伝える。
   * 値（パスワードを含む）は stdin に流すだけで、こちらでは保持もログもしない。
   */
  screenInput(input: LoginInput): void {
    if (this.human[0]?.event.type !== 'await:user') return;
    this.humanChild()?.stdin?.write(encodeLine({ type: 'user:screen', input }));
  }

  /** 人の手の待ちを済ませた（そのケースの次のステップが始まった・終わった）。次の待ちを前に出す。 */
  private releaseHuman(caseId: string): void {
    const i = this.human.findIndex((h) => h.caseId === caseId);
    if (i < 0) return;
    this.human.splice(i, 1);
    this.syncAwake();
    if (i === 0 && this.human[0]) this.emit({ ...this.human[0].event, caseId: this.human[0].caseId } as ControllerEvent);
  }

  /**
   * 実行を中止する。いまのケースには stdin で run:cancel を送り（待ちを中止として失敗させ、
   * 残りのステップを飛ばして録画・trace を閉じてから終わる）、順番待ちのケースは走らせない。
   * シグナルで殺さないのは、Playwright が SIGTERM を横取りしてブラウザだけ閉じ、
   * 入力待ちのランナーが残るため。応答が無いときだけ最後の手段として SIGKILL。
   */
  cancel(): void {
    if (!this.busy) return;
    this.cancelled = true;
    this.diagnosisAbort.abort();
    this.warmupAbort?.abort();
    if (this.waitingLogin) this.login.cancel();
    for (const child of this.children.values()) {
      child.stdin?.write(encodeLine({ type: 'run:cancel' }));
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          this.emit({ type: 'log', message: t('ランナーが中止に応答しないため強制終了します') });
          child.kill('SIGKILL');
        }
      }, 15_000).unref();
    }
  }

  /**
   * ログインを頼む。ログイン用のブラウザは 1 つなので一度に 1 件。同じアカウントの依頼が重なったら
   * 先の依頼の結果を使う（並列で同じアカウントのテストが同時にログイン画面に当たる）。
   */
  private askLogin(ws: Project, c: RunCase, reason: LoginReason, account: RunAccount = accountOfCase(c)): Promise<boolean> {
    const pending = this.loginAsked.get(account.id);
    if (pending) return pending;
    const p = this.loginChain.then(() => (this.cancelled ? false : this.askLoginNow(ws, c, reason, account)));
    this.loginChain = p.catch(() => undefined);
    this.loginAsked.set(account.id, p);
    void p.finally(() => {
      if (this.loginAsked.get(account.id) === p) this.loginAsked.delete(account.id);
    });
    return p;
  }

  /** ログイン用のブラウザを開いて、人がログインを終える（か、やめる）まで待つ。 */
  private async askLoginNow(ws: Project, c: RunCase, reason: LoginReason, account: RunAccount): Promise<boolean> {
    this.emit({
      type: 'await:login',
      caseId: c.caseId,
      account: account.id,
      label: account.label,
      reason,
    });
    this.waitingLogin = true;
    this.loginWanted = { account: account.id, label: account.label, reason, title: caseTitle(ws, c) };
    this.syncAwake();
    let saved = false;
    try {
      saved = (await this.login.start(ws, account.storagePath)).saved;
    } catch (e) {
      this.emit({ type: 'log', message: t('ログイン用ブラウザを開けません: {error}', { error: e instanceof Error ? e.message : String(e) }) });
    } finally {
      this.waitingLogin = false;
      this.loginWanted = null;
      this.syncAwake();
      this.emit({ type: 'await:login:end', caseId: c.caseId, saved });
    }
    return saved;
  }

  /**
   * @param opts.trigger 実行のきっかけ（記録に残す）。schedule（アプリ内の時刻のきっかけ）は人がいない前提なので、
   *   ログインを頼まない（保存が無ければ飛ばし、ログイン画面で止まればそのまま失敗にする）
   * @param opts.label 記録に残す名前（タグで回したときのタグ名など）
   * @param opts.unattended 人がいない前提で走らせる理由。schedule（既定は trigger が schedule のとき）= 時刻のきっかけ、
   *   background = 画面で開いていないテスト先を CLI が裏で走らせる（#1196）。どちらもログインを頼まず、人の操作を待たない
   * @param opts.ownBrowser echo のタブを借りず、ランナー自前の見えないブラウザで走らせる（裏の実行）
   * @param opts.onStarted 始まった（queue:start を出した）ときに runId を渡す。準備を待ってから始まるので、
   *   呼んだ直後の runId は当てにできない。返す Promise は実行の終わりまで決まらない（始まりだけ待つなら untilStarted）
   */
  async start(
    ws: Project,
    cases: RunCase[],
    opts: { trigger?: RunTrigger; label?: string; allowApp?: (target: { cwd: string; args: string[] }) => boolean; unattended?: Unattended; ownBrowser?: boolean; onStarted?: (runId: string) => void } = {},
  ): Promise<string> {
    if (this.busy) throw new Error(t('すでに実行中です'));
    if (cases.length === 0) throw new Error(t('実行するテストケースがありません'));
    // 状態を変える前に（断ったときに「実行中」を残さない）
    const config = ws.readConfig();
    // 確かめた判定はこの読み取りの値に対して行う（確かめた後に読み直した未確認の値を、確認済みとして渡さない）
    if (config.target?.kind === 'electron' && opts.allowApp && !opts.allowApp(config.target)) throw new Error(t('このアプリの起動を確かめていません。一度、手で実行してください'));
    const caseIds = cases.map((c) => c.caseId);
    this.preparing = true;
    this.cancelled = false;
    let entry: string;
    let net: NetRelay | undefined;
    try {
      // ランナーの場所。開発起動ではブラウザ本体の確認（dev-browsers.ts）が終わるまで待つ
      entry = await this.runner.entry();
      if (!this.cancelled && config.net) net = await this.openNetFor(config.net);
      if (this.cancelled) throw new Error(t('始める前に中止しました'));
    } finally {
      // ここから runId を置くまでは待たないので、間に別の実行は入らない
      this.preparing = false;
    }
    this.net = net;

    const runId = newRunId();
    this.diagnosisAbort = new AbortController();
    // 実行の頭で確かめた起動内容。各ランナーが読み直す project.yaml と食い違えば止める
    this.startTarget = config.target ? JSON.stringify(config.target) : undefined;
    // 「前回成功 → 今回失敗」を出すために、今回の manifest を書く前の最新結果を控えておく
    const previous = this.recorder?.latest?.(ws) ?? latestStatusByCase(ws.listRuns());
    const declined = new Set<string>();
    let skipped = 0;
    const trigger = opts.trigger ?? 'manual';
    const unattended: Unattended | undefined = opts.unattended ?? (trigger === 'schedule' ? 'schedule' : undefined);
    this.ownBrowser = opts.ownBrowser === true;

    const manifest: RunManifest = {
      runId,
      startedAt: new Date().toISOString(),
      baseUrl: config.baseUrl,
      trigger,
      cases: [],
    };
    ws.writeManifest(manifest);
    const recording = this.recorder?.begin(ws, { runId, baseUrl: config.baseUrl, startedAt: manifest.startedAt, trigger, ...(opts.label ? { label: opts.label } : {}) }) ?? null;
    this.currentRunId = runId;
    try {
      this.emit({ type: 'queue:start', runId, caseIds, projectRoot: ws.root });
      opts.onStarted?.(runId);
      this.syncAwake();
      // 対象を起こしてからテストを始める（検証環境のコールドスタート対策）。
      // 起動待ちを最初のケースの goto に食わせない。失敗しても実行は続ける。
      this.warmupAbort = new AbortController();
      if (config.baseUrl) {
        await warmupTarget(config.baseUrl, {
          onLog: (message) => this.emit({ type: 'log', message }),
          signal: this.warmupAbort.signal,
          // 接続を使うテスト先はランナーと同じ中継口を通す（OS の道からは届かない）。ほかはタブと同じ道（#1110）
          ...(net ? { fetch: proxiedFetch(net) } : this.warmupFetch ? { fetch: this.warmupFetch } : {}),
        });
      }
      this.warmupAbort = undefined;

      // 並列に走らせる。単独の印があるテスト（共有の状態を変える）は、他が全部終わってから 1 件だけ走らせ、
      // その間は次を始めない。manifest の並びは渡された順を保つ（終わった順ではなく）
      const results = new Map<string, RunManifest['cases'][number]>();
      const diagnoses = new Set<Promise<void>>();
      const runCase = async (c: RunCase): Promise<void> => {
        const { caseId } = c;
        const skip = () => {
          skipped += 1;
          const who = (c.graph?.accounts ?? [accountOfCase(c)]).filter((a) => declined.has(a.id)).map((a) => a.label);
          const names = t('「{names}」', { names: (who.length ? who : [c.account.label]).join(t('」「')) });
          const reason =
            unattended === 'schedule'
              ? t('時刻のきっかけなので、{names}のログインを頼まずに飛ばしました', { names })
              : unattended === 'background'
                ? t('裏の実行なので、{names}のログインを頼まずに飛ばしました。テスト先をアプリで開いてログインしてから、もう一度頼んでください', { names })
                : t('{names}としてログインしなかったため実行しませんでした', { names });
          this.emit({ type: 'run:skipped', caseId, reason });
          this.emit({ type: 'log', message: `⚠ ${caseId}: ${reason}` });
          recording?.record({ caseId, testId: c.testId ?? caseId, device: c.device, account: c.account.id, status: 'skipped', startedAt: new Date().toISOString() });
          this.onCaseDone?.(caseId);
        };

        // 保存が無い名前付きアカウントは、始める前にログインを頼む（テストなら中で使うアカウント全部）
        const needed = (c.graph?.accounts ?? [accountOfCase(c)]).filter((a) => a.requiresLogin && !fs.existsSync(a.storagePath));
        if (needed.length > 0) {
          if (unattended) for (const a of needed) declined.add(a.id);
          if (needed.some((a) => declined.has(a.id))) {
            skip();
            return;
          }
          let title = caseId;
          let totalSteps = 0;
          try {
            if (c.graph) {
              const id = c.testId ?? caseId;
              const { plan } = c.hand ? planHand(ws, id) : planTest(ws, id);
              title = plan?.title ?? caseId;
              totalSteps = plan?.units.reduce((n, u) => n + u.steps.length + u.cleanup.length, 0) ?? 0;
            } else {
              const flat = ws.flattenTest(caseId);
              title = flat.title;
              totalSteps = flat.steps.length + flat.finally.length;
            }
          } catch {
            /* 定義が壊れていればランナーが理由つきで失敗させる */
          }
          this.emit({ type: 'run:start', caseId, title: titleOn(title, c.device), totalSteps, account: c.account.id, ...(c.device ? { device: c.device } : {}) });
          for (const a of needed) {
            const saved = await this.askLogin(ws, c, 'missing', a);
            if (this.cancelled) return;
            if (!saved) {
              declined.add(a.id);
              skip();
              return;
            }
          }
        }

        // 一度「ログインしない」と答えたアカウントには、この実行の間はもう聞かない
        const caseStartedAt = new Date().toISOString();
        const accounts = c.graph?.accounts ?? [accountOfCase(c)];
        let r = await this.runOne(ws, entry, runId, c, !unattended && !accounts.some((a) => declined.has(a.id)), unattended);
        if (r.wall) {
          // ログイン画面で止まっていた。ログインしてもらえたら最初からやり直す（テストなら止まったアカウントに頼む）
          const who = accounts.find((a) => a.id === r.wallAccount) ?? accountOfCase(c);
          const saved = !this.cancelled && (await this.askLogin(ws, c, r.wall, who));
          if (saved && !this.cancelled) {
            this.emit({ type: 'log', message: t('ログインできたので、このテストを最初からやり直します') });
            r = await this.runOne(ws, entry, runId, c, false);
          } else {
            if (!this.cancelled) declined.add(who.id);
            if (r.heldEnd) this.emit({ ...r.heldEnd, caseId } as ControllerEvent);
          }
        }
        results.set(caseId, { caseId, status: r.status, ...(this.cancelled ? { cancelled: true } : {}) });
        manifest.cases = cases.flatMap((x) => (results.has(x.caseId) ? [results.get(x.caseId)!] : []));
        // 実行するたびに manifest を書く。途中で落ちても結果が残るように。
        ws.writeManifest(manifest);
        if (!this.cancelled) this.onCaseDone?.(caseId);
        recording?.record({
          caseId,
          testId: c.testId ?? caseId,
          device: c.device,
          account: c.account.id,
          status: this.cancelled ? 'cancelled' : r.status,
          startedAt: caseStartedAt,
          finishedAt: new Date().toISOString(),
        });
        if (r.status === 'failed' && !this.cancelled && this.diagnose) {
          this.emit({ type: 'run:diagnosis', runId, caseId, state: 'running' });
          // AI を待つ間も次のブラウザ実行を始められる。証拠を整理する前に全判定を待つ。
          const diagnosis = Promise.resolve().then(() => this.diagnose!(ws, runId, caseId, this.diagnosisAbort.signal))
            .catch((e: unknown) => {
              this.emit({ type: 'log', message: `${caseId}: ${t('失敗の判定を完了できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })}` });
            }).finally(() => {
              this.emit({ type: 'run:diagnosis', runId, caseId, state: 'done' });
              diagnoses.delete(diagnosis);
            });
          diagnoses.add(diagnosis);
        }
      };

      const pending = [...cases];
      const running = new Set<Promise<void>>();
      let aloneRunning = false;
      while (pending.length > 0 && !this.cancelled) {
        const limit = Math.max(1, Math.floor(this.concurrency()));
        const next = pending[0];
        const mustWait = aloneRunning || running.size >= limit || (next.exclusive === true && running.size > 0);
        if (mustWait) {
          await Promise.race(running);
          continue;
        }
        pending.shift();
        const alone = next.exclusive === true;
        if (alone) aloneRunning = true;
        const p: Promise<void> = runCase(next)
          .catch((e: unknown) => {
            this.emit({ type: 'log', message: `${next.caseId}: ${e instanceof Error ? e.message : String(e)}` });
          })
          .finally(() => {
            running.delete(p);
            if (alone) aloneRunning = false;
          });
        running.add(p);
      }
      await Promise.all(running);
      await Promise.all(diagnoses);
    } finally {
      try {
        manifest.finishedAt = new Date().toISOString();
        ws.writeManifest(manifest);
        recording?.finish(manifest.finishedAt, this.cancelled);
      } finally {
        this.currentRunId = undefined;
        this.net = undefined;
        this.children.clear();
        this.human = [];
        this.loginAsked.clear();
        this.syncAwake();
      }
      this.pruneOldRuns(ws, runId);
    }

    const { passed, failed } = summarizeRun(manifest);
    this.emit({
      type: 'queue:end',
      runId,
      passed,
      failed,
      skipped,
      cancelled: this.cancelled,
      newlyFailed: newlyFailedCases(previous, manifest),
    });
    return runId;
  }

  /** 接続を使うテスト先は、始める前に中継口を開く。開けなければテストの失敗にせず、理由を言って断る */
  private async openNetFor(name: string): Promise<NetRelay> {
    try {
      if (!this.openNet) throw new Error(t('この echo では接続を使えません'));
      return await this.openNet(name);
    } catch (e) {
      throw new Error(t('接続を使えないので、テストを始めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /**
   * 実行記録が上限を超えていたら古いランから消す。いま書いたランは消さない。
   * 消したことはログに残す（黙って消えると「結果が無くなった」と見える）。
   */
  private pruneOldRuns(ws: Project, currentRunId: string): void {
    const quota = this.runsQuotaBytes();
    if (!(quota > 0)) return;
    try {
      const r = pruneRuns(ws.runsDir, quota, [currentRunId]);
      if (r.deleted.length > 0) {
        this.recorder?.evidenceDeleted?.(ws, r.deleted);
        this.emit({
          type: 'log',
          message: t('実行記録が上限（{quota}）を超えたため、古い {n} 件を消しました（{before} → {after}）', { quota: formatMB(quota), n: r.deleted.length, before: formatMB(r.bytesBefore), after: formatMB(r.bytesAfter) }),
        });
      }
    } catch (e) {
      this.emit({ type: 'log', message: t('古い実行記録の整理に失敗しました: {error}', { error: e instanceof Error ? e.message : String(e) }) });
    }
  }

  /**
   * @param askLogin ログイン画面で止まったら知らせてもらう。その場合 run:end は流さずに
   *   heldEnd として返す（ログインしてやり直すなら、この失敗は無かったことになる）。
   * @param unattended 人がいない（時刻のきっかけ・裏の実行）。awaitUser で止まったら待たずに、そのテストを理由つきで失敗にする
   *   （夜中に待ち続けて次の回まで塞がないように。awaitUserInput は自分の時間切れで失敗する）
   */
  private runOne(
    ws: Project,
    entry: string,
    runId: string,
    c: RunCase,
    askLogin: boolean,
    unattended?: Unattended,
  ): Promise<{ status: 'passed' | 'failed'; wall?: LoginReason; wallAccount?: string; heldEnd?: RunnerEvent }> {
    return new Promise((resolve) => {
      // Electron 同梱の Node で動かす。利用者のPCに Node が無くても動くようにするため
      // （制約「インストーラ付きデスクトップアプリ」「非エンジニアが使う」）。
      const args = [entry, '--workspace', ws.root, '--run', runId, '--runs-dir', ws.runsDir];
      if (c.graph) {
        // アカウント id → ログイン状態の場所（中身は場所だけ。ログイン状態そのものは書かない）
        const dir = ws.caseResultDir(runId, c.caseId);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'accounts.json');
        fs.writeFileSync(file, JSON.stringify(Object.fromEntries(c.graph.accounts.map((a) => [a.id, a.storagePath]))), 'utf8');
        args.push(c.hand ? '--hand' : '--test', c.testId ?? c.caseId, '--storages', file);
        if (c.device) args.push('--device', c.device);
      } else {
        args.push('--case', c.caseId, '--storage', c.storagePath);
      }
      // テスト（tests/）は echo のタブで走らせる。Chromium 以外・Electron のアプリ・古い形の操作（cases/）は、いままでどおり自前のブラウザ
      const config = ws.readConfig();
      const attach = Boolean(this.echoTabs && !this.ownBrowser && (this.echoTabsReady?.() ?? true) && c.graph && config.browser === 'chromium' && config.target?.kind !== 'electron');
      if (attach) args.push('--attach');
      if (askLogin) args.push('--ask-login');
      // 長い上限の確認が時間切れになったら、画面を AI に見せて延長するかを聞いてくる（テストの実行だけ）
      if (c.graph && this.judgeProgress) args.push('--judge-progress');
      // expectAi の手が、読んだ文字を AI に見せて判断を聞いてくる（テストの実行だけ）
      if (c.graph && this.judgeCheck) args.push('--judge-check');
      if (c.graph && this.taskTurn) args.push('--task-agent');
      // ブラウザの窓は開かない。画面はアプリの実況に映し、手動のステップの操作もそこから送る
      args.push('--screen');
      const child = spawn(process.execPath, args, {
        env: { ...process.env, ...this.runner.env(), ELECTRON_RUN_AS_NODE: '1', ...(this.startTarget ? { GNOSIS_ECHO_CONFIRMED_TARGET: this.startTarget } : {}), ...(this.net ? netProxyEnv(this.net) : {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        // Windows: 子プロセス(Electron as node)のコンソール窓が一瞬出るのを防ぐ。
        // 他OSでは無害に無視される。
        windowsHide: true,
      });
      this.children.set(c.caseId, child);
      this.syncAwake();
      // ランナーが死んだ直後に書くと EPIPE が stdin の 'error' になり main の uncaughtException になる（explore-session と同じ）
      child.stdin?.on('error', () => undefined);
      const tabs = attach ? this.tabRelay(ws, runId, c, child) : null;

      let status: 'passed' | 'failed' = 'failed';
      let wall: LoginReason | undefined;
      let wallAccount: string | undefined;
      let heldEnd: RunnerEvent | undefined;
      let sawEnd = false;
      /** AI の判断を待っている数（その間ランナーは黙るので、固まったとはみなさない） */
      let judging = 0;

      // 黙ったままのランナーは、固まったとみなして強制終了する（人の手を待っている間は数えない）
      let silence: NodeJS.Timeout | undefined;
      const watch = () => {
        if (silence) clearTimeout(silence);
        silence = setTimeout(() => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          if (judging > 0 || this.human.some((h) => h.caseId === c.caseId)) {
            watch();
            return;
          }
          this.emit({
            type: 'log',
            message: `${c.caseId}: ${t('ランナーから {n} 分間なにも届かないため、ブラウザが固まったとみなして強制終了します', { n: Math.round(this.silenceMs / 60_000) })}`,
          });
          child.kill('SIGKILL');
        }, this.silenceMs);
        silence.unref();
      };
      watch();

      child.stdout?.on(
        'data',
        createLineSplitter((line) => {
          watch();
          try {
            const event = JSON.parse(line) as RunnerEvent;
            if (event.type === 'tab:open' || event.type === 'tab:close' || event.type === 'tab:use' || event.type === 'cdp:out') {
              tabs?.on(event);
              return;
            }
            if (event.type === 'judge:progress') {
              // 画面の写しは AI に渡すだけで、画面には流さない
              const ask = this.judgeProgress;
              judging += 1;
              void (ask ? ask(ws, event) : Promise.resolve({ progressing: false, reason: '' }))
                .catch((e: unknown) => ({ progressing: false, reason: e instanceof Error ? e.message : String(e) }))
                .then((v) => {
                  judging -= 1;
                  watch();
                  if (child.exitCode === null) child.stdin?.write(encodeLine({ type: 'judge:reply', id: event.id, progressing: v.progressing, reason: v.reason }));
                });
              return;
            }
            if (event.type === 'judge:check') {
              // 文字と写しは AI に渡すだけで、画面には流さない
              const ask = this.judgeCheck;
              judging += 1;
              void (ask ? ask(ws, event) : Promise.resolve<ControlJudgeVerdict>({ points: [], error: t('AI の接続が未設定です') }))
                .catch((e: unknown): ControlJudgeVerdict => ({ points: [], error: e instanceof Error ? e.message : String(e) }))
                .then((v) => {
                  judging -= 1;
                  watch();
                  if (child.exitCode === null) child.stdin?.write(encodeLine({ type: 'judge:checked', id: event.id, ...v }));
                });
              return;
            }
            if (event.type === 'task:turn') {
              // 画面の写しと読み取りは AI に渡すだけで、画面には流さない
              const ask = this.taskTurn;
              judging += 1;
              void (ask ? ask(ws, event.turn) : Promise.resolve<TaskReply>({ error: t('AI の接続が未設定です'), reason: 'no-ai' }))
                .catch((e: unknown): TaskReply => ({ error: e instanceof Error ? e.message : String(e), reason: 'no-ai' }))
                .then((reply) => {
                  judging -= 1;
                  watch();
                  if (child.exitCode === null) child.stdin?.write(encodeLine({ type: 'task:reply', id: event.id, reply }));
                });
              return;
            }
            if (event.type === 'login:wall') {
              wall = event.reason;
              wallAccount = event.account;
              return;
            }
            if (event.type === 'run:end') {
              status = event.status;
              sawEnd = true;
              this.releaseHuman(c.caseId);
              if (wall) {
                heldEnd = event;
                return;
              }
            }
            if (unattended && event.type === 'await:user') {
              const why =
                unattended === 'background'
                  ? t('裏の実行なので、人の手を待たずにこのテストを失敗にします: {message}', { message: event.message })
                  : t('時刻のきっかけなので、人の手を待たずにこのテストを失敗にします: {message}', { message: event.message });
              this.emit({ type: 'log', message: `${c.caseId}: ${why}` });
              child.stdin?.write(encodeLine({ type: 'run:cancel', reason: unattended === 'background' ? 'background' : 'unattended' }));
              return;
            }
            // 人の手の待ちは一度に 1 件だけ前に出す。後ろのケースの待ちは並べておき、前のが済んだら出す
            if (event.type === 'await:user' || event.type === 'await:input') {
              this.human.push({ caseId: c.caseId, event, seq: ++this.humanSeq, at: Date.now() });
              this.syncAwake();
              if (this.human.length > 1) {
                this.emit({ type: 'log', message: `${c.caseId}: ${t('人の手を待っています（前の対応待ちが済んだら出します）')}` });
                return;
              }
            }
            if (event.type === 'step:start') this.releaseHuman(c.caseId);
            // どのケースの知らせか分かるように caseId を付ける（並列なので、いま走っているのは 1 件ではない）
            // 端末ごとに走らせた分は、名前に端末を添える（一覧・ログ・通知で同じテストの行を見分ける）
            const named =
              event.type === 'run:start'
                ? { ...event, title: titleOn(event.title, c.device), account: c.account.id, ...(c.device ? { device: c.device } : {}) }
                : event;
            this.emit({ ...named, caseId: c.caseId } as ControllerEvent);
          } catch {
            this.emit({ type: 'log', message: line });
          }
        }),
      );

      child.stderr?.on('data', (chunk: Buffer) => {
        this.emit({ type: 'log', message: chunk.toString().trimEnd() });
      });

      let done = false;
      const finish = (r: { status: 'passed' | 'failed'; wall?: LoginReason; wallAccount?: string; heldEnd?: RunnerEvent }) => {
        if (done) return;
        done = true;
        if (silence) clearTimeout(silence);
        this.children.delete(c.caseId);
        const returned = tabs?.close();
        this.releaseHuman(c.caseId);
        this.syncAwake();
        // 結果（run:end）を返さずに終わった = 起動できない・異常終了・固まって強制終了。
        // 画面が「実行中」のまま残らないように、こちらで失敗の知らせを流す（人の中止は画面側が「中止」にする）
        if (!sawEnd && !this.cancelled) {
          this.emit({ type: 'run:end', caseId: c.caseId, status: 'failed', dir: ws.caseResultDir(runId, c.caseId) });
        }
        // 借りたタブのログイン状態を保存し終えてから次へ（次のケース・ログイン後のやり直しが古い保存を読まない）
        void Promise.resolve(returned).then(() => resolve(r), () => resolve(r));
      };

      child.on('error', (e) => {
        this.emit({ type: 'log', message: t('ランナーを起動できません: {error}', { error: e.message }) });
        finish({ status: 'failed' });
      });

      child.on('close', (code, signal) => {
        if (!sawEnd && !this.cancelled) {
          this.emit({ type: 'log', message: `${c.caseId}: ${t('ランナーが結果を返さずに終わりました（{reason}）', { reason: signal ? t('シグナル {signal}', { signal }) : t('終了コード {code}', { code: String(code) }) })}` });
        }
        finish({ status, wall, wallAccount, heldEnd });
      });
    });
  }

  /** ランナーが頼んだ echo のタブを借りて CDP を中継する（{@link tabBridge}）。そのタブを操作し始めたら AI の欄の行に知らせる */
  private tabRelay(ws: Project, runId: string, c: RunCase, child: ChildProcess) {
    return tabBridge({
      echoTabs: this.echoTabs!,
      project: ws,
      key: `run:${runId}:${c.caseId}`,
      accounts: (c.graph?.accounts ?? []).map((a) => a.id),
      write: (cmd) => {
        if (!child.stdin?.destroyed) child.stdin?.write(encodeLine(cmd));
      },
      onUse: (use) => this.emit({ type: 'run:tab', runId, caseId: c.caseId, ...use }),
    });
  }
}

function accountOfCase(c: RunCase): RunAccount {
  return { id: c.account.id, label: c.account.label, storagePath: c.storagePath, requiresLogin: c.requiresLogin };
}
