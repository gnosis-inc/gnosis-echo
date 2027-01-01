import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, type BrowserContext, type ElectronApplication, type Page } from 'playwright';
import { APP_STAY_BACK, appBuildMissing, checkAppBuild, redactDiagnosticText, resolveAppCwd, resolveElectronBin, appEnv, appKeychainArgs, type ProjectTarget, type WorkspaceConfig } from '@gnosis-echo/core';
import { applyEchoRoutes } from '../echo-context';
import { CLOSE_MS, OPEN_MS, quietly, withDeadline } from './guard';
import { appViews, type AppViews } from './app-views';
import { t } from '../i18n';

// テスト（test/electron.test.mjs）とほかの呼び手のため、ここからも出す
export { appEnv, appBuildMissing, checkAppBuild, resolveAppCwd, resolveElectronBin };

type ElectronTarget = Extract<ProjectTarget, { kind: 'electron' }>;

export type OpenedApp = {
  context: BrowserContext;
  /** 本体の窓（最初に開いた窓） */
  first: Page;
  /** 本体の窓に重ねて見えているページ（echo のタブ。タスクの節の AI に見せる #1139） */
  views: AppViews;
  /** アプリを閉じ、使い捨ての置き場を消す */
  close: () => Promise<void>;
};

/**
 * Playwright の起動の補助。本体を指定すると Playwright はこれを入れない（Electron の依存から探したときだけ入れる）。
 * 無いと裏の窓の間引きを切る設定が入らず、アプリが操作に応じなくなる
 */
function playwrightLoader(): string {
  return path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib', 'server', 'electron', 'loader.js');
}

/** アプリの窓の内側の大きさ（Electron の窓は viewportSize() が null）。読めなければ undefined */
export async function windowSize(page: Page): Promise<{ width: number; height: number } | undefined> {
  const size = (await page.evaluate('({ width: innerWidth, height: innerHeight })').catch(() => undefined)) as { width: number; height: number } | undefined;
  return size && size.width > 0 && size.height > 0 ? size : undefined;
}

/**
 * 窓を見えなくしたまま動かすフック（electron -r で先に読み込む）。AI の組み立てでもテストの実行でもアプリを何度も開き直すので、
 * 窓が人の作業の前に出ないようにする（画面は echo の中に映す）。隠す（hide）と描画が止まるので、透明・クリックを通す・前に出ない にする
 */
const QUIET_HOOK = `'use strict';
const { app } = require('electron');
${APP_STAY_BACK}
stayBack(true);
app.on('browser-window-created', (_e, w) => {
  const fit = () => {
    if (w.isDestroyed()) return;
    try {
      w.setOpacity(0);
      w.setIgnoreMouseEvents(true);
      w.setFocusable(false);
      if (process.platform !== 'linux') w.setSkipTaskbar(true);
    } catch {}
  };
  fit();
  w.on('show', fit);
});
`;

/**
 * 証拠に残す 1 行。文章には何が混ざるか決め打ちできない（確認コード・パスワードの値など）ので、文面は保存しない。
 * 残すのはエラーの種類の名前とスタックの場所だけ。残さないなら null
 */
export function appLogLine(line: string): string | null {
  const kind = /^\s*(?:Uncaught\s+)?([A-Z]\w*(?:Error|Exception))\b/.exec(line);
  if (kind) return kind[1];
  const frame = /^\s+at\s+(?:[\w.$<>]+\s+)?\(?([^\s()?#]+:\d+:\d+)\)?\s*$/.exec(line);
  return frame ? `    at ${redactDiagnosticText(frame[1], { home: os.homedir() })}` : null;
}

/** アプリ本体の出力と終了の理由を証拠に残す（画面の外で起きた例外を追うため）。見るのは行ごと（途中で切れた秘密を逃さない）。際限なく増やさない */
function keepAppLog(app: ElectronApplication, file: string): void {
  let left = 1024 * 1024;
  const stream = (from: NodeJS.ReadableStream | null | undefined) => {
    let rest = '';
    const put = (line: string) => {
      if (left <= 0) return;
      const kept = appLogLine(line);
      if (kept === null) return;
      const text = `${kept}\n`;
      left -= text.length;
      fs.appendFileSync(file, text);
    };
    from?.on('data', (chunk: Buffer | string) => {
      const lines = (rest + String(chunk)).split(/\r?\n|\r/);
      rest = lines.pop() ?? '';
      lines.forEach(put);
    });
    from?.on('end', () => {
      if (rest) put(rest);
      rest = '';
    });
  };
  const proc = app.process();
  stream(proc.stdout);
  stream(proc.stderr);
  proc.on('exit', (code, signal) => fs.appendFileSync(file, `[exit] code=${code} signal=${signal}\n`));
}

/**
 * Electron のアプリを起動して本体の窓につなぐ。起動のたびに userData と HOME を使い捨てにする。
 * 配布版は --inspect を切っていることが多く Playwright でつなげないので、ソースからの起動（cwd + args）を対象にする。
 * video を省くと録画しない。窓はいつも見えなくしたまま動かす（QUIET_HOOK）
 */
export async function openElectronApp(target: ElectronTarget, projectRoot: string, video: { dir: string; size: { width: number; height: number } } | undefined, config: { trackers?: Partial<WorkspaceConfig['trackers']> } = {}, log: (message: string) => void = () => undefined, logFile?: string): Promise<OpenedApp> {
  const cwd = resolveAppCwd(projectRoot, target.cwd);
  const stale = checkAppBuild(cwd, target.args);
  if (stale) log(stale);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-app-'));
  const userData = path.join(home, 'userData');
  fs.mkdirSync(userData);
  const quietHook = path.join(home, 'quiet-hook.cjs');
  fs.writeFileSync(quietHook, QUIET_HOOK, 'utf8');
  let app: ElectronApplication | undefined;
  let noDisposable = false;
  const close = async () => {
    const running = app;
    app = undefined;
    if (running) {
      // 先に窓を閉じて録画を確定させる。窓を閉じるのは Electron 本体がするので、アプリの main が詰まっていて終わるのが遅れても録画は書き終わる
      // （終わりを待たずに殺すと、録画の書き手がファイルを掴んだまま残り、Windows では保存が EBUSY になっていた）
      await withDeadline(Promise.all(running.windows().map((w) => w.close())), CLOSE_MS, () => t('アプリの終了が終わりません')).catch(() => undefined);
      await withDeadline(running.close(), CLOSE_MS, () => t('アプリの終了が終わりません')).catch(() => running.process()?.kill('SIGKILL'));
    }
    fs.rmSync(home, { recursive: true, force: true });
  };
  const executablePath = resolveElectronBin(projectRoot, cwd);
  try {
    // 使い捨ての指定は最後に置く（同じ引数が args にあっても、後ろが効く）
    app = await _electron.launch({ executablePath, cwd, args: ['-r', playwrightLoader(), '-r', quietHook, ...target.args, `--user-data-dir=${userData}`, ...appKeychainArgs()], env: appEnv(home), timeout: OPEN_MS * 0.4, ...(video ? { recordVideo: video } : {}) });
    if (logFile) keepAppLog(app, logFile);
    await applyEchoRoutes(app.context(), config);
    // 効いていなければ手元のデータに触れるので止める
    const used = await app.evaluate(({ app: a }) => a.getPath('userData'));
    if (fs.realpathSync.native(used) !== fs.realpathSync.native(userData)) noDisposable = true;
    if (noDisposable) throw new Error('userData');
    const first = await app.firstWindow({ timeout: OPEN_MS * 0.4 });
    return { context: app.context(), first, views: appViews(app, first), close };
  } catch (e) {
    await quietly(close);
    if (noDisposable) throw new Error(t('使い捨ての userData が効いていません'));
    // 例外の文面にはアプリの出力が混ざるので、結果にも証拠にも種類の名前だけ残す
    const kind = e instanceof Error ? e.name : 'Error';
    if (logFile) fs.appendFileSync(logFile, `${kind}\n`);
    throw new Error(t('アプリを起動できませんでした（{kind}）', { kind }));
  }
}
