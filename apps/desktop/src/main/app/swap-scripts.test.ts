// `npm test -w @gnosis-echo/desktop`。入れ替えスクリプトを偽のフォルダで本当に動かす
// （macOS では sh 版、Windows では PowerShell 版。それぞれ動く OS でだけ走る）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SWAP_SCRIPT_SH, SWAP_SCRIPT_WINDOWS } from './swap-scripts.ts';

/** もう終わっているプロセスの PID（スクリプトは「アプリの終了を待つ」ので、待たずに進む）。 */
function finishedPid(): number {
  const r = spawnSync(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  if (!r.pid) throw new Error('could not spawn');
  return r.pid;
}

/** 偽のアプリ 2 つ（今の版 old / 新しい版 new）と退避先・ログを用意する。 */
function setup(appBase: string, prevBase: string) {
  const app = path.join(appBase, 'gnosis-echo-app');
  const next = path.join(appBase, 'win-unpacked');
  const prev = path.join(prevBase, 'previous', 'gnosis-echo-app');
  const log = path.join(prevBase, 'update.log');
  for (const [dir, marker] of [
    [app, 'old'],
    [next, 'new'],
  ]) {
    fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'resources', 'marker.txt'), marker);
  }
  fs.writeFileSync(log, '');
  return { app, next, prev, log };
}

const marker = (dir: string) => fs.readFileSync(path.join(dir, 'resources', 'marker.txt'), 'utf8');

test('sh 版: 終了を待って退避 → 新しい版を置く → open で起動し直す', { skip: process.platform !== 'darwin' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-swap-'));
  const { app, next, prev, log } = setup(root, root);
  // 本物の open（Finder でフォルダが開く）の代わりに、呼ばれた引数を書き留めるだけのもの
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const opened = path.join(root, 'opened.txt');
  fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> "${opened}"\n`, { mode: 0o755 });

  const r = spawnSync('/bin/sh', ['-c', SWAP_SCRIPT_SH, 'echo-swap', String(finishedPid()), app, next, prev, log], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, fs.readFileSync(log, 'utf8'));
  assert.equal(marker(app), 'new');
  assert.equal(marker(prev), 'old');
  assert.equal(fs.existsSync(next), false);
  assert.match(fs.readFileSync(log, 'utf8'), /\[swap\] done/);
  assert.equal(fs.readFileSync(opened, 'utf8').trim(), app);
  fs.rmSync(root, { recursive: true, force: true });
});

function runWindowsSwap(appBase: string, prevBase: string) {
  const { app, next, prev, log } = setup(appBase, prevBase);
  // 起動し直す「実行ファイル」はすぐ終わるバッチにしておく
  const exe = 'run.cmd';
  for (const dir of [app, next]) fs.writeFileSync(path.join(dir, exe), '@echo off\r\nexit /b 0\r\n');
  const script = path.join(prevBase, 'swap.ps1');
  fs.writeFileSync(script, SWAP_SCRIPT_WINDOWS, 'utf8');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, String(finishedPid()), app, next, prev, log, exe],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 },
  );
  const text = fs.readFileSync(log, 'utf8');
  assert.equal(r.status, 0, `${text}\n${r.stdout}\n${r.stderr}`);
  assert.equal(marker(app), 'new', text);
  assert.equal(marker(prev), 'old', text);
  assert.equal(fs.existsSync(next), false);
  assert.match(text, /\[swap\].* done \(previous version kept/);
}

/**
 * テストが作ったフォルダを消す。Windows では、起動し直したプロセスや索引・保護の仕組みがしばらく掴んでいて
 * EBUSY になることがある（再試行 5 秒でも足りない）。入れ替えの検査は済んでいるので、消せなければ残して知らせる
 * （一時フォルダと .echo-swap-* は git に入らない）。
 */
function cleanup(dir: string, note: (msg: string) => void) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 500 });
  } catch (e) {
    note(`could not remove ${path.basename(dir)} (${(e as NodeJS.ErrnoException).code ?? 'error'}); left in place`);
  }
}

test('PowerShell 版: 同じドライブの中で入れ替える', { skip: process.platform !== 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-swap-'));
  t.after(() => cleanup(root, (m) => t.diagnostic(m)));
  runWindowsSwap(root, root);
});

test('PowerShell 版: アプリと作業フォルダが別のドライブでも入れ替える', { skip: process.platform !== 'win32' }, (t) => {
  // CI の Windows ランナーは作業場所が D:、TEMP が C: なので、ここで別ドライブの経路が通る
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-swap-'));
  const here = fs.mkdtempSync(path.join(process.cwd(), '.echo-swap-'));
  t.after(() => {
    cleanup(work, (m) => t.diagnostic(m));
    cleanup(here, (m) => t.diagnostic(m));
  });
  if (path.parse(work).root.toLowerCase() === path.parse(here).root.toLowerCase()) {
    t.skip('同じドライブしか無い');
    return;
  }
  runWindowsSwap(here, work);
});
