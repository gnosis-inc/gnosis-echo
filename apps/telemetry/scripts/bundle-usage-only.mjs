// #944: 稼働版の入口を維持し、利用状況の許可リストだけ更新する。
// クラッシュ報告など未反映の変更を一緒に公開しない。
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';

const output = process.argv[2] ? path.resolve(process.argv[2]) : fileURLToPath(new URL('../dist/usage-only.js', import.meta.url));
const manifestFile = process.argv[2] ? `${output}.json` : fileURLToPath(new URL('../dist/usage-only.json', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = 'b15b12dd5c795288afb3ec53aa565cd22b712d47';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// shallow checkout でも検査できるよう旧入口を同梱。元の内容との一致はハッシュで固定。
const entry = readFileSync(new URL('../src/usage-only.mjs', import.meta.url), 'utf8');
if (sha256(entry) !== 'c5b138c1adab415a263a509fa7844877b404812516f03ac2fd9a8ee79ab1d1db') {
  throw new Error('usage-only entry differs from production');
}
// 入口だけ古くても検査側で別機能を公開していないことを保証する。
if (sha256(readFileSync(new URL('../src/intake.mjs', import.meta.url))) !== '4500722d1c5685668148b72148f2370d8ed9dd53c19c0b08d34de6b4d26a823d') {
  throw new Error('intake changed since production; review the deployment scope first');
}
await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  stdin: { contents: entry, resolveDir: fileURLToPath(new URL('../src', import.meta.url)), sourcefile: 'usage-only.mjs' },
  bundle: true, platform: 'node', target: 'node22', format: 'cjs',
  outfile: output,
});
const manifest = {
  base, source: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  validatorSha256: sha256(readFileSync(new URL('../../../packages/core/dist/telemetry.js', import.meta.url))),
  bundleSha256: sha256(readFileSync(output)),
};
writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(manifest);
