// CLI で流したテスト先をアプリの一覧に出す待ち行列と、CLI の証拠の容量（#1339）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLI_TARGETS_DIR, appsSharingUserData, DEFAULT_RUNS_QUOTA_MB, cliRunsQuotaMB, noteCliTarget, takeCliTargets } from '../dist/index.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-cli-targets-'));

test('CLI が書き残したテスト先を、アプリが受け取って空にする', () => {
  const ud = tmp();
  const a = path.join(ud, 'a');
  const b = path.join(ud, 'b');
  noteCliTarget(ud, a);
  noteCliTarget(ud, b);
  noteCliTarget(ud, a); // 同じ場所は 1 つにまとまる
  const got = takeCliTargets(ud);
  assert.deepEqual([...got].sort(), [a, b].sort());
  assert.deepEqual(fs.readdirSync(path.join(ud, CLI_TARGETS_DIR)), []);
  assert.deepEqual(takeCliTargets(ud), []);
});

test('相対パスは受け取らない', () => {
  const ud = tmp();
  fs.mkdirSync(path.join(ud, CLI_TARGETS_DIR));
  fs.writeFileSync(path.join(ud, CLI_TARGETS_DIR, 'x.txt'), 'rel/dir', 'utf8');
  fs.writeFileSync(path.join(ud, CLI_TARGETS_DIR, 'y.txt'), '/abs/dir', 'utf8');
  assert.deepEqual(takeCliTargets(ud), ['/abs/dir']);
});

test('別々のプロセスが同時に書き足しても、どれも失わない', async () => {
  const ud = tmp();
  const { spawn } = await import('node:child_process');
  const mod = new URL('../dist/index.js', import.meta.url).href;
  const dirs = Array.from({ length: 12 }, (_, i) => path.join(ud, `p${i}`));
  await Promise.all(
    dirs.map(
      (d) =>
        new Promise((resolve, reject) => {
          const c = spawn(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(mod)}); for (let i = 0; i < 20; i++) m.noteCliTarget(${JSON.stringify(ud)}, ${JSON.stringify(d)});`]);
          c.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
        }),
    ),
  );
  assert.deepEqual(takeCliTargets(ud).sort(), [...dirs].sort());
});

test('CLI の証拠の容量は 環境変数 → アプリの設定 → 既定 の順', () => {
  const ud = tmp();
  assert.equal(cliRunsQuotaMB(ud, {}), DEFAULT_RUNS_QUOTA_MB);
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ runsQuotaMB: 1000 }), 'utf8');
  assert.equal(cliRunsQuotaMB(ud, {}), 1000);
  assert.equal(cliRunsQuotaMB(ud, { GNOSIS_ECHO_RUNS_QUOTA_MB: '0' }), 0);
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ runsQuotaMB: 0 }), 'utf8');
  assert.equal(cliRunsQuotaMB(ud, {}), 0);
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ runsQuotaMB: -5 }), 'utf8');
  assert.equal(cliRunsQuotaMB(ud, {}), DEFAULT_RUNS_QUOTA_MB);
});

test('CLI の知らせは同じ userData のアプリにだけ送る（使い捨ての userData のテストが手元のアプリの一覧を埋めない）', () => {
  const app = (pid, userData) => ({ pid, endpoint: `/x/${pid}.sock`, token: 't', app: 'gnosis-echo', startedAt: '2026-12-16T00:00:00Z', ...(userData ? { userData } : {}) });
  const mine = app(1, '/u/desktop');
  const dev = app(2, '/u/desktop-dev-1');
  const old = app(3);
  assert.deepEqual(appsSharingUserData([mine, dev, old], '/u/desktop/', false).map((a) => a.pid), [1, 3]);
  // userData を明示した CLI（テスト・別の userData）は、userData を書かない古いアプリへも送らない
  assert.deepEqual(appsSharingUserData([mine, dev, old], '/tmp/echo-test/_userdata', true).map((a) => a.pid), []);
  assert.deepEqual(appsSharingUserData([mine, dev, old], '/u/desktop-dev-1', true).map((a) => a.pid), [2]);
});
