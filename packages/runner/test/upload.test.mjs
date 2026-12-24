// upload の uploadAs: files/ のファイルの中身を、実行ごとの名前で上げる。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, writeTestGraph } from '@gnosis-echo/core';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/** 上げたファイルの名前・種類・行数を一覧に出すサービス */
function uploadService() {
  const state = { files: [] };
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const name = /filename="([^"]*)"/.exec(body)?.[1] ?? '';
        const type = /Content-Type: ([^\r\n]*)/.exec(body)?.[1] ?? '';
        const content = body.split('\r\n\r\n').slice(1).join('\r\n\r\n').split('\r\n--')[0];
        state.files.push({ name, type, rows: content.split(/\r?\n/).filter((l) => l.trim()).length });
        res.writeHead(303, { location: '/' });
        res.end();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body><form method="post" enctype="multipart/form-data"><input type="file" name="f" aria-label="ファイル"><button>アップロード</button></form>
<ul>${state.files.map((f) => `<li>${f.name}（${f.rows} 行）</li>`).join('')}</ul></body></html>`);
  });
  return { server, state };
}

test('uploadAs があると、files/ の中身を実行ごとの名前で上げる', { timeout: 60_000 }, async () => {
  const { server, state } = uploadService();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-upload-'));
  try {
    const p = new Project(dir);
    p.writeConfig({ name: 'up', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 3000, headed: false });
    fs.mkdirSync(p.filesDir, { recursive: true });
    fs.writeFileSync(path.join(p.filesDir, 'echo-sales.csv'), '月,売上\n1月,100\n', 'utf8');
    const up = p.createNode({
      title: 'CSV を上げる',
      test: false,
      steps: [
        { action: 'goto', path: '/', describe: 'トップを開く' },
        { action: 'upload', selector: 'input[type=file]', file: 'echo-sales.csv', uploadAs: '{{csv}}', describe: '「{{csv}}」として上げるファイルを選ぶ' },
        { action: 'click', role: 'button', name: 'アップロード', describe: 'アップロードを押す' },
      ],
    });
    p.writeNode({ ...p.readNode(up.id), makes: { csv: 'echo-test-{{token}}-sales.csv' } });
    writeTestGraph(p, {
      id: 'up',
      title: 'CSV を上げられる',
      purpose: '上げた CSV が行数つきで一覧に出る',
      features: ['CSV のアップロード'],
      nodes: [
        { id: 'u', use: up.id },
        { id: 'c', after: ['u'], check: { confirms: 'CSV のアップロード', causedBy: 'u', steps: [{ action: 'expectVisible', text: '{{csv}}（2 行）', describe: '{{csv}} が 2 行で出る' }] } },
      ],
    });
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [entry, '--workspace', dir, '--test', 'up', '--run', 'r1', '--token', 'cd34'], { stdio: 'ignore' });
      child.on('close', resolve);
    });
    const file = path.join(dir, 'runs', 'r1', 'up', 'result.json');
    assert.ok(fs.existsSync(file), `結果がありません（終了 ${code}）`);
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(result.status, 'passed', JSON.stringify(result.units));
    assert.deepEqual(state.files, [{ name: 'echo-test-cd34-sales.csv', type: 'text/csv', rows: 2 }]);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
