import fs from 'node:fs';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import { contextScreen, type FlatTest, type RunnerEvent, type OpenConfig } from '@gnosis-echo/core';
import { execWebStep, isLoginWall } from './drivers/web';
import { TabTracker } from './drivers/tabs';
import { DownloadBox } from './drivers/downloads';
import { newEchoContext } from './echo-context';
import { t } from './i18n';

const engines = { chromium, firefox, webkit };

/**
 * スナップショットモード。対象の状態（fromノードまで経路を再生した後、
 * またはルートなら baseUrl のトップ）の ariaSnapshot を取る。
 *
 * これは AI 生成の接地情報になる: role+name の第一候補主義と同じアクセシビリティ
 * ツリーを LLM に渡すことで、実在する要素だけを使ったステップを生成させる。
 * DOM 全体を渡すとトークン上限に当たる、という制約への備えでもある。
 */
export async function snapshot({
  flat,
  config,
  emit,
  upTo,
  filesDir,
  storageState,
}: {
  flat: FlatTest | null;
  config: OpenConfig;
  emit: (event: RunnerEvent) => void;
  /** 再生するステップ数の上限（失敗直前の状態を再現するために使う）。 */
  upTo?: number;
  filesDir?: string;
  /** 保存済みログイン状態。実行時と同じ出発点で画面を読むために渡す。 */
  storageState?: string;
}): Promise<void> {
  const baseUrl = flat?.baseUrl ?? config.baseUrl;
  let browser: Browser | undefined;
  try {
    // 人は見ないので常に headless。
    browser = await engines[config.browser].launch({ headless: true });
    const context = await newEchoContext(browser, {
      ...contextScreen(config),
      baseURL: baseUrl,
      storageState: storageState && fs.existsSync(storageState) ? storageState : undefined,
    }, config);
    const page = await context.newPage();
    // 経路の途中で新しいタブが開いたら、そのタブの画面を読む
    const tabs = await TabTracker.attach(context, page, config.stepTimeoutMs);
    const downloads = new DownloadBox();

    const steps = flat ? flat.steps.slice(0, upTo ?? flat.steps.length) : [];
    if (steps.length > 0) {
      for (let i = 0; i < steps.length; i++) {
        await execWebStep(
          await tabs.current(),
          steps[i].step,
          config.stepTimeoutMs,
          i,
          emit,
          () => Promise.reject(new Error(t('スナップショット取得では awaitUser を再生できません'))),
          filesDir,
          undefined,
          downloads,
        );
      }
    } else {
      await page.goto('/', { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' });
    }

    await captureAria(await tabs.current(), config, baseUrl, storageState, emit);
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

/**
 * いまの画面の ariaSnapshot を撮って snapshot イベントで流す。
 * スナップショットモードと試し走りモード（explore）の両方から使う。
 */
export async function captureAria(
  page: Page,
  config: OpenConfig,
  baseUrl: string,
  storageState: string | undefined,
  emit: (event: RunnerEvent) => void,
): Promise<void> {
  {
    const aria = await settlePage(page, config);
    // ログイン画面を読んでしまうと、AI はログイン手順をテストにしてしまう。
    // 実行時の「ログインの壁」と同じ見立てで知らせ、親が先に人にログインを頼めるようにする
    const login = await isLoginWall(page, baseUrl, storageState);
    // 画面の写し。会話で「止まった時の画面」を人に見せる。撮れなくても読み取りは返す
    const shot = await page
      .screenshot({ type: 'jpeg', quality: 60 })
      .then((b) => b.toString('base64'))
      .catch(() => undefined);
    emit({ type: 'snapshot', aria, url: page.url(), login, shot });
  }
}

/**
 * 画面が描き終わるまで待ってから、その ariaSnapshot を返す。
 *
 * クライアント描画(SPA)だと domcontentloaded 直後の body は空で、そのまま撮ると中身ゼロになる
 * （実際に example-app の画面で踏んだ）。「body に何か描かれるまで」を待ってから撮る。
 * 続けて描画される要素（一覧の遅延読み込み等）を少し待つ。networkidle は常時ポーリングするアプリで
 * 永久に来ないことがあるので、失敗しても進む。
 * 「Loading...」の一言だけ描いてから本体を描くアプリでは、最初の待ちはその一言で抜けてしまう
 * （実際に 26 文字しか撮れないサービスがあった）。aria が小さいうちは、増えなくなる（1 秒変化なし）か
 * 上限に達するまで撮り直す。空の画面でも無限には待たない。
 * 関数はブラウザ内で評価されるため、文字列で渡す（この tsconfig の lib に dom は無い）。
 */
export async function settlePage(page: Page, config: Pick<OpenConfig, 'stepTimeoutMs'>, maxMs = 10_000): Promise<string> {
  await page
    .waitForFunction('(document.body && document.body.innerText || "").trim().length > 0', undefined, {
      timeout: Math.min(config.stepTimeoutMs, maxMs),
    })
    .catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
  let aria = '';
  let last = -1;
  let stableSince = Date.now();
  const deadline = Date.now() + maxMs;
  for (;;) {
    aria = await page
      .locator('body')
      .ariaSnapshot()
      .catch(() => '');
    const now = Date.now();
    if (aria.length !== last) {
      last = aria.length;
      stableSince = now;
    }
    const settled = aria.trim().length > 0 && now - stableSince >= 1_000;
    if ((settled && aria.length >= 200) || now >= deadline) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  return aria;
}
