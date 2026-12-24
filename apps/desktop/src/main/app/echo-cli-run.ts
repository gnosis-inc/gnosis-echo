import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { runnerEnv } from '../browser/runner-path';
import type { RunEchoCli } from '../chat/echo-cli';
import { spawnUntil } from './spawn-until';

/** 同梱の CLI（gnosis-echo）の実体。開発起動ではワークスペースの dist */
export function cliEntry(): string {
  const appPath = app.getAppPath(); // dev: <repo>/apps/desktop
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'runner', 'cli.cjs')]
    : [path.resolve(appPath, '../../packages/cli/dist/bin.js')];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

const LIMIT_MS = 5 * 60_000;
/** テストの実行・探検など、人の手待ちも含めて長くかかるもの */
const LONG_LIMIT_MS = 60 * 60_000;

/** 同梱の CLI を root（テスト先のフォルダ）で走らせ、このアプリ自身につなぐ */
export function echoCliIn(root: string): RunEchoCli {
  return (args, opts) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...runnerEnv(),
      ELECTRON_RUN_AS_NODE: '1',
      GNOSIS_ECHO_USER_DATA: app.getPath('userData'),
      GNOSIS_ECHO_APP: String(process.pid),
      ECHO_MAIL_APP_PID: String(process.pid),
      GNOSIS_ECHO_CALLER: 'echo',
    };
    for (const k of ['NODE_OPTIONS', 'NODE_REPL_EXTERNAL_MODULE', 'GNOSIS_ECHO_PARENT_APPS_DIR']) delete env[k];
    return spawnUntil(process.execPath, [cliEntry(), ...args], { cwd: root, env, stdin: opts.stdin, stopped: opts.stopped, limitMs: opts.long ? LONG_LIMIT_MS : LIMIT_MS });
  };
}
