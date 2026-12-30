// electron-builder の入口（package.json の scripts はすべて --config でこれを指す）。
// 中身の定義は electron-builder.yml に置き、ここでは
// **環境変数で変わる部分（配信先・署名・公証）だけ**を足す。
//
//   ECHO_UPDATE_URL      自動更新の配信先（generic provider の URL）。あると app-update.yml と
//                        latest*.yml が出力され、アプリが更新を確認するようになる。無ければ更新確認なし
//   CSC_LINK / CSC_KEY_PASSWORD または CSC_NAME
//                        macOS: Developer ID Application 証明書(.p12 を base64)、または手元のキーチェーンにある
//                        証明書の名前（"GNOSIS, LIMITED LIABILITY COMPANY (YDVYGLKK89)"）。あると署名 +
//                        Hardened Runtime（dmg も署名する）。無ければ従来どおり未署名（identity: null）
//   APPLE_API_KEY（.p8 のパス）/ APPLE_API_KEY_ID / APPLE_API_ISSUER
//     または APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID
//                        macOS の公証（notarize）。署名ありのときだけ使う。公証の証明はアプリに staple される
//   ECHO_WIN_SIGN_ENDPOINT / ECHO_WIN_SIGN_ACCOUNT / ECHO_WIN_SIGN_PROFILE / ECHO_WIN_PUBLISHER
//                        Windows の署名（Azure の Artifact Signing。scripts/sign-win.cjs）。秘密ではない。
//                        ECHO_WIN_PUBLISHER は証明書の CN そのもの（自動更新がインストーラーの発行元と照合する）。
//                        Actions では Environment「release」の変数から渡る（.github/workflows/package.yml）
//   ECHO_EDITION=dev     開発版（gnosis-echo-dev）として作る。配布版と並べて入れられる（build-local.mjs の --edition dev）
//   ECHO_RELEASE=1       正式リリースの経路。配信先と、作る OS の署名（mac は公証も）が揃っていなければ失敗させる
//   ECHO_WIN_ALLOW_UNSIGNED=1  正式リリースでも Windows だけは未署名を許す（署名の審査が通るまでの逃げ道。0.1.0 はこれで出した。
//                        2026-12-18 から Actions で署名するので、リポジトリ変数からは消した。署名が止まったときの非常用）。
//                        未署名の版は publisherName を持たないので、後で署名した版への自動更新は発行元を照らさずに入る
//                        （秘密の設定漏れで、未署名の版を黙って配ってしまうのを防ぐ。Orca の
//                        verify-macos-release-env と同じ考え方）
//
// 秘密が一つも無い環境（開発機・fork・シークレット未設定の CI）では、今までと同じ未署名ビルドになる。
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');

const env = process.env;
const has = (...keys) => keys.every((k) => typeof env[k] === 'string' && env[k].trim() !== '');

const config = YAML.parse(fs.readFileSync(path.join(__dirname, 'electron-builder.yml'), 'utf8'));

// ---- 開発版（配布版と並べて入れる。packages/core/src/edition.ts） ----
// package.json の name は、Electron が userData の場所と safeStorage の鍵の名前を決めるもと。core の DEV_PACKAGE_NAME と揃える。
// 実行ファイルの名前は変えない（同梱のランチャーと「ソースから更新」が gnosis-echo で探す）
if (has('ECHO_EDITION') && env.ECHO_EDITION !== 'dev' && env.ECHO_EDITION !== 'release') throw new Error(`ECHO_EDITION は dev か release にしてください: ${env.ECHO_EDITION}`);
if (env.ECHO_EDITION === 'dev') {
  if (env.ECHO_RELEASE === '1' || has('ECHO_UPDATE_URL')) throw new Error('開発版（ECHO_EDITION=dev）は配れません。ECHO_RELEASE・ECHO_UPDATE_URL を外してください');
  config.appId = 'jp.gnosis.echo.dev';
  config.productName = 'gnosis-echo-dev';
  config.extraMetadata = { ...(config.extraMetadata ?? {}), name: '@gnosis-echo/desktop-dev' };
  config.executableName = 'gnosis-echo';
  config.mac.icon = 'build/dev/icon-mac.png';
  config.win.icon = 'build/dev/icon.png';
  config.extraResources.push({ from: 'resources/edition-dev', to: 'edition-dev' });
}

// ---- 別の OS 向けのビルド（scripts/package-for.mjs） ----
// 同梱ブラウザを vendor/ms-playwright 以外（対象 OS ごとの置き場）から取る
if (has('ECHO_BROWSERS_DIR')) {
  const entry = config.extraResources.find((r) => r.to === 'ms-playwright');
  entry.from = env.ECHO_BROWSERS_DIR;
}
// keyring の .node は対象 OS のものだけ入れる（今の OS 用も node_modules に入っているため）
if (has('ECHO_KEYRING_PACKAGE')) {
  const entry = config.extraResources.find((r) => r.to === 'runner/node_modules/@napi-rs');
  entry.filter = ['keyring/**', `${env.ECHO_KEYRING_PACKAGE}/**`];
}

// ---- 自動更新の配信先 ----
const updateUrl = env.ECHO_UPDATE_URL?.trim();
// http は手元での動作確認（localhost の簡易サーバー）だけ許す
if (updateUrl && !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(updateUrl)) {
  throw new Error(`ECHO_UPDATE_URL は https:// で始まる URL にしてください: ${updateUrl}`);
}
// 指定が無いときは null を明示する。省略すると electron-builder が git remote から
// GitHub provider を推測し、private リポジトリ向けの（読めない）app-update.yml を作ってしまう
config.publish = updateUrl ? [{ provider: 'generic', url: updateUrl }] : null;
// 版に pre-release の部分があっても（開発版 0.2.6-dev.20261216）フィードは latest*.yml の名前で作る。
// electron-builder の既定は dev-mac.yml のように版から名前を変えるが、置き場の名前（rc / dev）は upload-release.mjs の --channel が決める。
// アプリが見るチャンネルも app-update.yml ではなくアプリの設定（update-policy.ts の updateChannel）が決める
config.detectUpdateChannel = false;

// ---- 自動更新用の成果物 ----
// mac の自動更新(Squirrel.Mac)は zip で入れ替えるので dmg と一緒に作る（dmg は初回インストール用）。
// Windows で自動更新できるのは nsis 版だけ。portable 版の利用者にはダウンロードページを案内する
config.mac.target = [...new Set([...(config.mac.target ?? ['dmg']), 'zip'])];

// ---- macOS: 署名・Hardened Runtime・公証 ----
/** 個別に署名しない資料ファイルの拡張子（Mach-O になりえないものだけ） */
const SIGN_IGNORE_RE = String.raw`\.(pak|bcmap|dat|bin|pb|pfb|ttf|otf|icns|car|png|jpg|gif|webp|ico|wav|mp3|wasm|icc)$`;
const MACH_O_MAGIC = new Set([0xfeedface, 0xfeedfacf, 0xcafebabe, 0xcefaedfe, 0xcffaedfe, 0xbebafeca]);
/** dir の下で、re に当たるのに中身が Mach-O（単体・ユニバーサル）のファイル */
function machOFilesMatching(dir, re) {
  const found = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && re.test(full) && isMachO(full)) found.push(full);
    }
  };
  walk(dir);
  return found;
}
function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    return fs.readSync(fd, head, 0, 4, 0) === 4 && MACH_O_MAGIC.has(head.readUInt32BE(0));
  } finally {
    fs.closeSync(fd);
  }
}
const macSign = has('CSC_LINK') || has('CSC_NAME');
const macNotarize =
  has('APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID') ||
  has('APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER');
if (macSign) {
  delete config.mac.identity; // CSC_LINK の証明書で署名させる
  config.mac.hardenedRuntime = true;
  config.mac.gatekeeperAssess = false;
  config.mac.entitlements = 'build/entitlements.mac.plist';
  config.mac.entitlementsInherit = 'build/entitlements.mac.plist';
  config.mac.notarize = macNotarize;
  // 初回インストールの dmg も同じ証明書で署名する（中のアプリは公証済み・staple 済み）
  config.dmg = { ...(config.dmg ?? {}), sign: true };
  // 署名は実行ファイル・ライブラリ・バンドルだけに。electron-builder（@electron/osx-sign）は「バイナリに見えるファイル」を
  // 1 つずつ codesign にかけるので、Electron の locale.pak・pdfjs の cmaps（.bcmap）・同梱ブラウザの .dat/.bin など
  // 約 1,000 件が対象になり、署名だけで 5 分かかっていた（ソースから更新のたびに待たされる）。
  // 資料ファイルはそれを含むバンドルの署名（CodeResources の封印）で守られ、個別の署名は Gatekeeper・公証・Squirrel.Mac
  // のどれも見ないので、外しても検証・公証は通る。
  // 基準は「Mach-O（実行コード）になりえない拡張子か」。.node/.dylib/.so/拡張子なしは書かない。末尾の `$` を外さない・
  // フォルダ名（ms-playwright 等）を書かない（パス全体に当たるので、同梱 Chromium のバンドルごと署名を飛ばしてしまう）
  config.mac.signIgnore = [...(config.mac.signIgnore ?? []), SIGN_IGNORE_RE];
  // 番人: 上の一覧に当たるファイルに Mach-O が紛れていたら、署名の前に止める。公証ありの経路なら Apple が弾くが、
  // 手元の「署名だけ・公証なし」（build-local.mjs）の経路は黙って未署名のまま通ってしまうため
  config.afterPack = async (context) => {
    if (context.electronPlatformName !== 'darwin') return;
    const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    const bad = machOFilesMatching(app, new RegExp(SIGN_IGNORE_RE));
    if (bad.length > 0) {
      throw new Error(
        `署名から外す一覧（signIgnore）に実行コード（Mach-O）が当たっています。一覧から拡張子を外してください:\n  ${bad.join('\n  ')}`,
      );
    }
  };
}

// ---- Windows: 署名（Artifact Signing） ----
const WIN_SIGN_KEYS = ['ECHO_WIN_SIGN_ENDPOINT', 'ECHO_WIN_SIGN_ACCOUNT', 'ECHO_WIN_SIGN_PROFILE', 'ECHO_WIN_PUBLISHER'];
const winSign = has(...WIN_SIGN_KEYS);
// 一部だけのときは入れ忘れなので、黙って未署名にしない
if (!winSign && WIN_SIGN_KEYS.some((k) => has(k))) {
  throw new Error(`Windows の署名の変数が足りません: ${WIN_SIGN_KEYS.filter((k) => !has(k)).join(', ')}`);
}
if (winSign) {
  const { signFile } = require('./scripts/sign-win.cjs');
  const target = {
    endpoint: env.ECHO_WIN_SIGN_ENDPOINT.trim(),
    account: env.ECHO_WIN_SIGN_ACCOUNT.trim(),
    profile: env.ECHO_WIN_SIGN_PROFILE.trim(),
    publisher: env.ECHO_WIN_PUBLISHER.trim(),
  };
  config.win.signtoolOptions = {
    sign: (task) => signFile(task.path, target),
    signingHashAlgorithms: ['sha256'], // 既定は sha1 + sha256 で 1 ファイル 2 回呼ばれる
    publisherName: target.publisher, // app-update.yml に入り、更新時の照合に使われる
  };
}

// ---- 正式リリースの門番 ----
if (env.ECHO_RELEASE === '1') {
  const missing = [];
  if (!updateUrl) missing.push('ECHO_UPDATE_URL');
  // mac からも Windows・Linux 版を作るので、今の OS ではなく作る対象で見る
  const argv = process.argv;
  const named = (long, short) => argv.includes(long) || argv.includes(short);
  const anyNamed = named('--win', '-w') || named('--mac', '-m') || named('--linux', '-l');
  const targetsWin = named('--win', '-w') || (!anyNamed && process.platform === 'win32');
  const targetsMac = named('--mac', '-m') || (!anyNamed && process.platform === 'darwin');
  const winUnsignedOk = env.ECHO_WIN_ALLOW_UNSIGNED === '1';
  if (targetsWin && !winSign && winUnsignedOk) console.warn('[electron-builder.config] ECHO_WIN_ALLOW_UNSIGNED=1: Windows 版は未署名のまま正式リリースとして作ります（SmartScreen の警告が出ます）');
  if (targetsWin && !winSign && !winUnsignedOk) missing.push('ECHO_WIN_SIGN_ENDPOINT + ECHO_WIN_SIGN_ACCOUNT + ECHO_WIN_SIGN_PROFILE + ECHO_WIN_PUBLISHER');
  if (targetsMac) {
    if (!macSign) missing.push('CSC_LINK (+ CSC_KEY_PASSWORD) か CSC_NAME');
    if (!macNotarize) missing.push('APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER（か APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID）');
  }
  if (missing.length > 0) {
    throw new Error(
      `ECHO_RELEASE=1 ですが次が未設定です: ${missing.join(', ')}\n` +
        '未署名・更新なしのビルドで良ければ ECHO_RELEASE を外してください。',
    );
  }
}

console.log(
  `[electron-builder.config] update=${updateUrl ?? '(なし)'} macSign=${macSign} macNotarize=${macSign && macNotarize} winSign=${winSign}`,
);

module.exports = config;
