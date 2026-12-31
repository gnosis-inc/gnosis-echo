// テスト先を開くブラウザの窓を echo の外に出さない決まりの検査。
// ソースを読み、ブラウザを立てる所が全部 `headless: true`（そのままの書き方）かを見る。変数や条件で渡すのも落とす（窓を出せる道が残るため）。
// テスト先が Electron のアプリのとき（_electron.launch）は、そのアプリ自身の窓なので見ない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** コメントを空白にする（行の数は変えない）。文字列の中の // は URL くらいなので、直前が : なら残す */
const uncomment = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

/** ( から対になる ) までの中身 */
function argsAt(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

/** 窓を出しうる所。行番号つき */
export function windowed(source) {
  const src = uncomment(source);
  const line = (i) => src.slice(0, i).split('\n').length;
  const found = [];
  for (const m of src.matchAll(/(\w+)?(?:\]|\))?\s*\.\s*(launch|launchPersistentContext|launchServer)\s*\(/g)) {
    if (m[1] === '_electron' || m[1] === 'electron') continue;
    if (!/\bheadless:\s*true\b(?!\s*[&|?=])/.test(argsAt(src, m.index + m[0].length - 1))) found.push(`${line(m.index)}: ${m[2]}( に headless: true がない`);
  }
  for (const m of src.matchAll(/\bheadless\b(?!:\s*true\s*[,})\n])/g)) found.push(`${line(m.index)}: headless が true と決まっていない`);
  for (const m of src.matchAll(/GNOSIS_ECHO_HEADED|--headed\b(?=['"`]?\s*[,)\]])|--no-startup-window|['"`]--window['"`]/g)) found.push(`${line(m.index)}: 窓を出す指定 ${m[0]}`);
  return found;
}

function* sources(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* sources(p);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(e.name) && !/\.test\.\w+$/.test(e.name) && !p.includes(`${path.sep}i18n${path.sep}`)) yield p;
  }
}

test('ブラウザを立てる所は全部 headless: true', () => {
  const roots = fs.readdirSync(path.join(repo, 'packages')).map((d) => path.join(repo, 'packages', d, 'src')).concat(path.join(repo, 'apps/desktop/src'));
  const bad = [];
  let launches = 0;
  for (const root of roots.filter((d) => fs.existsSync(d))) {
    for (const file of sources(root)) {
      const src = fs.readFileSync(file, 'utf8');
      launches += (src.match(/\.launch\(\{ headless: true/g) ?? []).length;
      for (const f of windowed(src)) bad.push(`${path.relative(repo, file)}:${f}`);
    }
  }
  assert.ok(launches >= 5, `ブラウザを立てる所を見つけられていない（${launches} か所）`);
  assert.deepEqual(bad, []);
});

test('窓を出せる書き方は見つける', () => {
  for (const src of [
    'await chromium.launch({ headless: false })',
    'await engines[config.browser].launch({ headless, timeout: 1 })',
    'await chromium.launch({ headless: !needsHuman })',
    'await chromium.launch({ headless: true && x })',
    'await chromium.launch()',
    'await firefox.launchPersistentContext(dir, { args: [] })',
    'const o = { headless: config.headed ? false : true };',
  ]) assert.notDeepEqual(windowed(src), [], src);
  assert.deepEqual(windowed("await chromium.launch({ headless: true, args: a(b) }); // headless: false\nawait _electron.launch({ args });"), []);
});
