// mobile doctor（#1005）。この PC で Android のアプリを試せるかを、何も入れずに確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const bin = path.join(import.meta.dirname, '..', 'dist', 'bin.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mobile-'));
const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, ANDROID_HOME: path.join(home, 'sdk'), ANDROID_SDK_ROOT: '', GNOSIS_ECHO_LANG: 'ja' };
const cli = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env });

test('SDK が無ければ入れ方を出して終了コード 1', () => {
  const r = cli('mobile', 'doctor');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✖ Android SDK: 見つかりません\n {4}→ Android Studio を入れる/);
  assert.match(r.stdout, /このままでは Android のアプリを試せません/);
  const j = JSON.parse(cli('mobile', 'doctor', '--json').stdout);
  assert.equal(j.ready, false);
  assert.deepEqual(j.items.map((i) => i.id), ['node', 'sdk']);
});

test('doctor 以外は使い方の誤り', () => {
  const r = cli('mobile');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /mobile の後ろに書けるのは doctor \/ setup だけです/);
});

test('doctor は Appium が入っているかも出す（無いだけなら試せない理由にしない）', () => {
  const j = JSON.parse(cli('mobile', 'doctor', '--json').stdout);
  assert.equal(j.appium.installed, false);
  assert.match(cli('mobile', 'doctor').stdout, /- Appium: まだ入っていません\n {4}→ gnosis-echo mobile setup で入れる/);
});
