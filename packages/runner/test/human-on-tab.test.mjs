// 手での操作（awaitUser）のあるテストをどのブラウザで走らせるか。
// CLI の実行（--human-on-tab）は人が触れるように echo のタブを頼み、アプリの中の実行と、自分でログインするテストは自前のブラウザのまま。
// 先に `npm run build` で core と runner の dist を作っておく。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project, createLineSplitter } from '@gnosis-echo/core';

const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));

/** タブを頼んだら 'tab'、頼まずに人を待ち始めたら 'own' */
async function where(steps, flags) {
  const server = http.createServer((_q, res) => res.end('<h1>トップ</h1><input aria-label="コード">'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-human-tab-'));
  const p = new Project(dir);
  p.writeConfig({ name: 'h', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 3000 });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'tests', 'h.yaml'),
    JSON.stringify({
      id: 'h', title: '人', purpose: '人が操作する', features: ['手'],
      nodes: [
        { id: 'a', steps: [{ action: 'goto', path: '/', describe: '開く' }, ...steps] },
        { id: 'c', after: ['a'], check: { confirms: '手', causedBy: 'a', steps: [{ action: 'expectVisible', text: 'トップ', describe: '出る' }] } },
      ],
    }),
  );
  const child = spawn(process.execPath, [entry, '--workspace', dir, '--test', 'h', '--run', 'r1', '--attach', ...flags], { stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (c) => (err += c));
  try {
    return await new Promise((resolve, reject) => {
      child.stdout.on('data', createLineSplitter((line) => {
        const e = JSON.parse(line);
        if (e.type === 'tab:open') resolve('tab');
        if (e.type === 'await:user' || e.type === 'await:input') resolve('own');
      }));
      child.on('close', () => reject(new Error(`どちらにもならずに終わった: ${err}`)));
    });
  } finally {
    child.kill('SIGKILL');
    server.close();
    server.closeAllConnections();
  }
}

const HAND = { action: 'awaitUser', message: '押す', describe: '人が押す' };
const CODE = { action: 'awaitUserInput', prompt: 'コード', role: 'textbox', name: 'コード', describe: 'コードを入れる' };

test('手での操作のあるテストは、--human-on-tab のときだけ echo のタブで走る', { timeout: 60_000 }, async () => {
  const [cli, app, login] = await Promise.all([where([HAND], ['--human-on-tab']), where([HAND], []), where([HAND, CODE], ['--human-on-tab'])]);
  assert.equal(cli, 'tab');
  assert.equal(app, 'own');
  assert.equal(login, 'own', '自分でログインするテストは人のセッションに触れない');
});
