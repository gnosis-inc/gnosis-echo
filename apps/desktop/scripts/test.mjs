// desktop の純粋ロジック（src/renderer/src/lib）を out-test/ に出して node:test で走らせる。
// 型は tsc で確かめ、出力は esbuild で 1 ファイルずつ束ねる（lib が core の file-text を取り込むため）。
// out-test は ESM なので package.json を置いて "type": "module" にする。
import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';

execSync('npx tsc -p tsconfig.test.json', { stdio: 'inherit' });
rmSync('out-test', { recursive: true, force: true });
mkdirSync('out-test', { recursive: true });
const lib = 'src/renderer/src/lib';
buildSync({
  entryPoints: readdirSync(lib)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => path.join(lib, f)),
  outdir: 'out-test',
  bundle: true,
  format: 'esm',
  platform: 'node',
  alias: {
    '@gnosis-echo/core/file-text': path.resolve('../../packages/core/src/file-text.ts'),
    '@gnosis-echo/core/test-tags': path.resolve('../../packages/core/src/test-tags.ts'),
  },
  logLevel: 'warning',
});
writeFileSync('out-test/package.json', '{ "type": "module" }\n');
execSync('node --test "test/*.test.mjs"', { stdio: 'inherit' });
