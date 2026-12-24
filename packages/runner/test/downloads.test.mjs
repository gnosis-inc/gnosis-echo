// ダウンロードして中身を確かめる（download / expectDownload）の確認。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { DownloadBox, safeFileName } from '../dist/drivers/downloads.js';

/** テスト用の最小の zip（Office ファイルの入れ物）。 */
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const data = deflateRawSync(raw);
    const nameBuf = Buffer.from(name);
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
  return Buffer.concat([...locals, cd, eocd]);
}

const XLSX = zip({
  'xl/workbook.xml': `<workbook xmlns:r="x"><sheets><sheet name="売上" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="x"><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/></Relationships>`,
  'xl/sharedStrings.xml': `<sst><si><t>店舗</t></si><si><t>渋谷店</t></si></sst>`,
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c></row>
    <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>1200</v></c></row>
  </sheetData></worksheet>`,
});

// 「店舗,売上\n渋谷店,1200」を Shift_JIS で（日本の業務システムの CSV に多い）
const SJIS_CSV = Buffer.from('935895dc2c94848fe30a8f61924a93582c313230300a', 'hex');

const fixture = (name) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name));

const FILES = {
  '/report.pdf': { type: 'application/pdf', name: '月次報告.pdf', body: fixture('sample.pdf') },
  '/locked.pdf': { type: 'application/pdf', name: 'locked.pdf', body: fixture('locked.pdf') },
  '/old.xls': { type: 'application/vnd.ms-excel', name: '売上.xls', body: fixture('sample.xls') },
  '/utf8.csv': { type: 'text/csv; charset=utf-8', name: '売上_2026-10.csv', body: Buffer.from('﻿店舗,売上\n渋谷店,1200\n') },
  '/sjis.csv': { type: 'text/csv', name: 'sjis.csv', body: SJIS_CSV },
  '/report.xlsx': { type: 'application/octet-stream', name: 'report.xlsx', body: XLSX },
  '/mixed.zip': { type: 'application/zip', name: 'mixed.zip', body: zip({ 'a.csv': '渋谷店,1200', 'b.bin': Buffer.from([0, 1, 2, 0]) }) },
  '/empty.txt': { type: 'text/plain', name: 'empty.txt', body: Buffer.alloc(0) },
  '/slow.csv': { type: 'text/csv', name: 'slow.csv', body: Buffer.from('遅れて届く\n'), delayMs: 1500 },
  '/evil.csv': { type: 'text/csv', name: '../../evil.csv', body: Buffer.from('x\n') },
};

const PAGE = `<!doctype html><html><body>
  <a href="/utf8.csv">CSV</a>
  <a href="/sjis.csv">SJIS</a>
  <a href="/report.xlsx">Excel</a>
  <a href="/mixed.zip">読めない中身つきのzip</a>
  <a href="/report.pdf">PDF</a>
  <a href="/locked.pdf">鍵付きPDF</a>
  <a href="/old.xls">古いExcel</a>
  <a href="/empty.txt">空</a>
  <a href="/slow.csv">遅い</a>
  <a href="/utf8.csv" target="_blank">別タブ</a>
  <button>何も起きない</button>
</body></html>`;

async function withPage(fn) {
  const server = http.createServer((req, res) => {
    const f = FILES[req.url];
    if (!f) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
      return;
    }
    setTimeout(() => {
      res.writeHead(200, {
        'content-type': f.type,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      });
      res.end(f.body);
    }, f.delayMs ?? 0);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const caseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-dl-test-'));
  try {
    const context = await browser.newContext({ baseURL: base });
    const page = await context.newPage();
    await page.goto('/');
    const box = new DownloadBox(path.join(caseDir, 'downloads'), caseDir);
    const run = (step) => execWebStep(page, step, 5000, 0, () => undefined, async () => undefined, undefined, undefined, box);
    await fn({ run, box, caseDir });
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(caseDir, { recursive: true, force: true });
  }
}

const dl = (name, extra = {}) => ({ action: 'download', describe: `${name}を落とす`, role: 'link', name, ...extra });
const expect = (extra) => ({ action: 'expectDownload', describe: '中身を見る', ...extra });

test('CSV を受け取り、証跡に残し、中身とファイル名を確かめる', async () => {
  await withPage(async ({ run, box, caseDir }) => {
    await run(dl('CSV'));
    assert.equal(box.last.name, '売上_2026-10.csv');
    assert.equal(box.last.rel, 'downloads/売上_2026-10.csv');
    assert.ok(fs.existsSync(path.join(caseDir, box.last.rel)));
    await run(expect({ contains: '渋谷店,1200', fileName: '売上' }));
    await assert.rejects(run(expect({ contains: '新宿店' })), /含まれていません[\s\S]*中身の冒頭: 店舗,売上/);
    await assert.rejects(run(expect({ fileName: '.xlsx' })), /ファイル名に ".xlsx" が含まれていません/);
    // 同じ名前を 2 回受け取っても上書きしない
    await run(dl('CSV'));
    assert.equal(box.last.rel, 'downloads/売上_2026-10 (2).csv');
  });
});

test('中身に含まれてはいけない文字を確かめる（Excel は取り出した文字で比べる）', async () => {
  await withPage(async ({ run }) => {
    await run(dl('CSV'));
    await run(expect({ contains: '渋谷店,1200', notContains: '新宿店' }));
    await assert.rejects(run(expect({ contains: '渋谷店', notContains: '渋谷店' })), /含まれてはいけない "渋谷店" が含まれています/);
    await run(dl('Excel'));
    await run(expect({ contains: '渋谷店', notContains: '新宿店' }));
    await assert.rejects(run(expect({ notContains: '新宿店' })), /contains と一緒に/);
    // 読めなかった部分があれば「無い」とは言わない。contains だけなら読めた部分で確かめられる
    await run(dl('読めない中身つきのzip'));
    await run(expect({ contains: '渋谷店' }));
    await assert.rejects(run(expect({ contains: '渋谷店', notContains: '新宿店' })), /読めなかった部分があり/);
  });
});

test('Shift_JIS の CSV と Excel の中身を読める', async () => {
  await withPage(async ({ run }) => {
    await run(dl('SJIS'));
    await run(expect({ contains: '渋谷店,1200' }));
    await run(dl('Excel'));
    await run(expect({ contains: '渋谷店\t1200' }));
  });
});

test('空のファイル・ダウンロードが始まらない操作は失敗にする', async () => {
  await withPage(async ({ run }) => {
    await assert.rejects(run(expect({})), /先に「ダウンロード」のステップ/);
    await run(dl('空'));
    await assert.rejects(run(expect({})), /空のファイル/);
    await assert.rejects(
      run({ action: 'download', describe: '押す', role: 'button', name: '何も起きない', timeoutMs: 1000 }),
      /ダウンロードが始まりませんでした/,
    );
  });
});

test('遅れて始まるダウンロードと、新しいタブで始まるダウンロードも受け取る', async () => {
  await withPage(async ({ run, box }) => {
    await run(dl('遅い'));
    await run(expect({ contains: '遅れて届く' }));
    await run(dl('別タブ'));
    assert.equal(box.last.name, '売上_2026-10.csv');
  });
});

test('対象サービスが付けたファイル名で downloads/ の外に書かない', async () => {
  assert.equal(safeFileName('../../evil.csv'), 'evil.csv');
  assert.equal(safeFileName('..\\..\\evil.csv'), 'evil.csv');
  assert.equal(safeFileName('.bashrc'), 'bashrc');
  assert.equal(safeFileName('a:b?.csv'), 'a_b_.csv');
  assert.equal(safeFileName(''), 'download');
});

test('PDF（日本語）と Excel 97-2003 の中身を読み、取り出した中身を downloads-text/ に残す', async () => {
  await withPage(async ({ run, box, caseDir }) => {
    await run(dl('PDF'));
    assert.equal(box.last.content.kind, 'pdf');
    await run(expect({ contains: '渋谷店の売上は 1200 円です', fileName: '.pdf' }));
    await run(expect({ contains: '2ページ目：新宿店' }));
    const saved = JSON.parse(fs.readFileSync(path.join(caseDir, 'downloads-text', '月次報告.pdf.json'), 'utf8'));
    assert.equal(saved.name, '月次報告.pdf');
    assert.equal(saved.kind, 'pdf');
    assert.match(saved.text, /^## ページ 1\nMonthly report 2026-10\n渋谷店の売上は 1200 円です\n\n## ページ 2\n2ページ目：新宿店$/);

    await run(dl('古いExcel'));
    await run(expect({ contains: '渋谷店\t1200\t2026-10-01' }));
  });
});

test('パスワード付きの PDF は、中身を確かめるときだけ理由つきで失敗する', async () => {
  await withPage(async ({ run, caseDir }) => {
    await run(dl('鍵付きPDF'));
    await run(expect({ fileName: 'locked' }));
    await assert.rejects(run(expect({ contains: 'hidden' })), /「locked\.pdf」の中身を確かめられません: パスワードが掛かっています/);
    const saved = JSON.parse(fs.readFileSync(path.join(caseDir, 'downloads-text', 'locked.pdf.json'), 'utf8'));
    assert.equal(saved.error, 'パスワードが掛かっています');
  });
});
