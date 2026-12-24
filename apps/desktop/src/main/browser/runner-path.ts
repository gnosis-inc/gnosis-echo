import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { commonSessionPath, type TrackerMode } from '@gnosis-echo/core';
import { DevBrowsers } from './dev-browsers';
import { t } from '../i18n.ts';

/**
 * ランナーの実体の場所。
 * 配布時は Resources/runner/runner.cjs（esbuild で1ファイルに束ねたもの）、
 * 開発時はワークスペースのシンボリックリンク越しに dist/index.js を使う。
 */
export async function resolveRunnerEntry(): Promise<string> {
  const appPath = app.getAppPath(); // dev: <repo>/apps/desktop
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'runner/runner.cjs')]
    : [
        path.resolve(appPath, 'node_modules/@gnosis-echo/runner/dist/index.js'),
        path.resolve(appPath, '../../packages/runner/dist/index.js'),
        path.resolve(appPath, '../../node_modules/@gnosis-echo/runner/dist/index.js'),
      ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(
      t('ランナーが見つかりません。`npm run build` を実行してください。') + `\n${t('探した場所:')}\n` +
        candidates.join('\n'),
    );
  }
  // 開発起動ではブラウザ本体が揃っているかも、ランナーを走らせる前に確かめる（確かめている途中なら待つ。dev-browsers.ts）
  if (!app.isPackaged) await devBrowsers.ready();
  return found;
}

/** Playwright の CLI（trace viewer・ブラウザのインストール）。配布時はランナーと一緒に同梱したもの。 */
export function resolvePlaywrightCli(): string | null {
  const appPath = app.getAppPath();
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'runner/node_modules/playwright/cli.js')]
    : [
        path.resolve(appPath, 'node_modules/playwright/cli.js'),
        path.resolve(appPath, '../../node_modules/playwright/cli.js'),
        path.resolve(appPath, '../../packages/runner/node_modules/playwright/cli.js'),
      ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

const devBrowsers = new DevBrowsers();

/**
 * 開発起動のとき、Playwright のブラウザ本体（Chromium の headless shell など）を揃える。
 * 入っていないと試し走り・記録・実行の全部が「Executable doesn't exist」で落ちるので、
 * `npx playwright install chromium` を人に頼まず起動時にアプリが走らせる。配布版は同梱なので何もしない。
 */
export function ensureDevBrowsers(): void {
  if (app.isPackaged) return;
  const cli = resolvePlaywrightCli();
  if (!cli) {
    console.warn('[browsers] playwright/cli.js が見つからないので、ブラウザの確認を飛ばします');
    return;
  }
  void devBrowsers.start({ cli, execPath: process.execPath, log: (line) => console.log(line) });
}

/** ユーザー設定の計測・広告の送信（プロジェクトに mode が無いときランナーが従う）。main が起動時と変更時に入れる */
let userTrackers: TrackerMode = 'block';
export function setUserTrackers(mode: TrackerMode): void {
  userTrackers = mode;
}

/**
 * ランナー（と Trace Viewer）に渡す追加の環境変数。
 * 配布時は Playwright に同梱ブラウザ（Resources/ms-playwright）を使わせる。
 * これが無いと利用者のPCにブラウザをダウンロードしようとして、
 * 外部通信が絞られた社内環境で詰まる。
 */
export function runnerEnv(): NodeJS.ProcessEnv {
  // ランナーのブラウザも UA で echo だと名乗る（その版）。計測・広告の送信はユーザー設定を渡す。
  // in: common の節（外に届いたものを画面で見る）が開く、echo 共通のセッションのログイン状態
  const base = {
    GNOSIS_ECHO_VERSION: app.getVersion(),
    GNOSIS_ECHO_TRACKERS: userTrackers,
    GNOSIS_ECHO_COMMON_SESSION: commonSessionPath(app.getPath('userData')),
  };
  if (!app.isPackaged) return base;
  return {
    ...base,
    PLAYWRIGHT_BROWSERS_PATH: path.join(process.resourcesPath, 'ms-playwright'),
    // 同梱済みなので、ランナーが起動時に不足分を取りに行くことも明示的に禁止する。
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
  };
}
