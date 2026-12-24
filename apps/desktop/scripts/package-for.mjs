// 指定した OS 向けの配布パッケージを、今の PC で作る（Windows 版は mac からも作れる）。
//
//   node apps/desktop/scripts/package-for.mjs win   # release/ に インストーラ(.exe) と portable(.exe)。x64
//   node apps/desktop/scripts/package-for.mjs mac   # release/ に .dmg と .zip（mac でだけ作れる）
//   node apps/desktop/scripts/package-for.mjs linux # release/ に .AppImage。x64
//   2 つ目の引数で CPU を変えられる（例: linux arm64）
//
// ルートの Makefile（make package-win / make package-mac）から呼ぶ。CI が止まっていても人に渡す版を作るため。
//
// 別の OS 向けに作るときに要るのは、その OS 用の「同梱ブラウザ」と「keyring の .node」の 2 つだけ
// （noble の prebuilds は win32 も元から入っている。exe の資源の書き換えは electron-builder が wine 無しで行う）:
//   - ブラウザは PLAYWRIGHT_HOST_PLATFORM_OVERRIDE でその OS 用を落とせる。OS ごとに
//     vendor/ms-playwright-<対象> に分けて置き、ECHO_BROWSERS_DIR で electron-builder.config.cjs に渡す
//     （vendor/ms-playwright は CI と package:local が使うので触らない）
//   - keyring は npm が今の OS 用しか入れないので、対象の OS 用を npm pack で取ってきて node_modules に置く
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(desktopDir, '../..');

const TARGETS = {
  // playwright: CPU ごとの PLAYWRIGHT_HOST_PLATFORM_OVERRIDE の値（今の OS と同じなら指定しない）
  win: { platform: 'win32', arch: 'x64', playwright: { x64: 'win64' }, script: 'package:win' },
  mac: { platform: 'darwin', arch: process.arch, playwright: {}, script: 'package:mac' },
  linux: {
    platform: 'linux',
    arch: 'x64',
    playwright: { x64: 'ubuntu24.04-x64', arm64: 'ubuntu24.04-arm64' },
    script: 'package:linux',
  },
};

const name = process.argv[2];
const fail = (message) => {
  console.error(`[package-for] ${message}`);
  process.exit(1);
};
if (!TARGETS[name]) fail(`対象は ${Object.keys(TARGETS).join(' / ')} のどれかです: ${name ?? '(なし)'}`);
const target = { ...TARGETS[name], arch: process.argv[3] ?? TARGETS[name].arch };
if (target.platform !== 'darwin' && !target.playwright[target.arch]) fail(`${name} の ${target.arch} 版は作れません`);
if (target.platform === 'darwin' && process.platform !== 'darwin') fail('mac 版は mac でしか作れません');

function run(cmd, args, opts = {}) {
  console.log(`[package-for] $ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    // Windows の npm は npm.cmd なのでシェル経由にする
    shell: process.platform === 'win32' && cmd === 'npm',
    ...opts,
  });
  if (r.error) fail(`${cmd} を起動できませんでした: ${r.error.message}`);
  if (r.status !== 0) fail(`${cmd} ${args[0] ?? ''} が失敗しました（終了コード ${r.status}）`);
}

if (!fs.existsSync(path.join(repoRoot, 'node_modules', 'playwright'))) run('npm', ['ci', '--no-audit', '--no-fund']);

// ---- 同梱ブラウザ ----
const browsers = path.join(desktopDir, 'vendor', `ms-playwright-${name}-${target.arch}`);
const playwrightCli = path.join(repoRoot, 'node_modules', 'playwright', 'cli.js');
const browserEnv = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers };
if (target.platform !== process.platform || target.arch !== process.arch) {
  browserEnv.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = target.playwright[target.arch];
}
console.log(`[package-for] ${name}/${target.arch} 向けのブラウザを用意します: ${browsers}`);
run(process.execPath, [playwrightCli, 'install', 'chromium'], { cwd: desktopDir, env: browserEnv });

// playwright を上げると前の版のブラウザが残り、そのままアプリに入ってしまうので消す
const listing = execFileSync(process.execPath, [playwrightCli, 'install', '--dry-run', 'chromium'], {
  cwd: desktopDir,
  env: browserEnv,
  encoding: 'utf8',
});
const keep = new Set([...listing.matchAll(/^\s*Install location:\s*(.+)$/gm)].map((m) => path.basename(m[1].trim())));
if (keep.size > 0) {
  for (const entry of fs.readdirSync(browsers, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || keep.has(entry.name)) continue;
    console.log(`[package-for] 使わないブラウザを消します: ${entry.name}`);
    fs.rmSync(path.join(browsers, entry.name), { recursive: true, force: true });
  }
}

// ---- keyring の .node ----
const keyringRoot = path.join(repoRoot, 'node_modules', '@napi-rs', 'keyring');
const keyringVersion = JSON.parse(fs.readFileSync(path.join(keyringRoot, 'package.json'), 'utf8')).version;
const keyringPkg = `keyring-${target.platform}-${target.arch}${{ win32: '-msvc', linux: '-gnu' }[target.platform] ?? ''}`;
const keyringDir = path.join(repoRoot, 'node_modules', '@napi-rs', keyringPkg);
const installedVersion = fs.existsSync(path.join(keyringDir, 'package.json'))
  ? JSON.parse(fs.readFileSync(path.join(keyringDir, 'package.json'), 'utf8')).version
  : null;
if (installedVersion !== keyringVersion) {
  console.log(`[package-for] @napi-rs/${keyringPkg}@${keyringVersion} を取ってきます`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-keyring-'));
  try {
    run('npm', ['pack', `@napi-rs/${keyringPkg}@${keyringVersion}`, '--silent'], { cwd: tmp });
    const tgz = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'));
    if (!tgz) fail(`@napi-rs/${keyringPkg} を取れませんでした`);
    run('tar', ['xzf', tgz], { cwd: tmp });
    fs.rmSync(keyringDir, { recursive: true, force: true });
    fs.cpSync(path.join(tmp, 'package'), keyringDir, { recursive: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- パッケージ ----
run('npm', ['run', target.script, '-w', '@gnosis-echo/desktop', '--', `--${target.arch}`, '--publish', 'never'], {
  env: { ...process.env, ECHO_BROWSERS_DIR: browsers, ECHO_KEYRING_PACKAGE: keyringPkg },
});
if (target.platform === 'darwin') {
  const { notarizeDmgs } = await import('./notarize-dmg.mjs');
  notarizeDmgs(path.join(desktopDir, 'release'));
}
console.log(`[package-for] できました: ${path.join(desktopDir, 'release')}`);
