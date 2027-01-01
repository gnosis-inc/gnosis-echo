import fs from 'node:fs';
import { createMailGuard, type MailGuard } from './mail-guard';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type ElementHandle, type Page } from 'playwright';
import {
  Step,
  bindStep,
  type Inbox,
  type ExploreActResult,
  type ExploreBox,
  type ExploreOp,
  createMailRedactor,
  type ExploreReply,
  type ExploreStep,
  type ExploreView,
  type FlatTest,
  type LoginInput,
  type RunnerCommand,
  type RunnerEvent,
  type OpenConfig,
  contextScreen,
  screenSize,
  RECORDER_JS,
} from '@gnosis-echo/core';
import { SCREEN_SCALE, cleanError, execWebStep, isLoginWall, screenLaunchArgs, startLiveFrames } from './drivers/web';
import { ambiguity, durableTarget, grabRef, refLine } from './drivers/locate';
import { captureAria, settlePage } from './snapshot';
import { TabTracker } from './drivers/tabs';
import { DownloadBox } from './drivers/downloads';
import { loadedState, saveStateBack } from './drivers/session-sync';
import { applyInput } from './screen-input';
import { attachEchoTab, resolveGoto, setContextBase } from './drivers/echo-tab';
import { newEchoContext } from './echo-context';
import { openElectronApp } from './drivers/electron';
import { t } from './i18n';

const engines = { chromium, firefox, webkit };

export type ExploreArgs = {
  /** 起点ノードまでの経路（最初に再生してから待ち受けに入る）。null ならトップ。 */
  flat: FlatTest | null;
  config: OpenConfig;
  emit: (event: RunnerEvent) => void;
  onCommand: (handler: (cmd: RunnerCommand) => void) => void;
  filesDir?: string;
  storageState?: string;
  /** 受信口（project.yaml の inboxes。expectMessage が読む） */
  inboxes?: Inbox[];
  /**
   * echo のタブを操作する（--attach。アプリが開いたタブに CDP でつなぐ）。ブラウザを自分で立てず、
   * ログイン状態・端末の大きさはタブのセッションのまま。storageState はログイン画面の見立て（覚えた入口）にだけ使う
   */
  attach?: boolean;
  /** テスト先のフォルダ。Electron のアプリが対象のとき、起動する場所をここから決める */
  projectRoot?: string;
};

/** 文字の少ない画面が描き終わるのを待つ上限。アプリは手元で描くので短くする（小さなアプリは毎回この上限まで待つ） */
const APP_SETTLE_MS = 3_000;

/** 人の手を待つ手は試し走りでは走らせない（人は相談で画面を見ながら操作する） */
const HUMAN_STEP = t('試し走りでは人の操作を待てません。人に頼むことがあるなら ask_human で相談し、その場で操作してもらう');

/**
 * 試し走りモード = AI が操作するブラウザ。
 *
 * 開始状態（経路を再生した後、またはトップ）を開いて snapshot を 1 回流したあと、親の頼み（explore:op）を
 * 1 つずつ処理して explore:reply で答える。頼みは「画面を読む（look）・拡大して撮る（zoom）・手を走らせる（act）・
 * 画面を映す（live）・人の操作を記録する（record）」。
 *
 * 画面の読み取りは Playwright の AI 向けの形（ariaSnapshot の mode: 'ai'）で、要素に ref=e12 のような参照と位置が付く。
 * AI は ref で要素を指せるが、テストとして残る手には ref を残さず、走らせる前に長持ちする指定に直す（drivers/locate）。
 *
 * 人は普段は見ない（headless）。相談のときだけ画面を親に流し（live）、親から届いた操作（explore:input）を
 * そのまま伝え、人の操作を記録モードと同じやり方でステップにして流す（record）。
 *
 * 対象が Electron のアプリなら、ブラウザの代わりにアプリを起動して本体の窓を触る。起動のしかたはテストの実行と同じ
 *（設定もデータも使い捨て）なので、ここで通った手はテストでも同じ画面から始まる。ログインの保存・goto は無い
 */
export async function explore({ flat, config, emit: sendEvent, onCommand, filesDir, storageState, inboxes, attach, projectRoot }: ExploreArgs): Promise<void> {
  const mailPrivacy = createMailRedactor();
  const mailGuard = createMailGuard();
  const emit: ExploreArgs['emit'] = (event) => sendEvent(event.type === 'explore:frame' ? event : mailPrivacy.redact(event));
  const baseUrl = flat?.baseUrl ?? config.baseUrl;
  let browser: Browser | undefined;
  let stopFrames: (() => Promise<void>) | undefined;
  let closeApp: (() => Promise<void>) | undefined;
  const appTarget = config.target?.kind === 'electron' ? config.target : undefined;
  const noHuman = () => Promise.reject(new Error(HUMAN_STEP));
  try {
    const loaded = attach || appTarget ? undefined : loadedState(storageState);
    let context: BrowserContext;
    let page: Page;
    if (appTarget) {
      const opened = await openElectronApp(appTarget, projectRoot ?? process.cwd(), undefined, config, (message) => emit({ type: 'log', message }), undefined, true);
      closeApp = opened.close;
      ({ context, first: page } = opened);
      await page.waitForLoadState('domcontentloaded', { timeout: config.stepTimeoutMs });
    } else if (attach) {
      const tab = await attachEchoTab({ emit, onCommand });
      ({ browser, context, page } = tab);
      setContextBase(context, baseUrl);
    } else {
      browser = await engines[config.browser].launch({ headless: true, args: screenLaunchArgs(config.browser) });
      context = await newEchoContext(browser, {
        ...contextScreen(config),
        serviceWorkers: inboxes?.some((inbox) => inbox.kind === 'gmail' || inbox.kind === 'echo-mail' || (inbox.kind === 'imap' && inbox.oauth)) ? 'block' : undefined,
        // 相談で人に映す画面と写しは高密度で描く（レイアウトは変わらない）
        deviceScaleFactor: SCREEN_SCALE,
        baseURL: baseUrl,
        storageState: storageState && fs.existsSync(storageState) ? storageState : undefined,
      }, config);
      page = await context.newPage();
    }
    // 新しいタブが開いたらそちらを操作し、写しもそのタブで撮る。全部閉じられたら終わる
    let ended = false;
    let wake: (() => void) | null = null;
    const onClosed = () => {
      ended = true;
      wake?.();
    };
    // アプリは本体の窓に固定する（テストの実行と同じ）
    const tabs = appTarget ? TabTracker.fixed(page, config.stepTimeoutMs) : await TabTracker.attach(context, page, config.stepTimeoutMs, onClosed);
    if (appTarget) page.on('close', onClosed);

    // 試し走りの間ずっと同じ受け取り口を使う（ダウンロードした後の手で中身を確かめられるように）
    const downloads = new DownloadBox();
    const pathSteps = flat ? flat.steps : [];
    if (pathSteps.length > 0) {
      for (let i = 0; i < pathSteps.length; i++) {
        await execWebStep(await tabs.current(), pathSteps[i].step, config.stepTimeoutMs, i, emit, noHuman, filesDir, undefined, downloads);
      }
    } else if (!appTarget) {
      await page.goto(resolveGoto(page, '/'), { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' });
    }
    if (appTarget) {
      const aria = await settlePage(page, config, APP_SETTLE_MS);
      emit({ type: 'snapshot', aria, url: appUrl(page.url()), login: false });
    } else await captureAria(await tabs.current(), config, baseUrl, storageState, emit);

    const recorder = new HumanRecorder(context, emit);
    const live = {
      on: false,
      page: null as Page | null,
    };
    const showLive = async () => {
      const cur = tabs.peek();
      if (!live.on || (live.page === cur && stopFrames)) return;
      await stopFrames?.().catch(() => undefined);
      stopFrames = undefined;
      live.page = cur;
      if (cur.isClosed()) return;
      const appSize = appTarget ? await windowSize(cur) : undefined;
      stopFrames = await startLiveFrames(
        cur,
        config.browser,
        (data) => {
          const vp = cur.viewportSize() ?? appSize ?? screenSize(config);
          emit({ type: 'explore:frame', data, width: vp.width, height: vp.height });
        },
        { minIntervalMs: 50, scale: SCREEN_SCALE, quality: 80 },
      ).catch(() => undefined);
    };
    context.on('page', () => void showLive());

    const queue: Array<{ id: string; op: ExploreOp }> = [];
    // 人の操作は届いた順に 1 つずつ（押す→離すの順が入れ替わらないように）。頼みの処理とは別に流す
    let inputs: Promise<void> = Promise.resolve();
    onCommand((cmd) => {
      if (cmd.type === 'explore:op') queue.push({ id: cmd.id, op: cmd.op });
      if (cmd.type === 'explore:input') {
        const input: LoginInput = cmd.input;
        inputs = inputs.then(async () => {
          const cur = tabs.peek();
          if (ended || cur.isClosed()) return;
          await applyInput(cur, input, (appTarget ? await windowSize(cur) : undefined) ?? screenSize(config)).catch(() => undefined);
          void showLive();
        });
      }
      if (cmd.type === 'explore:end') ended = true;
      if (cmd.type === 'explore:cancel') ctx.cancelAct?.();
      wake?.();
    });

    // expectMessage は試し走りが始まった後に届いたものだけを見る。take で取り出した値は、後ろの手の {{名前}} に入れて走らせる
    const ctx: OpContext = { app: Boolean(appTarget), config, baseUrl, storageState, filesDir, emit, downloads, tabs, noHuman, lastAria: '', inboxes, since: new Date(Date.now() - 5_000), values: {}, mailPrivacy, mailGuard };
    for (;;) {
      if (queue.length === 0) {
        if (ended) break;
        await new Promise<void>((r) => (wake = r));
        wake = null;
        continue;
      }
      const { id, op } = queue.shift()!;
      let reply: ExploreReply;
      try {
        if (op.op === 'live') {
          live.on = op.on;
          if (op.on) await showLive();
          else {
            await stopFrames?.().catch(() => undefined);
            stopFrames = undefined;
            live.page = null;
          }
          reply = { ok: true };
        } else if (op.op === 'record') {
          await recorder.set(op.on);
          reply = { ok: true };
        } else {
          reply = await handle(ctx, op);
        }
      } catch (e) {
        reply = { ok: false, error: cleanError(e) };
      }
      emit({ type: 'explore:reply', id, reply });
      if ((await tabs.current()).isClosed()) break;
      // closeTab で元のタブへ戻ったら、映す画面もそちらへ（新しいタブは page の知らせで移る）
      if (live.on && live.page !== tabs.peek()) void showLive();
    }
    // 閉じる前に、いまのログイン状態を保存へ書き戻す（対象がセッションの中身を変えていても、次に開くブラウザが続きから始まる）。
    // echo のタブはアプリのセッションが書き戻す
    if (!attach && !appTarget) await saveStateBack({ context, loaded, page: tabs.peek(), isWall: (p) => isLoginWall(p, baseUrl, storageState), log: (message) => emit({ type: 'log', message }) });
  } finally {
    await stopFrames?.().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await closeApp?.().catch(() => undefined);
  }
}

/** アプリの画面の場所。file: は手元の絶対パスなので、ファイル名とその後（#/settings など）だけにする */
export function appUrl(url: string): string {
  const file = /^file:[^?#]*\/([^/?#]*)(?:\?[^#]*)?(#.*)?$/.exec(url);
  return file ? `app:${file[1]}${file[2] ?? ''}` : url;
}

/** アプリの窓の内側の大きさ（Electron の窓は viewportSize() が null）。読めなければ undefined */
async function windowSize(page: Page): Promise<{ width: number; height: number } | undefined> {
  const size = (await page.evaluate('({ width: innerWidth, height: innerHeight })').catch(() => undefined)) as { width: number; height: number } | undefined;
  return size && size.width > 0 && size.height > 0 ? size : undefined;
}

/** アプリのテストに書けない手を、走らせる前に断る理由。書けるなら null（テストの検査 planTest と同じ範囲に、URL を開く goto を足したもの） */
export function appStepProblem(step: Step): string | null {
  if (step.action === 'goto') return t('アプリには開く URL がありません。goto は使わず、画面のボタンやメニューを押して移ります（最初に戻るなら開き直す）');
  if (step.action === 'closeTab') return t('Electron のアプリでは closeTab（タブを閉じて戻る）を使えません');
  if ('valueFrom' in step && step.valueFrom) return t('Electron のアプリには保存した秘密を入力できません（{name}）', { name: step.valueFrom });
  return null;
}

type OpContext = {
  /** 対象が Electron のアプリ（ログインの見立てをしない・goto を断る） */
  app: boolean;
  config: OpenConfig;
  baseUrl: string;
  storageState?: string;
  filesDir?: string;
  emit: (event: RunnerEvent) => void;
  downloads: DownloadBox;
  tabs: TabTracker;
  noHuman: () => Promise<never>;
  /** 最後に撮った AI 向けの読み取り（ref の役割と名前をここから取る） */
  lastAria: string;
  inboxes?: Inbox[];
  since: Date;
  /** take で取り出した値（この試し走りの間だけ） */
  values: Record<string, string>;
  mailGuard: MailGuard;
  mailPrivacy: ReturnType<typeof createMailRedactor>;
  /** いま流している act をやめさせる（act の間だけ有る） */
  cancelAct?: () => void;
};

async function handle(ctx: OpContext, op: Exclude<ExploreOp, { op: 'live' } | { op: 'record' }>): Promise<ExploreReply> {
  const page = await ctx.tabs.current();
  switch (op.op) {
    case 'look':
      return { ok: true, view: await look(ctx, page, op.shot ?? true, op.ref) };
    case 'zoom':
      return { ok: true, image: await zoom(ctx, page, op.box) };
    case 'act':
      return { ok: true, act: await act(ctx, op.steps) };
  }
}

async function look(ctx: OpContext, page: Page, shot: boolean, ref?: string): Promise<ExploreView> {
  await settlePage(page, ctx.config, ctx.app ? APP_SETTLE_MS : 6_000);
  // ref の表は最後の読み取りのものだけが効くので、一部だけ読むときも画面全体を撮ってから切り出す
  const full = await page.locator('body').ariaSnapshot({ mode: 'ai', boxes: true, timeout: 10_000 });
  ctx.lastAria = full;
  let aria = full;
  if (ref) {
    const sub = subtree(full, ref);
    if (!sub) throw new Error(t('ref「{ref}」の要素がいまの画面にありません（look で見直して新しい ref を使う）', { ref }));
    aria = sub;
  }
  const image = shot
    ? await page
        .screenshot({ type: 'jpeg', quality: 75 })
        .then((b) => b.toString('base64'))
        .catch(() => undefined)
    : undefined;
  const pages = page.context().pages();
  const tabs = await Promise.all(
    pages.map(async (p) => ({ url: ctx.app ? appUrl(p.url()) : p.url(), title: await p.title().catch(() => ''), current: p === page })),
  );
  return {
    url: ctx.app ? appUrl(page.url()) : page.url(),
    title: await page.title().catch(() => ''),
    tabs,
    aria,
    shot: image,
    viewport: page.viewportSize() ?? (ctx.app ? await windowSize(page) : undefined) ?? screenSize(ctx.config),
    login: ctx.app ? false : await isLoginWall(page, ctx.baseUrl, ctx.storageState),
  };
}

/** 画面の一部を拡大して撮る。chromium は CDP で倍率を上げて撮る（小さいアイコン・文字を見分けるため） */
function zoom(ctx: OpContext, page: Page, box: ExploreBox): Promise<string> {
  return ctx.app ? windowSize(page).then((size) => zoomShot(page, box, ctx.config, size)) : zoomShot(page, box, ctx.config);
}

/** 画面の一部を拡大して撮る（タスクの節の AI も使う）。config が無ければ chromium とみなし、窓の大きさはページから */
export async function zoomShot(page: Page, box: ExploreBox, config?: OpenConfig, size?: { width: number; height: number }): Promise<string> {
  const vp = page.viewportSize() ?? size ?? (config ? screenSize(config) : { width: 1280, height: 720 });
  const x = Math.max(0, Math.min(vp.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(vp.height - 1, Math.round(box.y)));
  const w = Math.max(1, Math.min(vp.width - x, Math.round(box.w)));
  const h = Math.max(1, Math.min(vp.height - y, Math.round(box.h)));
  const scale = Math.max(1, Math.min(4, 1000 / Math.max(w, h)));
  if ((config?.browser ?? 'chromium') === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    try {
      const r = (await cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 85,
        clip: { x, y, width: w, height: h, scale },
      })) as { data: string };
      return r.data;
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }
  const b = await page.screenshot({ type: 'jpeg', quality: 85, clip: { x, y, width: w, height: h } });
  return b.toString('base64');
}

/**
 * 手を順に走らせる。ref で指した要素は走らせる前に長持ちする指定に直す。
 * 要素の指定が 2 つ以上に当たる手は走らせない（実行時は先頭を黙って押してしまうため）。
 */
/** 見切ってよい手: 画面を読むだけで、押さない・書かない・値を取り出さない確認（expectLooks は基準を書き、take は値を入れる） */
const cuttable = (step: Step): boolean =>
  step.action === 'expectVisible' || step.action === 'expectHidden' || step.action === 'expectNoOverlap' || (step.action === 'expectUrl' && !step.take) || step.action === 'expectNumber' ||
  step.action === 'expectEnabled' ||
  step.action === 'expectDisabled' ||
  step.action === 'expectValue' ||
  step.action === 'expectAttribute' ||
  step.action === 'expectCount' ||
  (step.action === 'expectText' && !step.take);

/** やめる依頼で act を切ったときの理由 */
const stoppedText = () => t('仕事を止める依頼で、ここで止めました');

async function act(ctx: OpContext, raws: ExploreStep[]): Promise<ExploreActResult> {
  const done: Step[] = [];
  const took: Record<string, string> = {};
  // ref の要素は先に全部掴む（走らせる途中で読み取りを撮ると ref が引けなくなる）
  const first = await ctx.tabs.current();
  const grabbed = new Map<string, ElementHandle | string>();
  const refOf = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const toOf = (r: Record<string, unknown>): Record<string, unknown> | undefined =>
    r.to && typeof r.to === 'object' ? (r.to as Record<string, unknown>) : undefined;
  for (const r of raws) {
    for (const ref of [refOf(r.ref), refOf(toOf(r)?.ref)]) {
      if (ref && !grabbed.has(ref)) grabbed.set(ref, await grabRef(first, ref));
    }
  }
  let cancelled = false;
  const stop = new Promise<void>((resolve) => {
    ctx.cancelAct = () => {
      cancelled = true;
      resolve();
    };
  });
  try {
    for (let i = 0; i < raws.length; i++) {
      if (cancelled) return { ok: false, index: i, error: stoppedText(), steps: done };
      const page = await ctx.tabs.current();
      const raw: Record<string, unknown> = { ...raws[i] };
      const fail = (error: string): ExploreActResult => ({ ok: false, index: i, error, steps: done });
      // ref を長持ちする指定に直す。drag の落とす先（to.ref）も同じ
      const settle = async (holder: Record<string, unknown>): Promise<string | null> => {
        const ref = refOf(holder.ref);
        delete holder.ref;
        if (!ref) return null;
        const handle = grabbed.get(ref)!;
        if (typeof handle === 'string') return handle;
        const resolved = await durableTarget(page, handle, ref, refLine(ctx.lastAria, ref));
        if ('error' in resolved) return resolved.error;
        delete holder.selector;
        delete holder.role;
        delete holder.name;
        delete holder.text;
        delete holder.exact;
        Object.assign(holder, resolved.target);
        return null;
      };
      const bad = await settle(raw);
      if (bad) return fail(bad);
      const to = toOf(raw);
      if (to) {
        raw.to = { ...to };
        const badTo = await settle(raw.to as Record<string, unknown>);
        if (badTo) return fail(t('落とす先: {error}', { error: badTo }));
      }
      const parsed = Step.safeParse(raw);
      if (!parsed.success) {
        return fail(t('手の形が違います: {issues}', { issues: parsed.error.issues.map((x) => `${x.path.join('.') || t('(全体)')}: ${x.message}`).join(' / ') }));
      }
      const step = parsed.data;
      if (step.action === 'awaitUser' || step.action === 'awaitUserInput') return fail(HUMAN_STEP);
      const notInApp = ctx.app ? appStepProblem(step) : null;
      if (notInApp) return fail(notInApp);
      // 探検では、画面の外へ HTTP を送る request は走らせない（探索中の AI が API でデータを作る・消さないため）
      if (step.action === 'request') return fail(t('探検では request は使えません（テストの準備・後片付けに書く）'));
      // expectCount は複数に当たることが前提（数えるのが目的）なので、1 つに絞らせない
      const many = step.action === 'expectCount' ? null : await ambiguity(page, step);
      if (many) return fail(many);
      try {
        // 積む手は {{名前}} のまま（テストに残す形）、走らせるのは取り出した値を入れた写し
        const run = execWebStep(page, bindStep(step, ctx.values), ctx.config.stepTimeoutMs, i, ctx.emit, ctx.noHuman, ctx.filesDir, undefined, ctx.downloads, {
          inboxes: ctx.inboxes,
          mailGuard: ctx.mailGuard,
          since: ctx.since,
          isCancelled: () => cancelled,
          onTook: (name, value, origins) => {
            if (origins) ctx.mailGuard.capture(value, origins); else ctx.mailGuard.derive(value);
            if (step.action === 'expectMessage' || ctx.mailGuard.contains(value)) ctx.mailPrivacy.capture(value, name);
            ctx.values[name] = value;
            took[name] = (step.action === 'expectMessage' || ctx.mailGuard.contains(value)) ? '[redacted]' : value;
          },
        });
        // やめる依頼が来たら、対象の処理を長い上限で待つ確認の手（画面を読むだけで何も押さない・書かない）は見切って、済んだ手だけ返す
        // （待ちそのものは止められないので結果を捨てる）。押す・入れる手は済むまで待ってから止める（止めた後に押さない）
        const waitsForTarget = cuttable(step) && step.timeoutMs !== undefined && step.timeoutMs > ctx.config.stepTimeoutMs;
        await (waitsForTarget ? Promise.race([run, stop]) : run);
        if (cancelled && waitsForTarget) {
          run.catch(() => undefined);
          return fail(stoppedText());
        }
      } catch (e) {
        return fail(cleanError(e));
      }
      done.push(ctx.mailPrivacy.references(step));
    }
    return { ok: true, steps: done, ...(Object.keys(took).length ? { took } : {}) };
  } finally {
    ctx.cancelAct = undefined;
    for (const h of grabbed.values()) if (typeof h !== 'string') await h.dispose().catch(() => undefined);
  }
}

/** 読み取りから、ref の要素の行とその下（字下げが深い行）を切り出す */
function subtree(aria: string, ref: string): string | null {
  const lines = aria.split('\n');
  const at = lines.findIndex((l) => l.includes(`[ref=${ref}]`));
  if (at < 0) return null;
  const indent = (l: string) => l.length - l.trimStart().length;
  const base = indent(lines[at]);
  const out = [lines[at]];
  for (let i = at + 1; i < lines.length && indent(lines[i]) > base; i++) out.push(lines[i]);
  return out.map((l) => l.slice(base)).join('\n');
}

/**
 * 相談中の人の操作をステップにする（記録モードと同じ記録スクリプト）。
 * 仕掛けは最初に記録を始めたときに 1 回だけ入れ、止めている間は届いた操作を捨てる。
 */
class HumanRecorder {
  private installed = false;
  private on = false;

  constructor(
    private readonly context: BrowserContext,
    private readonly emit: (event: RunnerEvent) => void,
  ) {}

  async set(on: boolean): Promise<void> {
    this.on = on;
    if (!on || this.installed) return;
    this.installed = true;
    await this.context.exposeBinding('__echoRecord', (_source, raw: unknown) => {
      if (!this.on) return;
      const parsed = Step.safeParse(raw);
      if (parsed.success) this.emit({ type: 'record:step', step: parsed.data });
    });
    await this.context.addInitScript(RECORDER_JS);
    await this.context.addInitScript('window.__echoEnabled = true;');
    for (const p of this.context.pages()) {
      await p.evaluate(RECORDER_JS).catch(() => undefined);
      await p.evaluate('window.__echoEnabled = true;').catch(() => undefined);
    }
  }
}
