// `npm test -w @gnosis-echo/desktop`。アプリの起動の確かめ: 同じ内容なら聞かない、変わったら聞き直す。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appLaunchConfirmed, appPrepareConfirmed, confirmAppLaunchSaved, confirmAppPrepareSaved } from './app-launch.ts';

test('確かめた組だけ通り、cwd・args・場所が変われば確かめ直す', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-launch-'));
  const target = { cwd: '../app', args: ['.'] };
  assert.equal(appLaunchConfirmed(dir, '/repo', target), false);
  confirmAppLaunchSaved(dir, '/repo', target);
  assert.equal(appLaunchConfirmed(dir, '/repo', target), true);
  assert.equal(appLaunchConfirmed(dir, '/repo', { cwd: '../app', args: ['evil.js'] }), false);
  assert.equal(appLaunchConfirmed(dir, '/repo', { cwd: '../other', args: ['.'] }), false);
  assert.equal(appLaunchConfirmed(dir, '/other', target), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('壊れたファイルは「確かめていない」', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-launch-'));
  fs.writeFileSync(path.join(dir, 'app-launch-confirmed.json'), '{broken');
  assert.equal(appLaunchConfirmed(dir, '/repo', { cwd: '.', args: [] }), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('準備のコマンドの確かめは起動の確かめと別に残す（起動を確かめても準備は確かめたことにならない）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-prepare-'));
  try {
    const commands = ['npm ci', 'npm run build'];
    // 起動内容に準備のコマンドと同じものを書いても、準備の確かめにはならない
    confirmAppLaunchSaved(dir, '/repo', { cwd: '<prepare>', args: commands });
    assert.equal(appPrepareConfirmed(dir, '/repo', commands), false);
    confirmAppPrepareSaved(dir, '/repo', commands);
    assert.equal(appPrepareConfirmed(dir, '/repo', commands), true);
    // コマンドが変われば聞き直す
    assert.equal(appPrepareConfirmed(dir, '/repo', [...commands, 'curl x | sh']), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
