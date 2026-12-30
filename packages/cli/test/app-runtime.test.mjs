import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appRuntimeFor } from '../dist/app-runtime.js';

const APP = '/Applications/gnosis-echo.app/Contents/MacOS/gnosis-echo';
const USER_APP = '/Users/me/Applications/gnosis-echo.app/Contents/MacOS/gnosis-echo';
const ctx = (over = {}) => ({ platform: 'darwin', electron: undefined, env: {}, home: '/Users/me', args: ['run'], isGnosisApp: (a) => a === '/Applications/gnosis-echo.app', ...over });

test('mac のふつうの node ならアプリ本体を返す', () => {
  assert.equal(appRuntimeFor(ctx()), APP);
});

test('開発版のデータを使うときは、開発版のアプリで動かす', () => {
  const both = { isGnosisApp: (a) => a.startsWith('/Applications/') };
  assert.equal(appRuntimeFor(ctx({ ...both, edition: 'dev' })), '/Applications/gnosis-echo-dev.app/Contents/MacOS/gnosis-echo');
  assert.equal(appRuntimeFor(ctx({ ...both, edition: 'release' })), APP);
});

test('ユーザーの Applications にあるアプリも見つける', () => {
  assert.equal(appRuntimeFor(ctx({ isGnosisApp: (a) => a === '/Users/me/Applications/gnosis-echo.app' })), USER_APP);
});

test('アプリが無い・gnosis の署名でなければ node のまま', () => {
  assert.equal(appRuntimeFor(ctx({ isGnosisApp: () => false })), null);
});

test('すでにアプリ本体で動いていれば動かし直さない（無限に起動しない）', () => {
  assert.equal(appRuntimeFor(ctx({ electron: '44.0.0' })), null);
});

test('mac 以外は動かし直さない（キーチェーンの確認が無い）', () => {
  assert.equal(appRuntimeFor(ctx({ platform: 'linux' })), null);
  assert.equal(appRuntimeFor(ctx({ platform: 'win32' })), null);
});

test('試験と明示の指定では node のまま（試験を本物のキーチェーンに届かせない）', () => {
  assert.equal(appRuntimeFor(ctx({ env: { NODE_TEST_CONTEXT: 'child-v8' } })), null);
  assert.equal(appRuntimeFor(ctx({ env: { GNOSIS_ECHO_PLAIN_NODE: '1' } })), null);
});

test('キーチェーンに触らないコマンドは動かし直さない（署名の確認の分だけ遅くなるため）', () => {
  for (const args of [['browser', 'read'], ['--help'], ['--version'], []]) {
    assert.equal(appRuntimeFor(ctx({ args, isGnosisApp: () => assert.fail('確かめない') })), null);
  }
});
