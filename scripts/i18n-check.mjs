// 英語化の抜けを探す（main・core・ランナー・CLI のテストが使う。描画は apps/desktop/test/i18n.test.mjs）。
// ソースを esbuild でコメントを落とした JS にし、t('…') / tc('場所', '…') の日本語が辞書にあるか、
// 辞書に使われていない見出しが無いか、包まれていない日本語が残っていないかを返す。
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { transformSync } from 'esbuild';

const JA = /[　-ヿ㐀-鿿＀-￯]/;
const LIT = String.raw`("(?:[^"\\\n]|\\.)*"|\x27(?:[^\x27\\\n]|\\.)*\x27|\x60(?:[^\x60\\$]|\\.)*\x60)`;
const T_CALL = new RegExp(String.raw`\bt\(\s*${LIT}|\btc\(\s*${LIT}\s*,\s*${LIT}`, 'g');
// '…' と `…` も "…" に直して JSON として読む（\n などのエスケープをそのまま解く）
const unquote = (lit) =>
  lit[0] === '"' ? JSON.parse(lit) : JSON.parse(`"${lit.slice(1, -1).replace(/\\(['`])/g, '$1').replace(/(^|[^\\])((?:\\\\)*)"/g, '$1$2\\"').replace(/\n/g, '\\n')}"`);
const keyOf = (m) => (m[1] !== undefined ? unquote(m[1]) : `${unquote(m[3])}#${unquote(m[2])}`);

function sources(dir, skip) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (skip(p)) continue;
    if (e.isDirectory()) out.push(...sources(p, skip));
    else if (/\.tsx?$/.test(e.name) && !/\.(test|d)\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * roots: 調べるフォルダ。skip: 調べないフォルダ・ファイル（roots からの相対。辞書の i18n/ と i18n.ts は自動で外す）。
 * parts: そのパッケージの辞書（{ まとまり: { 日本語: 英語 } }）。shared: 引いてよいほかの辞書（core など。未使用は問わない）。
 * allow: 日本語のままでよい断片（{ 相対パス: [断片] }。'*' はファイルごと）。console.* の行は見ない。
 */
/** roots からの相対パス（Windows でも / 区切り。allow・skip の鍵と比べるため） */
const posixRel = (root, file) => path.relative(root, file).split(path.sep).join('/');

export function i18nProblems({ roots, skip = [], parts, shared = {}, allow = {} }) {
  const files = roots.flatMap((root) =>
    sources(root, (p) => {
      const rel = posixRel(root, p);
      return rel === 'i18n' || rel === 'i18n.ts' || skip.includes(rel);
    }).map((file) => ({ root, file })),
  );
  const compiled = files.map(({ root, file }) => ({
    rel: posixRel(root, file),
    code: transformSync(readFileSync(file, 'utf8'), { loader: file.endsWith('x') ? 'tsx' : 'ts', charset: 'utf8', jsx: 'transform' }).code,
  }));
  const used = new Set(compiled.flatMap(({ code }) => [...code.matchAll(T_CALL)].map(keyOf)));
  const own = Object.assign({}, ...Object.values(parts));
  const all = { ...Object.assign({}, ...Object.values(shared)), ...own };

  const seen = new Map();
  const clash = [];
  for (const [part, dict] of Object.entries({ ...shared, ...parts })) {
    for (const [ja, en] of Object.entries(dict)) {
      const prev = seen.get(ja);
      if (prev && prev.en !== en) clash.push(`${ja}: ${prev.part}「${prev.en}」/ ${part}「${en}」`);
      else seen.set(ja, { part, en });
    }
  }
  const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  const left = [];
  for (const { rel, code } of compiled) {
    let rest = code
      .replace(T_CALL, 't(""')
      .replace(/\/\*(?!\s*[@#]__PURE__)[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    if ((allow[rel] ?? []).includes('*')) continue;
    for (const frag of allow[rel] ?? []) rest = rest.split(frag).join('');
    for (const line of rest.split('\n')) if (JA.test(line) && !/\bconsole\.\w+\(/.test(line)) left.push(`${rel}: ${line.trim().slice(0, 140)}`);
  }
  return {
    missing: [...used].filter((ja) => !(ja in all) && !(ja.includes('#') && ja.slice(0, ja.lastIndexOf('#')) in all)),
    unused: Object.keys(own).filter((ja) => !used.has(ja)),
    clash,
    vars: Object.entries(own).filter(([ja, en]) => names(ja) !== names(en.toString())).map(([ja, en]) => `${ja} → ${en}`),
    japaneseInEnglish: Object.entries(own).filter(([, en]) => JA.test(en)).map(([ja]) => ja),
    left,
  };
}
