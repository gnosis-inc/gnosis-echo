// 探検モード（--map）の確認。手元の http サーバを本当に巡り、状態に見分けの素材（signature）が付き、
// 押し尽くした状態ごとに map:expanded が出ることを見る。先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

const TOP = `<!doctype html><html><body><h1>トップ</h1><nav><a href="/list">一覧</a><a href="/about">概要</a></nav>
<button>削除</button></body></html>`;
const LIST = `<!doctype html><html><body><h1>一覧</h1><a href="/">トップへ</a><button aria-haspopup="menu" onclick="document.getElementById('m').hidden=false">歯車</button>
<div id="m" role="menu" hidden><div role="menuitem">設定</div></div></body></html>`;
const ABOUT = `<!doctype html><html><body><h1>概要</h1><a href="/">トップへ</a></body></html>`;

test('--map: 状態に signature が付き、押し尽くした状態に map:expanded が出る', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.url === '/list' ? LIST : req.url === '/about' ? ABOUT : TOP);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-map-'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), `name: t\nbaseUrl: http://127.0.0.1:${server.address().port}\nstepTimeoutMs: 3000\n`);
  const child = spawn(process.execPath, [entry, '--workspace', dir, '--map', '--depth', '2', '--budget-ms', '60000'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => (out += c.toString()));
  child.stderr.on('data', (c) => (err += c.toString()));
  const code = await new Promise((r) => child.on('close', r));
  server.close();
  const events = out
    .split('\n')
    .filter((l) => l.trim().startsWith('{'))
    .map((l) => JSON.parse(l));
  assert.equal(code, 0, err);
  const states = events.filter((e) => e.type === 'map:state').map((e) => e.state);
  const done = events.find((e) => e.type === 'map:done');
  assert.ok(done && !done.loginWall, 'map:done が来る');
  assert.ok(states.length >= 3, `トップ・一覧・概要が見つかる（${states.length}）`);
  for (const s of states) {
    assert.equal(typeof s.signature, 'string');
    assert.ok(s.signature.startsWith(`${s.path}\n`), '見分けの素材はパスで始まる');
  }
  const top = states.find((s) => s.depth === 0);
  assert.match(top.signature, /- heading "トップ"/);
  const expanded = events.filter((e) => e.type === 'map:expanded');
  assert.ok(expanded.some((e) => e.stateId === top.id && e.complete === true), 'トップは押し尽くした');
  const edges = events.filter((e) => e.type === 'map:edge').map((e) => e.edge);
  assert.ok(edges.some((e) => e.from === top.id && e.control.name === '一覧'), '一覧への辺');
  assert.ok(events.some((e) => e.type === 'map:skipped' && e.control.name === '削除'), '削除は押さない');
});
