import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { applyJobs, handOff, parseIdleSeconds, parsePower, parseSleepDisabled, reachable, setConcurrent } from '../dist/index.js';

test('pmset の出力から電源と電池を読む', () => {
  assert.deepEqual(parsePower("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t97%; discharging; 3:20 remaining present: true"),
    { onAc: false, battery: 97 });
  assert.deepEqual(parsePower("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining"), { onAc: true, battery: 100 });
  // デスクトップ機
  assert.deepEqual(parsePower("Now drawing from 'AC Power'\n"), { onAc: true, battery: null });
});

test('ioreg の出力から最後の入力からの秒数を読む。読めなければ 0（使っている扱い）', () => {
  assert.equal(parseIdleSeconds('  |   "HIDIdleTime" = 42000000000\n'), 42);
  assert.equal(parseIdleSeconds(''), 0);
});

test('pmset -g の出力からスリープを止める設定を読む', () => {
  assert.equal(parseSleepDisabled(' SleepDisabled\t\t1\n sleep                0\n'), true);
  assert.equal(parseSleepDisabled(' SleepDisabled\t\t0\n'), false);
  assert.equal(parseSleepDisabled(' sleep                1\n'), false);
});

test('届いた印は 200 と 401 だけ。WAF の 403・つながらないは届かない', async (t) => {
  const server = http.createServer((req, res) => {
    res.statusCode = req.url === '/ok' ? 401 : 403;
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  // 手元の proxy の設定に左右されないよう、127.0.0.1 は直につなぐ
  process.env.NO_PROXY = process.env.no_proxy = '127.0.0.1';
  assert.equal(await reachable([`${url}/ok`]), true);
  assert.equal(await reachable([`${url}/ok`, `${url}/waf`]), false);
  assert.equal(await reachable(['http://127.0.0.1:9/'], undefined, 2), false);
});

test('config.toml の concurrent を書き換える。無ければ先頭に足す', () => {
  assert.equal(setConcurrent('concurrent = 3\ncheck_interval = 0\n', 1), 'concurrent = 1\ncheck_interval = 0\n');
  assert.equal(setConcurrent('[[runners]]\n  name = "x"\n', 2), 'concurrent = 2\n[[runners]]\n  name = "x"\n');
});

/** launchctl・docker を偽物にする。running は runner が動いているか（呼ばれるたびに次の値を使う） */
function fakeExec(runningSeq) {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'launchctl' && args[0] === 'print') return (runningSeq.length > 1 ? runningSeq.shift() : runningSeq[0]) ? 'state = running' : 'state = not running';
    return '';
  };
  return { exec, calls };
}

function tempConfig(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-host-'));
  const file = path.join(dir, 'config.toml');
  fs.writeFileSync(file, text);
  return file;
}

test('0 本は走っているジョブを終えてから止め、1 本以上は起こす', async () => {
  const config = tempConfig('concurrent = 3\n');
  const r = { config, label: 'x.runner', dockerSocket: '/tmp/none.sock' };
  let f = fakeExec([true]);
  assert.deepEqual(await applyJobs(r, 0, { exec: f.exec }), [{ kind: 'concurrent', jobs: 1 }, { kind: 'stop' }]);
  assert.equal(fs.readFileSync(config, 'utf8'), 'concurrent = 1\n');
  assert.ok(f.calls.some((c) => c.startsWith('launchctl kill SIGQUIT')));
  f = fakeExec([false]);
  assert.deepEqual(await applyJobs(r, 2, { exec: f.exec }), [{ kind: 'concurrent', jobs: 2 }, { kind: 'start' }]);
  // 起こす直前に手放しが始まっていたら起こさない
  f = fakeExec([false]);
  assert.deepEqual(await applyJobs(r, 2, { exec: f.exec, mayStart: () => false }), []);
  assert.ok(!f.calls.some((c) => c.startsWith('launchctl kickstart')));
  // 試しだけなら書き換えも起動もしない
  f = fakeExec([false]);
  await applyJobs(r, 3, { exec: f.exec, dryRun: true });
  assert.equal(fs.readFileSync(config, 'utf8'), 'concurrent = 2\n');
  assert.ok(!f.calls.some((c) => c.startsWith('launchctl kickstart')));
});

test('手放すときは SIGTERM で返させ、止まらなければ SIGKILL', async () => {
  const r = { config: '', label: 'x.runner', dockerSocket: '' };
  let f = fakeExec([true, true, false]);
  assert.equal(await handOff(r, { exec: f.exec, stepMs: 1 }), 'returned');
  assert.ok(f.calls.some((c) => c.startsWith('launchctl kill SIGTERM')));
  assert.ok(!f.calls.some((c) => c.includes('SIGKILL')));
  f = fakeExec([true]);
  assert.equal(await handOff(r, { exec: f.exec, stepMs: 1, waitMs: 3 }), 'killed');
  f = fakeExec([false]);
  assert.equal(await handOff(r, { exec: f.exec }), 'not-running');
});
