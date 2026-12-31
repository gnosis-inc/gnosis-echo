// 試し用の版を TestFlight に送る（#1439）。
//   npm run testflight -w @gnosis-echo/mobile
// 要るもの（送る Mac に一度だけ）:
//   - 配布用の証明書と鍵（キーチェーン）と、アプリのプロファイル（~/Library/MobileDevice/Provisioning Profiles/）
//   - App Store Connect の API キー（~/.appstoreconnect/private_keys/AuthKey_<id>.p8。中身は読まない）
//   - ~/.config/gnosis-echo/testflight.json … { "team", "profile", "keyId", "issuer" }。配る人ごとの値なので、リポジトリには置かない
// ビルド番号は日時（毎回増える）。--no-upload を付けると、署名して書き出すところまでで止める
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const config = join(homedir(), '.config/gnosis-echo/testflight.json');
let own;
try { own = JSON.parse(readFileSync(config, 'utf8')); } catch { own = {}; }
const { team, profile, keyId, issuer } = own;
if (![team, profile, keyId, issuer].every(v => typeof v === 'string' && /^[\w .-]+$/.test(v))) {
  console.error(`${config} に team・profile・keyId・issuer を書いてください（形はこのファイルの頭）`);
  process.exit(1);
}
const upload = !process.argv.includes('--no-upload');
const keyPath = join(homedir(), '.appstoreconnect/private_keys', `AuthKey_${keyId}.p8`);
const d = new Date();
const two = (n) => String(n).padStart(2, '0');
const build = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}${two(d.getHours())}${two(d.getMinutes())}`;

const run = (cmd, args, cwd = here) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const work = mkdtempSync(join(tmpdir(), 'echo-testflight-'));
try {
  run('node', ['build.mjs']);
  run('npx', ['cap', 'sync', 'ios']);
  const archive = join(work, 'App.xcarchive');
  run('xcodebuild', ['-project', 'App.xcodeproj', '-scheme', 'App', '-configuration', 'Release',
    '-destination', 'generic/platform=iOS', '-archivePath', archive, 'archive',
    `CURRENT_PROJECT_VERSION=${build}`, `ECHO_TEAM=${team}`, `ECHO_PROFILE=${profile}`, '-quiet'], join(here, 'ios/App'));
  const options = join(work, 'export.plist');
  writeFileSync(options, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>${upload ? 'upload' : 'export'}</string>
<key>teamID</key><string>${team}</string>
<key>signingStyle</key><string>manual</string>
<key>provisioningProfiles</key><dict><key>com.gnosisecho.app</key><string>${profile}</string></dict>
<key>signingCertificate</key><string>Apple Distribution</string>
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
`);
  run('xcodebuild', ['-exportArchive', '-archivePath', archive, '-exportOptionsPlist', options,
    '-exportPath', join(work, 'out'), '-authenticationKeyPath', keyPath,
    '-authenticationKeyID', keyId, '-authenticationKeyIssuerID', issuer]);
  if (!upload) console.log(`署名して書き出せました（ビルド ${build}。送っていません）`);
  else console.log(`TestFlight に送りました（ビルド ${build}）。処理に 5〜15 分かかり、終わると TestFlight アプリに出ます`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
