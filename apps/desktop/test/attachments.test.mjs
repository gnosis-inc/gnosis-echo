// AI に渡す添付資料の読み取りのテスト。lib/ を tsc で out-test/ に出してから読む（npm test が先にビルドする）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import {
  MAX_ATTACHMENTS,
  MAX_TEXT_TOTAL_CHARS,
  attachmentLabel,
  attachmentsLimitError,
  droppedUrls,
  findUrls,
  ipcErrorMessage,
  readAttachment,
  shortUrl,
  sniffImage,
  sourceLabel,
  uniqueName,
} from '../out-test/attachments.js';

const enc = (s) => new TextEncoder().encode(s);

/** テスト用の最小の zip（Office ファイルの入れ物）を作る。 */
function zip(files, { store = false } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const data = store ? raw : deflateRawSync(raw);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(store ? 0 : 8, 10);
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

const XLSX = {
  'xl/workbook.xml': `<workbook xmlns:r="x"><sheets>
    <sheet name="試験" sheetId="1" r:id="rId1"/>
    <sheet name="メモ &amp; 補足" sheetId="2" r:id="rId2"/>
  </sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="x">
    <Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/>
    <Relationship Id="rId2" Type="t" Target="/xl/worksheets/sheet2.xml"/>
  </Relationships>`,
  // 2 番目は空文字（<si/>）、3 番目はふりがな付き（Excel の日本語入力で付く）
  'xl/sharedStrings.xml': `<sst>
    <si><t>#</t></si><si/>
    <si><t>管理画面</t><rPh sb="0" eb="2"><t>カンリ</t></rPh><phoneticPr fontId="1"/></si>
    <si><r><t>太字：</t></r><r><t xml:space="preserve"> 一覧が出る</t></r></si>
    <si><t>1行目
2行目</t></si>
  </sst>`,
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>
    <row r="2" spans="1:4"/>
    <row r="3"><c r="A3"><v>12</v></c><c r="B3" s="4"/><c r="C3" t="b"><v>1</v></c><c r="D3" t="s"><v>4</v></c></row>
    <row r="4"><c r="B4" t="inlineStr"><is><t>直接 &lt;書いた&gt;</t></is></c><c r="C4" t="str"><f>A3*2</f><v>24</v></c></row>
  </sheetData></worksheet>`,
  // 書式 1 = 組み込みの日付、2 = 独自の日付（"年" は引用符の中）、3 = 独自の数値（[Red] は記号ではない）
  'xl/styles.xml': `<styleSheet>
    <numFmts count="2"><numFmt numFmtId="164" formatCode="yy&quot;年&quot;m/d"/><numFmt numFmtId="165" formatCode="#,##0;[Red]-#,##0&quot;days&quot;"/></numFmts>
    <cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs>
    <cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"><alignment/></xf><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs>
  </styleSheet>`,
  'xl/worksheets/sheet2.xml': `<worksheet><sheetData>
    <row><c t="s"><v>1</v></c><c><v>3.5</v></c></row>
    <row><c s="1"><v>46258</v></c><c s="2"><v>46258.5</v></c><c s="3"><v>46258</v></c><c s="1"><v>0.375</v></c><c s="0"><v>46258</v></c></row>
  </sheetData></worksheet>`,
};

test('Excel: シートごとにタブ区切りで取り出す（列の位置・ふりがな・空文字）', async () => {
  const a = await readAttachment('検証.xlsx', zip(XLSX));
  assert.equal(a.kind, 'text');
  assert.equal(
    a.text,
    [
      '## シート「試験」',
      '#\t管理画面\t\t太字： 一覧が出る',
      '12\t\tTRUE\t1行目 ⏎ 2行目',
      '\t直接 <書いた>\t24',
      '',
      '## シート「メモ & 補足」',
      '\t3.5',
      // 日付書式のセルだけ日付に直す（通し番号のままでは読めない）
      '2026-08-24\t2026-08-24 12:00\t46258\t09:00\t46258',
    ].join('\n'),
  );
});

test('Excel: 無圧縮の zip でも読める', async () => {
  const a = await readAttachment('検証.xlsx', zip(XLSX, { store: true }));
  assert.match(a.text, /管理画面/);
});

test('Word: 段落・改行・表を取り出し、タブ位置の定義は文字にしない', async () => {
  const doc = `<w:document><w:body>
    <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>1. ログイン</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">ID と </w:t></w:r><w:r><w:t>パスワード</w:t><w:br/><w:t>を入れる</w:t><w:tab/><w:t>(必須)</w:t></w:r></w:p>
    <w:p/>
    <w:tbl><w:tblPr/>
      <w:tr><w:tc><w:tcPr/><w:p><w:r><w:t>項目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>期待</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>保存</w:t></w:r></w:p><w:p><w:r><w:t>ボタン</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>一覧に &quot;出る&quot;</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
    <w:p><w:r><w:t>以上</w:t></w:r></w:p>
  </w:body></w:document>`;
  const a = await readAttachment('仕様.docx', zip({ 'word/document.xml': doc }));
  assert.equal(
    a.text,
    ['1. ログイン', 'ID と パスワード', 'を入れる\t(必須)', '項目\t期待', '保存 ボタン\t一覧に "出る"', '以上'].join('\n'),
  );
});

test('PowerPoint: presentation.xml の並び順でスライドを取り出す', async () => {
  const slide = (...paras) =>
    `<p:sld><p:txBody>${paras.map((p) => `<a:p><a:r><a:t>${p}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sld>`;
  const a = await readAttachment(
    '説明.pptx',
    zip({
      // slide2 が先頭に並べ替えられている
      'ppt/presentation.xml': `<p:presentation><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId3" Target="slides/slide2.xml"/></Relationships>`,
      'ppt/slides/slide1.xml': slide('2 枚目', '詳細'),
      'ppt/slides/slide2.xml': slide('表紙'),
    }),
  );
  assert.equal(a.text, '## スライド 1\n表紙\n\n## スライド 2\n2 枚目\n詳細');
});

test('テキスト: UTF-8（BOM 付き）・Shift_JIS・UTF-16 を読む', async () => {
  const utf8 = await readAttachment('a.md', new Uint8Array([0xef, 0xbb, 0xbf, ...enc('# 仕様\n本文')]));
  assert.deepEqual(utf8, { name: 'a.md', kind: 'text', text: '# 仕様\n本文' });

  // 「項目,結果」を Shift_JIS で
  const sjis = new Uint8Array([0x8d, 0x80, 0x96, 0xda, 0x2c, 0x8c, 0x8b, 0x89, 0xca]);
  assert.equal((await readAttachment('a.csv', sjis)).text, '項目,結果');

  const utf16 = new Uint8Array([0xff, 0xfe, 0x42, 0x30, 0x0a, 0x00, 0x44, 0x30]);
  assert.equal((await readAttachment('a.txt', utf16)).text, 'あ\nい');
});

test('画像と PDF は中身を見て判定し、base64 で持つ', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  // 拡張子が違っていても中身で決まる
  const a = await readAttachment('capture.txt', png);
  assert.equal(a.kind, 'image');
  assert.equal(a.mediaType, 'image/png');
  assert.deepEqual([...Buffer.from(a.data, 'base64')], [...png]);
  assert.equal(attachmentLabel(a), '画像・11B');

  const pdf = await readAttachment('spec.pdf', enc('%PDF-1.7\n...'));
  assert.equal(pdf.kind, 'pdf');
  assert.equal(Buffer.from(pdf.data, 'base64').toString(), '%PDF-1.7\n...');

  assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImage(enc('GIF89a')), 'image/gif');
  assert.equal(sniffImage(enc('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImage(enc('RIFF\0\0\0\0WAVEfmt ')), null);
});

test('読めないものは理由を付けて断る（黙って削らない）', async () => {
  await assert.rejects(readAttachment('empty.txt', new Uint8Array()), /空のファイル/);
  await assert.rejects(readAttachment('blank.txt', enc('  \n ')), /空のファイル/);
  await assert.rejects(readAttachment('a.bin', new Uint8Array([1, 2, 0, 3, 0xff, 0xfe, 0x00])), /この形式は読めません/);
  // 壊れた（途中で切れた）古い Office 形式
  await assert.rejects(
    readAttachment('old.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
    /中身を読み取れませんでした/,
  );
  // 文字の無い Office ファイル
  await assert.rejects(
    readAttachment('図だけ.pptx', zip({ 'ppt/presentation.xml': '<p:presentation/>' })),
    /文字が見つかりません/,
  );
  // 大きすぎる画像は縮小してから渡す決まり（そのままは受けない）
  const big = new Uint8Array(4 * 1024 * 1024);
  big.set([0x89, 0x50, 0x4e, 0x47]);
  await assert.rejects(readAttachment('big.png', big), /画像が大きすぎます/);
});

test('全体の上限: 件数・文字数・画像と PDF の合計', () => {
  const t = (n) => ({ name: 'a.txt', kind: 'text', text: 'あ'.repeat(n) });
  assert.equal(attachmentsLimitError([t(10), t(20)]), null);
  assert.match(attachmentsLimitError(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => t(1))), /10 件まで/);
  assert.match(attachmentsLimitError([t(MAX_TEXT_TOTAL_CHARS), t(1)]), /文字の量が多すぎます/);
  const pdf = { name: 'a.pdf', kind: 'pdf', data: 'A'.repeat(15 * 1024 * 1024) };
  assert.equal(attachmentsLimitError([pdf]), null);
  assert.match(attachmentsLimitError([pdf, pdf]), /合計が大きすぎます/);
});

test('同じ名前には番号を付ける', () => {
  assert.equal(uniqueName('image.png', []), 'image.png');
  assert.equal(uniqueName('image.png', ['image.png']), 'image (2).png');
  assert.equal(uniqueName('image.png', ['image.png', 'image (2).png']), 'image (3).png');
  assert.equal(uniqueName('README', ['README']), 'README (2)');
});

test('依頼文の中の URL を拾う（文末の句読点・全角の括弧は含めない）', () => {
  assert.deepEqual(
    findUrls('仕様は https://www.notion.so/ws/Spec-0123?pvs=4 です。（https://docs.google.com/spreadsheets/d/abc/edit#gid=0）と、https://example.com/a.pdf. 同じ https://example.com/a.pdf'),
    ['https://www.notion.so/ws/Spec-0123?pvs=4', 'https://docs.google.com/spreadsheets/d/abc/edit#gid=0', 'https://example.com/a.pdf'],
  );
  assert.deepEqual(findUrls('URL なし。http:// だけ'), []);
});

test('ドロップされた URL を拾う（uri-list が本命、無ければ text/plain、文字だけのドラッグは拾わない）', () => {
  const dt = (data) => [Object.keys(data), (t) => data[t] ?? ''];
  assert.deepEqual(
    droppedUrls(...dt({ 'text/uri-list': '# tab\r\nhttps://www.notion.so/ws/Spec-0123\r\n', 'text/plain': 'https://www.notion.so/ws/Spec-0123' })),
    ['https://www.notion.so/ws/Spec-0123'],
  );
  assert.deepEqual(
    droppedUrls(...dt({ 'text/uri-list': 'file:///Users/me/a.pdf\nhttps://a.example/\nhttps://a.example/' })),
    ['https://a.example/'],
  );
  assert.deepEqual(droppedUrls(...dt({ 'text/uri-list': '', 'text/plain': '仕様 https://b.example/x 。' })), ['https://b.example/x']);
  assert.deepEqual(droppedUrls(...dt({ 'text/plain': 'https://c.example/' })), []);
  assert.deepEqual(droppedUrls(...dt({ Files: '' })), []);
});

test('出どころの印と、URL の短い表示', () => {
  assert.equal(sourceLabel('https://www.notion.so/ws/Spec-0123'), 'Notion');
  assert.equal(sourceLabel('https://docs.google.com/document/d/abc/edit'), 'Drive');
  assert.equal(sourceLabel('https://drive.google.com/open?id=abc'), 'Drive');
  assert.equal(sourceLabel('https://evilnotion.so/x'), 'Web');
  assert.equal(shortUrl('https://www.notion.so/ws/Spec-0123?pvs=4'), 'notion.so/ws/Spec-0123');
  assert.equal(shortUrl('https://example.com/' + 'a'.repeat(100)).length, 48);
  assert.equal(shortUrl('https://example.com/%E4%BB%95%E6%A7%98'), 'example.com/仕様');
});

test('main から返るエラーは前置きを外して出す', () => {
  assert.equal(
    ipcErrorMessage(new Error("Error invoking remote method 'attach:fetchUrl': Error: Notion に未接続です")),
    'Notion に未接続です',
  );
  assert.equal(ipcErrorMessage('そのまま'), 'そのまま');
});

test('ただの zip は中のファイルごとに読む', async () => {
  const a = await readAttachment('資料.zip', zip({ 'readme.txt': 'hi', 'sub/': '', 'data.csv': 'a,b\n1,2' }));
  assert.equal(a.kind, 'text');
  assert.equal(a.text, '## ファイル「readme.txt」\nhi\n\n## ファイル「data.csv」\na,b\n1,2');
});
