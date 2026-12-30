import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentEdition, type Edition } from '@gnosis-echo/core';

/**
 * mac でふつうの node から動いている CLI を、入っているアプリ本体（ELECTRON_RUN_AS_NODE）で動かし直す。
 *
 * キーチェーンの許可は呼び出した実行ファイルに結び付く。Homebrew の node は署名が ad-hoc で、更新のたびに別物と見なされ、
 * 「常に許可」しても項目ごとに確認が出直す。アプリは Developer ID の署名なので、一度の許可が更新をまたいで続く。
 * 同梱の CLI（Resources/bin/gnosis-echo）と同じ動かし方で、読むコードだけがこのリポジトリのものになる。
 * 子のランナーは process.execPath で起動するので、同じくアプリ本体で動く。
 *
 * アプリが無い・gnosis の署名でないときは node のまま（node が作った項目なら確認は出ない）。偽の gnosis-echo.app を
 * 起動しないよう、チーム ID まで確かめる。確かめるのに 0.4 秒ほどかかるので、キーチェーンを使わないコマンドは動かし直さない。
 */
const TEAM_REQUIREMENT = 'anchor apple generic and certificate leaf[subject.OU] = "YDVYGLKK89"';
/** キーチェーンに触らないコマンド（browser は動いているアプリへ頼むだけ） */
const NO_KEYCHAIN = new Set(['browser', 'review', 'help', '--help', '-h', '--version', '-v']);

export function appRuntimeFor(ctx: {
  platform: NodeJS.Platform;
  electron: string | undefined;
  env: NodeJS.ProcessEnv;
  home: string;
  args: string[];
  isGnosisApp: (app: string) => boolean;
  /** 使うデータの版（core の edition.ts）。鍵を作ったのと同じ版のアプリで動かす */
  edition?: Edition;
}): string | null {
  if (ctx.platform !== 'darwin' || ctx.electron || NO_KEYCHAIN.has(ctx.args[0] ?? '--help')) return null;
  // 試験は本物のキーチェーンに届かせない（node --test が子に渡す印）
  if (ctx.env.GNOSIS_ECHO_PLAIN_NODE || ctx.env.NODE_TEST_CONTEXT) return null;
  const app = ['/Applications', path.posix.join(ctx.home, 'Applications')].map((dir) => path.posix.join(dir, ctx.edition === 'dev' ? 'gnosis-echo-dev.app' : 'gnosis-echo.app')).find(ctx.isGnosisApp);
  return app ? path.posix.join(app, 'Contents/MacOS/gnosis-echo') : null;
}

function isGnosisApp(app: string): boolean {
  if (!fs.existsSync(app)) return false;
  return spawnSync('/usr/bin/codesign', ['--verify', `-R=${TEAM_REQUIREMENT}`, app], { stdio: 'ignore', timeout: 10_000 }).status === 0;
}

/** アプリ本体で動かし直すときの実行ファイル。今のままでよければ null */
export function currentAppRuntime(): string | null {
  return appRuntimeFor({ platform: process.platform, electron: process.versions.electron, env: process.env, home: os.homedir(), args: process.argv.slice(2), isGnosisApp, edition: currentEdition() });
}

/**
 * exe でこの CLI を動かし直し、終わったら同じ終わり方をする。起動できなければ false を返す（呼ぶ側は node のまま続ける）。
 * 同梱のランチャーと同じく NODE_OPTIONS は引き継がない
 */
export function relaunchIn(exe: string): Promise<boolean> {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_OPTIONS;
  delete env.NODE_REPL_EXTERNAL_MODULE;
  return new Promise((resolve) => {
    const child = spawn(exe, process.argv.slice(1), { stdio: 'inherit', env });
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    for (const s of signals) process.on(s, forward);
    child.once('error', () => {
      for (const s of signals) process.off(s, forward);
      resolve(false);
    });
    child.once('exit', (code, signal) => {
      for (const s of signals) process.off(s, forward);
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
  });
}
