/**
 * スマホを操作する土台（Appium と Android 用のドライバ）を、echo の置き場（~/.gnosis-echo/appium）へ入れる（#1005）。
 * 配布物には入れず、PC の npm で取りに行く（2026-11-24 本人決定。Notion の設計「4.6 Appium の載せ方」）。
 * いまは mobile setup で入れる。テストの実行ができたら、初めて試すときに echo が入れる。
 * 利用者の環境の Appium とは混ぜない（APPIUM_HOME を分ける）。版は段 0 で動いたものに固定する。
 * いまは CLI だけが使う。テストを走らせる部品（runner）から使うときに runner へ移す。
 */
import path from 'node:path';
import { t } from './i18n';

export const APPIUM_VERSION = '3.9.1';
export const UIAUTOMATOR2_VERSION = '8.7.3';

export type AppiumDeps = {
  home: string;
  platform: NodeJS.Platform;
  exists: (file: string) => boolean;
  readText: (file: string) => string | null;
  /** コマンドを流す。終了コード 0 なら標準出力、それ以外は null */
  run: (file: string, args: string[], opts: { cwd: string; env: Record<string, string> }) => string | null;
  writeText: (file: string, text: string) => void;
};

export type AppiumStatus = {
  /** Appium とドライバの両方が、固定した版で入っている */
  installed: boolean;
  dir: string;
  /** APPIUM_HOME（ドライバの置き場） */
  appiumHome: string;
  appium?: string;
  uiautomator2?: string;
};

/** echo の Appium の置き場 */
export function appiumDir(home: string): string {
  return path.join(home, '.gnosis-echo', 'appium');
}

function versionOf(deps: AppiumDeps, file: string): string | undefined {
  const raw = deps.readText(file);
  if (!raw) return undefined;
  try {
    const v = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

export function appiumStatus(deps: AppiumDeps): AppiumStatus {
  const dir = appiumDir(deps.home);
  const appiumHome = path.join(dir, 'home');
  const appium = versionOf(deps, path.join(dir, 'node_modules', 'appium', 'package.json'));
  const uiautomator2 = versionOf(deps, path.join(appiumHome, 'node_modules', 'appium-uiautomator2-driver', 'package.json'));
  return {
    installed: appium === APPIUM_VERSION && uiautomator2 === UIAUTOMATOR2_VERSION,
    dir,
    appiumHome,
    ...(appium ? { appium } : {}),
    ...(uiautomator2 ? { uiautomator2 } : {}),
  };
}

/** Windows の npm は npm.cmd（shell を通さずに流せる名前） */
function npmCommand(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'npm.cmd' : 'npm';
}

export type AppiumInstallResult = { ok: true; status: AppiumStatus; changed: boolean } | { ok: false; status: AppiumStatus; error: string };

/**
 * 入っていなければ入れる（入っていれば何もしない。版が違えば入れ替える）。npm の install-scripts は流さない（Appium もドライバも要らない）。
 * ドライバは Appium 自身の `driver install` で、APPIUM_HOME を echo の置き場にして入れる
 */
export function installAppium(deps: AppiumDeps, log: (line: string) => void = () => undefined): AppiumInstallResult {
  try {
    return install(deps, log);
  } catch (e) {
    // 置き場に書けない（権限・容量）なども、--json で読める失敗にする
    return { ok: false, status: appiumStatus(deps), error: t('Appium を入れられませんでした（{message}）', { message: e instanceof Error ? e.message : String(e) }) };
  }
}

function install(deps: AppiumDeps, log: (line: string) => void): AppiumInstallResult {
  const before = appiumStatus(deps);
  if (before.installed) return { ok: true, status: before, changed: false };
  const { dir, appiumHome } = before;
  // ドライバを入れるときに Appium が呼ぶ npm にも install-scripts を止めさせる（--ignore-scripts は子の npm に引き継がれない）
  const env = { APPIUM_HOME: appiumHome, npm_config_ignore_scripts: 'true' };
  if (!deps.exists(path.join(dir, 'package.json'))) deps.writeText(path.join(dir, 'package.json'), `${JSON.stringify({ private: true, description: 'Appium for gnosis-echo (safe to delete; reinstalled next time)' }, null, 2)}\n`);

  if (before.appium !== APPIUM_VERSION) {
    log(t('Appium {version} を入れています（初回は数分かかります）', { version: APPIUM_VERSION }));
    const out = deps.run(npmCommand(deps.platform), ['install', '--prefix', dir, '--no-audit', '--no-fund', '--ignore-scripts', `appium@${APPIUM_VERSION}`], { cwd: dir, env });
    if (out === null) return { ok: false, status: appiumStatus(deps), error: t('Appium を入れられませんでした（npm install が失敗しました）') };
  }
  const driver = appiumStatus(deps).uiautomator2;
  if (driver !== UIAUTOMATOR2_VERSION) {
    log(t('Android 用のドライバ {version} を入れています', { version: UIAUTOMATOR2_VERSION }));
    const main = path.join(dir, 'node_modules', 'appium', 'index.js');
    // 別の版が入っていると driver install は「入っている」と断るので、先に外す
    if (driver && deps.run('node', [main, 'driver', 'uninstall', 'uiautomator2'], { cwd: dir, env }) === null) {
      return { ok: false, status: appiumStatus(deps), error: t('古い Android 用のドライバを外せませんでした') };
    }
    // PC の node で流す（CLI はアプリ本体の中で動くことがあり、process.execPath は node ではない）
    const out = deps.run('node', [main, 'driver', 'install', `uiautomator2@${UIAUTOMATOR2_VERSION}`], { cwd: dir, env });
    if (out === null) return { ok: false, status: appiumStatus(deps), error: t('Android 用のドライバを入れられませんでした') };
  }
  const after = appiumStatus(deps);
  return after.installed ? { ok: true, status: after, changed: true } : { ok: false, status: after, error: t('入れた後の版が合いません（{dir} を消して、もう一度試してください）', { dir: '~/.gnosis-echo/appium' }) };
}
