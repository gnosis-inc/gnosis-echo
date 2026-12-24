// make_file が作る PDF を、ダウンロードの確認と同じ読み手（pdfjs）で読み戻す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFileBytes } from '@gnosis-echo/core';
import { pdfText } from '../dist/pdf-text.js';

test('作った PDF: 日本語の本文がページごとに読める', async () => {
  const { text } = await pdfText(makeFileBytes('echo-a.pdf', { content: '# 月次報告\n渋谷店の売上は 1200 円です。\n---\n2 ページ目' }));
  assert.equal(text, '## ページ 1\n月次報告\n渋谷店の売上は 1200 円です。\n\n## ページ 2\n2 ページ目');
});

test('PDF: 文字と画像が混ざったページは読み残し、文字だけのページは読み残しなし', async () => {
  const pdf = (content) => {
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let out = '%PDF-1.4\n';
    const at = [];
    objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new Uint8Array(Buffer.from(out, 'latin1'));
  };
  const text = 'BT /F1 12 Tf 20 200 Td (Shibuya) Tj ET';
  const only = await pdfText(pdf(text));
  assert.match(only.text, /Shibuya/);
  assert.equal(only.incomplete, undefined);
  const mixed = await pdfText(pdf(`${text}\nq 50 0 0 50 20 20 cm BI /W 1 /H 1 /BPC 8 /CS /G ID \x80 EI Q`));
  assert.match(mixed.text, /Shibuya/);
  assert.equal(mixed.incomplete, true);
});
