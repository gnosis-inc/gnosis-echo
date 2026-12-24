// echo のテストを当てる間だけ立てる、試すためのサーバー（LP の apps/site/serve.mjs・echo-test/desktop/fixture-site.mjs）を立てる。
// 同じ PC で別の実行（ほかのワークスペースの npm run ci・npm run echo-test）が同じ番号を使っていたら、借りずに空くまで待つ。
// 借りると、先の実行が終わってサーバーを止めたところで、こちらの移動が届かなくなり chrome-error で落ちていた（#1223）。
// ci.mjs は同期で書いてあるので、ここも同期で待つ（聞いているかは別のプロセスで繋いでみる）
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 空くまで待つ上限（別の実行が使い終わるまで） */
const WAIT_MS = 15 * 60_000;
/** 立てたサーバーが聞き始めるまでの上限 */
const UP_MS = 10_000;

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 127.0.0.1:<port> で誰かが聞いているか */
export function portOpen(port) {
  const probe = `require('net').connect(${Number(port)},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`;
  return spawnSync(process.execPath, ['-e', probe], { stdio: 'ignore' }).status === 0;
}

/**
 * script を PORT=<port> で立て、自分が立てたものが聞き始めてから返す（サーバーは聞き始めたら http://127.0.0.1:<port>/ の行を出す決まり）。
 * 番号を別のものが使っていれば、空くまで待つ（待ち始めに一度だけ知らせる）。waitMs を過ぎても空かなければ投げる。
 * upMs たっても聞き始めず、ほかの誰も聞いていなければ、サーバーが立ち上がらないとして投げる（空くのは待たない）。
 * 返す stop() で止める
 */
export function serveOwn(script, port, { label = script, env = process.env, waitMs = WAIT_MS, upMs = UP_MS, log = console.log } = {}) {
  const until = Date.now() + waitMs;
  let told = false;
  for (;;) {
    if (!portOpen(port)) {
      const started = start(script, port, env, upMs);
      if (started) return started;
      // 聞き始めず、ほかの誰も聞いていない: 取り合いではなく、サーバーそのものが立ち上がらない。空くのを待っても直らない
      if (!portOpen(port)) throw new Error(`${label}（127.0.0.1:${port}）が立ち上がりません`);
    }
    if (Date.now() > until) {
      throw new Error(`${label}（127.0.0.1:${port}）を立てられません: ${Math.round(waitMs / 60_000)} 分待っても、別のもの（同じ PC の別の実行など）がこの番号を使っています`);
    }
    if (!told) {
      log(`同じ PC の別の実行が ${label}（127.0.0.1:${port}）を使っています。終わるのを待ちます`);
      told = true;
    }
    sleep(1_000);
  }
}

/** 立てて、聞き始めたら止め方を返す。聞き始めなければ（同時に立てた別の実行に先を越された など）止めて null */
function start(script, port, env, upMs) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-serve-'));
  const out = path.join(dir, 'out.txt');
  const fd = openSync(out, 'w');
  let child;
  try {
    child = spawn(process.execPath, [script], { env: { ...env, PORT: String(port) }, stdio: ['ignore', fd, 'ignore'] });
  } finally {
    closeSync(fd);
  }
  const stop = () => {
    child.kill();
    // Windows は止めた直後にまだ書き手がファイルを掴んでいることがある。残っても使い捨ての置き場なので構わない
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  };
  const line = `127.0.0.1:${port}`;
  for (const end = Date.now() + upMs; Date.now() < end; sleep(100)) {
    if (readFileSync(out, 'utf8').includes(line) && portOpen(port)) return { stop };
  }
  stop();
  return null;
}
