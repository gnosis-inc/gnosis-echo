// ダウンロードした PDF の見た目を確かめる（expectDownload の looks / points、#1183）。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Step, decodePng } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';
import { DownloadBox } from '../dist/drivers/downloads.js';
import { renderPdfPage } from '../dist/pdf-look.js';

/**
 * 承認欄のある申請書の PDF（A4）。ハンコは画像（文字には出ない）。stamp で押す・押さない、pages でページ数。
 * 文字はどちらも同じなので、文字の確認では見分けられない
 */
function approvalPdf({ stamp, pages = 1 }) {
  const n = 64;
  const px = Buffer.alloc(n * n * 3, 255);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - 31.5, y - 31.5);
      if ((d < 30 && d > 25) || (d < 18 && Math.abs(x - y) < 3)) px.set([210, 30, 30], (y * n + x) * 3);
    }
  }
  const img = zlib.deflateSync(px);
  const content = 'BT /F1 18 Tf 40 760 Td (Expense report) Tj ET\nBT /F1 12 Tf 380 160 Td (Approved by) Tj ET\n0 0 0 RG 370 60 160 120 re S\n' + (stamp ? 'q 60 0 0 60 420 80 cm /Im1 Do Q\n' : '');
  const kids = Array.from({ length: pages }, (_, i) => `${7 + i} 0 R`).join(' ');
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    '<< >>',
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${n} /Height ${n} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.length} >>\nstream\n`), img, Buffer.from('\nendstream')]),
    ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> >>'),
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
  parts.push(Buffer.from(`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** 承認欄（右下の枠）の範囲 */
const AREA = { x: 0.6, y: 0.76, width: 0.3, height: 0.2 };

/** テスト 1 件ぶんの置き場（files/ の隣に looks/）と、受け取ったことにしたファイル */
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-pdf-look-'));
  fs.mkdirSync(path.join(root, 'files'));
  const box = (name, bytes) => {
    const abs = path.join(root, name);
    fs.writeFileSync(abs, bytes);
    const b = new DownloadBox();
    b.last = { name, abs, bytes: bytes.length, content: { kind: 'pdf', text: 'Expense report' } };
    return b;
  };
  return { root, filesDir: path.join(root, 'files'), box, ...files };
}

const check = (p, box, step, extra = {}) =>
  execWebStep(null, { action: 'expectDownload', describe: '承認欄にハンコがある', ...step }, 30_000, 0, () => {}, async () => {}, p.filesDir, undefined, box, extra);

test('PDF のページを画像に: 倍率 2・最後のページ・範囲の切り出し・無いページは理由つき', async () => {
  const pdf = approvalPdf({ stamp: true, pages: 2 });
  const whole = await renderPdfPage(pdf);
  const img = decodePng(whole.png);
  assert.deepEqual([img.width, img.height, whole.page, whole.pages], [1190, 1684, 1, 2]);
  assert.match(whole.text, /Approved by/);
  const last = await renderPdfPage(pdf, { page: 'last', area: AREA, jpeg: true });
  const cut = decodePng(last.png);
  assert.deepEqual([cut.width, cut.height, last.page], [357, 337, 2]);
  assert.equal(last.jpeg.subarray(0, 2).toString('hex'), 'ffd8');
  // ハンコ（赤）が切り出した範囲に入っている
  let red = 0;
  for (let i = 0; i < cut.data.length; i += 4) if (cut.data[i] > 180 && cut.data[i + 1] < 80) red++;
  assert.ok(red > 500, `赤い画素 ${red}`);
  await assert.rejects(renderPdfPage(pdf, { page: 3 }), /3 ページ目がありません（2 ページ）/);
});

test('looks: 基準が無ければ保存して通す・同じハンコは通る・ハンコの無い PDF は落ちる。どれもコマの写しは PDF のページ', async () => {
  const p = project();
  const shots = [];
  const onShot = (png) => shots.push(png);
  const step = { fileName: '.pdf', contains: 'Expense', area: AREA, looks: 'stamp.png' };
  await check(p, p.box('approved.pdf', approvalPdf({ stamp: true })), step, { onShot });
  assert.ok(fs.existsSync(path.join(p.root, 'looks', 'stamp.png')));
  await check(p, p.box('approved-2.pdf', approvalPdf({ stamp: true })), step, { onShot });
  await assert.rejects(check(p, p.box('unapproved.pdf', approvalPdf({ stamp: false })), step, { onShot }), /「unapproved\.pdf」の 1 ページ目の見た目が基準（looks\/stamp\.png）と [\d.]+% 違います/);
  assert.equal(shots.length, 3);
  assert.deepEqual([decodePng(shots[2]).width, decodePng(shots[2]).height], [357, 337]);
  // 範囲を変えると大きさが違うと言う
  await assert.rejects(check(p, p.box('approved-3.pdf', approvalPdf({ stamp: true })), { ...step, area: { ...AREA, width: 0.2 } }), /大きさが基準と違います/);
});

test('points: ページの画像と文字を AI に渡し、満たさない点があれば落ちる。AI の口が無ければ理由つき', async () => {
  const p = project();
  const asked = [];
  const judgeCheck = async (q) => {
    asked.push(q);
    return { points: [{ point: q.points[0], ok: false, reason: '承認欄が空' }], by: 'fake' };
  };
  let observed;
  const box = p.box('unapproved.pdf', approvalPdf({ stamp: false }));
  await assert.rejects(check(p, box, { pdfPage: 'last', points: ['承認欄に赤いハンコがある'] }, { judgeCheck, onObserved: (o) => (observed = o) }), /満たしていない点がありました\n・承認欄に赤いハンコがある: 承認欄が空/);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].past, []);
  assert.match(asked[0].text, /^\[「unapproved\.pdf」の 1 ページ目\]\n[\s\S]*Approved by/);
  assert.equal(Buffer.from(asked[0].shot, 'base64').subarray(0, 2).toString('hex'), 'ffd8');
  assert.equal(observed.by, 'fake');
  await assert.rejects(check(p, box, { points: ['承認欄に赤いハンコがある'] }), /AI に頼む口のある実行だけで動きます/);
});

test('PDF でないファイルに looks / points を書くと理由つきで落ちる', async () => {
  const p = project();
  await assert.rejects(check(p, p.box('a.csv', Buffer.from('a,b\n1,2\n')), { looks: 'x.png' }), /見た目（looks \/ points）を確かめられるのは PDF だけです（受け取ったのは「a\.csv」）/);
});

test('書き方: pdfPage・area・tolerance は looks か points と一緒に。範囲はページからはみ出さない', () => {
  const parse = (s) => Step.safeParse({ action: 'expectDownload', describe: 'x', ...s });
  assert.equal(parse({ pdfPage: 2, looks: 'a.png' }).success, true);
  assert.equal(parse({ pdfPage: 'last', points: ['ハンコがある'] }).success, true);
  assert.match(JSON.stringify(parse({ area: AREA }).error.issues), /looks（基準の写し）か points/);
  assert.equal(parse({ looks: 'a.png', area: { x: 0.8, y: 0, width: 0.3, height: 0.1 } }).success, false);
  assert.equal(parse({ looks: '../a.png' }).success, false);
  assert.equal(parse({ pdfPage: 0, looks: 'a.png' }).success, false);
});

test('looks: looks/ や基準のファイルがリンクなら、たどって読み書きしない', async () => {
  const { looksFile } = await import('../dist/drivers/web.js');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-looks-out-'));
  const p = project();
  fs.symlinkSync(outside, path.join(p.root, 'looks'));
  assert.throws(() => looksFile(path.join(p.root, 'looks'), 'stamp.png'), /リンク/);
  const box = p.box('report.pdf', approvalPdf({ stamp: true }));
  await assert.rejects(check(p, box, { fileName: '.pdf', contains: 'Expense', area: AREA, looks: 'stamp.png' }), /リンク/);
  assert.deepEqual(fs.readdirSync(outside), []);
  // 先の無いリンク（書けば外にファイルができる）も断る
  const q = project();
  fs.mkdirSync(path.join(q.root, 'looks'));
  fs.symlinkSync(path.join(outside, 'planted.png'), path.join(q.root, 'looks', 'x.png'));
  assert.throws(() => looksFile(path.join(q.root, 'looks'), 'x.png'), /リンク/);
  assert.throws(() => looksFile(path.join(q.root, 'looks'), '../x.png'), /looks\/ の中/);
  assert.equal(looksFile(path.join(q.root, 'looks'), 'sub/y.png'), path.join(q.root, 'looks', 'sub', 'y.png'));
});
