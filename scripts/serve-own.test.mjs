// 試すためのサーバーを、同じ PC の別の実行と取り合わずに立てる（serve-own.mjs、#1223）。
// 別の実行の代わりは別のプロセスで立てる（serveOwn は同期で待つので、同じプロセスのサーバーは止められない）
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { portOpen, serveOwn } from './serve-own.mjs';

const SITE = 'echo-test/desktop/fixture-site.mjs';

/** 空いている番号 */
function freePort() {
  const r = spawnSync(process.execPath, ['-e', "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"], { encoding: 'utf8' });
  return Number(r.stdout.trim());
}

/** 別の実行の代わり: port で聞き、ms たったら終わる。返事の中身は「別の実行」 */
function other(port, ms) {
  const code = `const s=require('http').createServer((q,r)=>r.end('別の実行')).listen(${port},'127.0.0.1',()=>console.log('up'));setTimeout(()=>s.close(),${ms})`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise((resolve) => child.stdout.once('data', () => resolve(child)));
}

/** 聞いている相手の返事（別のプロセスで取る） */
function body(port) {
  return spawnSync(process.execPath, ['-e', `fetch('http://127.0.0.1:${port}/').then(r=>r.text()).then(t=>process.stdout.write(t))`], { encoding: 'utf8' }).stdout;
}

test('空いていれば、自分のサーバーを立てて返す。stop で止まる', () => {
  const port = freePort();
  const server = serveOwn(SITE, port, { log: () => {} });
  try {
    assert.match(body(port), /試験のサイト/);
  } finally {
    server.stop();
  }
  for (let i = 0; i < 50 && portOpen(port); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  assert.equal(portOpen(port), false);
});

test('別の実行が使っていたら借りずに待ち、空いてから自分のサーバーを立てる', async () => {
  const port = freePort();
  await other(port, 1_500);
  const said = [];
  const server = serveOwn(SITE, port, { log: (m) => said.push(m), label: '試験のサイト' });
  try {
    // 借りていれば「別の実行」が返る
    assert.match(body(port), /試験のサイト/);
    assert.equal(said.length, 1);
    assert.match(said[0], /別の実行が 試験のサイト（127\.0\.0\.1:\d+）を使っています/);
  } finally {
    server.stop();
  }
});

test('待っても空かなければ、理由を付けて止める', async () => {
  const port = freePort();
  const holder = await other(port, 10_000);
  try {
    assert.throws(() => serveOwn(SITE, port, { log: () => {}, waitMs: 500 }), /別のもの（同じ PC の別の実行など）がこの番号を使っています/);
  } finally {
    holder.kill();
  }
});

test('サーバーそのものが立ち上がらなければ、空くのを待たずに止める', () => {
  const port = freePort();
  assert.throws(() => serveOwn('scripts/does-not-exist.mjs', port, { log: () => {}, upMs: 1_000 }), /立ち上がりません/);
});
