import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app } from 'electron';
import { t } from '../i18n.ts';

const run = promisify(execFile);

/**
 * 同梱 CLI（Resources/bin/gnosis-echo）を端末から `gnosis-echo` で呼べるようにする。
 *
 *   macOS   … /usr/local/bin/gnosis-echo にランチャーへのシンボリックリンクを張る。
 *             書けなければ管理者認証（osascript）で張る。/usr/local/bin が無い
 *             （素の Apple Silicon 機）なら ~/.local/bin に張る。Orca と同じ方針。
 *   Windows … ユーザー PATH（HKCU）に resources\bin を足す。管理者権限は要らない。
 *   Linux   … AppImage は起動のたびに展開先が変わるので対象外（開発機での確認用）。
 *
 * ランチャーの中身は apps/desktop/resources/bin を参照。
 */
export type CliInstallStatus = {
  /** この環境で登録できるか。false のときは reason に理由。 */
  supported: boolean;
  reason?: string;
  /** 登録済みか（macOS はリンクがこのアプリを指している、Windows は PATH に入っている）。 */
  installed: boolean;
  /** 端末で打つコマンドの置き場（macOS はリンクのパス、Windows は PATH に足すフォルダ）。 */
  location?: string;
  /** 登録先がシェルの PATH に入っていない可能性があるときの注意。 */
  note?: string;
};

const COMMAND = 'gnosis-echo';

function launcherPath(): string {
  return path.join(process.resourcesPath, 'bin', process.platform === 'win32' ? `${COMMAND}.cmd` : COMMAND);
}

export async function cliStatus(): Promise<CliInstallStatus> {
  if (!app.isPackaged) {
    return {
      supported: false,
      installed: false,
      reason: t('開発版では使えません。リポジトリで `npm run cli -- <コマンド>` を使ってください。'),
    };
  }
  if (!fs.existsSync(launcherPath())) {
    return { supported: false, installed: false, reason: t('ランチャーが同梱されていません: {path}', { path: launcherPath() }) };
  }
  if (process.platform === 'darwin') return macStatus();
  if (process.platform === 'win32') return winStatus();
  return {
    supported: false,
    installed: false,
    reason: t('Linux 版（AppImage）は起動のたびに展開先が変わるため、PATH への登録に対応していません。'),
  };
}

export async function installCli(): Promise<CliInstallStatus> {
  const status = await cliStatus();
  if (!status.supported) throw new Error(status.reason);
  if (process.platform === 'darwin') await macInstall();
  else if (process.platform === 'win32') await winInstall();
  return cliStatus();
}

export async function uninstallCli(): Promise<CliInstallStatus> {
  const status = await cliStatus();
  if (!status.supported) throw new Error(status.reason);
  if (process.platform === 'darwin') await macUninstall();
  else if (process.platform === 'win32') await winUninstall();
  return cliStatus();
}

// ---- macOS -----------------------------------------------------------------

function macCommandPath(): string {
  const dir = fs.existsSync('/usr/local/bin') ? '/usr/local/bin' : path.join(os.homedir(), '.local', 'bin');
  return path.join(dir, COMMAND);
}

/** 既存のリンクが gnosis-echo のランチャー（この版か、別の場所に置いた版）を指しているか。 */
function linkTarget(p: string): string | null {
  try {
    return fs.lstatSync(p).isSymbolicLink() ? fs.readlinkSync(p) : null;
  } catch {
    return null;
  }
}
const isEchoLauncher = (target: string) => target.endsWith(`/Contents/Resources/bin/${COMMAND}`);

function macStatus(): CliInstallStatus {
  const location = macCommandPath();
  const target = linkTarget(location);
  const installed = target === launcherPath();
  let note: string | undefined;
  if (target && !installed && isEchoLauncher(target)) {
    note = t('別の場所の gnosis-echo を指しています（{target}）。インストールし直すとこのアプリに向きます。', { target });
  } else if (!target && fs.existsSync(location)) {
    note = t('{location} に別のファイルがあるため、インストールできません。', { location });
  } else if (!location.startsWith('/usr/local/bin')) {
    note = t('~/.local/bin がシェルの PATH に入っていない場合は、~/.zshrc 等に追加してください。');
  }
  return { supported: true, installed, location, note };
}

const shQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const appleScriptQuote = (s: string) => `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

/** 権限が無いときだけ管理者認証のダイアログを出して、同じ操作をシェルで行う。 */
async function asAdmin(command: string): Promise<void> {
  await run('osascript', ['-e', `do shell script ${appleScriptQuote(command)} with administrator privileges`]);
}

async function macInstall(): Promise<void> {
  const location = macCommandPath();
  const target = linkTarget(location);
  // 利用者が置いた別物（通常ファイルや他ツールへのリンク）は上書きしない
  if (fs.existsSync(location) || target) {
    if (!target || !isEchoLauncher(target)) {
      throw new Error(t('{location} に別のファイルがあります。確認して移動してから、もう一度お試しください。', { location }));
    }
  }
  try {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    if (target) fs.unlinkSync(location);
    fs.symlinkSync(launcherPath(), location);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM') throw e;
    await asAdmin(`mkdir -p ${shQuote(path.dirname(location))} && ln -sfn ${shQuote(launcherPath())} ${shQuote(location)}`);
  }
}

async function macUninstall(): Promise<void> {
  const location = macCommandPath();
  const target = linkTarget(location);
  if (!target || !isEchoLauncher(target)) return; // 自分が張ったリンク以外は消さない
  try {
    fs.unlinkSync(location);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EACCES' && code !== 'EPERM') throw e;
    await asAdmin(`rm -f ${shQuote(location)}`);
  }
}

// ---- Windows ---------------------------------------------------------------

function winBinDir(): string {
  return path.dirname(launcherPath());
}

const psQuote = (s: string) => `'${s.replaceAll("'", "''")}'`;

async function readUserPath(): Promise<string> {
  const { stdout } = await run(
    'powershell',
    ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path', 'User')"],
    { windowsHide: true, timeout: 10_000 },
  );
  return stdout.trim();
}

/** SetEnvironmentVariable は WM_SETTINGCHANGE も送るので、新しく開いた端末から効く。 */
async function writeUserPath(value: string): Promise<void> {
  await run(
    'powershell',
    ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('Path', ${psQuote(value)}, 'User')`],
    { windowsHide: true, timeout: 10_000 },
  );
}

const normalizeEntry = (p: string) => p.trim().replace(/[\\/]+$/, '').toLowerCase();
const splitPath = (value: string) => value.split(';').filter((p) => p.trim() !== '');

async function winStatus(): Promise<CliInstallStatus> {
  // electron-builder の portable は起動のたびに一時フォルダへ展開するので、PATH に足しても次回は無い
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return {
      supported: false,
      installed: false,
      reason: t('ポータブル版は起動のたびに展開先が変わるため、PATH への登録に対応していません。インストーラ版を使ってください。'),
    };
  }
  const location = winBinDir();
  const entries = splitPath(await readUserPath()).map(normalizeEntry);
  return {
    supported: true,
    installed: entries.includes(normalizeEntry(location)),
    location,
    note: t('登録後に新しく開いた端末（PowerShell / コマンドプロンプト）から使えます。'),
  };
}

async function winInstall(): Promise<void> {
  const current = await readUserPath();
  const location = winBinDir();
  if (splitPath(current).some((p) => normalizeEntry(p) === normalizeEntry(location))) return;
  await writeUserPath([...splitPath(current), location].join(';'));
}

async function winUninstall(): Promise<void> {
  const current = await readUserPath();
  const location = winBinDir();
  await writeUserPath(splitPath(current).filter((p) => normalizeEntry(p) !== normalizeEntry(location)).join(';'));
}
