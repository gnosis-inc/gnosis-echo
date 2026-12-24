// 暗号化したログイン状態の保存から開き、閉じる前の書き戻しも暗号化のまま。鍵は環境変数で渡す（本物のキーチェーンに触らない）
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { isSealedSession, readStorageState, writeStorageState } from '@gnosis-echo/core';
import { newEchoContext } from '../dist/echo-context.js';
import { loadedState, saveStateBack } from '../dist/drivers/session-sync.js';

process.env.GNOSIS_ECHO_SESSION_KEY = crypto.randomBytes(32).toString('base64');

test('暗号化した保存から開けて、書き戻しも暗号化される', async () => {
  const server = http.createServer((req, res) => {
    const signedIn = /(^|;\s*)sid=ok/.test(req.headers.cookie ?? '');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(signedIn ? { 'set-cookie': 'seen=1; Path=/' } : {}) });
    res.end(signedIn ? '<h1>home</h1>' : '<h1>login</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-crypt-'));
  const file = path.join(dir, 'admin.json');
  writeStorageState(file, {
    cookies: [{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
    origins: [],
  });
  assert.equal(isSealedSession(fs.readFileSync(file)), true);
  const browser = await chromium.launch();
  try {
    const loaded = loadedState(file);
    const context = await newEchoContext(browser, { baseURL: base, storageState: file }, {});
    const page = await context.newPage();
    await page.goto('/');
    assert.equal(await page.textContent('h1'), 'home');
    assert.equal(await saveStateBack({ context, loaded, page, isWall: async () => false }), 'saved');
    assert.equal(isSealedSession(fs.readFileSync(file)), true);
    assert.equal(fs.readFileSync(file).includes('seen'), false);
    assert.ok(readStorageState(file).cookies.some((c) => c.name === 'seen'));
    await context.close();
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
