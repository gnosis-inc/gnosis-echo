import fs from 'node:fs';
import crypto from 'node:crypto';
import { createMailGuard } from '../mail-guard';
import { scrubTrace } from '../trace-scrub';
import path from 'node:path';
import { failureView } from './failure-view';
import type { Browser, BrowserContext, Page } from 'playwright';
import {
  RESET_SOURCE,
  COMMON_ACCOUNT,
  cleanupChainOf,
  blockedSite,
  inboxPreview,
  createMailRedactor,
  bindStep,
  fillValues,
  featureResults,
  resolveValues,
  type CaseResult,
  type FlatStep,
  type Inbox,
  type PlanUnit,
  PC,
  type StepRecord,
  type TaskObserved,
  type TestPlan,
  type UnitStatus,
  type OpenConfig,
  type RunnerCommand,
  contextScreen,
  isDeviceName,
  screenSize,
  testHandlesLogin,
} from '@gnosis-echo/core';
import { CANCELLED_MESSAGE, type Emit, type WaitForInput, type WaitForUser } from '../driver';
import { pageWithUrl, TabTracker } from './tabs';
import { DownloadBox } from './downloads';
import { cleanError, engines, execWebStep, isLoginWall, loginWallOf, startLiveFrames, type TargetBox } from './web';
import { isStuck, openResponsive, quietly, responds, stepCeilingMs, withDeadline, OPEN_MS } from './guard';
import { NEEDS_WAIT_MS, marksFor, missingMarks } from './needs';
import { loadedState, restorePageMemory, saveStateBack, setAsidePageMemory, testStartState, type LoadedState, type PageMemory } from './session-sync';
import { newEchoContext } from '../echo-context';
import { clerkSignIn, clerkSignInFor } from '../clerk-sign-in';
import { attachEchoTab, setContextBase } from './echo-tab';
import { FrameSizeWatch } from './video-size';
import { openElectronApp, windowSize } from './electron';
import type { AppViews } from './app-views';
import { canExtend, decideExtension, watchBefore, EXTEND_MS, LOOK_BACK_MS, type ExtendOptions } from './extend';
import { observedKey, type JudgeCheck, type PastText } from './ai-check';
import { driveTask, isTaskNav, taskNav, type AskTask } from './task';
import { zoomShot } from '../explore';
import { mayRelogin, reloginIfExpired, type ReloginResult } from '../relogin';
import { t } from '../i18n';

/** echo のタブを頼んでからつなぎ終えるまでの上限。ふだんは OPEN_MS / 2 で諦め、アプリがログイン中だと知らせたときだけここまで待つ */
const ECHO_TAB_MS = 15 * 60_000;

/**
 * テスト（操作と確認の DAG）を 1 回走らせる。
 *
 * - アカウントごとにブラウザのコンテキストを 1 つ開き、テストの間は開いたまま持ち回す（保存済みのログイン状態から始まる）。
 *   節はそのアカウントのコンテキストの「いまのタブ」で、続きから走る
 * - 節は実行順（planTest が並べた順）に 1 つずつ。前の節（after）が通っていない節は走らせず notRun にする。
 *   前後関係の無い節は、片方が落ちても走る
 * - 手の中の `{{名前}}` は実行 1 回分の値に置き換える（token は実行ごとの符号）
 * - 後始末は、走った節（通った・落ちた）の分だけ逆順に、その節のアカウントで走らせる。本編が通っていて後始末が落ちたら失敗
 *   後始末の中で 1 つ落ちたら、同じ流れ（書かれた元）の残りは未実行にする。別の流れ・別の節の後始末は続ける
 * - 節は、そのアカウントのその端末のブラウザで走る（節の on。無ければ実行の端末）
 * - 結果は節ごと（units）と機能ごと（features）。録画はブラウザ（アカウント × 端末）ごと
 */
export type GraphRunArgs = {
  plan: TestPlan;
  config: OpenConfig;
  outDir: string;
  filesDir: string;
  /** プロジェクトのフォルダ（Electron のアプリの cwd の基準） */
  projectRoot?: string;
  /** アカウント id → 保存済みログイン状態（storageState JSON）の場所 */
  storages: Record<string, string>;
  token: string;
  /** 環境ごとの値（#1072、run-env.ts の resolveEnvValues）。`env.名前` → 値で、手の {{env.名前}} に入る */
  envValues?: Record<string, string>;
  /** 受信口（project.yaml の inboxes。expectMessage が読む） */
  inboxes?: Inbox[];
  askLogin?: boolean;
  /**
   * 実況の画面の写し（frame）を流すか。映す人のいない親（CLI）は false（無ければ流す）。
   * 写しは対象の画面を撮り続けるので、映さないなら撮らない（遅い機械で本編の操作が待たされる #1046）
   */
  live?: boolean;
  /**
   * echo のタブで走らせる（--attach。アプリの中の実行）。ブラウザ（アカウント×端末）ごとにアプリへタブを頼み、
   * そのタブを操作する。人はそのタブをそのまま見て触れるので、画面の写しは流さない。ログイン状態はタブのセッションが持つ
   * （読み込み・書き戻しはアプリ）。録画は screencast。Electron のアプリが対象のとき・自分でログインするテスト・共通のセッションの節は使わない
   */
  attach?: boolean;
  /**
   * 手での操作（awaitUser）のあるテストも echo のタブで走らせる（CLI の実行）。CLI は自前のブラウザの画面を映せないので、
   * 人が触れるのはタブだけ。自分でログインする手（秘密の入力・コードの受け取り）があれば、これがあっても自前のブラウザ
   */
  humanOnTab?: boolean;
  /** 長い上限を付けた確認の手が時間切れになったら、画面を親に見せて延長を判断してもらう（--judge-progress。無ければ延長しない） */
  extend?: ExtendOptions;
  /** expectAi の判断を親（アプリ）の AI に頼む口（--judge-check。無ければ expectAi は理由つきで失敗） */
  judgeCheck?: JudgeCheck;
  /** タスクの節の次の手を親（アプリ）の AI に聞く口（--task-agent。無ければ task の節は「AI につながらない」で失敗） */
  askTask?: AskTask;
  /** タスクの節を走らせない（--skip-tasks。アプリの無い CI 用）。その節と、それに頼る節は回していないにして、テストの合否に数えない */
  skipTasks?: boolean;
  /** 同じ節の前の回の task の結果（新しい順） */
  pastTasks?: (unitKey: string) => Array<{ runId: string; at: string; task: TaskObserved }>;
  /** expectAi: 同じ手を前の実行で読んだ文字（新しい順）。key は observedKey */
  pastObserved?: (key: string) => PastText[];
  onCommand?: (handler: (cmd: RunnerCommand) => void) => void;
  emit: Emit;
  waitForUser: WaitForUser;
  waitForInput: WaitForInput;
  isCancelled?: () => boolean;
  cancellationReason?: () => string;
  onCancel?: (handler: () => void) => void;
};

type Session = {
  context: BrowserContext;
  tabs: TabTracker;
  first: Page;
  hadSession: boolean;
  account: string;
  closeApp?: () => Promise<void>;
  /** Electron のアプリ: 本体の窓に重ねて見えているページ（タスクの節の AI に見せる） */
  views?: AppViews;
  /** echo のタブにつないでいる（--attach）: つなぎ・録画の置き場・アプリとのやり取りの名前・始めに外した画面の覚え */
  echo?: { browser: Browser; video: string; channel: string; aside?: PageMemory };
  /** CLI の --clerk でその場でサインインした（保存へ書き戻さない。アプリで保存したログインと入れ替えない） */
  clerk?: boolean;
};

/** 今のページが対象（baseUrl）と同じ origin か。baseUrl が無ければ違うとみなす */
/** 録画を dest へ動かす。掴まれていて動かせなければ少し待ってやり直し、それでも駄目なら .partial.webm に写す（元は videos/ ごと後で片づける） */
export async function keepVideo(raw: string, dest: string, { tries = 5, waitMs = 200, rename = fs.renameSync } = {}): Promise<{ file: string; partial: boolean }> {
  for (let i = 0; ; i++) {
    try {
      rename(raw, dest);
      return { file: dest, partial: false };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EBUSY' && code !== 'EPERM') throw e;
      // 書き手（Playwright）が書き終えるのを少し待つ
      if (i + 1 < tries) {
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      // 止めきれずに殺したアプリの録画は、書き手が掴んだまま動かせない（Windows）。読めはするので写して残す。
      // 最後まで書けていないかもしれないので、名前で分かるようにする
      const partial = dest.replace(/\.webm$/, '.partial.webm');
      try {
        fs.copyFileSync(raw, partial);
      } catch {
        fs.rmSync(partial, { force: true });
        throw e;
      }
      return { file: partial, partial: true };
    }
  }
}

function sameOrigin(url: string, base: string | undefined): boolean {
  if (!base) return false;
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

/** URL・相対のパスから path だけ（?・# の前）。読めなければ無し */
function pathOf(u: string): string | undefined {
  if (u.startsWith('/')) return u.split(/[?#]/)[0];
  try {
    return new URL(u).pathname;
  } catch {
    return undefined;
  }
}

/** 通った画面の名前: 遷移図にその path の画面があればその名前、無ければ path */
function screenNameOf(plan: TestPlan, url: string): string {
  const p = pathOf(url) ?? url;
  return plan.model?.screens.find((sc) => sc.path === p)?.title ?? p;
}

export async function runTestGraph(args: GraphRunArgs): Promise<CaseResult> {
  const { plan, config, outDir, filesDir, emit: sendEvent, waitForUser, waitForInput } = args;
  // アカウント id は利用者が決める（`__proto__` も書ける）。名前をキーにする入れ物は継承のない物にする
  const storages: Record<string, string> = Object.assign(Object.create(null), args.storages);
  const mailPrivacy = createMailRedactor();
  const mailGuard = createMailGuard();
  // valueFrom で入れた秘密も、メールの値と同じ口で記録・イベント・AI に送る文の中身の欄から消す（id・状態・ファイル名は壊さない）
  const redactMailValues = mailPrivacy.redact;
  const emit: GraphRunArgs['emit'] = (event) => sendEvent(event.type === 'frame' ? event : redactMailValues(event));
  const baseUrl = plan.baseUrl ?? config.baseUrl;
  // アプリが対象なら、ブラウザの代わりにアプリを起動する。ログイン状態の持ち込み・書き戻しは無い（毎回まっさらから）
  const appTarget = config.target?.kind === 'electron' ? config.target : undefined;
  const attach = Boolean(args.attach && !appTarget && args.onCommand);
  let channels = 0;
  const cancelled = () => args.isCancelled?.() ?? false;
  fs.mkdirSync(path.join(outDir, 'steps'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan), 'utf8');
  const jsonl = fs.createWriteStream(path.join(outDir, 'steps.jsonl'), { flags: 'w' });
  const downloads = new DownloadBox(path.join(outDir, 'downloads'), outDir);
  const records: StepRecord[] = [];
  const startedAt = new Date().toISOString();
  const values = resolveValues(plan, args.token, args.envValues);
  // expectMessage はこれより後に届いたものだけを見る（前の実行のメールを拾わない）。時計のずれを少し見込む
  const since = new Date(Date.now() - 5_000);
  const status: Record<string, UnitStatus> = {};
  const errors: Record<string, string> = {};
  /** 開いたブラウザ（名前は browserName） */
  const sessions = new Map<string, Session>();
  /** アカウントごとの、読み込んだ保存済みログイン状態（閉じるときに書き戻す。同じアカウントの別の端末とも共有） */
  const loadedStates = new Map<string, LoadedState>();
  // 自分でログインするテスト（別の人になっている）は、どのブラウザの状態も書き戻さない
  const handlesLogin = testHandlesLogin({ steps: plan.units.flatMap((u) => u.steps), finally: plan.units.flatMap((u) => u.cleanup) });
  /**
   * 人のセッション（echo のタブ）で走らせてよいか。自分でログインする（別の人になる・人の手を待つ）テストは人のセッションを
   * 変えるので、ファイルを受け取るテストはダウンロードをタブ越しに受け取れないので、自前のブラウザで
   */
  // タスクの節のあるテストは、人のタブ（人と同じログイン状態）では走らせない。AI がログアウト・別の人への切り替えをしても、
  // 人のセッションに持ち込まない（前後の節も同じブラウザを使うので、テスト全体を自前のブラウザにする）
  const logsInItself = plan.units.some((u) => [...u.steps, ...u.cleanup].some(({ step }) => step.action === 'awaitUserInput' || (step.action === 'fill' && step.valueFrom !== undefined)));
  const onEchoTab =
    (!handlesLogin || (Boolean(args.humanOnTab) && !logsInItself)) &&
    !plan.units.some((u) => u.kind === 'task') &&
    !plan.units.some((u) => [...u.steps, ...u.cleanup].some((f) => f.step.action === 'download' || f.step.action === 'expectDownload'));
  /** いま操作している echo のタブ（替わったらアプリに知らせる。「ブラウザで見る」の先） */
  let usingChannel = '';
  /**
   * 節を開くブラウザの名前。アカウントごと、実行の端末と違う端末で開く節は「アカウント@端末」で別のブラウザ
   *（録画・trace もこの名前で分かれる。端末をまたがないテストは前と同じアカウントの名前のまま）
   */
  const browserName = (u: PlanUnit) => (u.device && u.device !== config.device ? `${u.account}@${u.device}` : u.account);
  const videos: Record<string, string> = Object.create(null);
  /** ブラウザごとの録画が始まった時刻（テストの始まりからの ms）。画面は手の時刻からこれを引いて録画を送る */
  const videoStarts: Record<string, number> = Object.create(null);
  /** echo のタブの録画で、枠の中で絵が占める大きさ（枠いっぱいなら undefined）。画面はここだけを切り出して見せる */
  const videoFrames: Record<string, () => { width: number; height: number } | undefined> = Object.create(null);
  const doneResets: Record<string, Set<string>> = Object.create(null);
  let browser: Browser | undefined;
  let index = 0;
  let finallyFailed = false;
  let loginWall = false;
  /** タスクの節を走らせたブラウザ（書き戻さない）と、節ごとの task の結果 */
  const taskBrowsers = new Set<string>();
  const taskObserved: Record<string, TaskObserved> = {};
  /** --skip-tasks で飛ばした節（タスクの節と、それに頼る節） */
  const skippedTasks = new Set<string>();
  /** ブラウザが立ち上がらなかった（開き直しても駄目）。以降の節は走らせない */
  let browserGone = false;
  const t0 = Date.now();
  const log = (message: string) => emit({ type: 'log', message });

  // 実況は「いま走っている節のアカウントのタブ」を映す
  const live: { cur: { page: Page; stop: () => Promise<void> } | null } = { cur: null };
  const follow = async (page: Page) => {
    if (args.live === false || live.cur?.page === page || page.isClosed()) return;
    await quietly(() => live.cur?.stop() ?? Promise.resolve());
    live.cur = null;
    // アプリの窓は viewportSize() が null。大きさが無いと、人の操作待ちのときに映した画面の上で操作できない
    const size = page.viewportSize() ?? (appTarget ? await withDeadline(windowSize(page), OPEN_MS / 6, () => t('実況の開始が終わりません')).catch(() => undefined) : undefined);
    // 実況は補助。CDP が返事をしないときに付き合って本編を止めない
    const stop = await withDeadline(
      startLiveFrames(page, config.browser, (data) => emit({ type: 'frame', caseId: plan.id, data, tMs: Date.now() - t0, ...(page.viewportSize() ?? size) })),
      OPEN_MS / 6,
      () => t('実況の開始が終わりません'),
    ).catch(() => async () => undefined);
    live.cur = { page, stop };
  };

  /** 失敗の理由に並べる URL。? 以降はトークンが入りうるので外し、file: は手元の絶対パスなのでファイル名だけにする */
  const shownUrl = (url: string): string => {
    const bare = url.replace(/[?#].*$/s, '');
    const shown = bare.startsWith('file:') ? `file:${path.basename(bare)}` : bare;
    return shown.length > 120 ? `${shown.slice(0, 120)}…` : shown;
  };
  /**
   * 手の page（URL に含む文字）に合う、アプリの中のページ。Electron のテストは本体の窓に固定しているので、
   * 埋め込みのページ（echo ならタブで開いたページ）はこれで指す（#999）。Web のテストにはタブの追いかけがあるので使わない
   */
  const appPage = async (s: Session, part: string, timeoutMs: number): Promise<Page> => {
    if (!appTarget) throw new Error(t('page は Electron のアプリのテストだけで使えます（{page}）', { page: part }));
    const hit = await pageWithUrl(s.context, part, timeoutMs, { isCancelled: cancelled });
    // ページが開かなかったのか、page の書き違いかを見分けられるよう、開いているページを並べる
    if (!hit) throw new Error(t('URL に「{page}」を含むページが {s} 秒たっても開きません（開いているページ: {urls}）', { page: part, s: Math.round(timeoutMs / 1000), urls: s.context.pages().map((p) => shownUrl(p.url())).join(', ') || '-' }));
    return hit;
  };

  /**
   * アカウントのブラウザ（コンテキスト＋最初のタブ）を開く。開いた直後にタブが返事をするのを確かめ、
   * しなければ閉じて開き直す。ブラウザ本体はここで必要になってから起こす（起動の失敗を節の失敗として
   * 記録し、run:end まで流すため。前は起動で落ちると結果も知らせも無いままランナーが終わっていた）。
   */
  const session = async (unit: PlanUnit): Promise<Session> => {
    const { account } = unit;
    const name = browserName(unit);
    const hit = sessions.get(name);
    if (hit) return hit;
    // ログイン状態はアカウントごと（端末が違っても同じ人）。共通のセッションの節は、アプリが渡す echo 共通のセッションの保存
    const storage = storages[account] ?? (account === COMMON_ACCOUNT ? process.env.GNOSIS_ECHO_COMMON_SESSION : undefined);
    const hadSession = Boolean(storage && fs.existsSync(storage));
    if (hadSession && !loadedStates.has(account)) {
      const l = loadedState(storage);
      if (l) loadedStates.set(account, l);
    }
    const screen = { ...config, device: unit.device ?? config.device };
    const videoDir = path.join(outDir, 'videos', name);
    fs.mkdirSync(videoDir, { recursive: true });
    if (appTarget) {
      const opened = await openResponsive(
        () => {
          videoStarts[name] = Date.now() - t0;
          return openElectronApp(appTarget, args.projectRoot ?? process.cwd(), { dir: videoDir, size: screenSize(screen) }, config, log, path.join(outDir, `app-${name}.log`));
        },
        (a) => a.first,
        (a) => a.close(),
        // 開き直して通すと、一度起動に失敗した事実が結果から消える
        { what: t('アプリ'), log, attempts: 1, respondMs: OPEN_MS / 2 },
      );
      await opened.context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      const tabs = TabTracker.fixed(opened.first, config.stepTimeoutMs);
      args.onCancel?.(() => tabs.closeAll());
      const s: Session = { context: opened.context, tabs, first: opened.first, hadSession: false, account, closeApp: opened.close, views: opened.views };
      sessions.set(name, s);
      log(t('アプリを起動しました'));
      return s;
    }
    // 共通のセッションの節も、テストの変化を人のブラウザに持ち込まないよう自前のブラウザで。
    // 主の端末だけ（ログインし直しは主の端末のセッションでするので、ほかの端末の開いたままのセッションには届かない）
    if (attach && onEchoTab && account !== COMMON_ACCOUNT && (screen.device ?? PC) === (config.devices[0] ?? PC)) {
      // 開き直しは別のタブ（channel も別）。前のタブが固まっていても巻き込まない
      let channel = '';
      const opened = await openResponsive(
        () => {
          channel = `${name}#${++channels}`;
          return attachEchoTab({ emit, onCommand: args.onCommand!, request: { channel, account, device: screen.device ?? PC }, timeoutMs: OPEN_MS / 2 });
        },
        (tab) => tab.page,
        (tab) => tab.browser.close(),
        { what: t('「{name}」のブラウザ', { name }), openMs: ECHO_TAB_MS, log },
      );
      if (baseUrl) setContextBase(opened.context, baseUrl);
      // PC は設定の大きさで走らせる（タブは echo の枠の大きさ。枠を替えても、つないでいる間はこの大きさ）。
      // 端末のふりはアプリのセッションがしている（ここで大きさだけ替えるとスマホ扱いが外れる）
      if (!isDeviceName(screen.device)) await opened.page.setViewportSize(screenSize(screen));
      // タブは人と同じセッションで、前のテスト・人の画面の覚え（検索語など）が残っている。外して始め、終わりに戻す
      const aside = await setAsidePageMemory(opened.page, baseUrl, log);
      await opened.context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      const video = path.join(videoDir, 'tab.webm');
      // 届く絵はタブの実寸に縮んだもので、枠より小さいと左上に寄って残りが灰色になる。絵の大きさを見ておき、画面で切り出す（#1192）
      const size = screenSize(screen);
      const frames = new FrameSizeWatch();
      await quietly(() => opened.page.screencast.start({ path: video, size, onFrame: frames.onFrame }));
      videoStarts[name] = Date.now() - t0;
      videoFrames[name] = () => frames.frameIn(size);
      const tabs = await TabTracker.attach(opened.context, opened.page, config.stepTimeoutMs);
      args.onCancel?.(() => tabs.closeAll());
      const s: Session = { context: opened.context, tabs, first: opened.page, hadSession, account, echo: { browser: opened.browser, video, channel, aside } };
      sessions.set(name, s);
      log(t('「{name}」の echo のタブで走らせます', { name }));
      return s;
    }
    // CLI の --clerk: 最初の手の前に、このアカウントとしてその場で Clerk にサインインする（#1073）。
    // 共通のセッションと、自分でログインする（ログイン画面・サインアウトを試す）テストは対象外
    const viaClerk = account !== COMMON_ACCOUNT && !handlesLogin && clerkSignInFor(account) !== null;
    const opened = await openResponsive(
      async (attempt) => {
        // 開き直しで、ほかのアカウントが使っていなければブラウザ本体から起こし直す（本体ごと固まっている可能性）
        if (attempt > 1 && browser && sessions.size === 0) {
          const old = browser;
          browser = undefined;
          await quietly(() => old.close());
        }
        if (!browser?.isConnected()) browser = await engines[config.browser].launch({ headless: true, timeout: OPEN_MS / 2 });
        const context = await newEchoContext(browser, {
          ...contextScreen(screen),
          serviceWorkers: args.inboxes?.some((inbox) => inbox.kind === 'gmail' || inbox.kind === 'echo-mail' || (inbox.kind === 'imap' && inbox.oauth)) ? 'block' : undefined,
          // 共通のセッションの節は外のサービスを開く（goto は絶対 URL）。対象の URL を基準にしない
          baseURL: account === COMMON_ACCOUNT ? undefined : baseUrl,
          recordVideo: { dir: videoDir, size: screenSize(screen) },
          // ログインに要るものだけ持ち込む（前のテストの画面の覚えから始めない。testStartState）
          storageState: hadSession ? testStartState(storage) : undefined,
        }, config);
        // --clerk のときは、サインインが済んでから trace を始める（ticket を送る通信・認証の返事を CI の証拠に残さない。#1116）
        if (!viaClerk) await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
        const first = await context.newPage();
        // 録画は最初のタブを開いたときから（手の時刻はテストの始まりから数えるので、そのずれを残す）
        videoStarts[name] = Date.now() - t0;
        return { context, first };
      },
      (t) => t.first,
      (t) => t.context.close(),
      { what: t('「{name}」のブラウザ', { name }), log },
    );
    const { context, first } = opened;
    if (viaClerk) {
      try {
        await clerkSignIn(first, account, config.stepTimeoutMs);
        await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      } catch (e) {
        await quietly(() => context.close());
        throw e;
      }
    }
    const tabs = await TabTracker.attach(context, first, config.stepTimeoutMs);
    args.onCancel?.(() => tabs.closeAll());
    const s: Session = { context, tabs, first, hadSession, account, ...(viaClerk ? { clerk: true } : {}) };
    sessions.set(name, s);
    log(viaClerk ? t('「{name}」として Clerk にサインインしました', { name }) : hadSession ? t('「{name}」の保存済みログイン状態でブラウザを開きました', { name }) : t('「{name}」のログイン状態が無いままブラウザを開きました', { name }));
    return s;
  };

  /**
   * 入り直したログインを、走っているブラウザに入れる。画面の覚え（ログイン以外の localStorage・ほかのサイトの Cookie）は消さない:
   * Cookie は足して上書き、localStorage はいまのタブの origin の分だけ書く。いまのタブで書けない origin の localStorage が
   * あるときだけ、まるごと置き換える（ログインがほかのサイトの localStorage にあるサービスで、入り直しが効かないより良い）
   */
  const loadLogin = async (s: Session, state: NonNullable<ReturnType<typeof testStartState>>): Promise<void> => {
    const page = s.tabs.peek();
    const here = (() => {
      try {
        return new URL(page.url()).origin;
      } catch {
        return '';
      }
    })();
    const elsewhere = (state.origins ?? []).some((o) => o.origin !== here && (o.localStorage?.length ?? 0) > 0);
    if (elsewhere) {
      await s.context.setStorageState(state);
      return;
    }
    if (state.cookies.length) await s.context.addCookies(state.cookies);
    const mine = (state.origins ?? []).find((o) => o.origin === here)?.localStorage ?? [];
    if (mine.length) await page.evaluate((items) => { for (const { name, value } of items) globalThis.localStorage.setItem(name, value); }, mine).catch(() => undefined);
  };

  /**
   * タスクの節の途中でログインが切れた: 保存したログイン（自動が入）で入り直し、ログイン状態の保存を書き直してから、このブラウザに
   * 読み直す（テストの始めと同じく、ログインに要るものだけ）。CLI の run の --relogin と同じ仕組み（人には聞かない）。
   * 保存の方がもう新しい（ほかでログインし直した）なら、入り直さずに読み直すだけ
   */
  const reloginTask = async (unit: PlanUnit, s: Session, checkAt: string): Promise<boolean> => {
    const storage = storages[unit.account];
    if (!storage || !browser?.isConnected() || !mayRelogin(storage)) return false;
    log(t('「{account}」のログインが切れたので、保存したログインでログインし直します', { account: unit.account }));
    const r = await reloginIfExpired(browser, { ...config, ...(baseUrl ? { baseUrl } : {}) }, storage, { cancelled, walled: true, ...(checkAt.startsWith('/') || sameOrigin(checkAt, baseUrl) ? { checkAt } : {}) }).catch((e: unknown): ReloginResult => ({ kind: 'failed', reason: cleanError(e) }));
    if (r.kind !== 'relogged' && r.kind !== 'valid') {
      log(r.kind === 'failed' ? t('保存したログインでログインし直せませんでした（{account}）: {reason}', { account: unit.account, reason: r.reason }) : t('少し前に保存したログインでログインし直せなかったので、今回は試しませんでした（{account}）', { account: unit.account }));
      return false;
    }
    const state = testStartState(storage);
    if (!state) return false;
    await loadLogin(s, state);
    log(t('保存したログインでログインし直しました（{account}）', { account: unit.account }));
    return true;
  };

  /** ブラウザ（アカウント × 端末）を閉じて trace と録画を確定させる。どれも上限つき（固まったブラウザに付き合わない） */
  const closeSession = async (account: string, s: Session) => {
    sessions.delete(account);
    if (live.cur?.page === s.tabs.peek() || live.cur?.page === s.first) {
      await quietly(() => live.cur?.stop() ?? Promise.resolve());
      live.cur = null;
    }
    await quietly(() => s.context.tracing.stop({ path: path.join(outDir, `trace-${account}.zip`) }));
    // trace には入力した値・開いた URL がそのまま入る。使った秘密とメールの値を消してから残す（消せなければ trace ごと消す）
    const scrubbed = scrubTrace(path.join(outDir, `trace-${account}.zip`), mailPrivacy.values());
    if (scrubbed === 'short') log(t('「{account}」の trace は残しませんでした（4 文字未満の秘密を使ったため、消し切れません）', { account }));
    if (scrubbed === 'unreadable') log(t('「{account}」の trace は残しませんでした（読めない形か、秘密が trace の形を決める語と同じで、安全に書き直せません）', { account }));
    if (s.echo) {
      // ログイン状態はタブのセッションが持つ（書き戻さない）。タブを閉じるかはアプリが決める（つなぎを切るだけ）
      const echo = s.echo;
      await restorePageMemory(s.context, echo.aside, log);
      await quietly(() => s.first.screencast.stop());
      await quietly(() => echo.browser.close());
      if (!fs.existsSync(echo.video)) return;
      try {
        await saveVideo(account, echo.video);
      } catch (e) {
        log(t('「{account}」の録画の保存に失敗: {error}', { account, error: String(e) }));
      }
      return;
    }
    const video = s.first.video();
    // 閉じる前に、いまのログイン状態を保存へ書き戻す（対象がセッションの中身を変えていても、次の実行が続きから始まる）
    // 共通のセッションは書き戻さない（テストが外のサービスの状態を変えても、人のブラウザには持ち込まない）
    if (!appTarget && !loginWall && !browserGone && !cancelled() && !handlesLogin && !s.clerk && s.account !== COMMON_ACCOUNT && !taskBrowsers.has(account)) {
      await saveStateBack({ context: s.context, loaded: loadedStates.get(s.account), page: s.tabs.peek(), isWall: (p) => isLoginWall(p, baseUrl, storages[s.account]), log });
    }
    await quietly(() => (s.closeApp ? s.closeApp() : s.context.close()));
    if (!video) return;
    try {
      await saveVideo(account, await withDeadline(video.path(), OPEN_MS / 6, () => t('録画の確定が終わりません')));
    } catch (e) {
      log(t('「{account}」の録画の保存に失敗: {error}', { account, error: String(e) }));
    }
  };

  /** 録画を結果のフォルダへ動かす。動かせなければ写しを .partial.webm で残す（keepVideo） */
  const saveVideo = async (account: string, raw: string) => {
    const kept = await keepVideo(raw, path.join(outDir, `video-${account}.webm`));
    videos[account] = path.basename(kept.file);
    if (kept.partial) log(t('「{account}」の録画を動かせなかったので写しました（途中までかもしれません）', { account }));
  };

  const record = (input: StepRecord) => {
    const rec = redactMailValues(input);
    records.push(rec);
    jsonl.write(JSON.stringify(rec) + '\n');
    emit({ type: 'step:end', record: rec });
  };

  // 人が echo のタブで挟んだ手（アプリが見分けて送ってくる）。いま走っている・次に走るテストの手の番号で挟む
  let runningIndex: number | null = null;
  let closed = false;
  if (attach) {
    args.onCommand!((cmd) => {
      if (cmd.type !== 'human:step' || closed) return;
      const s = [...sessions.values()].find((x) => x.echo?.channel === cmd.channel);
      const at = Date.now() - t0;
      const rec: StepRecord = redactMailValues({ index: runningIndex ?? index, action: cmd.step.action, describe: cmd.step.describe, status: 'passed', tStartMs: at, tEndMs: at, by: 'human', ...(s ? { account: s.account } : {}) });
      records.push(rec);
      jsonl.write(JSON.stringify(rec) + '\n');
      emit({ type: 'step:human', record: rec });
    });
  }

  // ブラウザごとに、直前に通った手が goto だったか（goto の直後に相手が無い＝対象が画面を飛ばした、を見分ける）
  const afterGoto = new WeakMap<Session, string>();

  /** 手を 1 つ走らせて記録する。失敗ならエラー文を返す */
  const runStep = async (unit: PlanUnit, flat: FlatStep, s: Session, phase?: 'finally', extra?: Pick<StepRecord, 'by' | 'why' | 'screen'>, on?: Page): Promise<string | undefined> => {
    const step = bindStep(flat.step, values);
    const i = index++;
    runningIndex = i;
    // 直前の手が goto だったか。この手で使い切る（手を始める前に落ちても、次の手に持ち越さない）
    const gotoBefore = afterGoto.get(s);
    afterGoto.delete(s);
    emit({ type: 'step:start', index: i, describe: phase ? t('必ず実行: {describe}', { describe: step.describe }) : step.describe, action: step.action });
    const tStartMs = Date.now() - t0;
    let error: string | undefined;
    let target: TargetBox | undefined;
    const took: Record<string, string> = {};
    let message: StepRecord['message'];
    let requestInfo: StepRecord['request'];
    let extended: StepRecord['extended'];
    let reopened: StepRecord['reopened'];
    let observed: StepRecord['observed'];
    /** コマの写しにする画像（expectDownload で見た PDF のページ）。無ければ手の後のページを撮る */
    let pageShot: Buffer | undefined;
    const observeAs = flat.step.action === 'expectAi' ? observedKey(unit.key, flat.sourceNode, flat.step, unit.account) : '';
    /** ブラウザが返事をしなくなった。このタブは手放す（持ったまま次に進むと、記録も知らせも止まる） */
    let stuck = false;
    /** 手に page があれば、この手を動かしたアプリの中のページ。写しと失敗の見立てもここから取る */
    let stepPage: Page | undefined;
    /**
     * 写し・失敗の見立て・返事の確かめを取るページ。Web は手の後のタブ（手が開いた新しいタブ）。Electron のアプリで
     * タスクの節の AI が窓に重ねたページ（on）で手を起こしたら、そのページ（窓を撮っても落ちた理由が写らない #1139）
     */
    const evidencePage = (): Page => stepPage ?? (appTarget && on ? on : s.tabs.peek());
    try {
      // page の無い手は今までどおり。写しと見立ては手の後のタブ（手が開いた新しいタブ）から取る
      if (step.page) stepPage = await appPage(s, step.page, step.timeoutMs ?? config.stepTimeoutMs);
      // on = 呼ぶ側が確かめたタブ（タスクの節の AI の手）。取り直すと、その間に開いた別のサイトのタブに起こしてしまう
      const page = on ?? stepPage ?? (await s.tabs.current());
      // echo のタブは人がそのまま見ている（写しを流さない）
      if (!s.echo) {
        // 自前のブラウザの節。echo のタブへ戻ったら、また知らせる
        usingChannel = '';
        await follow(page);
      } else {
        if (live.cur) {
          await quietly(() => live.cur?.stop() ?? Promise.resolve());
          live.cur = null;
        }
        if (usingChannel !== s.echo.channel) {
          usingChannel = s.echo.channel;
          emit({ type: 'tab:use', channel: usingChannel });
        }
      }
      // アプリには基準の URL が無い（分かりにくい失敗にしない）
      if (appTarget && step.action === 'goto' && !/^[a-z][a-z0-9+.-]*:/i.test(step.path)) throw new Error(t('Electron のアプリでは相対の goto は使えません（{path}）', { path: step.path }));
      // アプリは自分の表示も通信も決められるので、ページの申告で秘密の送り先を縛れない。保存した秘密は渡さない
      if (appTarget && mailGuard.contains(step)) throw new Error('Mail values cannot be passed to an Electron application');
      if (appTarget && 'valueFrom' in step && step.valueFrom) throw new Error(t('Electron のアプリには保存した秘密を入力できません（{name}）', { name: step.valueFrom }));
      // 起動直後のアプリ自身の通信は止められないが、echo が開かせるものは止める
      if (appTarget && step.action === 'goto' && blockedSite(step.path)) throw new Error(t('このサイトは開けません（{path}）', { path: step.path }));
      const attempt = (st: typeof step) => {
        // タスクの節の AI の戻る・進む・再読み込み（テストに書ける手ではない）
        // reload はテストに書ける手（#1181）と同じ名前なので、普通の手の道（execWebStep）で起こす
        const nav = st as unknown as { action: string };
        if (isTaskNav(nav) && nav.action !== 'reload') return withDeadline(taskNav(page, nav, config.stepTimeoutMs).then(() => undefined), stepCeilingMs(nav.action, config.stepTimeoutMs), () => t('「{describe}」が {s} 秒たっても終わりません', { describe: nav.describe, s: Math.round(stepCeilingMs(nav.action, config.stepTimeoutMs) / 1000) }));
        const run = execWebStep(page, st, config.stepTimeoutMs, i, emit, waitForUser, filesDir, waitForInput, downloads, {
          inboxes: args.inboxes,
          baseUrl,
          anyScheme: Boolean(appTarget),
          mailGuard,
          since,
          isCancelled: cancelled,
          // valueFrom で入れた秘密も、記録と trace から消す
          onSecret: (value) => mailPrivacy.capture(value),
          // 取り出した値は後ろの手の {{名前}} に入る
          onTook: (name, value, origins) => {
            if (origins) mailGuard.capture(value, origins); else mailGuard.derive(value);
            if (st.action === 'expectMessage' || mailGuard.contains(value)) mailPrivacy.capture(value);
            values[name] = value;
            took[name] = (st.action === 'expectMessage' || mailGuard.contains(value)) ? '[redacted]' : value;
          },
          onRequest: (r) => {
            requestInfo = r;
          },
          onMessage: (m) => {
            message = inboxPreview(m, st.action === 'expectMessage' ? args.inboxes?.find((inbox) => inbox.id === st.inbox) : undefined);
          },
          // AI に送る前に、取り出した秘密（メールのコード・リンク）を伏せる。ログイン画面に見えるときは送らない
          judgeCheck: args.judgeCheck
            ? async (q) => {
                if (await isLoginWall(page, baseUrl, storages[unit.account], true).catch(() => true)) {
                  return { points: [], error: t('ログイン画面に見えるため、AI に送りませんでした') };
                }
                return args.judgeCheck!(redactMailValues(q));
              }
            : undefined,
          past: observeAs ? (args.pastObserved?.(observeAs) ?? []) : undefined,
          onObserved: (o) => {
            observed = { key: observeAs, ...o };
          },
          onShot: (png) => {
            pageShot = png;
          },
        });
        // 人を待つ手に上限は無い。それ以外は、手の待ち上限を大きく超えても戻らないなら固まっている
        const limit = stepCeilingMs(st.action, st.timeoutMs ?? config.stepTimeoutMs);
        return st.action === 'awaitUser' ? run : withDeadline(run, limit, () => t('「{describe}」が {s} 秒たっても終わりません', { describe: st.describe, s: Math.round(limit / 1000) }));
      };
      const ext = args.extend && canExtend(step, config.stepTimeoutMs) ? args.extend : undefined;
      const waitMs = step.timeoutMs ?? config.stepTimeoutMs;
      const watch = ext ? watchBefore(page, waitMs, ext.lookBackMs) : undefined;
      const began = Date.now();
      let retried = false;
      try {
        try {
          target = await attempt(step);
        } catch (e) {
          // goto で開いた先に、遷移図ではこの手の相手が載っている画面が出なかった（直近の選択を覚えていて選ぶ画面を飛ばす等）。
          // その画面を直接開いて 1 回だけ試し直す。クリックの後ろでは試し直さない（画面が移らない不具合を隠すので）
          const sc = flat.screen;
          const here = pathOf(page.url());
          if (!sc || step.action === 'request' || gotoBefore === undefined || appTarget || cancelled() || isStuck(e) || Date.now() - began < waitMs - 1000) throw e;
          if (here === undefined || here === sc.path || pathOf(gotoBefore) === sc.path) throw e;
          // 別のサイト（ソーシャルログインの相手等）にいる・ログイン画面に戻された（ログイン切れ）なら、画面が飛ばされたのではない
          if (!sameOrigin(page.url(), baseUrl) || (await isLoginWall(page, baseUrl, storages[unit.account]).catch(() => true))) throw e;
          log(t('「{describe}」: 開いた先（{here}）に画面「{screen}」が出ませんでした。対象がこの画面を飛ばしたとみなし、{path} を開いて試し直します', { describe: step.describe, here, screen: sc.title, path: sc.path }));
          retried = true;
          await attempt({ action: 'goto', path: sc.path, describe: t('画面「{screen}」を開く', { screen: sc.title }) });
          try {
            target = await attempt(step);
          } catch (e2) {
            if (cancelled() || isStuck(e2)) throw e2;
            throw new Error(`${t('画面「{screen}」（{path}）を開き直しても見つかりませんでした', { screen: sc.title, path: sc.path })}\n${cleanError(e2)}`);
          }
          reopened = { path: sc.path, title: sc.title, from: here };
        }
      } catch (e) {
        // 待ち切って落ちた（すぐ落ちる指定の誤り・固まった・中止は延長しない）ときだけ、画面を見て判断してもらう
        // 開き直して試した後は延長しない（待ち切りは画面違いのため。延ばしても出てこない）
        if (retried || cancelled() || isStuck(e) || Date.now() - began < waitMs - 1000) throw e;
        // 判断を頼む口が無い（CLI だけの実行）。アプリでは延長されうる手なので、CI で通す直し方を添える
        if (!ext) {
          if (args.extend || !canExtend(step, config.stepTimeoutMs)) throw e;
          throw new Error(`${cleanError(e)}\n${t('extendWhileProgressing はアプリの中の実行だけで効きます。CLI・CI で通すなら timeoutMs を延ばしてください')}`);
        }
        // ログイン画面・見立て不能な画面は、撮影前と送信直前の両方で除外する。
        const maySend = async () => !(await isLoginWall(page, baseUrl, storages[unit.account], true).catch(() => true));
        const d = await decideExtension(page, redactMailValues({ index: i, describe: step.describe, waitedMs: Date.now() - began }), watch?.before(), (request) => ext.judge(redactMailValues(request)), maySend, () =>
          log(t('「{describe}」: 時間切れです。画面を AI に見せて、処理が進んでいるかを確かめています', { describe: step.describe })),
        ).catch(() => null);
        if (!d) throw e;
        if (!d.extend) {
          // 延長しなかった理由は結果にも残す（ログだけだと、なぜ今回は落ちたかを後から追えない）
          const why = d.why === 'still'
            ? t('時間切れの前 {s} 秒、画面が変わっていないため延長しませんでした', { s: Math.round((ext.lookBackMs ?? LOOK_BACK_MS) / 1000) })
            : t('延長しませんでした（{reason}）', { reason: d.reason });
          log(t('「{describe}」: {why}', { describe: step.describe, why }));
          throw new Error(`${why}\n${cleanError(e)}`);
        }
        const ms = ext.extendMs ?? EXTEND_MS;
        extended = { ms, reason: d.reason };
        log(t('「{describe}」: 処理が進んでいるため {m} 分延長します（{reason}）', { describe: step.describe, m: Math.round(ms / 60_000), reason: d.reason }));
        // 「出てから消える」で出たことは確かめ済みなら、残りの「消える」だけを待つ（判断の間に消えていても通る）
        const appeared = step.action === 'expectHidden' && step.appearFirst && (e as { appeared?: boolean }).appeared === true;
        try {
          target = await attempt({ ...step, timeoutMs: ms, ...(appeared ? { appearFirst: false } : {}) });
        } catch (e2) {
          if (isStuck(e2) || cancelled()) throw e2;
          throw new Error(`${t('{m} 分延長しても終わりませんでした（{reason}）', { m: Math.round(ms / 60_000), reason: d.reason })}\n${cleanError(e2)}`);
        }
      } finally {
        watch?.stop();
      }
    } catch (e) {
      error = cancelled() ? (args.cancellationReason?.() ?? CANCELLED_MESSAGE) : cleanError(e);
      if (!cancelled()) {
        // 落ちた理由を見立てる前に、タブが返事をするか確かめる（返事の無いタブに聞くと戻ってこない）
        stuck = isStuck(e) || !(await responds(evidencePage()));
        if (stuck) {
          error = `${t('「{account}」のブラウザが応答しなくなりました（{url}）。このブラウザは閉じて、次の節は開き直します', { account: unit.account, url: evidencePage().url() })}\n${error}`;
          log(error.split('\n')[0]);
        } else if (!appTarget && !phase && args.askLogin && unit.account !== COMMON_ACCOUNT && (await isLoginWall(s.tabs.peek(), baseUrl, storages[unit.account]))) {
          loginWall = true;
          error = `${t('「{account}」がログイン画面で止まりました（{why}）', { account: unit.account, why: s.hadSession ? t('保存したログインが切れているようです') : t('ログインしていないようです') })}\n${error}`;
          emit({ type: 'login:wall', reason: s.hadSession ? 'expired' : 'missing', url: s.tabs.peek().url(), account: unit.account });
        }
      }
    }
    if (!error && step.action === 'goto') afterGoto.set(s, step.path);
    const shot = `steps/${String(i).padStart(3, '0')}.png`;
    if (pageShot) {
      fs.mkdirSync(path.join(outDir, 'steps'), { recursive: true });
      fs.writeFileSync(path.join(outDir, shot), pageShot);
    } else if (!stuck) {
      try {
        await evidencePage().screenshot({ path: path.join(outDir, shot) });
      } catch {
        /* ページが閉じている等 */
      }
    }
    const failure: { url?: string; aria?: string } = error && !stuck && !cancelled() ? await failureView(evidencePage()) : {};
    // file: の URL は手元の絶対パスなので、チームに渡る記録にはファイル名だけ残す
    if (appTarget && failure.url?.startsWith('file:')) failure.url = `file:${path.basename(failure.url)}`;
    if (stuck) await closeSession(browserName(unit), s);
    record({
      index: i,
      action: step.action,
      describe: step.describe,
      status: error ? 'failed' : 'passed',
      tStartMs,
      tEndMs: Date.now() - t0,
      sourceNode: unit.key,
      sourceTitle: unit.title,
      handId: flat.sourceNode,
      ...failure,
      account: unit.account,
      screenshot: stuck && !pageShot ? undefined : shot,
      file: !error && step.action === 'download' ? downloads.last?.rel : undefined,
      ...(message ? { message } : {}),
      ...(Object.keys(took).length ? { took } : {}),
      ...(requestInfo ? { request: requestInfo } : {}),
      ...(extended ? { extended } : {}),
      ...(reopened ? { reopened } : {}),
      ...(observed ? { observed } : {}),
      error,
      ...(phase ? { phase } : {}),
      ...(extra ?? {}),
      target,
    });
    runningIndex = null;
    return error;
  };

  /** 手を走らせずに未実行として記録する（待たない） */
  const skipStep = (unit: PlanUnit, flat: FlatStep, phase?: 'finally') => {
    const step = bindStep(flat.step, values);
    const at = Date.now() - t0;
    record({
      index: index++,
      action: step.action,
      describe: step.describe,
      status: 'skipped',
      tStartMs: at,
      tEndMs: at,
      sourceNode: unit.key,
      sourceTitle: unit.title,
      account: unit.account,
      ...(phase ? { handId: flat.sourceNode, phase } : {}),
    });
  };

  /** 節の前提（始まる前に居るはずの画面）の目印を見た結果（#986）。今は残すだけで、合否も手の流れも変えない */
  const unitNeeds: Record<string, NonNullable<NonNullable<CaseResult['units']>[number]['needs']>> = {};
  const observeNeeds = async (unit: PlanUnit, s: Session): Promise<void> => {
    const needs = unit.needs;
    if (!needs || cancelled()) return;
    const marks = marksFor(needs.marks, unit.device ?? config.device ?? PC);
    if (marks.length === 0) return;
    try {
      const page = await s.tabs.current();
      const missing = await withDeadline(missingMarks(page, marks, NEEDS_WAIT_MS), NEEDS_WAIT_MS + 10_000, () => t('始まる前の画面の目印を見ています'));
      const login = missing.length > 0 && !appTarget && (await isLoginWall(page, baseUrl, storages[unit.account]).catch(() => false));
      unitNeeds[unit.key] = { screen: needs.screen, title: needs.title, missing: missing.map(({ role, name }) => ({ role, name })), ...(login ? { login: true as const } : {}) };
      if (missing.length > 0 && !login) {
        log(t('「{unit}」: 始まる前に居るはずの画面「{screen}」の目印が見つかりませんでした（{marks}）', { unit: unit.title, screen: needs.title, marks: missing.map((m) => `${m.role} "${m.name}"`).join(', ') }));
      }
    } catch {
      // 見られなかった（ブラウザが返事をしない等）。残さずに進める（次の手が同じ理由で落ちる）
    }
  };

  const skip = (unit: PlanUnit) => {
    for (const flat of unit.steps) skipStep(unit, flat);
  };

  try {
    emit({ type: 'run:start', caseId: plan.id, title: plan.title, totalSteps: plan.units.reduce((n, u) => n + u.steps.length + u.cleanup.length, 0) });

    for (const unit of plan.units) {
      if (args.skipTasks && (unit.kind === 'task' || unit.after.some((k) => skippedTasks.has(k)))) {
        // 飛ばしたことは隠さない（理由つきで回していないにする）。テストの合否には数えない
        skippedTasks.add(unit.key);
        status[unit.key] = 'notRun';
        errors[unit.key] = unit.kind === 'task' ? t('回していません（--skip-tasks）') : t('回していません（タスクの節 {keys} の後ろ。--skip-tasks）', { keys: unit.after.filter((k) => skippedTasks.has(k)).join(', ') });
        skip(unit);
        emit({ type: 'unit:end', key: unit.key, status: 'notRun', error: errors[unit.key] });
        continue;
      }
      const blocked = unit.after.some((k) => status[k] !== 'passed');
      if (blocked || cancelled() || loginWall || browserGone) {
        status[unit.key] = 'notRun';
        skip(unit);
        emit({ type: 'unit:end', key: unit.key, status: 'notRun' });
        continue;
      }
      emit({ type: 'unit:start', key: unit.key, title: unit.title, account: unit.account });
      let s: Session;
      try {
        s = await session(unit);
      } catch (e) {
        // 開き直しても立ち上がらない。この節を理由つきで失敗にし、残りは走らせない（空振りで待たせるだけ）
        const reason = cancelled() ? (args.cancellationReason?.() ?? CANCELLED_MESSAGE) : cleanError(e);
        browserGone = !cancelled();
        status[unit.key] = 'failed';
        errors[unit.key] = reason;
        skip(unit);
        log(reason);
        emit({ type: 'unit:end', key: unit.key, status: 'failed', error: reason });
        continue;
      }
      if (unit.kind === 'task') {
        // 計画が付けた開始状態へ戻す手（同じブラウザの最初の節に付く）を、普通の節と同じく 1 回だけ先に流す
        const resetsDone = (doneResets[browserName(unit)] ??= new Set());
        const resetsBefore = new Set(resetsDone);
        let resetError: string | undefined;
        for (const flat of unit.steps) {
          if (resetsBefore.has(flat.sourceNode)) continue;
          if (flat.sourceNode.startsWith(RESET_SOURCE)) resetsDone.add(flat.sourceNode);
          if (resetError) {
            skipStep(unit, flat);
            continue;
          }
          resetError = await runStep(unit, flat, s);
        }
        if (resetError) {
          status[unit.key] = 'failed';
          errors[unit.key] = resetError;
          emit({ type: 'unit:end', key: unit.key, status: 'failed', error: resetError });
          continue;
        }
        await observeNeeds(unit, s);
        // AI が利用者として触る節。AI がログアウト・別の人への切り替えをしても保存したログインを壊さないよう、このブラウザは書き戻さない
        taskBrowsers.add(browserName(unit));
        // 目的・役柄・終わりの見分け方・最初の画面の {{値}} は、前の節が作った実行時の値にしてから AI に渡す
        const k = unit.task!;
        const bound: PlanUnit = {
          ...unit,
          task: {
            ...k,
            goal: fillValues(k.goal, values),
            persona: fillValues(k.persona, values),
            ...(k.done ? { done: fillValues(k.done, values) } : {}),
            ...(k.start ? { start: fillValues(k.start, values) } : {}),
          },
        };
        const out = await driveTask({
          unit: bound,
          template: unit,
          session: crypto.randomUUID(),
          namePrefix: fillValues('echo-test-{{token}}', values),
          page: () => s.tabs.current(),
          ...(appTarget ? { anySite: true } : { baseUrl }),
          ...(s.views ? { views: s.views } : {}),
          ask: args.askTask ? (turn) => args.askTask!(redactMailValues(turn)) : undefined,
          runStep: (flat, extra, on) => runStep(unit, flat, s, undefined, extra, on),
          // 読めない画面は送らないが、ログインの壁としては止めない（遷移の途中で止まっていた #1120）
          isWall: (page) => loginWallOf(page, baseUrl, storages[unit.account]).then((w) => (w === 'unknown' ? w : w === 'wall')),
          ...(!appTarget && unit.account !== COMMON_ACCOUNT && storages[unit.account] ? { relogin: (at: string) => reloginTask(unit, s, at) } : {}),
          cancelled,
          screenName: (url) => screenNameOf(plan, url),
          past: () => args.pastTasks?.(unit.key) ?? [],
          stepTimeoutMs: config.stepTimeoutMs,
          zoom: (page, box) => zoomShot(page, box, config),
          keepSecret: (value) => mailPrivacy.capture(value),
          saveDownload: (d, keep) => downloads.save(d, keep),
        }).catch((e: unknown) => ({ status: 'failed' as const, error: cleanError(e), observed: undefined }));
        status[unit.key] = out.status;
        if (out.error) errors[unit.key] = out.error;
        if (out.observed) taskObserved[unit.key] = out.observed;
        // ログインが切れていたら、普通の手と同じく再ログインの入口に知らせ、後ろの節は走らせない
        if (out.observed?.reason === 'login-wall' && !appTarget && args.askLogin && unit.account !== COMMON_ACCOUNT) {
          loginWall = true;
          emit({ type: 'login:wall', reason: s.hadSession ? 'expired' : 'missing', url: s.tabs.peek().url(), account: unit.account });
        }
        emit({ type: 'unit:end', key: unit.key, status: out.status, error: out.error, ...(out.observed ? { task: redactMailValues(out.observed) } : {}) });
        continue;
      }
      let error: string | undefined;
      // 端末を省いた節と実行の端末を書いた節は同じブラウザなので、計画では 2 回に見える戻す手を 1 回だけ流す
      const resetsDone = (doneResets[browserName(unit)] ??= new Set());
      const resetsBefore = new Set(resetsDone);
      // 行き方（と戻す手）の後、節の手の前で、前提の画面の目印を見る
      const ownFrom = unit.route ?? 0;
      let position = 0;
      for (const flat of unit.steps) {
        if (position++ === ownFrom && !error) await observeNeeds(unit, s);
        if (flat.sourceNode.startsWith(RESET_SOURCE)) {
          if (resetsBefore.has(flat.sourceNode)) continue;
          resetsDone.add(flat.sourceNode);
        }
        if (error) {
          skipStep(unit, flat);
          continue;
        }
        error = await runStep(unit, flat, s);
      }
      status[unit.key] = error ? 'failed' : 'passed';
      if (error) errors[unit.key] = error;
      emit({ type: 'unit:end', key: unit.key, status: status[unit.key], error });
    }

    // 後始末: 走った節の分だけ逆順に。中止・ログイン切れのときは走らせない（空振りして待たせるだけ）
    // ブラウザが立ち上がらなかったときも走らせない（開き直しても駄目だったので、また待たせるだけ）
    const ran = plan.units.filter((u) => status[u.key] !== 'notRun' && u.cleanup.length > 0).reverse();
    if (ran.length > 0 && !cancelled() && !loginWall && !browserGone) {
      log(t('必ず実行（後始末）を走らせます'));
      for (const unit of ran) {
        let s: Session;
        try {
          // 本編で応答しなくなったアカウントのブラウザは閉じてあるので、ここで開き直す
          s = await session(unit);
        } catch (e) {
          finallyFailed = true;
          log(t('後始末を走らせられません: {error}', { error: cleanError(e) }));
          break;
        }
        // 流れ（書かれた元）が違う後始末は、1 つ落ちても続ける（できる限り片づける）。
        // 同じ流れの残りは落ちた手の続き（選ぶ → 削除 → 確定）なので、待たずに未実行にする。
        // 崩れた画面で 1 手ずつ待って落ち、落ちた理由が並ぶ・「消えている」が空振りで通るのを防ぐ
        let stopped: string | undefined;
        for (const flat of unit.cleanup) {
          const chain = cleanupChainOf(flat);
          if (stopped === chain) {
            skipStep(unit, flat, 'finally');
            continue;
          }
          stopped = undefined;
          if (await runStep(unit, flat, s, 'finally')) {
            finallyFailed = true;
            stopped = chain;
          }
        }
      }
    }

    await quietly(() => live.cur?.stop() ?? Promise.resolve());
    for (const [account, s] of [...sessions]) await closeSession(account, s);
    // 新しいタブの録画は容量を食うだけなので消す。固まったブラウザが掴んだまま（Windows の EBUSY）でも、ここで落ちない
    try {
      fs.rmSync(path.join(outDir, 'videos'), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch (e) {
      // 画面に出るログなので、手元の絶対パスを含む全文は出さずにエラーコードだけ
      log(t('新しいタブの録画を消せませんでした: {error}', { error: (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.name : String(e)) }));
    }
  } finally {
    // 固まったブラウザは閉じるのも戻ってこない。上限で諦めても、プロセスの終了で Playwright が道連れにする
    if (browser) await quietly(() => browser!.close());
    closed = true;
    await new Promise<void>((resolve) => jsonl.end(resolve));
  }

  for (const u of plan.units) status[u.key] ??= 'notRun';
  const mainPassed = plan.units.every((u) => status[u.key] === 'passed' || skippedTasks.has(u.key));
  const firstAccount = plan.units.map(browserName).find((name) => videos[name]);
  const result: CaseResult = redactMailValues({
    caseId: plan.id,
    title: plan.title,
    status: mainPassed && !finallyFailed ? 'passed' : 'failed',
    startedAt,
    finishedAt: new Date().toISOString(),
    video: firstAccount ? videos[firstAccount] : undefined,
    ...(firstAccount && videoStarts[firstAccount] !== undefined ? { videoStartMs: videoStarts[firstAccount] } : {}),
    ...(firstAccount && videoFrames[firstAccount]?.() ? { videoFrame: videoFrames[firstAccount]() } : {}),
    trace: fs.existsSync(path.join(outDir, `trace-${firstAccount}.zip`)) ? `trace-${firstAccount}.zip` : undefined,
    steps: records,
    finallyFailed: finallyFailed || undefined,
    units: plan.units.map((u) => ({
      key: u.key,
      title: u.title,
      kind: u.kind,
      account: u.account,
      ...(u.device ? { device: u.device } : {}),
      status: status[u.key],
      ...(u.check ? { confirms: u.check.confirms } : u.task?.confirms ? { confirms: u.task.confirms } : {}),
      ...(taskObserved[u.key] ? { task: taskObserved[u.key] } : {}),
      ...(unitNeeds[u.key] ? { needs: unitNeeds[u.key] } : {}),
      ...(errors[u.key] ? { error: errors[u.key] } : {}),
    })),
    features: featureResults(plan, status),
    videos,
    // 端末ごとに走らせたときだけ（全部の節が端末を決めているテストは、実行の端末に意味が無い）
    ...(plan.units.some((u) => !u.device) && config.device && config.device !== PC ? { device: config.device } : {}),
    values,
  });
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  return result;
}
