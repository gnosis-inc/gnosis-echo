// この checkout から、この PC 用のアプリ（フォルダ形式。mac はキーチェーンに gnosis の証明書があれば署名）を組み立てる。
//
//   npm run package:local -w @gnosis-echo/desktop -- --seed-from /Applications/gnosis-echo.app
//
// 依存のインストール → 同梱ブラウザの用意 → サンプルの用意 → パッケージ → 起動できるかの確認、までを 1 回で行う。
// アプリの「ソースから更新」（src/main/app/source-updater.ts）は、更新先のコミットに入っているこのファイルを呼ぶ。
// つまり **新しい版の作り方は新しい版のソースが決める**。古いアプリとの約束は次の 3 つだけなので、変えないこと:
//   - 引数 `--seed-from <今動いているアプリ>`
//   - 標準出力の `::step::<工程名>`（画面に出る）
//   - 最後の `::app::<出来上がったアプリの絶対パス>`
//
// --seed-from: 同梱ブラウザ（約 550MB）を、今動いているアプリから引き継ぐ（サンプルはリポジトリ内なので引き継がない）。
//   どちらもリポジトリに入っていない（.gitignore）。無ければブラウザはダウンロードし、サンプルは入らない。
// --edition dev|release: 開発版（gnosis-echo-dev。配布版と並べて入れられる）か配布版か。省くと --seed-from のアプリと同じ版、
//   それも無ければ release。「ソースから更新」はこの引数を渡さないので、開発版は開発版のまま・今までの版は今までの版のまま更新される。
// --skip-install: 依存のインストールを飛ばす（node_modules を自分で用意済みのとき）。
//
// npm ci の前に動くので、Node の組み込みモジュールだけで書く。
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(desktopDir, '../..');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const step = (label) => console.log(`::step::${label}`);
const fail = (message) => {
  console.error(`[build-local] ${message}`);
  process.exit(1);
};

/** 引き継ぎ元アプリの Resources（mac は .app/Contents/Resources、ほかは <フォルダ>/resources）。 */
function seedResources() {
  const seed = option('--seed-from');
  if (!seed) return null;
  const dir = [path.join(seed, 'Contents', 'Resources'), path.join(seed, 'resources')].find((d) => fs.existsSync(d));
  if (!dir) console.warn(`[build-local] --seed-from に Resources が見つかりません（引き継がずに続けます）: ${seed}`);
  return dir ?? null;
}

function run(cmd, args, opts = {}) {
  console.log(`[build-local] $ ${cmd} ${args.join(' ')}`);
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

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) fail(`Node.js 22.13 以上が要ります（今は ${process.versions.node}）`);

const seed = seedResources();
const edition = option('--edition') ?? (seed && fs.existsSync(path.join(seed, 'edition-dev')) ? 'dev' : 'release');
if (edition !== 'dev' && edition !== 'release') fail(`--edition は dev か release です: ${edition}`);
console.log(`[build-local] 版: ${edition === 'dev' ? '開発版（gnosis-echo-dev）' : '配布版（gnosis-echo）'}`);

// ---- 依存 ----
// lockfile が前回インストールしたときと同じなら飛ばす（印は node_modules の中に置くので、消されたら入れ直す）
const lockHash = createHash('sha256').update(fs.readFileSync(path.join(repoRoot, 'package-lock.json'))).digest('hex');
const stamp = path.join(repoRoot, 'node_modules', '.echo-lock-sha256');
const installed = fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === lockHash;
if (flag('--skip-install') || installed) {
  console.log('[build-local] 依存は入っています（lockfile が前回と同じ）');
} else {
  step('依存を入れています');
  run('npm', ['ci', '--no-audit', '--no-fund']);
  fs.writeFileSync(stamp, `${lockHash}\n`);
}

// ---- 同梱ブラウザ ----
step('同梱ブラウザを用意しています');
const vendor = path.join(desktopDir, 'vendor', 'ms-playwright');
if (!fs.existsSync(vendor) && seed && fs.existsSync(path.join(seed, 'ms-playwright'))) {
  // 版が合っていれば下の stage-browsers は何もダウンロードしない
  fs.cpSync(path.join(seed, 'ms-playwright'), vendor, { recursive: true, verbatimSymlinks: true });
}
run(process.execPath, [path.join(desktopDir, 'scripts', 'stage-browsers.mjs')]);
pruneBrowsers();

/** この版の Playwright が使わない版のブラウザを消す（残すと 1 版あたり数百 MB がアプリに入る）。 */
function pruneBrowsers() {
  let listing;
  try {
    listing = execFileSync(
      process.execPath,
      [path.join(repoRoot, 'node_modules', 'playwright', 'cli.js'), 'install', '--dry-run', 'chromium'],
      { cwd: desktopDir, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: vendor }, encoding: 'utf8' },
    );
  } catch {
    return; // 一覧が取れなければ消さない
  }
  const keep = new Set([...listing.matchAll(/^\s*Install location:\s*(.+)$/gm)].map((m) => path.basename(m[1].trim())));
  if (keep.size === 0) return;
  for (const entry of fs.readdirSync(vendor, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || keep.has(entry.name)) continue;
    console.log(`[build-local] 使わないブラウザを消します: ${entry.name}`);
    fs.rmSync(path.join(vendor, entry.name), { recursive: true, force: true });
  }
}

// ---- パッケージ ----
step('アプリを組み立てています');
const release = path.join(desktopDir, 'release');
// 前回の出力が残っていると、失敗しても古いアプリを「出来上がり」と取り違える
for (const entry of fs.existsSync(release) ? fs.readdirSync(release) : []) {
  if (/^(mac|win|linux)/.test(entry)) fs.rmSync(path.join(release, entry), { recursive: true, force: true });
}
const env = { ...process.env, ECHO_EDITION: edition };
// 手元用のビルド。配信先や正式リリースの指定・公証は持ち込まない
delete env.ECHO_UPDATE_URL;
delete env.ECHO_RELEASE;
for (const k of ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'ECHO_WIN_SIGN_ENDPOINT', 'ECHO_WIN_SIGN_ACCOUNT', 'ECHO_WIN_SIGN_PROFILE', 'ECHO_WIN_PUBLISHER']) delete env[k];
// mac: この PC のキーチェーンに gnosis の Developer ID の証明書があれば署名する（公証はしない。手元で作った版には
// ダウンロードの印が付かないので要らない）。版をまたいで署名が同じなら、キーチェーンの許可（ログイン状態の暗号の鍵・
// テスト用の秘密）を更新のたびに聞かれない。証明書が無い PC（fork・ほかの開発者）は今までどおり未署名
if (process.platform === 'darwin' && !env.CSC_LINK && !env.CSC_NAME) {
  const identity = gnosisIdentity();
  if (identity) {
    env.CSC_NAME = identity;
    console.log(`[build-local] 署名します: ${identity}`);
  }
}
run('npm', ['run', 'package:dir', '-w', '@gnosis-echo/desktop'], { env });

// ---- 確認 ----
step('出来上がりを確かめています');
const built = findApp();
if (!built) fail(`出来上がったアプリが ${release} に見つかりません`);
// 署名が壊れている・実行ファイルが欠けている、といった「起動すらしない」版を入れ替える前に弾く
const probe = spawnSync(built.exe, ['-e', 'process.stdout.write(process.versions.electron)'], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
  timeout: 60_000,
});
if (probe.status !== 0 || !/^\d+\./.test(probe.stdout ?? '')) {
  fail(`出来上がったアプリを起動できませんでした: ${(probe.stderr || probe.error?.message || '').trim().slice(0, 300)}`);
}
console.log(`[build-local] Electron ${probe.stdout}`);
// 同梱ブラウザが入っているかも確かめる。electron-builder は from が無い・filter が合わないと黙って何も入れないので、
// ここで弾かないと入れ替えたあとの試し走り・記録・実行が全部「Executable doesn't exist」で落ちる
const bundled = path.join(built.resources, 'ms-playwright');
const expected = fs.existsSync(vendor)
  ? fs.readdirSync(vendor, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name)
  : [];
const missing = expected.filter((name) => {
  const dir = path.join(bundled, name);
  return !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;
});
if (expected.length === 0) fail(`同梱ブラウザが用意できていません（${vendor} が空）`);
if (missing.length > 0) fail(`出来上がったアプリに同梱ブラウザが入っていません（${bundled}）: ${missing.join(', ')}`);
console.log(`[build-local] 同梱ブラウザ ${expected.join(', ')}`);
console.log(`::app::${built.app}`);

/** キーチェーンにある gnosis（チーム ID YDVYGLKK89）の Developer ID Application 証明書の名前。無ければ null */
function gnosisIdentity() {
  const r = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  const m = /"Developer ID Application: (.+ \(YDVYGLKK89\))"/.exec(r.stdout ?? '');
  return m ? m[1] : null;
}

function findApp() {
  if (!fs.existsSync(release)) return null;
  for (const dir of fs.readdirSync(release)) {
    const full = path.join(release, dir);
    if (process.platform === 'darwin' && dir.startsWith('mac')) {
      const name = fs.readdirSync(full).find((f) => f.endsWith('.app'));
      if (name) {
        const app = path.join(full, name);
        return { app, exe: path.join(app, 'Contents', 'MacOS', 'gnosis-echo'), resources: path.join(app, 'Contents', 'Resources') };
      }
    }
    if (process.platform === 'win32' && dir === 'win-unpacked') {
      const name = fs.readdirSync(full).find((f) => f.endsWith('.exe'));
      if (name) return { app: full, exe: path.join(full, name), resources: path.join(full, 'resources') };
    }
    if (process.platform === 'linux' && dir === 'linux-unpacked') {
      const exe = path.join(full, 'gnosis-echo');
      if (fs.existsSync(exe)) return { app: full, exe, resources: path.join(full, 'resources') };
    }
  }
  return null;
}
