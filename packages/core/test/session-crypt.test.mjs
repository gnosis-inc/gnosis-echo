// ログイン状態の保存の暗号化。鍵は環境変数で渡す（本物のキーチェーンに触らない）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyKeychainRead, isSealedSession, loadSessionKey, prepareSessionKey, readStorageState, sealStoredSessions, sessionKeyState, writeStorageState } from '../dist/index.js';

const KEY = 'GNOSIS_ECHO_SESSION_KEY';
const state = {
  cookies: [{ name: 'sid', value: 'secret-cookie-value', domain: 'app.example.test', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' }],
  origins: [{ origin: 'https://app.example.test', localStorage: [{ name: 'token', value: 'secret-token' }] }],
};

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'echo-session-crypt-'));
}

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

const keyA = crypto.randomBytes(32).toString('base64');
const keyB = crypto.randomBytes(32).toString('base64');

test('鍵があれば暗号化して書き、同じ鍵で読める。ファイルに値は出ない', () => {
  const file = path.join(tmp(), 'acc.json');
  withKey(keyA, () => {
    writeStorageState(file, state);
    const data = fs.readFileSync(file);
    assert.equal(isSealedSession(data), true);
    assert.equal(data.includes('secret-cookie-value'), false);
    assert.equal(data.includes('secret-token'), false);
    assert.equal(readStorageState(file).cookies[0].value, 'secret-cookie-value');
  });
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('鍵が無い・違うときは開けず未ログイン扱い（null）', () => {
  const file = path.join(tmp(), 'acc.json');
  withKey(keyA, () => writeStorageState(file, state));
  assert.equal(withKey(keyB, () => readStorageState(file)), null);
  assert.equal(withKey(undefined, () => readStorageState(file)), null);
});

test('書き換えられた暗号文は開かない', () => {
  const file = path.join(tmp(), 'acc.json');
  withKey(keyA, () => writeStorageState(file, state));
  const data = fs.readFileSync(file);
  data[data.length - 1] ^= 1;
  fs.writeFileSync(file, data);
  assert.equal(withKey(keyA, () => readStorageState(file)), null);
});

test('前の版の平文の保存も読める', () => {
  const file = path.join(tmp(), 'acc.json');
  fs.writeFileSync(file, JSON.stringify(state));
  assert.equal(withKey(keyA, () => readStorageState(file)).origins[0].localStorage[0].value, 'secret-token');
});

test('鍵が無ければ平文で書く（0600）', () => {
  const file = path.join(tmp(), 'acc.json');
  withKey(undefined, () => writeStorageState(file, state));
  assert.equal(isSealedSession(fs.readFileSync(file)), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('起動時の暗号化し直しは、ログイン状態の形のファイルだけを書き換える', () => {
  const root = tmp();
  const dir = path.join(root, 'sessions', 'proj');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'admin.json'), JSON.stringify(state));
  const meta = JSON.stringify({ loginUrl: 'https://app.example.test/login' });
  fs.writeFileSync(path.join(dir, 'admin.meta.json'), meta);
  fs.writeFileSync(path.join(dir, 'other.json'), JSON.stringify({ hello: 1 }));
  assert.equal(withKey(undefined, () => sealStoredSessions([path.join(root, 'sessions')])), 0);
  assert.equal(withKey(keyA, () => sealStoredSessions([path.join(root, 'sessions'), path.join(root, 'missing')])), 1);
  assert.equal(isSealedSession(fs.readFileSync(path.join(dir, 'admin.json'))), true);
  assert.equal(fs.readFileSync(path.join(dir, 'admin.meta.json'), 'utf8'), meta);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'other.json'), 'utf8')).hello, 1);
  assert.equal(withKey(keyA, () => readStorageState(path.join(dir, 'admin.json'))).cookies[0].name, 'sid');
  // 2 回目は何もしない
  assert.equal(withKey(keyA, () => sealStoredSessions([path.join(root, 'sessions')])), 0);
});

test('鍵の状態: 環境変数の鍵があれば env、キーチェーンを見ない設定なら off（試験はキーチェーンに触らない）', () => {
  const prev = process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
  delete process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
  try {
    assert.equal(withKey(keyA, () => sessionKeyState()), 'env');
    assert.equal(withKey(undefined, () => sessionKeyState()), 'off');
    // 32 バイトでない鍵は使わない
    assert.equal(withKey('c2hvcnQ=', () => sessionKeyState()), 'off');
  } finally {
    if (prev !== undefined) process.env.GNOSIS_ECHO_SESSION_KEYCHAIN = prev;
  }
});

/** キーチェーンの代役。creates に作った回数が残る */
function fakeStore(first) {
  const store = {
    current: first,
    creates: 0,
    probe: () => store.current,
    create: (value) => {
      store.creates++;
      store.current = { state: 'ok', value };
    },
  };
  return store;
}

test('鍵は項目が無いと分かったときだけ、create でだけ作る', () => {
  const made = fakeStore({ state: 'none' });
  const r = loadSessionKey('create', made);
  assert.equal(made.creates, 1);
  assert.equal(r.state, 'keychain');
  assert.equal(r.key.length, 32);

  const readOnly = fakeStore({ state: 'none' });
  assert.equal(loadSessionKey('read', readOnly).state, 'none');
  assert.equal(readOnly.creates, 0);
});

test('読めない・壊れている・ある鍵は上書きしない', () => {
  for (const [first, state] of [
    [{ state: 'unreadable' }, 'unreadable'],
    [{ state: 'ok', value: 'c2hvcnQ=' }, 'unreadable'],
    [{ state: 'ok', value: keyA }, 'keychain'],
    [{ state: 'unavailable' }, 'off'],
  ]) {
    const store = fakeStore(first);
    assert.equal(loadSessionKey('create', store).state, state);
    assert.equal(store.creates, 0);
  }
});

test('作るのに失敗したら平文のまま（鍵なし）', () => {
  const store = { probe: () => ({ state: 'none' }), create: () => { throw new Error('denied'); } };
  assert.deepEqual(loadSessionKey('create', store), { key: null, state: 'none' });
});

test('起動が重なっても鍵は 1 回だけ作られ、権利の無い方は上書きしない', () => {
  const prev = process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
  try {
    withKey(undefined, () => {
      const shared = fakeStore({ state: 'none' });
      prepareSessionKey(false, shared); // 権利を取れなかった 2 つ目
      prepareSessionKey(true, shared); // 権利を取った本体
      prepareSessionKey(false, shared); // 後から起動して権利を取れなかった方
      assert.equal(shared.creates, 1);
      assert.equal(shared.current.state, 'ok');
    });
  } finally {
    prepareSessionKey(true, fakeStore({ state: 'unavailable' }));
    if (prev === undefined) delete process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
    else process.env.GNOSIS_ECHO_SESSION_KEYCHAIN = prev;
  }
});

test('キーチェーンを読んだ結果の分類: 無いと分かるときだけ none、ほかの失敗は読めない', () => {
  assert.deepEqual(classifyKeychainRead(() => 'v'), { state: 'ok', value: 'v' });
  assert.deepEqual(classifyKeychainRead(() => null), { state: 'none' });
  assert.deepEqual(classifyKeychainRead(() => { throw new Error('No matching entry found in secure storage'); }), { state: 'none' });
  assert.deepEqual(classifyKeychainRead(() => { throw new Error('User interaction is not allowed.'); }), { state: 'unreadable' });
});

test('起動時の準備: 配布版は鍵を作ってから read にし、開発起動は作らない。子は read を受け継ぐ', () => {
  const prev = process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
  try {
    withKey(undefined, () => {
      const dev = fakeStore({ state: 'none' });
      delete process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
      prepareSessionKey(false, dev);
      assert.equal(dev.creates, 0);
      assert.equal(process.env.GNOSIS_ECHO_SESSION_KEYCHAIN, 'read');

      // 親から read を受け継いで起動しても、配布版は鍵を作る
      const packaged = fakeStore({ state: 'none' });
      prepareSessionKey(true, packaged);
      assert.equal(packaged.creates, 1);
      assert.equal(process.env.GNOSIS_ECHO_SESSION_KEYCHAIN, 'read');
      assert.equal(sessionKeyState(), 'keychain');

      const file = path.join(tmp(), 'acc.json');
      writeStorageState(file, state);
      assert.equal(isSealedSession(fs.readFileSync(file)), true);
    });
  } finally {
    // 作った鍵の覚えを消す（ほかの試験はキーチェーンに触らない）
    prepareSessionKey(true, fakeStore({ state: 'unavailable' }));
    if (prev === undefined) delete process.env.GNOSIS_ECHO_SESSION_KEYCHAIN;
    else process.env.GNOSIS_ECHO_SESSION_KEYCHAIN = prev;
  }
});
