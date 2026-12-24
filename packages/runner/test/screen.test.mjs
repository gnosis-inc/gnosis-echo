// --screen: 親（アプリ）が実況を映す実行。手動のステップがあってもブラウザの窓は開かず、
// 止まっている間の操作は user:screen で届く。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, createLineSplitter, encodeLine, writeTestGraph } from '@gnosis-echo/core';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/** 画面いっぱいのボタン。押すと「押しました」と、ブラウザの名乗り（headless かどうか）を出す */
const PAGE = `<!doctype html><html><body style="margin:0">
<button style="position:fixed;inset:0;width:100%;height:100%" onclick="document.getElementById('out').textContent='押しました ' + navigator.userAgent">押す</button>
<p id="out" style="position:fixed;bottom:0;margin:0;pointer-events:none"></p></body></html>`;

test('手動のステップは窓を開かず、映した画面での操作が止まっているタブに届く', { timeout: 60_000 }, async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-screen-'));
  try {
    const p = new Project(dir);
    // project.yaml は headed: true（アプリが作る既定）。--screen ならそれでも窓は開かない
    p.writeConfig({ name: 'scr', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 3000, headed: true });
    const hand = p.createNode({
      title: '人が押す',
      test: false,
      steps: [
        { action: 'goto', path: '/', describe: 'トップを開く' },
        { action: 'awaitUser', message: 'ボタンを押してください', describe: '人がボタンを押す' },
      ],
    });
    writeTestGraph(p, {
      id: 'scr',
      title: '人が押せる',
      purpose: '映した画面で押したことがページに届く',
      features: ['手動のステップ'],
      nodes: [
        { id: 'h', use: hand.id },
        { id: 'c', after: ['h'], check: { confirms: '手動のステップ', causedBy: 'h', steps: [{ action: 'expectVisible', text: 'HeadlessChrome', describe: '窓の無いブラウザで押された' }] } },
      ],
    });
    const events = [];
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [entry, '--workspace', dir, '--test', 'scr', '--run', 'r1', '--screen'], { stdio: ['pipe', 'pipe', 'ignore'] });
      const send = (cmd) => child.stdin.write(encodeLine(cmd));
      child.stdout.on(
        'data',
        createLineSplitter((line) => {
          const e = JSON.parse(line);
          events.push(e);
          if (e.type !== 'await:user') return;
          send({ type: 'user:screen', input: { kind: 'mouse', event: 'down', x: 0.5, y: 0.5, button: 'left', clickCount: 1 } });
          send({ type: 'user:screen', input: { kind: 'mouse', event: 'up', x: 0.5, y: 0.5, button: 'left', clickCount: 1 } });
          // 操作が伝わってから続行する（届いた順に処理されるので、少し待てば足りる）
          setTimeout(() => send({ type: 'user:continue' }), 500);
        }),
      );
      child.on('close', resolve);
    });
    const file = path.join(dir, 'runs', 'r1', 'scr', 'result.json');
    assert.ok(fs.existsSync(file), `結果がありません（終了 ${code}）`);
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(result.status, 'passed', JSON.stringify(result.units));
    const frame = events.find((e) => e.type === 'frame');
    assert.ok(frame && frame.width > 0 && frame.height > 0, '実況のコマにページの大きさが付いていません');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
