// Linux 向けの CLI の配布物 gnosis-echo-cli-<版>-linux-x64.tar.gz（と .sha256）を packages/cli/release/ に作る。
// 別リポジトリの CI がソースをビルドせずに使うためのもの（#1070。使い方は apps/site/src/help/cli.md）。
//
//   npm run pack:linux -w @gnosis-echo/cli          # build と bundle も済ませてから作る
//   node packages/cli/scripts/pack-linux.mjs        # bundle 済みのときだけ
//
// 中身はアプリが Resources/runner/ に同梱している CLI と同じ組み合わせ（apps/desktop/electron-builder.yml の extraResources）:
// lib/ に cli.cjs・runner.cjs・node_modules（playwright・playwright-core・pdfjs-dist・@napi-rs/keyring）、bin/ に起動の sh、net/ に echo-net。
// Node とブラウザは入れない（CI は actions/setup-node と bin/install-browsers で入れる）。版はアプリと同じ（apps/desktop/package.json）。
// キーチェーンのネイティブ部品は作る機械の node_modules にある keyring-linux-x64-gnu だけを入れる。無ければ秘密は環境変数で渡す形になる
// （Package の Linux の回は ubuntu で作るので入る）。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const modules = path.join(repo, 'node_modules');
const version = JSON.parse(readFileSync(path.join(repo, 'apps/desktop/package.json'), 'utf8')).version;
const name = `gnosis-echo-cli-${version}-linux-x64`;
const outDir = path.join(repo, 'packages/cli/release');
const stage = path.join(outDir, name);

const need = (file, hint) => {
  if (!existsSync(file)) throw new Error(`[pack-linux] ${path.relative(repo, file)} がありません。${hint}`);
  return file;
};
const bundleHint = 'npm run pack:linux -w @gnosis-echo/cli（build と bundle も行う）で作ってください';

rmSync(stage, { recursive: true, force: true });
rmSync(path.join(outDir, `${name}.tar.gz`), { force: true });
mkdirSync(path.join(stage, 'lib/node_modules'), { recursive: true });

cpSync(need(path.join(repo, 'packages/cli/bundle/cli.cjs'), bundleHint), path.join(stage, 'lib/cli.cjs'));
cpSync(need(path.join(repo, 'packages/runner/bundle/runner.cjs'), bundleHint), path.join(stage, 'lib/runner.cjs'));
cpSync(path.join(here, '../standalone/bin'), path.join(stage, 'bin'), { recursive: true });
for (const f of ['LICENSE', 'NOTICE']) cpSync(path.join(repo, f), path.join(stage, f));
// echo-net（IP 制限のあるテスト先へ VPN で届ける中継口）。アプリの Resources/net と同じく、cli.cjs の 1 つ上の net/ に置く
mkdirSync(path.join(stage, 'net'), { recursive: true });
cpSync(need(path.join(repo, 'packages/net/bin/linux-x64/echo-net'), 'node packages/net/build.mjs linux-x64（Go が要る）で作ってください'), path.join(stage, 'net/echo-net'));
cpSync(path.join(repo, 'packages/net/bin/linux-x64/THIRD_PARTY_NOTICES.txt'), path.join(stage, 'net/THIRD_PARTY_NOTICES.txt'));

const copyModule = (mod, filter) => {
  const from = need(path.join(modules, mod), 'npm ci を先に実行してください');
  cpSync(from, path.join(stage, 'lib/node_modules', mod), {
    recursive: true,
    filter: filter ? (src) => src === from || filter(path.relative(from, src).split(path.sep).join('/')) : undefined,
  });
};
copyModule('playwright');
copyModule('playwright-core');
// PDF の文字を読むのに要るものだけ（electron-builder.yml と同じ）
const PDF_KEEP = ['package.json', 'LICENSE', 'legacy', 'legacy/build', 'legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs'];
// wasm・iccs はページを画像にするとき（runner/src/pdf-look.ts）の画像・色の読み手。PDF のスクリプト（quickjs）は入れない
copyModule('pdfjs-dist', (rel) => PDF_KEEP.includes(rel) || /^(cmaps|standard_fonts|iccs)(\/|$)/.test(rel) || rel === 'wasm' || /^wasm\/(LICENSE_(?!QUICKJS|PDFJS_QUICKJS)|jbig2|openjpeg|qcms)/.test(rel));
copyModule('@napi-rs/keyring');
const nativeKeyring = path.join(modules, '@napi-rs/keyring-linux-x64-gnu');
if (existsSync(nativeKeyring)) copyModule('@napi-rs/keyring-linux-x64-gnu');
else console.warn('[pack-linux] @napi-rs/keyring-linux-x64-gnu が無いので入れません（Linux 以外で作った。秘密は環境変数で渡す）');

writeFileSync(path.join(stage, 'VERSION'), `${version}\n`);

// macOS の tar が ._ のファイル（拡張属性）を混ぜないように COPYFILE_DISABLE
const tarball = path.join(outDir, `${name}.tar.gz`);
execFileSync('tar', ['-czf', tarball, '-C', outDir, name], { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } });
const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex');
// sha256sum -c でそのまま確かめられる形
writeFileSync(`${tarball}.sha256`, `${sha256}  ${name}.tar.gz\n`);
rmSync(stage, { recursive: true, force: true });
console.log(`[pack-linux] ${path.relative(repo, tarball)}（sha256 ${sha256}）`);
