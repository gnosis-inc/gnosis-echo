// 秘密を 1 つの暗号化したファイルにまとめる置き場（#1362）。鍵は環境変数、前の版のキーチェーンはメモリの代役（本物に触らない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deleteInternalSecret, readInternalSecretStrict, resolveInternalSecret, resolveSecret, saveLogin, readLoginSecrets, setInternalSecret, setSecret, deleteSecret, useMemoryKeyring } from '../dist/index.js';

const KEY = 'GNOSIS_ECHO_SESSION_KEY';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-secret-vault-'));
const vault = path.join(dir, 'secrets.sealed');
process.env.GNOSIS_ECHO_SECRETS_VAULT = vault;
delete process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
useMemoryKeyring(true);

const keyA = crypto.randomBytes(32).toString('base64');
const keyB = crypto.randomBytes(32).toString('base64');

function withKey(key, fn) {
  const prev = process.env[KEY];
  if (key) process.env[KEY] = key;
  else delete process.env[KEY];
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env[KEY];
    else process.env[KEY] = prev;
  }
}

const reset = () => fs.rmSync(vault, { force: true });

test('鍵があれば値は 1 つのファイルに暗号化して入り、キーチェーンには置かない。ファイルに値は出ない', () => {
  reset();
  withKey(keyA, () => {
    setInternalSecret('GNOSIS_ECHO_T1', 'value-one-secret');
    setSecret('T_SITE_PASS', 'value-two-secret');
    assert.equal(resolveInternalSecret('GNOSIS_ECHO_T1').value, 'value-one-secret');
    assert.equal(resolveSecret('T_SITE_PASS').value, 'value-two-secret');
  });
  const data = fs.readFileSync(vault);
  assert.equal(data.includes('value-one-secret'), false);
  assert.equal(data.includes('T_SITE_PASS'), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(vault).mode & 0o777, 0o600);
  // 鍵が無ければ前の版の置き場（ここではメモリ）を見るので、ファイルの値は見えない
  assert.equal(withKey(undefined, () => resolveInternalSecret('GNOSIS_ECHO_T1')), null);
});

test('消すと読めなくなる', () => {
  reset();
  withKey(keyA, () => {
    setSecret('T_GONE', 'x');
    assert.equal(deleteSecret('T_GONE'), true);
    assert.equal(resolveSecret('T_GONE'), null);
    setInternalSecret('GNOSIS_ECHO_T2', 'y');
    assert.equal(deleteInternalSecret('GNOSIS_ECHO_T2'), true);
    assert.equal(readInternalSecretStrict('GNOSIS_ECHO_T2'), null);
  });
});

test('前の版のキーチェーンの値は、読んだときに置き場へ移して項目を消す（保存したログイン以外）', () => {
  reset();
  // 前の版: 鍵が無い状態で書くと 1 件ずつの項目になる
  withKey(undefined, () => setInternalSecret('GNOSIS_ECHO_TOTP_old', 'totp-key'));
  withKey(keyA, () => assert.equal(readInternalSecretStrict('GNOSIS_ECHO_TOTP_old'), 'totp-key'));
  // 項目は消えている（鍵なしで読むと無い）が、置き場からは読める
  assert.equal(withKey(undefined, () => readInternalSecretStrict('GNOSIS_ECHO_TOTP_old')), null);
  assert.equal(withKey(keyA, () => readInternalSecretStrict('GNOSIS_ECHO_TOTP_old')), 'totp-key');
});

test('前の版の保存したログインは読まずに捨てる（ログインし直せば保存し直せる）', () => {
  reset();
  const storage = path.join(dir, 'acc.json');
  withKey(undefined, () => saveLogin(storage, { origin: 'https://app.example.test', loginUrl: 'https://app.example.test/login', username: 'u', password: 'old-pass' }));
  assert.equal(withKey(undefined, () => readLoginSecrets(storage)).password, 'old-pass');
  assert.equal(withKey(keyA, () => readLoginSecrets(storage)), null);
  // 保存し直せば置き場に入る
  withKey(keyA, () => {
    assert.equal(saveLogin(storage, { origin: 'https://app.example.test', loginUrl: 'https://app.example.test/login', username: 'u', password: 'new-pass' }), true);
    assert.equal(readLoginSecrets(storage).password, 'new-pass');
  });
});

test('開けない置き場（鍵が変わった）は「無い」と取り違えて上書きしない', () => {
  reset();
  withKey(keyA, () => setInternalSecret('GNOSIS_ECHO_T3', 'keep-me'));
  const before = fs.readFileSync(vault);
  withKey(keyB, () => {
    assert.equal(resolveInternalSecret('GNOSIS_ECHO_T3'), null);
    assert.throws(() => setInternalSecret('GNOSIS_ECHO_T4', 'z'), /secret store|秘密の置き場/);
  });
  assert.deepEqual(fs.readFileSync(vault), before);
  assert.equal(withKey(keyA, () => resolveInternalSecret('GNOSIS_ECHO_T3')).value, 'keep-me');
});

test('落ちたプロセスが残したロックは取り直す', () => {
  reset();
  fs.writeFileSync(vault + '.lock', JSON.stringify({ pid: 2 ** 22 + 12345, nonce: 'x' }));
  withKey(keyA, () => setInternalSecret('GNOSIS_ECHO_T5', 'after-crash'));
  assert.equal(withKey(keyA, () => resolveInternalSecret('GNOSIS_ECHO_T5')).value, 'after-crash');
  assert.equal(fs.existsSync(vault + '.lock'), false);
});
