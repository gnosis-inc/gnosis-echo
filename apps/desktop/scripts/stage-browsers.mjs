// 同梱用ブラウザ（Chromium / headless shell / ffmpeg）を vendor/ms-playwright に用意する。
//
// なぜスクリプトにするか: 以前は package.json に
//   PLAYWRIGHT_BROWSERS_PATH="$PWD/vendor/..." playwright install chromium
// と書いていたが、この「環境変数を前置きする」書き方は POSIX シェル専用で、
// Windows の cmd / PowerShell では動かない（cmd は `PLAYWRIGHT_BROWSERS_PATH=...` を
// コマンド名だと解釈して失敗する）。Node から spawn すれば OS を問わない。
//
// 重要: Playwright のブラウザは **OS ごとに別物**。macOS で実行すれば mac 用、
// Windows で実行すれば Windows 用が入る（CI の windows ランナーで実行する）。
// 別の OS 向けを手元で作るときは scripts/package-for.mjs（make package-win）が別の置き場に用意する。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const browsersPath = path.join(desktopDir, 'vendor', 'ms-playwright');

console.log(`[stage:browsers] ${process.platform}/${process.arch} 向けのブラウザを用意します`);
console.log(`[stage:browsers] 出力先: ${browsersPath}`);

const result = spawnSync(
  process.execPath,
  [
    // ワークスペース直下の playwright CLI を直接叩く（npx を経由しない＝OS差が出ない）
    path.resolve(desktopDir, '../../node_modules/playwright/cli.js'),
    'install',
    'chromium',
  ],
  {
    cwd: desktopDir,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath },
    stdio: 'inherit',
  },
);

if (result.error) {
  console.error('[stage:browsers] 起動に失敗しました:', result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
