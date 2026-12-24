import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { app, ipcMain } from 'electron';
import { cliEntry } from '../app/echo-cli-run';
import { t } from '../i18n.ts';

/**
 * 設定（アプリ）の「手元の CI」: この PC で CI のジョブを回す（packages/ci-host）の様子を見せ、止める・再開する。
 * 中身は同梱の CLI（`gnosis-echo ci ...`）をそのまま呼ぶ。決め方・設定・状態は CLI と 1 つにしておく
 * （定期の `ci tick` と、スリープ前の `ci handoff` は launchd・sleepwatcher から CLI が回す。画面は見るのと、
 * 止める・再開するだけで、ジョブの動きは変えない）。
 */

/** `ci status --json` の中身（画面で使う分だけ） */
export type CiHostStatus =
  | { configured: false; config: string }
  | {
      configured: true;
      config: string;
      jobs: number;
      code: 'handoff' | 'unreachable' | 'low-battery' | 'busy' | 'idle' | 'paused';
      host: { onAc: boolean; battery: number | null; sleepDisabled?: boolean; idleSeconds: number; reachable: boolean };
      runnerRunning: boolean;
      jobsRunning: boolean;
    }
  | { configured: true; config: string; error: string };

/**
 * Finder から開いたアプリの PATH は /usr/bin:/bin などだけで、Homebrew の docker・colima が見えない。
 * 見えないと CLI は「ジョブは走っていない」と読むので、よくある置き場を足す
 */
function cliPath(): string {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin'];
  const have = (process.env.PATH ?? '').split(':').filter(Boolean);
  return [...have, ...extra.filter((d) => !have.includes(d))].join(':');
}

/**
 * 設定の置き場を替える（--ci-host-config=<ファイル>。開発起動だけ）。echo-test/desktop が、使い捨ての userData の
 * 外に置いた試しの設定を読ませて、止める・再開するを画面で確かめる
 */
const configArg = !app.isPackaged ? process.argv.find((a) => a.startsWith('--ci-host-config='))?.slice('--ci-host-config='.length) : undefined;

function configPath(): string {
  return configArg ? path.resolve(configArg) : path.join(app.getPath('userData'), 'ci-host.yaml');
}

/**
 * 画面に出す失敗の理由。CLI の言葉だけを使い、手元の絶対パス（ホーム）は ~ に置き換える。
 * 時間切れなどで CLI が何も言わなかったときは、コマンドの中身（実行ファイルや設定のパス）を出さない
 */
function failure(stderr: string): string {
  const said = stderr.trim().split(os.homedir()).join('~');
  return said || t('gnosis-echo ci が答えませんでした');
}

/** 同梱の CLI で `gnosis-echo ci <args>` を走らせる。落ちたら stderr を理由にして投げる */
function ci(args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [cliEntry(), 'ci', ...args, '--config', configPath()],
      {
        // CLI がアプリと同じ置き場を見るように。開発版はアプリ名が違うので、ここで揃える
        env: { ...process.env, PATH: cliPath(), ELECTRON_RUN_AS_NODE: '1', GNOSIS_ECHO_PLAIN_NODE: '1', GNOSIS_ECHO_USER_DATA: app.getPath('userData') },
        timeout: timeoutMs,
        encoding: 'utf8',
        windowsHide: true,
      },
      (err, stdout, stderr) => (err ? reject(new Error(failure(stderr))) : resolve(stdout)),
    );
  });
}

export async function ciHostStatus(): Promise<CiHostStatus> {
  const config = configPath();
  if (!fs.existsSync(config)) return { configured: false, config };
  try {
    return { configured: true, config, ...(JSON.parse(await ci(['status', '--json'])) as object) } as CiHostStatus;
  } catch (e) {
    return { configured: true, config, error: e instanceof Error ? e.message : String(e) };
  }
}

export function registerCiHost(): void {
  ipcMain.handle('ciHost:status', () => ciHostStatus());
  ipcMain.handle('ciHost:pause', async (_e, minutes: number) => {
    await ci(['pause', String(Math.max(1, Math.round(Number(minutes) || 60)))]);
    return ciHostStatus();
  });
  ipcMain.handle('ciHost:resume', async () => {
    await ci(['resume']);
    return ciHostStatus();
  });
}
