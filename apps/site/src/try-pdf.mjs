import { deflateSync } from 'node:zlib';

/**
 * 試すページの「ファイル」で受け取る申請書の PDF（A4・1 ページ）。承認欄のハンコは画像で、文字には出ない。
 * stamp で押す・押さないを変える（文字はどちらも同じ）。echo の expectDownload の looks / points で見分ける練習用（#1183）
 */
export function approvalPdf({ stamp }) {
  const n = 64;
  const px = Buffer.alloc(n * n * 3, 255);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      // 赤い丸の中に「済」の代わりの斜めの線（画像なので、文字の確認からは見えない）
      const d = Math.hypot(x - 31.5, y - 31.5);
      if ((d < 30 && d > 25) || (d < 18 && Math.abs(x - y) < 3)) px.set([210, 30, 30], (y * n + x) * 3);
    }
  }
  const img = deflateSync(px);
  const content = [
    'BT /F1 18 Tf 40 760 Td (Expense report) Tj ET',
    'BT /F1 11 Tf 40 720 Td (Applicant: Echo Sample   Amount: 1,200 JPY) Tj ET',
    'BT /F1 12 Tf 380 160 Td (Approved by) Tj ET',
    '0 0 0 RG 370 60 160 120 re S',
    ...(stamp ? ['q 60 0 0 60 420 80 cm /Im1 Do Q'] : []),
  ].join('\n');
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${n} /Height ${n} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.length} >>\nstream\n`), img, Buffer.from('\nendstream')]),
  ];
  const parts = [Buffer.from('%PDF-1.4\n')];
  let len = parts[0].length;
  const at = [];
  bodies.forEach((b, i) => {
    at.push(len);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(b), Buffer.from('\nendobj\n')]);
    parts.push(chunk);
    len += chunk.length;
  });
  const xref = `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`));
  return Buffer.concat(parts);
}
