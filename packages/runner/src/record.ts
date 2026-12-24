import fs from 'node:fs';
import { chromium, firefox, webkit, type Browser, type Download, type Page } from 'playwright';
import { RECORDER_JS, Step, contextScreen, type FlatTest, type RunnerCommand, type RunnerEvent, type OpenConfig } from '@gnosis-echo/core';
import { execWebStep } from './drivers/web';
import { TabTracker } from './drivers/tabs';
import { DownloadBox } from './drivers/downloads';
import { newEchoContext } from './echo-context';
import { t } from './i18n';

const engines = { chromium, firefox, webkit };

/** 記録スクリプトは core に移した（アプリの中のブラウザと共用）。ここからも読めるようにしておく */
export { RECORDER_JS } from '@gnosis-echo/core';

/** 記録中、クリックの後にダウンロードが始まるのを待つ時間（ファイルを作ってから返すサービスがあるので長め）。 */
const DOWNLOAD_GRACE_MS = 3000;

export type RecordArgs = {
  /** 経路（from ノードまでの平坦化）。null ならルートから＝最初に baseUrl を開くだけ。 */
  flat: FlatTest | null;
  config: OpenConfig;
  emit: (event: RunnerEvent) => void;
  /** stdin からのコマンド購読。 */
  onCommand: (handler: (cmd: RunnerCommand) => void) => void;
  waitForUser: () => Promise<void>;
  filesDir?: string;
  /** 保存済みログイン状態。実行時と同じ出発点から記録する。 */
  storageState?: string;
};

/**
 * 記録モード。「このノードから記録」: 経路を自動再生して状態まで連れて行き、
 * そこから先のユーザー操作をステップとして親プロセスへ流す。
 */
export async function record({
  flat,
  config,
  emit,
  onCommand,
  waitForUser,
  filesDir,
  storageState,
}: RecordArgs): Promise<void> {
  const baseUrl = flat?.baseUrl ?? config.baseUrl;
  let browser: Browser | undefined;
  try {
    // 記録は人が操作するので常に headed。
    browser = await engines[config.browser].launch({ headless: false });
    const context = await newEchoContext(browser, {
      ...contextScreen(config),
      baseURL: baseUrl,
      storageState: storageState && fs.existsSync(storageState) ? storageState : undefined,
    }, config);

    // クリックはすぐには流さず少し持っておく。その間にダウンロードが始まったら「ダウンロード」として流す
    //（押した時点では、それがダウンロードの入り口かどうか分からない）。次の操作が来たら先に流して順番を保つ
    let heldClick: { step: Step; timer: NodeJS.Timeout } | null = null;
    const flushClick = () => {
      if (!heldClick) return;
      clearTimeout(heldClick.timer);
      emit({ type: 'record:step', step: heldClick.step });
      heldClick = null;
    };
    await context.exposeBinding('__echoRecord', (_source, raw: unknown) => {
      let step: Step;
      try {
        step = Step.parse(raw);
      } catch {
        emit({ type: 'log', message: t('記録できない操作をスキップしました: {raw}', { raw: JSON.stringify(raw) }) });
        return;
      }
      flushClick();
      if (step.action === 'click') {
        heldClick = { step, timer: setTimeout(flushClick, DOWNLOAD_GRACE_MS) };
        return;
      }
      emit({ type: 'record:step', step });
    });
    const onDownload = (d: Download) => {
      if (!heldClick || heldClick.step.action !== 'click') return;
      clearTimeout(heldClick.timer);
      const { action: _click, describe, ...target } = heldClick.step;
      heldClick = null;
      const name = d.suggestedFilename();
      emit({
        type: 'record:step',
        step: { ...target, action: 'download', describe: t('{describe}でダウンロードする', { describe: describe.replace(/をクリックする$/, '').replace(/^Click /, '') }) },
      });
      // 中身の確認は人が後から書き足す（何を確かめるべきかは画面からは分からない）。まずは届いたことだけ
      emit({
        type: 'record:step',
        step: { action: 'expectDownload', describe: t('ファイル「{name}」がダウンロードされている', { name }) },
      });
    };
    const hookDownload = (pg: Page) => pg.on('download', onDownload);
    context.on('page', hookDownload);
    await context.addInitScript(RECORDER_JS);

    const first: Page = await context.newPage();
    // 経路の再生で新しいタブが開いたら、そのタブから記録を始める。全部閉じられたら記録を終える
    let allClosed: () => void = () => undefined;
    const tabs = await TabTracker.attach(context, first, config.stepTimeoutMs, () => allClosed());

    // 経路の再生。記録スクリプトは __echoEnabled が立つまで何も拾わないので、
    // 自動操作が記録に混ざらない。
    if (flat && flat.steps.length > 0) {
      const downloads = new DownloadBox();
      for (let i = 0; i < flat.steps.length; i++) {
        await execWebStep(
          await tabs.current(),
          flat.steps[i].step,
          config.stepTimeoutMs,
          i,
          emit,
          waitForUser,
          filesDir,
          undefined,
          downloads,
        );
      }
    } else {
      await first.goto('/', { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' });
    }
    const page = await tabs.current();
    for (const pg of context.pages()) hookDownload(pg);

    // ここから先の操作だけを記録する（以降のナビゲーションでも有効）。
    await context.addInitScript('window.__echoEnabled = true;');
    await page.evaluate('window.__echoEnabled = true;').catch(() => undefined);

    emit({ type: 'record:ready' });

    let assertMode = false;
    // 確認モードは開いているタブ全部に効かせる（人が記録中に新しいタブへ移っても切り替わる）
    const applyMode = () => {
      for (const pg of context.pages()) {
        void pg.evaluate(`window.__echoAssert = ${assertMode ? 'true' : 'false'};`).catch(() => undefined);
      }
    };
    const hookMode = (pg: Page) =>
      pg.on('framenavigated', (frame) => {
        if (frame === pg.mainFrame()) applyMode();
      });
    for (const pg of context.pages()) hookMode(pg);
    context.on('page', hookMode);

    await new Promise<void>((resolve) => {
      onCommand((cmd) => {
        if (cmd.type === 'record:mode') {
          assertMode = cmd.assert;
          applyMode();
        }
        if (cmd.type === 'record:stop') resolve();
      });
      // タブを全部閉じられたら終わり。
      allClosed = resolve;
      browser?.on('disconnected', () => resolve());
    });
    flushClick();
  } finally {
    emit({ type: 'record:end' });
    await browser?.close().catch(() => undefined);
  }
}
