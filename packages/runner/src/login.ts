import fs from 'node:fs';
import path from 'node:path';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from 'playwright';
import {
  clampLoginViewport,
  locationOf,
  readLoginMeta,
  sameLocation,
  writeLoginMeta,
  writeStorageState,
  type LoginInput,
  type StorageState,
  type RunnerCommand,
  type RunnerEvent,
  type OpenConfig,
  contextScreen,
  isDeviceName,
  screenSize,
} from '@gnosis-echo/core';

import { SCREEN_SCALE, isLoginWall, screenLaunchArgs, startLiveFrames } from './drivers/web';
import { newEchoContext } from './echo-context';
import { t } from './i18n';

const engines = { chromium, firefox, webkit };

export type LoginArgs = {
  config: OpenConfig;
  /** 保存先（Playwright storageState の JSON）。 */
  storageState: string;
  /**
   * true ならブラウザのウィンドウを開く。既定（false）は裏で動かして画面だけを親に送り、
   * アプリの画面の中で操作してもらう（別のウィンドウを探させない）。
   */
  window?: boolean;
  emit: (event: RunnerEvent) => void;
  onCommand: (handler: (cmd: RunnerCommand) => void) => void;
};

/**
 * 人が最初に操作した画面を覚える（= このサービスのログイン画面）。
 * 未ログインで開くとサービスがログイン画面へ送るので、人が最初に触るのはその画面になる。
 * 次に保存済みの状態が切れた時、テストがこの画面で止まっていれば「切れた」と分かる。
 * URL の形やパスワード欄に頼らないので、SSO のボタンだけの画面でも効く。
 */
async function watchFirstTouch(context: BrowserContext): Promise<() => string | undefined> {
  let touched: string | undefined;
  await context.exposeBinding('__echoLoginTouched', ({ page }) => {
    touched ??= page.url();
  });
  await context.addInitScript(`(() => {
    const report = () => {
      if (window.__echoLoginReported) return;
      window.__echoLoginReported = true;
      try { window.__echoLoginTouched(); } catch {}
    };
    addEventListener('pointerdown', report, { capture: true });
    addEventListener('keydown', report, { capture: true });
  })()`);
  return () => touched;
}

/**
 * アプリの画面での操作を、ログイン用ブラウザのページに伝える。
 * 値（パスワードを含む）はページに渡すだけで、ログにもイベントにも出さない。
 */
/** ページごとの移動（nav）の通し番号。戻るの見張りが古くなったことを知るため */
const navSeq = new WeakMap<Page, number>();

export async function applyInput(page: Page, input: LoginInput, fallback: { width: number; height: number }) {
  const vp = page.viewportSize() ?? fallback;
  const at = (x: number, y: number) =>
    [Math.round(Math.min(1, Math.max(0, x)) * vp.width), Math.round(Math.min(1, Math.max(0, y)) * vp.height)] as const;
  switch (input.kind) {
    case 'mouse': {
      const [x, y] = at(input.x, input.y);
      await page.mouse.move(x, y);
      if (input.event === 'down') await page.mouse.down({ button: input.button, clickCount: input.clickCount });
      if (input.event === 'up') await page.mouse.up({ button: input.button, clickCount: input.clickCount });
      return;
    }
    case 'wheel': {
      const [x, y] = at(input.x, input.y);
      await page.mouse.move(x, y);
      await page.mouse.wheel(input.dx, input.dy);
      return;
    }
    case 'key':
      if (input.event === 'up') {
        await page.keyboard.up(input.key).catch(() => undefined);
        return;
      }
      try {
        await page.keyboard.down(input.key);
      } catch {
        // 配列に無い文字（記号・他言語の文字）はキーとしては押せないので、文字として入れる
        if ([...input.key].length === 1) await page.keyboard.insertText(input.key);
      }
      return;
    case 'text':
      await page.keyboard.insertText(input.text);
      return;
    case 'nav': {
      // 読み込みの終わりは待たない（待つと後ろに並んだ操作が止まる）。戻れない時（履歴が無い）は何もしない
      const opts = { timeout: 30_000, waitUntil: 'commit' as const };
      // この移動の通し番号。戻るの見張りは、その間に別の移動が始まっていたら何もしない（goForward が二重に走らない）
      const seq = (navSeq.get(page) ?? 0) + 1;
      navSeq.set(page, seq);
      if (input.action === 'back') {
        const from = page.url();
        // goBack が終わったか（終わらない＝通知が来ないこともあるので、見張りの終わりは別に決める）
        let settled = false;
        void page
          .goBack(opts)
          .catch(() => undefined)
          .finally(() => {
            settled = true;
          });
        // 開いた時の空ページ（about:blank）まで戻ると真っ白になるので、最初の画面に留める。
        // Playwright の「着いた」通知（goBack の完了・waitForURL）は about:blank への履歴の移動で来ないことがあるので、
        // ページの location を直接見て、about:blank なら history.forward() で戻す（どちらも通知に頼らない）。
        // 見張るのは、goBack が終わってから少しの間まで（移動が遅くても着くまで待つ）。終わらなければ 10 秒で諦める
        void (async () => {
          const hardDeadline = Date.now() + 10_000;
          let graceUntil: number | null = null;
          while (Date.now() < hardDeadline) {
            await new Promise((r) => setTimeout(r, 50));
            // その間に別の移動が始まっていたら、そちらに任せる
            if (navSeq.get(page) !== seq) return;
            if (settled && graceUntil === null) graceUntil = Date.now() + 500;
            if (graceUntil !== null && Date.now() > graceUntil) return;
            let href: string;
            try {
              href = String(await page.evaluate('location.href'));
            } catch {
              continue; // 移動の最中（実行コンテキストが入れ替わる）
            }
            // 場所を読んでいる間に別の移動が始まっていたら、ここでも手を出さない
            if (navSeq.get(page) !== seq) return;
            if (href === 'about:blank') {
              await page.evaluate('history.forward()').catch(() => undefined);
              return;
            }
            if (href !== from) return; // 前の画面に着いた
          }
        })();
        return;
      }
      void (input.action === 'forward' ? page.goForward(opts) : page.reload(opts)).catch(() => undefined);
      return;
    }
  }
}

/**
 * 保存したログイン状態で、別の（映さない）ページから対象のトップを開き直す。
 * 着いた先がログイン画面らしければ wall。見立ては URL の語とパスワード欄だけで、
 * 覚え書きの loginUrl は使わない（覚え違いがあると、正しくログインしても通らなくなる）。
 */
export async function openWithSaved(
  browser: Browser,
  config: OpenConfig,
  storageState: string,
  userAgent: string | undefined,
): Promise<{ url: string; wall: boolean }> {
  const context = await newEchoContext(browser, { ...contextScreen(config), baseURL: config.baseUrl, userAgent, storageState }, config);
  try {
    const page = await context.newPage();
    await page.goto('/', { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' }).catch(() => undefined);
    // 画面側でログインを確かめてから送り返すサービスがあるので、通信が落ち着くまで少し待つ
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    return { url: page.url(), wall: await isLoginWall(page, config.baseUrl) };
  } finally {
    await context.close().catch(() => undefined);
  }
}

/**
 * ログインモード。ログイン用のブラウザで対象サービスのトップを開き、利用者が
 * 手でログイン（MFA を含む）を終えたら、親からの login:save でブラウザ状態を保存する。
 *
 * ブラウザは裏で動かし、画面を親に送って（login:frame）アプリの中で操作してもらう
 * （login:input）。別のウィンドウを探して行き来させないため。画面越しでは操作できない
 * 手続き（パスキー等）のために、ウィンドウを開く方法（window）も残す。
 *
 * 保存するのは Cookie / localStorage / IndexedDB（Firebase Auth の永続化先）。
 * 以後の実行・記録・スナップショットはこの状態を読み込んで「ログイン済み」から始まる。
 * パスワードそのものは一切扱わない（制約「秘密は利用者に任せる」）。
 */
export async function login({ config, storageState, window, emit, onCommand }: LoginArgs): Promise<void> {
  let browser: Browser | undefined;
  let stopFrames: (() => Promise<void>) | undefined;
  /** 映像の撮り直し（show）の列。閉じるときは、並んでいる撮り直しが終わるのを待ってから止める */
  let switching: Promise<void> = Promise.resolve();
  let closing = false;
  try {
    browser = await engines[config.browser].launch({
      headless: !window,
      args: window ? [] : screenLaunchArgs(config.browser),
    });
    // 裏で動かすブラウザは名乗りが「Headless…」になり、ログイン画面に弾かれることがある。
    // ウィンドウを開いた時と同じ名乗りにする。スマホとして開くときはその端末の名乗り
    let userAgent = contextScreen(config).userAgent;
    if (!window && !userAgent) {
      const probe = await browser.newPage();
      const ua = String(await probe.evaluate('navigator.userAgent'));
      await probe.close();
      if (ua.includes('Headless')) userAgent = ua.replace(/Headless/g, '');
    }
    const context = await newEchoContext(browser, {
      ...contextScreen(config),
      // 映す画面は高密度で描く（ウィンドウで開くときはブラウザ自身の密度に任せる）
      deviceScaleFactor: window ? undefined : SCREEN_SCALE,
      baseURL: config.baseUrl,
      userAgent,
      // 既存の保存があれば、その続き（期限切れ部分だけ入れ直す）から始められる
      storageState: fs.existsSync(storageState) ? storageState : undefined,
    }, config);
    const firstTouch = await watchFirstTouch(context);

    // 映す・操作するのは「いちばん新しく開いたページ」。別ウィンドウで開く認証（SSO）では
    // そのページに移り、閉じたら元のページに戻る
    const pages: Page[] = [];
    let onAllClosed = () => undefined as void;
    const show = (page: Page | undefined) => {
      if (window || closing) return;
      switching = switching.then(async () => {
        await stopFrames?.().catch(() => undefined);
        stopFrames = undefined;
        // 閉じ始めた後に撮り直しを始めない（止める人のいない映像が残り、プロセスが終わらない）
        if (closing || !page || page.isClosed()) return;
        stopFrames = await startLiveFrames(
          page,
          config.browser,
          (data) => {
            const vp = page.viewportSize() ?? screenSize(config);
            emit({ type: 'login:frame', data, width: vp.width, height: vp.height });
          },
          { minIntervalMs: 50, scale: SCREEN_SCALE, quality: 80 },
        ).catch(() => undefined);
      });
    };
    // 映す枠の大きさ（login:viewport）。届くまでは設定の大きさ。新しく開いたページ（SSO の別ウィンドウ）も合わせる
    let size = screenSize(config);
    const fitSize = async (page: Page) => {
      const cur = page.viewportSize();
      if (cur && cur.width === size.width && cur.height === size.height) return;
      await page.setViewportSize(size).catch(() => undefined);
    };
    context.on('page', (page) => {
      pages.push(page);
      if (!window) void fitSize(page);
      show(page);
      page.on('close', () => {
        pages.splice(pages.indexOf(page), 1);
        if (pages.length === 0) onAllClosed();
        else show(pages[pages.length - 1]);
      });
    });

    const first = await context.newPage();
    await first.goto('/', { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' }).catch(() => undefined);
    // SPA は読み込み直後は真っ白。何か描かれてから「操作できます」と知らせる（描かれなくても待ち続けない）
    await first
      .waitForFunction('(document.body && document.body.innerText || "").trim().length > 0', undefined, {
        timeout: 10_000,
      })
      .catch(() => undefined);
    emit({ type: 'login:ready' });

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      // 操作は届いた順に 1 つずつ（押す→離すの順が入れ替わらないように）
      let inputs: Promise<void> = Promise.resolve();
      onCommand((cmd) => {
        if (cmd.type === 'login:input') {
          const { input } = cmd;
          inputs = inputs.then(async () => {
            const page = pages[pages.length - 1];
            if (done || !page || page.isClosed()) return;
            await applyInput(page, input, size).catch(() => undefined);
          });
        }
        // スマホとして開くときは端末の大きさのまま（枠に合わせると PC の画面になってしまう）
        if (cmd.type === 'login:viewport' && !window && !isDeviceName(config.device)) {
          const next = clampLoginViewport(cmd.width, cmd.height);
          if (next.width === size.width && next.height === size.height) return;
          size = next;
          // 操作と同じ列に並べる（大きさが変わる前後で座標の換算がずれないように）
          inputs = inputs.then(async () => {
            if (done) return;
            for (const page of pages) await fitSize(page);
            // 映像の上限は始めた時の大きさで決まるので、いま映しているページで撮り直す
            show(pages[pages.length - 1]);
          });
        }
        if (cmd.type === 'login:save') {
          void (async () => {
            try {
              await inputs;
              fs.mkdirSync(path.dirname(storageState), { recursive: true });
              // 保存した状態で開き直して、ログイン後の画面が出るか確かめてから置き換える。
              // 「ログインできた」を押した時点を信じない（押し間違い・ログイン後の操作で外れる）
              const pending = `${storageState}.pending`;
              writeStorageState(pending, (await context.storageState({ indexedDB: true })) as StorageState);
              const landed = await openWithSaved(browser!, config, pending, userAgent);
              if (landed.wall) {
                fs.rmSync(pending, { force: true });
                emit({ type: 'login:unconfirmed', url: landed.url });
                return;
              }
              fs.renameSync(pending, storageState);
              // 最初に触った画面が、保存した状態で開いた画面と違えば、そこがログイン画面。
              // 同じなら触ったのはログイン後の画面なので覚えない。前の覚え書きが
              // ログイン後の画面を指していたら（以前の覚え違い）消す
              const entry = firstTouch();
              const learned = entry && !sameLocation(entry, landed.url) ? locationOf(entry) : null;
              const { loginUrl: before, ...rest } = readLoginMeta(storageState);
              const kept = before && !sameLocation(before, landed.url) ? before : undefined;
              const loginUrl = learned ?? kept;
              writeLoginMeta(storageState, {
                ...rest,
                ...(loginUrl ? { loginUrl } : {}),
                savedAt: new Date().toISOString(),
              });
              emit({ type: 'login:saved', url: landed.url });
            } catch (e) {
              emit({ type: 'log', message: t('ログイン状態の保存に失敗: {error}', { error: String(e) }) });
            }
            finish();
          })();
        }
        if (cmd.type === 'login:cancel') finish();
      });
      onAllClosed = finish;
      browser?.on('disconnected', finish);
    });
  } finally {
    closing = true;
    await switching.catch(() => undefined);
    await stopFrames?.().catch(() => undefined);
    emit({ type: 'login:end' });
    await browser?.close().catch(() => undefined);
  }
}
