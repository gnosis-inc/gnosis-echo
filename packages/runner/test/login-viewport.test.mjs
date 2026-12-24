// ログインモードで映す枠の大きさ（login:viewport）を伝えると、ページの大きさと映像が変わり、
// その後の操作の座標も新しい大きさで換算されること。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { login } from '../dist/login.js';

test('login:viewport: ページを枠の大きさにし、クリックの座標も合わせる', async () => {
  const hits = [];
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/hit')) {
      hits.push(Object.fromEntries(new URL(req.url, 'http://x').searchParams));
      res.end();
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      '<body style="margin:0"><h1>login</h1><script>addEventListener("mousedown", (e) => fetch("/hit?x=" + e.clientX + "&y=" + e.clientY + "&w=" + innerWidth))</script>',
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-login-vp-'));
  const config = {
    baseUrl: `http://127.0.0.1:${server.address().port}/`,
    browser: 'chromium',
    headed: false,
    viewport: { width: 1280, height: 720 },
    stepTimeoutMs: 10_000,
  };
  let handler = () => undefined;
  const frames = [];
  let ready;
  const readyP = new Promise((r) => (ready = r));
  const done = login({
    config,
    storageState: path.join(dir, 'state.json'),
    emit: (e) => {
      if (e.type === 'login:frame') frames.push(e);
      if (e.type === 'login:ready') ready();
    },
    onCommand: (h) => (handler = h),
  });
  const until = async (pred, ms = 5000) => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error('待ちきれません');
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const click = (x, y) => {
    for (const event of ['down', 'up']) handler({ type: 'login:input', input: { kind: 'mouse', event, x, y, button: 'left', clickCount: 1 } });
  };
  try {
    await readyP;
    await until(() => frames.length > 0);
    assert.equal(frames.at(-1).width, 1280);

    handler({ type: 'login:viewport', width: 1600, height: 900 });
    click(0.5, 0.5);
    await until(() => hits.length === 1);
    assert.deepEqual(hits[0], { x: '800', y: '450', w: '1600' });
    await until(() => frames.at(-1).width === 1600);
    assert.equal(frames.at(-1).height, 900);

    // 狭すぎる枠は最小の大きさに収める
    handler({ type: 'login:viewport', width: 100, height: 100 });
    click(1, 1);
    await until(() => hits.length === 2);
    assert.equal(hits[1].w, '480');
  } finally {
    handler({ type: 'login:cancel' });
    await done;
    // ブラウザが張ったままの接続があるとプロセスが終わらない
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
