// useMemoryKeyring: キーチェーンの代わりにメモリを使う（echo-test/desktop が開発者の PC のキーチェーンへ書かないため）。
// このプロセスだけに効くので、別のテストファイルには影響しない（node --test はファイルごとにプロセスを分ける）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteInternalSecret, keyringAvailable, resolveInternalSecret, setInternalSecret, useMemoryKeyring } from '../dist/index.js';

const NAME = `GNOSIS_ECHO_MEMKEY_TEST_${process.pid}`;

test('メモリのキーチェーン: 書いて読んで消せる。OS のキーチェーンが無くても使える', () => {
  useMemoryKeyring();
  assert.equal(keyringAvailable(), true);
  assert.equal(resolveInternalSecret(NAME)?.value ?? null, null);
  setInternalSecret(NAME, JSON.stringify({ password: 'p' }));
  assert.equal(resolveInternalSecret(NAME)?.value, JSON.stringify({ password: 'p' }));
  assert.equal(resolveInternalSecret(NAME)?.source, 'keyring');
  deleteInternalSecret(NAME);
  assert.equal(resolveInternalSecret(NAME)?.value ?? null, null);
});
