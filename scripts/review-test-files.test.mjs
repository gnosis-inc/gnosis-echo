// レビューの設定の testFiles（CI が回すテストの型、#1134）が、実際に CI が回すテストと合っているか。
// 画面では起こせない変わることは、testFiles に合うテストを根拠に「できた」になるので、
// CI が回さないファイルを testFiles が含む（回らないテストで通る）・CI が回すファイルを含まない（根拠にできず止まる）のどちらも、ここで気づく。
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../packages/code-review/src/config.mjs';
import { matchesAny } from '../packages/code-review/src/screen.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(root, f), 'utf8');
const tracked = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);

/** 文の中の node --test "<型>" の型（引用符のあるものだけ。シェルに展開させず node が型として読む） */
const nodeTestGlobs = (text) => [...text.matchAll(/node(?:\s+--[\w-]+)*\s+--test\s+((?:"[^"]+"\s*)+)/g)].flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((g) => g[1]));

/** CI が回すテストの型（リポジトリからの相対）: scripts/ci.mjs、各ワークスペースの npm test、そこから呼ぶ scripts/*.mjs */
function ciGlobs() {
  const globs = nodeTestGlobs(read('scripts/ci.mjs'));
  // Windows の npm は npm.cmd なので、execFileSync で直接は起こせない（ENOENT）。scripts/ci.mjs と同じくシェル経由で。場所は / にそろえる
  const locations = JSON.parse(execSync('npm query .workspace', { cwd: root, encoding: 'utf8' })).map((w) => w.location.replace(/\\/g, '/'));
  for (const loc of locations) {
    const script = JSON.parse(read(`${loc}/package.json`)).scripts?.test;
    if (!script) continue;
    const called = [...script.matchAll(/node\s+(scripts\/[\w.-]+\.mjs)/g)].map((m) => read(`${loc}/${m[1]}`)).join('\n');
    // 引用符の無い型（node --test test/*.test.mjs）も、npm test の行では拾う
    const bare = [...script.matchAll(/--test\s+([^\s"&|;]+\*[^\s"&|;]*)/g)].map((m) => m[1]);
    for (const g of [...nodeTestGlobs(script), ...bare, ...nodeTestGlobs(called)]) globs.push(`${loc}/${g}`);
  }
  return [...new Set(globs)];
}

test('testFiles に合うファイルは、どれも CI が回すテスト（回らないテストを根拠にさせない）', () => {
  const { testFiles } = parseConfig(read('docs/review/config.yaml'));
  const ci = ciGlobs();
  assert.ok(testFiles.length > 0);
  const notRun = tracked.filter((f) => matchesAny(f, testFiles) && !matchesAny(f, ci));
  assert.deepEqual(notRun, [], `CI が回さないのに testFiles に合う: ${notRun.join(', ')}（CI の型: ${ci.join(' ')}）`);
});

test('CI が回すテストは、どれも testFiles に合う（根拠にできず止まらない）', () => {
  const { testFiles } = parseConfig(read('docs/review/config.yaml'));
  const ci = ciGlobs();
  const missing = tracked.filter((f) => matchesAny(f, ci) && !matchesAny(f, testFiles));
  assert.deepEqual(missing, [], `CI が回すのに testFiles に無い: ${missing.join(', ')}`);
});
