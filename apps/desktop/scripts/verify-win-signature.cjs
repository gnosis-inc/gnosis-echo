// 署名した Windows 版を、入れた echo が更新を受け取るときと同じ方法で確かめる（Actions の Windows のランナーで、入れて起動した後に呼ぶ）。
//
//   node apps/desktop/scripts/verify-win-signature.cjs <インストール先> <exe>...
//
// 自動更新（electron-updater の NsisUpdater）は、落としたインストーラーの署名を PowerShell の Get-AuthenticodeSignature で読み、
// 署名者の名前を app-update.yml の publisherName と照らす。合わなければ更新を入れない。社名のカンマ（GNOSIS, LIMITED …）の読み違いや
// ECHO_WIN_PUBLISHER の書き違いがあると、その版から先の更新がすべて止まるので、配る前に同じ関数で確かめる。
// 違う名前では通らないことも確かめる（照合がいつも通ってしまう形になっていないか）。
// electron-updater の中のファイルを直接読んでいるので、electron-updater の版を上げたら、この確かめが動くかも一緒に見る。
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { verifySignature } = require('electron-updater/out/windowsExecutableCodeSignatureVerifier');

const logger = { info() {}, warn: (m) => console.warn(m), error: (m) => console.error(m) };

async function main() {
  const [installDir, ...files] = process.argv.slice(2);
  if (!installDir || files.length === 0) throw new Error('使い方: verify-win-signature.cjs <インストール先> <exe>...');
  const updateYml = path.join(installDir, 'resources', 'app-update.yml');
  if (!fs.existsSync(updateYml)) throw new Error(`app-update.yml がありません（配信先なしの版は更新しないので確かめられません）: ${updateYml}`);
  const names = [YAML.parse(fs.readFileSync(updateYml, 'utf8'))?.publisherName ?? []].flat().filter(Boolean);
  if (names.length === 0) throw new Error(`app-update.yml に publisherName がありません（署名した版のはず）: ${updateYml}`);
  console.log(`照らす発行元: ${names.join(' | ')}`);

  for (const file of [path.join(installDir, 'gnosis-echo.exe'), ...files]) {
    const full = path.resolve(file);
    const ng = await verifySignature(names, full, logger);
    if (ng !== null) throw new Error(`自動更新の照合が通りません: ${full}\n${ng}`);
    const other = await verifySignature(['Someone Else, Inc.'], full, logger);
    if (other === null) throw new Error(`違う発行元の名前でも照合が通ってしまいます: ${full}`);
    console.log(`照合 OK: ${full}`);
  }
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
