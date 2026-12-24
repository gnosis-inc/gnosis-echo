// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachmentBlocks, attachmentsNote, parseAttachments, type AiAttachment } from './ai-attachments.ts';

const text: AiAttachment = { name: '検証.xlsx', kind: 'text', text: '## シート「試験」\n#\t項目' };
const image: AiAttachment = { name: '画面.png', kind: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' };
const pdf: AiAttachment = { name: '仕様.pdf', kind: 'pdf', data: 'JVBERi0=' };

test('parseAttachments: 無ければ空、正しい形はそのまま通す', () => {
  assert.deepEqual(parseAttachments(undefined), []);
  assert.deepEqual(parseAttachments([]), []);
  assert.deepEqual(parseAttachments([text, image, pdf]), [text, image, pdf]);
});

test('parseAttachments: 余計なフィールドは落とし、名前は整える', () => {
  const [a] = parseAttachments([{ ...text, name: '  ' + 'x'.repeat(300), path: '/etc/passwd' }]);
  assert.deepEqual(Object.keys(a!).sort(), ['kind', 'name', 'text']);
  assert.equal(a!.name.length, 200);
  assert.equal(parseAttachments([{ kind: 'pdf', data: 'JVBERi0=' }])[0]!.name, '添付');
});

test('parseAttachments: 形が違うもの・上限を超えるものは受け付けない', () => {
  assert.throws(() => parseAttachments('x'), /形式が不正/);
  assert.throws(() => parseAttachments([null]), /形式が不正/);
  assert.throws(() => parseAttachments([{ name: 'a', kind: 'text', text: '  ' }]), /「a」の形式が不正/);
  assert.throws(() => parseAttachments([{ name: 'a', kind: 'file', path: '/etc/passwd' }]), /形式が不正/);
  assert.throws(
    () => parseAttachments([{ name: 'a.svg', kind: 'image', mediaType: 'image/svg+xml', data: 'AAAA' }]),
    /形式が不正/,
  );
  assert.throws(() => parseAttachments(Array.from({ length: 11 }, () => text)), /10 件まで/);
  assert.throws(() => parseAttachments([{ ...text, text: 'あ'.repeat(300_001) }]), /文字の量が多すぎます/);
  const big = 'A'.repeat(14 * 1024 * 1024);
  assert.equal(parseAttachments([{ ...pdf, data: big }]).length, 1);
  assert.throws(() => parseAttachments([{ ...pdf, data: big }, { ...pdf, data: big }]), /合計が大きすぎます/);
});

test('attachmentBlocks: 文字と PDF は題名付きの document、画像は名前の行 + image', () => {
  assert.deepEqual(attachmentBlocks([text, image, pdf]), [
    { type: 'document', title: '検証.xlsx', source: { type: 'text', media_type: 'text/plain', data: text.text } },
    { type: 'text', text: '添付資料（画像）: 画面.png' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
    { type: 'document', title: '仕様.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } },
  ]);
  assert.deepEqual(attachmentBlocks([]), []);
});

test('attachmentBlocks: cache を指定すると最後のブロックにだけ区切りを付ける', () => {
  const blocks = attachmentBlocks([pdf, image], { cache: true });
  assert.deepEqual(
    blocks.map((b) => 'cache_control' in b && Boolean(b.cache_control)),
    [false, false, true],
  );
  assert.deepEqual(attachmentBlocks([], { cache: true }), []);
});

test('attachmentsNote: 添付が無ければ何も足さない。あれば名前を並べる', () => {
  assert.equal(attachmentsNote([]), '');
  const note = attachmentsNote([text, pdf]);
  assert.match(note, /資料を 2 件/);
  assert.match(note, /「検証.xlsx」、「仕様.pdf」/);
});
