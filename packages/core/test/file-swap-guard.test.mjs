// ファイルを入れ替える git の操作を断る条件（アプリと CLI で共通。#1041）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appBusyOf, fileSwapRefusal } from '../dist/index.js';

process.env.GNOSIS_ECHO_LANG = 'ja';

test('テストを流している・組み立てている間だけ断る。流している方を先に見る', () => {
  assert.equal(appBusyOf({ running: false, building: false }), null);
  assert.equal(appBusyOf({ running: true, building: false }), 'run');
  assert.equal(appBusyOf({ running: false, building: true }), 'build');
  assert.equal(appBusyOf({ running: true, building: true }), 'run');
  assert.equal(fileSwapRefusal(null), null);
  assert.equal(fileSwapRefusal(undefined), null);
  assert.equal(fileSwapRefusal('run'), '実行中はファイルを入れ替えられません');
  assert.equal(fileSwapRefusal('build'), '確認項目を組み立てている最中はファイルを入れ替えられません');
});
