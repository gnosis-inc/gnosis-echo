// Electron のつなぎ方のうち、手元を守る決まり: 秘密を渡さない・HOME を分ける・リポジトリの外を起動しない。
// 本物のアプリでの通しは echo-test/desktop（gnosis-echo run --project echo-test/desktop）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { appKeychainArgs } from '@gnosis-echo/core';
import { appEnv, appBuildMissing, checkAppBuild, appLogLine, resolveAppCwd, resolveElectronBin } from '../dist/drivers/electron.js';

test('環境変数は決めたものだけ渡し、HOME 類は使い捨てに向ける', () => {
  const env = appEnv('/tmp/h', { PATH: '/bin', HOME: '/Users/me', OPENAI_API_KEY: 'x', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '-r evil', GH_TOKEN: 'y' });
  assert.equal(env.PATH, '/bin');
  assert.equal(env.HOME, '/tmp/h');
  assert.equal(env.USERPROFILE, '/tmp/h');
  assert.equal(env.GNOSIS_ECHO_UNDER_TEST, '1');
  assert.equal(Buffer.from(env.GNOSIS_ECHO_SESSION_KEY, 'base64').length, 32);
  for (const k of ['OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'GH_TOKEN']) assert.equal(env[k], undefined, k);
});

test('HOME を分けた mac のアプリには仮のキーチェーンを使わせる（「キーチェーンが見つかりません」の窓を出さない）', () => {
  assert.deepEqual(appKeychainArgs('darwin'), ['--use-mock-keychain']);
  assert.deepEqual(appKeychainArgs('win32'), []);
  assert.deepEqual(appKeychainArgs('linux'), []);
});

test('cwd はリポジトリの中だけ', () => {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-repo-')));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const project = path.join(repo, 'echo-test', 'desktop');
  const app = path.join(repo, 'apps', 'desktop');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(app, { recursive: true });
  assert.equal(resolveAppCwd(project, '../../apps/desktop'), app);
  assert.throws(() => resolveAppCwd(project, '../../..'), /target\.cwd/);
  assert.throws(() => resolveAppCwd(project, '/'), /target\.cwd/);
  assert.throws(() => resolveAppCwd(project, 'nothing'), /target\.cwd/);
  // リンクで外へ出るのも断る
  fs.symlinkSync(os.tmpdir(), path.join(project, 'out'));
  assert.throws(() => resolveAppCwd(project, 'out'), /target\.cwd/);
});

test('git の管理外ならプロジェクトの中だけ', () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-plain-')));
  const inner = path.join(dir, 'p');
  fs.mkdirSync(path.join(inner, 'app'), { recursive: true });
  assert.equal(resolveAppCwd(inner, 'app'), path.join(inner, 'app'));
  assert.throws(() => resolveAppCwd(inner, '..'), /target\.cwd/);
});

test('起動ファイルが無ければ断り、src より古ければ知らせる', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-build-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ main: 'out/main.js' }));
  assert.throws(() => checkAppBuild(dir, ['.']), /out\/main\.js/);
  assert.equal(checkAppBuild(dir, ['other.js']), null);
  assert.equal(appBuildMissing(dir, ['.']), true);
  assert.equal(appBuildMissing(dir, ['other.js']), false);
  fs.mkdirSync(path.join(dir, 'out'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'out/main.js'), '');
  assert.equal(appBuildMissing(dir, ['.']), false);
  fs.writeFileSync(path.join(dir, 'src/a.ts'), '');
  fs.utimesSync(path.join(dir, 'out/main.js'), new Date(1000), new Date(1000));
  assert.match(checkAppBuild(dir, ['.']), /src\//);
  fs.utimesSync(path.join(dir, 'src/a.ts'), new Date(500), new Date(500));
  assert.equal(checkAppBuild(dir, ['.']), null);
});

test('Electron の本体は対象のプロジェクトの node_modules から探し、中のコードは読み込まない', () => {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'echo-bin-')));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const app = path.join(repo, 'apps', 'a');
  fs.mkdirSync(app, { recursive: true });
  assert.throws(() => resolveElectronBin(repo, app), /Electron/);
  const pkg = path.join(repo, 'node_modules', 'electron');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'path.txt'), 'electron-bin');
  fs.writeFileSync(path.join(pkg, 'dist', 'electron-bin'), '');
  fs.writeFileSync(path.join(pkg, 'index.js'), 'throw new Error("読み込まれた")');
  assert.equal(resolveElectronBin(repo, app), path.join(pkg, 'dist', 'electron-bin'));
  // リポジトリの外へ出る path.txt は断る
  fs.writeFileSync(path.join(pkg, 'path.txt'), '../../../../../../../../bin/sh');
  assert.throws(() => resolveElectronBin(repo, app), /Electron/);
});

test('本体のログには文面を残さず、エラーの種類とスタックの場所だけ残す', () => {
  for (const line of ['password: hunter2', 'hunter2', 'Error: invalid verification code 123456', 'ふつうの出力', 'warning 123456']) {
    assert.equal(appLogLine(line), null, line);
  }
  assert.equal(appLogLine('TypeError: code 123456 is wrong'), 'TypeError');
  assert.equal(appLogLine('    at foo (/app/a.js:1:2)'), '    at /app/a.js:1:2');
  assert.equal(appLogLine('    at https://x.example/?token=abc:1:2'), null);
});
