// 画面の文言の英語化（lib/i18n.ts）。描画のソースを読み、t('…') の日本語がすべて辞書にあること、
// 辞書に使われていない見出しが無いこと、t で包まれていない日本語が残っていないことを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { transformSync } from 'esbuild';
import { PARTS, setLang, t } from '../out-test/i18n.js';

const ROOT = 'src/renderer/src';
const JA = /[　-ヿ㐀-鿿＀-￯]/;

/**
 * 日本語のままでよいもの（画面に出さない・日本語の入力を読むための文字列）。ファイルごとに、その文字列を含む断片を書く
 */
const ALLOW = {
  // 言語の選択肢は、その言語の名前で出す
  'App.tsx': ['"日本語"'],
  // main が残した答え（会話の止め方）との比べ合わせ
  'Chat.tsx': ['=== "止めた"'],
  // core の file-text が返す日本語の理由をそのまま出すかの見分けと、日本語の文の中の URL の終わり
  'lib/attachments.ts': ['/^(中身を|パスワード)/', '「」『』（）、。'],
  // core が付けた日本語の画面名・手の名前を読み分ける
  'lib/map-layout.ts': ['/^「(.+)」を押した(?:状態|ダイアログ|メニュー)(?:（(.+)）)?$/', '/^「(.+)」を押す$/'],
  // 検索でカタカナをひらがなに寄せる
  'lib/search.ts': ['/[ァ-ヶ]/g'],
  // 担当・ラベルの入力を日本語の読点でも区切る
  'lib/tasks.ts': ['/[,、]/'],
};

function sources(dir = ROOT) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (p !== path.join(ROOT, 'i18n')) out.push(...sources(p));
    } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') && p !== path.join(ROOT, 'lib/i18n.ts')) out.push(p);
  }
  return out;
}

/** コメントを落とした JS（文字列は "…" か `…` にそろう） */
const compile = (file) =>
  transformSync(readFileSync(file, 'utf8'), { loader: file.endsWith('x') ? 'tsx' : 'ts', charset: 'utf8', jsx: 'transform' }).code;

const LIT = String.raw`("(?:[^"\\\n]|\\.)*"|\x27(?:[^\x27\\\n]|\\.)*\x27|\x60(?:[^\x60\\$]|\\.)*\x60)`;
// t("…") と tc("場所", "…")。tc の見出しは '…#場所'
const T_CALL = new RegExp(String.raw`\bt\(\s*${LIT}|\btc\(\s*${LIT}\s*,\s*${LIT}`, 'g');
// '…' と `…` も "…" に直して JSON として読む（\n などのエスケープをそのまま解く）
const unquote = (lit) =>
  lit[0] === '"' ? JSON.parse(lit) : JSON.parse(`"${lit.slice(1, -1).replace(/\\(['`])/g, '$1').replace(/(^|[^\\])((?:\\\\)*)"/g, '$1$2\\"').replace(/\n/g, '\\n')}"`);
const keyOf = (m) => (m[1] !== undefined ? unquote(m[1]) : `${unquote(m[3])}#${unquote(m[2])}`);

const files = sources().map((file) => ({ file, code: compile(file) }));
const used = new Set(files.flatMap(({ code }) => [...code.matchAll(T_CALL)].map(keyOf)));
const EN = Object.assign({}, ...Object.values(PARTS));

test('t で包んだ日本語はすべて英語の辞書にある', () => {
  const missing = [...used].filter((ja) => !(ja in EN));
  assert.deepEqual(missing, []);
});

test('辞書に、画面で使っていない見出しが無い（日本語を変えたら見出しも変える）', () => {
  const unused = Object.keys(EN).filter((ja) => !used.has(ja));
  assert.deepEqual(unused, []);
});

test('辞書のファイルどうしで同じ見出しに違う英語を当てていない', () => {
  const seen = new Map();
  const clash = [];
  for (const [part, dict] of Object.entries(PARTS)) {
    for (const [ja, en] of Object.entries(dict)) {
      const prev = seen.get(ja);
      if (prev && prev.en !== en) clash.push(`${ja}: ${prev.part}「${prev.en}」/ ${part}「${en}」`);
      else seen.set(ja, { part, en });
    }
  }
  assert.deepEqual(clash, []);
});

test('英語の値の差し込み {名前} が日本語と同じ', () => {
  const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  const bad = Object.entries(EN).filter(([ja, en]) => names(ja) !== names(en)).map(([ja, en]) => `${ja} → ${en}`);
  assert.deepEqual(bad, []);
});

test('英語の値に日本語が残っていない', () => {
  assert.deepEqual(Object.entries(EN).filter(([, en]) => JA.test(en)).map(([ja]) => ja), []);
});

test('t で包まれていない日本語が画面のソースに残っていない', () => {
  const left = [];
  for (const { file, code } of files) {
    // ALLOW の鍵と比べるので、Windows でも / 区切りに
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    // esbuild は JSX の中の一部のコメントを残すので、ここでも落とす
    let rest = code
      .replace(T_CALL, 't(""')
      .replace(/keywords: \[[^\]]*\]/g, 'keywords: []')
      .replace(/\/\*(?!\s*[@#]__PURE__)[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const frag of ALLOW[rel] ?? []) rest = rest.split(frag).join('');
    for (const line of rest.split('\n')) if (JA.test(line)) left.push(`${rel}: ${line.trim().slice(0, 120)}`);
  }
  assert.deepEqual(left, []);
});

test('t: 英語のときは辞書を引き、無ければ日本語のまま。{名前} を差し込む', () => {
  setLang('en');
  assert.equal(t('保存'), EN['保存']);
  assert.equal(t('辞書に無い文 {n}', { n: 3 }), '辞書に無い文 3');
  setLang('ja');
  assert.equal(t('保存'), '保存');
});
