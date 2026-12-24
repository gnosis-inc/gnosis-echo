// ファイルの文字の取り出し（ダウンロードの確認・AI の添付資料で共用）のテスト。
// Office 2007 以降（xlsx / docx / pptx）の細かい形は desktop の attachments.test.mjs で見ている。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { extractFileText, htmlText, rtfText } from '../dist/index.js';

const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name)));
const read = (name, opts) => extractFileText(fixture(name), { name, ...opts });

test('Excel 97-2003（.xls）: シートごとのタブ区切り。日付の書式は日付に、数は数のまま', async () => {
  const r = await read('sample.xls');
  assert.equal(r.kind, 'xls');
  const lines = r.text.split('\n');
  assert.equal(lines[0], '## シート「売上」');
  assert.equal(lines[1], '店舗\t売上\t日付\t率');
  assert.equal(lines[2], '渋谷店\t1200\t2026-10-01\t0.25');
  assert.equal(lines[3], '新宿店\t98765\t\t-3.5');
  assert.match(r.text, /行39\t390\t39\t78/);
  assert.match(r.text, /## シート「メモ」\n備考 & <注意>/);
});

test('Word 97-2003（.doc）: 段落は改行、表はタブ区切り', async () => {
  const r = await read('sample.doc');
  assert.equal(r.kind, 'doc');
  assert.equal(r.text, '月次報告\n渋谷店の売上は 1200 円です。\n店舗\t売上\n新宿店\t98765');
});

test('PowerPoint 97-2003（.ppt）: スライドの文字。マスターのひな形は入れない', async () => {
  const r = await read('sample.ppt');
  assert.equal(r.kind, 'ppt');
  assert.match(r.text, /Hello, World!!!/);
  assert.match(r.text, /This is Times New Roman/);
  assert.doesNotMatch(r.text, /Click to edit Master/);
});

test('OpenDocument（.odt / .ods / .odp）', async () => {
  assert.deepEqual(await read('sample.odt'), { kind: 'odt', text: '月次報告\n渋谷店の売上は 1200 円です。\n店舗\t売上\n新宿店\t98765' });
  assert.deepEqual(await read('sample.ods'), { kind: 'ods', text: '## シート「売上」\n店舗\t売上\n渋谷店\t1200' });
  assert.deepEqual(await read('sample.odp'), { kind: 'odp', text: '## スライド 1\n月次報告\n渋谷店 1200' });
});

test('RTF: 書式を捨てて本文だけ（\\uN・Shift_JIS の \\\'hh・行末の \\ の段落）', async () => {
  const r = await read('sample.rtf');
  assert.equal(r.kind, 'rtf');
  assert.equal(r.text, '月次報告\n渋谷店の売上は 1200 円です。\n店舗\t売上\n新宿店\t98765');
  // 渋谷店 を Shift_JIS のバイトで。フォント表は本文ではない
  assert.equal(rtfText("{\\rtf1\\ansi\\ansicpg932{\\fonttbl\\f0 MS;}\\'8f\\'61\\'92\\'4a\\'93\\'58\\par a\\cell b\\cell\\row}"), '渋谷店\na\tb');
  // \uN の後ろの代わりの文字（? など）は読み飛ばす
  assert.equal(rtfText('{\\rtf1\\uc1\\u28171?\\u35895?\\u24215?}'), '渋谷店');
});

test('HTML: 見える文字だけ（スクリプト・スタイルは除く、表はタブ区切り）', async () => {
  const html =
    '<!doctype html><html><head><title>t</title><style>p{}</style></head><body><script>var x="渋谷"</script>' +
    '<h1>売上&nbsp;一覧</h1><table><tr><th>店舗</th><th>売上</th></tr><tr><td>渋谷店</td><td>1,200</td></tr></table></body></html>';
  const r = await extractFileText(new TextEncoder().encode(html), { name: 'report.html' });
  assert.equal(r.kind, 'html');
  assert.equal(r.text, '売上 一覧\n店舗\t売上\n渋谷店\t1,200');
  assert.equal(htmlText('<p>a &amp; b</p><p>c</p>'), 'a & b\nc');
});

/** 最小の zip（名前は UTF-8 の印なし = Windows で作った zip と同じ形）。 */
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const data = deflateRawSync(raw);
    const nameBuf = typeof name === 'string' ? Buffer.from(name) : name;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

test('zip: 中のファイルごとに読む（中の Excel 97-2003 も読む。読めないものは理由だけ）', async () => {
  const r = await extractFileText(
    zip({ 'a.csv': '店舗,売上\n渋谷店,1200', 'b.xls': fixture('sample.xls'), 'c.bin': Buffer.from([0, 1, 2, 0]), '__MACOSX/x': 'x' }),
  );
  assert.equal(r.kind, 'zip');
  assert.match(r.text, /^## ファイル「a\.csv」\n店舗,売上\n渋谷店,1200\n\n## ファイル「b\.xls」\n## シート「売上」\n/);
  assert.match(r.text, /## ファイル「c\.bin」\n（読めません: この形式は読めません/);
  assert.doesNotMatch(r.text, /__MACOSX/);
});

test('zip: 読めない中身・上限を超えた分があると incomplete、全部読めたら付かない', async () => {
  assert.equal((await extractFileText(zip({ 'a.csv': '渋谷店,1200' }))).incomplete, undefined);
  assert.equal((await extractFileText(zip({ 'a.csv': '渋谷店,1200', 'c.bin': Buffer.from([0, 1, 2, 0]) }))).incomplete, true);
  assert.equal((await extractFileText(zip({ 'a.csv': '渋谷店,1200', '__MACOSX/x': 'x' }))).incomplete, true);
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`${i}.csv`, 'x']));
  assert.equal((await extractFileText(zip(many))).incomplete, true);
  // PDF の読み残しは pdfText の答えのまま、zip の中からも伝わる
  const pdf = Buffer.from('%PDF-1.4\n');
  const pdfText = async () => ({ text: '', incomplete: true });
  assert.equal((await extractFileText(pdf, { pdfText })).incomplete, true);
  assert.equal((await extractFileText(zip({ 'a.pdf': pdf }), { pdfText })).incomplete, true);
});

test('zip: Windows で作った zip の Shift_JIS のファイル名を読む', async () => {
  const name = Buffer.concat([Buffer.from('94848fe38f57', 'hex'), Buffer.from('.csv')]); // 売上集.csv（Shift_JIS）
  const r = await extractFileText(zipBytes([[name, 'x']]));
  assert.match(r.text, /## ファイル「売上集\.csv」\nx/);
});

/** 名前をバイト列のまま入れる無圧縮の zip。 */
function zipBytes(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [nameBuf, content] of entries) {
    const raw = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(raw.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, raw);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + raw.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

test('読めないものは理由を付けて断る', async () => {
  await assert.rejects(extractFileText(new Uint8Array()), /空のファイル/);
  await assert.rejects(extractFileText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0])), /画像の中の文字は読めません/);
  // PDF の読み方を渡していない（読み方はランナーが渡す）
  await assert.rejects(extractFileText(new TextEncoder().encode('%PDF-1.4\n')), /PDF の中身はここでは読めません/);
  // 途中で切れた複合ファイル
  await assert.rejects(extractFileText(fixture('sample.xls').subarray(0, 600)), /中身を読み取れませんでした/);
  await assert.rejects(extractFileText(new Uint8Array([1, 2, 0, 3, 0xff])), /この形式は読めません/);
});
