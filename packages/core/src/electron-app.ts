/**
 * Electron のアプリを起動するときの手元を守る決まり（ランナーのテスト実行と、アプリの画面で人が触る窓の両方が使う）。
 * 秘密を渡さない・HOME を分ける・リポジトリの外を起動しない・古いビルドを黙って試さない
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { t } from './i18n';

/** 対象のアプリに渡してよい環境変数。秘密を持ち込まないよう、OS とウィンドウの動作に要るものだけ */
const PASS_ENV = /^(PATH|PATHEXT|LANG|LC_[A-Z]+|LANGUAGE|TMPDIR|TEMP|TMP|USER|USERNAME|LOGNAME|SHELL|TZ|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA)$/i;

function browsersPath(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ms-playwright');
}

/**
 * 手元の環境から渡すものを選び、HOME 類を手元と別の場所に向ける（~/.gnosis-echo/apps などへの登録が手元に届かないように）。
 * sessionKey を渡さなければ毎回作る（使い捨て）。残すデータの鍵は呼ぶ側が残す
 */
export function appEnv(home: string, from: NodeJS.ProcessEnv = process.env, sessionKey?: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && PASS_ENV.test(k)) env[k] = v;
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    // ブラウザの置き場だけは今のまま（HOME を変えると、アプリが足りないブラウザを裏で毎回落とし始める。scripts/perf.mjs と同じ）
    PLAYWRIGHT_BROWSERS_PATH: from.PLAYWRIGHT_BROWSERS_PATH || browsersPath(),
    // echo を試すとき、本物のキーチェーンの鍵に触らせない（鍵を直接渡すと先に使われる）
    GNOSIS_ECHO_SESSION_KEY: sessionKey ?? crypto.randomBytes(32).toString('base64'),
    // 試されている印。HOME を替えても届かない OS への登録（Windows の gnosis-echo:// はレジストリ）を、試される echo がしないように。
    // 準備のコマンド（app-windows の prepare）にも渡るが害は無い。登録を止める以外には使わない（誰でも付けられる）
    GNOSIS_ECHO_UNDER_TEST: '1',
  };
}

/**
 * HOME を分けて起動するアプリに足す引数。macOS は HOME の下にログインキーチェーンを探すので、分けた HOME では見つからず、
 * Chromium がクッキーの鍵を作るところで「キーチェーンが見つかりません」の窓が起動のたびに出て止まる。
 * 本物のキーチェーンにも触らせたくないので、Chromium の仮のキーチェーンを使わせる
 */
export function appKeychainArgs(platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'darwin' ? ['--use-mock-keychain'] : [];
}

/**
 * 起動したアプリを mac で一番前に出さない部品（electron -r で先に読み込むフックに差し込む。`const { app } = require('electron')` の後に置く）。
 * 窓を透明にしても、アプリそのものは起動のたびに前に来て、人がほかのアプリで打っている文字の入力先を奪う（#1810）。
 * stayBack(true) の間は前に出られないアプリとして動かし（Dock にも出ない）、アプリが自分で出直す頼み（Dock に出す・種類を変える）は
 * 覚えるだけにする。stayBack(false) で覚えた種類に戻す。mac 以外では何もしない。
 * 準備（ready）の前に prohibited にすると、窓の描画が始まらず映しも写しも届かない（#1822）ので、それまでは accessory（Dock に出ない種類）にしておく
 */
export const APP_STAY_BACK = `
  const stayBack = (() => {
    if (process.platform !== 'darwin') return () => {};
    const set = app.setActivationPolicy.bind(app);
    const dock = app.dock;
    const show = dock && dock.show.bind(dock);
    const hide = dock && dock.hide.bind(dock);
    let back = false;
    let want = 'regular';
    app.setActivationPolicy = (p) => { want = p; if (!back) set(p); };
    if (dock) {
      dock.show = () => { want = 'regular'; return back ? Promise.resolve() : show(); };
      dock.hide = () => { want = 'accessory'; if (!back) hide(); };
    }
    const fit = () => { try { set(!back ? want : app.isReady() ? 'prohibited' : 'accessory'); } catch {} };
    app.once('ready', fit);
    return (on) => { back = on; fit(); };
  })();
`;

/** 起動してよい範囲（準備のコマンドを流す場所でもある）: リポジトリ（無ければプロジェクト）のフォルダ。比べるパスは native でそろえる（Windows の短い名前 RUNNER~1 は git が返す長い名前と一致しない） */
export function launchRoot(projectRoot: string): string {
  const root = fs.realpathSync.native(projectRoot);
  try {
    return fs.realpathSync.native(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return root;
  }
}

function inside(top: string, dir: string): boolean {
  const rel = path.relative(top, dir);
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

/** 起動する場所。project.yaml は信頼できない入力なので、リポジトリ（無ければプロジェクト）の外は断る */
export function resolveAppCwd(projectRoot: string, cwd: string): string {
  let dir: string;
  try {
    dir = fs.realpathSync.native(path.resolve(projectRoot, cwd));
  } catch {
    throw new Error(t('target.cwd のフォルダがありません（{cwd}）', { cwd }));
  }
  if (!inside(launchRoot(projectRoot), dir)) throw new Error(t('target.cwd がリポジトリの外を指しています（{cwd}）', { cwd }));
  return dir;
}

/**
 * 対象のプロジェクトが入れた Electron の本体を探す（配布版の echo には Electron のパッケージが無く、Playwright 任せでは見つからない）。
 * electron/index.js を読み込むと対象のコードが動くので、path.txt だけを読む
 */
export function resolveElectronBin(projectRoot: string, cwd: string): string {
  const top = launchRoot(projectRoot);
  for (let dir = cwd; inside(top, dir); dir = path.dirname(dir)) {
    const pkg = path.join(dir, 'node_modules', 'electron');
    const txt = path.join(pkg, 'path.txt');
    if (fs.existsSync(txt)) {
      const raw = path.join(pkg, 'dist', fs.readFileSync(txt, 'utf8').trim());
      const bin = fs.existsSync(raw) ? fs.realpathSync.native(raw) : '';
      if (!bin || !inside(top, bin)) break;
      return bin;
    }
    if (dir === top) break;
  }
  throw new Error(t('Electron の本体がありません。対象のプロジェクトで npm install のあと npx electron --version を一度実行してください'));
}

/** args が . のときの package.json の main（起動ファイル）。読めない・無いときは null */
function appMain(cwd: string, args: string[]): string | null {
  if (args[0] !== '.') return null;
  try {
    return (JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')) as { main?: string }).main || null;
  } catch {
    return null;
  }
}

/** 起動ファイル（main）がまだ無い＝一度もビルドしていないか。取り込んだばかりのリポジトリを準備に回すかの見分けに使う */
export function appBuildMissing(cwd: string, args: string[]): boolean {
  const main = appMain(cwd, args);
  return main !== null && !fs.existsSync(path.resolve(cwd, main));
}

/** 古い・無いビルドを起動して「緑」にしないための確かめ。args が . のときの package.json の main を見る。古ければ文を返す */
export function checkAppBuild(cwd: string, args: string[]): string | null {
  const main = appMain(cwd, args);
  if (!main) return null;
  const file = path.resolve(cwd, main);
  if (!fs.existsSync(file)) throw new Error(t('アプリの起動ファイルがありません（{main}）。先にビルドしてください', { main }));
  const built = fs.statSync(file).mtimeMs;
  const newer = (dir: string): boolean =>
    fs.existsSync(dir) &&
    fs.readdirSync(dir, { withFileTypes: true }).some((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? e.name !== 'node_modules' && newer(p) : fs.statSync(p).mtimeMs > built;
    });
  return newer(path.join(cwd, 'src')) ? t('src/ がビルドより新しいです。前のビルドを試しています（{main}）', { main }) : null;
}

/** アプリの画面の場所。file: は手元の絶対パスなので、ファイル名とその後（#/settings など）だけにする */
export function appUrl(url: string): string {
  const file = /^file:[^?#]*\/([^/?#]*)(?:\?[^#]*)?(#.*)?$/.exec(url);
  return file ? `app:${file[1]}${file[2] ?? ''}` : url;
}
