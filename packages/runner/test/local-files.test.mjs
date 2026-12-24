// 信頼できないテスト先の手で、手元のファイルを外へ出させない（#1366）。
// upload は files/ の中かを実体（リンクをたどった先）で確かめ、goto は Web の対象では http(s) だけ開く。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium と手元の HTTP サーバーを使う。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { execWebStep } from '../dist/drivers/web.js';
import { Step } from '@gnosis-echo/core';

let server;
let base;
let browser;
before(async () => {
  server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!doctype html><meta charset="utf-8"><h1>top</h1><input type="file" aria-label="f">');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  server.close();
  await browser.close();
});

const run = (page, raw, filesDir, extra = {}) =>
  execWebStep(page, Step.parse(raw), 3000, 0, () => undefined, undefined, filesDir, undefined, undefined, extra);

async function withPage(fn) {
  const page = await browser.newPage();
  try {
    await fn(page);
  } finally {
    await page.close();
  }
}

/** files/ と、その外に置いた「秘密」のファイル */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-local-files-'));
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'id_rsa'), 'SECRET');
  const filesDir = path.join(root, 'project', 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  fs.writeFileSync(path.join(filesDir, 'ok.csv'), 'a,b\n');
  return { root, outside, filesDir };
}

async function pickedNames(page) {
  return page.locator('input[type=file]').evaluate((el) => [...el.files].map((f) => f.name));
}

test('goto: file: は開かない（絶対の URL でも、file: のページからの相対でも）', async () => {
  await withPage(async (page) => {
    await assert.rejects(run(page, { action: 'goto', describe: 'd', path: 'file:///' }), /http\(s\)/);
    await assert.rejects(run(page, { action: 'goto', describe: 'd', path: 'FILE:///etc/passwd' }), /http\(s\)/);
    await assert.rejects(run(page, { action: 'goto', describe: 'd', path: 'data:text/html,<h1>x</h1>' }), /http\(s\)/);
    await assert.rejects(run(page, { action: 'goto', describe: 'd', path: 'javascript:alert(1)' }), /http\(s\)/);
    // 対象の URL が file: でも、相対の行き先は開かない（project.yaml の baseUrl は http(s) に限るが、念のため）
    await assert.rejects(run(page, { action: 'goto', describe: 'd', path: '/etc' }, undefined, { baseUrl: 'file:///' }), /http\(s\)/);
    assert.equal(page.url(), 'about:blank');
  });
});

test('goto: http(s) と基準からの相対・about:blank は今までどおり開く', async () => {
  const context = await browser.newContext({ baseURL: base });
  try {
    const page = await context.newPage();
    await run(page, { action: 'goto', describe: 'd', path: `${base}/a` });
    assert.equal(page.url(), `${base}/a`);
    await run(page, { action: 'goto', describe: 'd', path: '/b' }, undefined, { baseUrl: base });
    assert.equal(page.url(), `${base}/b`);
    await run(page, { action: 'goto', describe: 'd', path: 'about:blank' });
    assert.equal(page.url(), 'about:blank');
  } finally {
    await context.close();
  }
});

test('goto: Electron のアプリが対象（anyScheme）なら file: も開く', async () => {
  const { root } = project();
  try {
    const html = path.join(root, 'app.html');
    fs.writeFileSync(html, '<h1>app</h1>');
    await withPage(async (page) => {
      await run(page, { action: 'goto', describe: 'd', path: pathToFileURL(html).href }, undefined, { anyScheme: true });
      assert.match(page.url(), /^file:/);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('upload: files/ の中のリンクが外を指していたら上げない', async () => {
  const { root, outside, filesDir } = project();
  try {
    fs.symlinkSync(path.join(outside, 'id_rsa'), path.join(filesDir, 'key.txt'));
    fs.symlinkSync(outside, path.join(filesDir, 'dir'));
    await withPage(async (page) => {
      await page.goto(base);
      await assert.rejects(run(page, { action: 'upload', describe: 'd', selector: 'input[type=file]', file: 'key.txt' }, filesDir), /files\//);
      await assert.rejects(run(page, { action: 'upload', describe: 'd', selector: 'input[type=file]', file: 'dir/id_rsa' }, filesDir), /files\//);
      await assert.rejects(run(page, { action: 'upload', describe: 'd', selector: 'input[type=file]', file: 'key.txt', uploadAs: 'x.txt' }, filesDir), /files\//);
      assert.deepEqual(await pickedNames(page), []);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('upload: files/ 自体がリンクなら上げない', async () => {
  const { root, outside, filesDir } = project();
  try {
    const linked = path.join(root, 'project2', 'files');
    fs.mkdirSync(path.dirname(linked));
    fs.symlinkSync(outside, linked);
    await withPage(async (page) => {
      await page.goto(base);
      await assert.rejects(run(page, { action: 'upload', describe: 'd', selector: 'input[type=file]', file: 'id_rsa' }, linked), /files\//);
      assert.deepEqual(await pickedNames(page), []);
      // ふつうの files/ のファイルは上がる
      await run(page, { action: 'upload', describe: 'd', selector: 'input[type=file]', file: 'ok.csv' }, filesDir);
      assert.deepEqual(await pickedNames(page), ['ok.csv']);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('upload: files/ の中を指すリンクは、書いた名前で上がる', async () => {
  const { root, filesDir } = project();
  try {
    fs.symlinkSync(path.join(filesDir, 'ok.csv'), path.join(filesDir, 'alias.csv'));
    await withPage(async (page) => {
      await page.goto(base);
      await run(page, { action: 'upload', describe: 'd', selector: 'input[type=file]', file: 'alias.csv' }, filesDir);
      assert.deepEqual(await pickedNames(page), ['alias.csv']);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
