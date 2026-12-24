// アップロード用のファイルを作る（make_file）のテスト。作ったものを extractFileText で読み戻して見る。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { extractFileText, makeFileBytes, parseDelimited } from '../dist/index.js';

const roundTrip = async (name, spec) => extractFileText(makeFileBytes(name, spec), { name });

test('Excel: シートごとに数・真偽・文字を入れ、先頭 0 の番号は文字のまま', async () => {
  const r = await roundTrip('echo-a.xlsx', {
    sheets: [
      { name: '売上', rows: [['店舗', '売上', '郵便'], ['渋谷店', 1200, '0012'], ['新宿店', 98765.5, true]] },
      { name: '売上', rows: [['備考 & <注意>']] },
    ],
  });
  assert.equal(r.kind, 'xlsx');
  assert.equal(r.text, '## シート「売上」\n店舗\t売上\t郵便\n渋谷店\t1200\t0012\n新宿店\t98765.5\tTRUE\n\n## シート「売上(2)」\n備考 & <注意>');
});

test('Excel: content の CSV は 1 シートに（引用符の中の区切り・改行もそのまま）', async () => {
  const r = await roundTrip('echo-a.xlsx', { content: '店舗,売上\n"渋谷,店",1200\n"二\n行",0012\n' });
  assert.equal(r.text, '## シート「Sheet1」\n店舗\t売上\n渋谷,店\t1200\n二 ⏎ 行\t0012');
  assert.deepEqual(parseDelimited('a\tb\n1\t2', 'x.tsv'), [['a', 'b'], [1, 2]]);
});

test('Word: 見出し・段落・表', async () => {
  const r = await roundTrip('echo-a.docx', { content: '# 月次報告\n売上は 1200 円 & <税込>\n| 店舗 | 売上 |\n| --- | --- |\n| 渋谷店 | 1200 |\n---\n次のページ' });
  assert.equal(r.kind, 'docx');
  assert.equal(r.text, '月次報告\n売上は 1200 円 & <税込>\n店舗\t売上\n渋谷店\t1200\n\n次のページ');
});

test('PowerPoint: --- でスライドを分け、最初の行が題', async () => {
  const r = await roundTrip('echo-a.pptx', { content: '# 売上報告\n2026 年 10 月\n---\n店舗別\n- 渋谷店 1200' });
  assert.equal(r.kind, 'pptx');
  assert.equal(r.text, '## スライド 1\n売上報告\n2026 年 10 月\n\n## スライド 2\n店舗別\n渋谷店 1200');
});

test('RTF: 日本語は \\u で書き、読み戻せる', async () => {
  const r = await roundTrip('echo-a.rtf', { content: '月次報告 {括弧}\n二行目' });
  assert.equal(r.kind, 'rtf');
  assert.equal(r.text, '月次報告 {括弧}\n二行目');
});

test('zip: 中のファイルもそれぞれの形式で作る', async () => {
  const r = await roundTrip('echo-a.zip', { files: [{ path: 'a/表.csv', content: 'x,y\n1,2' }, { path: '中.xlsx', sheets: [{ rows: [['a', 1]] }] }] });
  assert.equal(r.kind, 'zip');
  assert.equal(r.text, '## ファイル「a/表.csv」\nx,y\n1,2\n\n## ファイル「中.xlsx」\n## シート「Sheet1」\na\t1');
  assert.throws(() => makeFileBytes('echo-a.zip', { files: [{ path: '../x.txt', content: 'x' }] }), /path が正しくありません/);
});

test('PDF: 日本語は UCS-2 の 16 進で書き、ToUnicode を付ける。ページを分ける', () => {
  const s = Buffer.from(makeFileBytes('echo-a.pdf', { content: '# 報告\nあA\n---\n次' })).toString('latin1');
  assert.match(s, /^%PDF-1\.4/);
  assert.match(s, /\/Encoding \/UniJIS-UCS2-H/);
  assert.match(s, /\/ToUnicode 6 0 R/);
  assert.match(s, /<5831544a> Tj/);
  assert.match(s, /<30420041> Tj/);
  assert.match(s, /\/Count 2/);
  // xref の位置がオブジェクトの始まりを指している
  const xref = Number(/startxref\n(\d+)/.exec(s)[1]);
  const first = /xref\n0 \d+\n0000000000 65535 f \n(\d{10})/.exec(s.slice(xref))[1];
  assert.equal(s.slice(Number(first), Number(first) + 7), '1 0 obj');
});

test('PNG: 指定の大きさ・色の画像', () => {
  const b = Buffer.from(makeFileBytes('echo-a.png', { width: 3, height: 2, color: '#ff8800' }));
  assert.deepEqual([...b.subarray(1, 4)], [0x50, 0x4e, 0x47]);
  assert.equal(b.readUInt32BE(16), 3);
  assert.equal(b.readUInt32BE(20), 2);
  const idatLen = b.readUInt32BE(33);
  const raw = inflateSync(b.subarray(41, 41 + idatLen));
  assert.deepEqual([...raw.subarray(0, 4)], [0, 0xff, 0x88, 0x00]);
  assert.throws(() => makeFileBytes('echo-a.png', { color: 'red' }), /#RRGGBB/);
});

test('作れない形式・空の中身は理由を返す', () => {
  assert.throws(() => makeFileBytes('echo-a.exe', { content: 'x' }), /作れません/);
  assert.throws(() => makeFileBytes('echo-a.csv', {}), /content が空/);
  assert.throws(() => makeFileBytes('echo-a.xlsx', {}), /sheets か content/);
});
