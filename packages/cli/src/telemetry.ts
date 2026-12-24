import fs from 'node:fs';
import path from 'node:path';
import { TELEMETRY_URL, appUserDataDir, cliCommandEvent, type TelemetrySettings } from '@gnosis-echo/core';
import { parseArgv } from './args';

const TIMEOUT_MS = 1500;

function readSettings(): TelemetrySettings | undefined {
  const file = path.join(appUserDataDir(), 'settings.json');
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { telemetry?: TelemetrySettings }).telemetry;
}

/** アプリ同梱の CLI か（Resources/runner/cli.cjs）。ソースから動かしているときは送らない */
function isBundled(): boolean {
  return path.basename(__filename) === 'cli.cjs' && path.basename(path.dirname(__filename)) === 'runner';
}

/** 同意した人のコマンドの種類を 1 件送る。何が起きても投げない */
export async function reportCliUsage(argv: string[]): Promise<void> {
  try {
    if (!isBundled()) return;
    const { command, positional } = parseArgv(argv);
    const event = cliCommandEvent(readSettings(), command, positional[0]);
    if (!event) return;
    await fetch(process.env.ECHO_TELEMETRY_URL || TELEMETRY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [event] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // 設定が読めない・届かない。CLI の動きは変えない
  }
}
