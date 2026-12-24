import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, createLineSplitter, encodeLine, writeTestGraph } from '@gnosis-echo/core';

for (const graph of [false, true]) for (const reason of [undefined, 'unattended', 'background']) {
  test(`${graph ? 'graph' : 'web'}: 中止した理由 ${reason ?? 'manual'} を本物の結果に残す`, { timeout: 120_000 }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cancel-'));
    const server = http.createServer((_, res) => res.end('<html><body>ready</body></html>'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const p = new Project(dir);
    p.writeConfig({ name: 'cancel', baseUrl: `http://127.0.0.1:${server.address().port}`, headed: false });
    const node = p.createNode({ title: '手を待つ', test: !graph, steps: [
      { action: 'goto', path: '/', describe: '開く' },
      { action: 'awaitUser', message: '操作してください', describe: '待つ' },
    ] });
    if (graph) writeTestGraph(p, { id: 'cancel', title: '待つ', purpose: '中止理由', features: ['待つ'], nodes: [{ id: 'h', use: node.id }, { id: 'c', after: ['h'], check: { confirms: '待つ', causedBy: 'h', steps: [{ action: 'expectVisible', text: 'ready', describe: '表示された' }] } }] });
    const id = graph ? 'cancel' : node.id;
    const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url)), '--workspace', dir, graph ? '--test' : '--case', id, '--run', 'r1', '--screen'], { stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    let stderr = '';
    const events = [];
    child.stderr.on('data', (s) => { stderr += s; });
    child.stdout.on('data', createLineSplitter((line) => {
      events.push(JSON.parse(line));
      if (JSON.parse(line).type === 'await:user') child.stdin.write(encodeLine({ type: 'run:cancel', ...(reason ? { reason } : {}) }));
    }));
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    assert.equal(code, 1, stderr + JSON.stringify(events));
    const file = path.join(dir, 'runs', 'r1', id, 'result.json');
    assert.ok(fs.existsSync(file), stderr);
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(result.status, 'failed');
    const text = JSON.stringify(result);
    const want = { unattended: /時刻のきっかけでは人の操作が必要な手順を実行できません/, background: /裏の実行では人の操作が必要な手順を実行できません/ };
    assert.match(text, reason ? want[reason] : /人が中止しました/);
    if (reason) assert.ok(!text.includes('人が中止しました'));
  });
}
