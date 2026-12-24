// run の --storage の読み方と、環境変数でログインするアカウント（ci-login.ts、#1073）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envLoginKind, envLoginProblem, parseStorageFlags } from '../dist/ci-login.js';

test('parseStorageFlags: <ファイル> は 1 つだけ、<アカウント>=<ファイル> は繰り返せる。混ぜられない', () => {
  const none = () => false;
  const plain = (r) => ('error' in r ? r : { ...r, byAccount: { ...r.byAccount } });
  assert.deepEqual(plain(parseStorageFlags([], none)), { byAccount: {} });
  assert.deepEqual(plain(parseStorageFlags(['state.json'], none)), { single: 'state.json', byAccount: {} });
  assert.deepEqual(plain(parseStorageFlags(['admin=a.json', 'sales-lead=./b=c.json', 'sales.admin=d.json', '_ops=e.json'], none)), { byAccount: { admin: 'a.json', 'sales-lead': './b=c.json', 'sales.admin': 'd.json', _ops: 'e.json' } });
  // Windows のパスや = で始まるものはアカウントとして読まない
  assert.deepEqual(plain(parseStorageFlags(['C:\\state.json'], none)), { single: 'C:\\state.json', byAccount: {} });
  assert.ok('error' in parseStorageFlags(['a.json', 'b.json'], none));
  assert.ok('error' in parseStorageFlags(['a.json', 'admin=b.json'], none));
  assert.ok('error' in parseStorageFlags(['admin=a.json', 'admin=b.json'], none));
  // constructor・__proto__ もアカウント名として受け取り、渡していない名前は継承した値を返さない
  const odd = parseStorageFlags(['constructor=a.json', '__proto__=b.json'], none);
  assert.equal(odd.byAccount.constructor, 'a.json');
  assert.equal(Object.getOwnPropertyDescriptor(odd.byAccount, '__proto__').value, 'b.json');
  assert.equal(parseStorageFlags([], none).byAccount.toString, undefined);
  // そのままの名前のファイルがあれば、= を含んでいても今まで通りファイル
  assert.deepEqual(plain(parseStorageFlags(['state=ci.json'], (f) => f === 'state=ci.json')), { single: 'state=ci.json', byAccount: {} });
});

test('envLoginKind: パスワードがあればフォームでログイン、--clerk ならメールアドレスだけでよい', () => {
  const keys = ['GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME', 'GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD'];
  const before = keys.map((k) => process.env[k]);
  try {
    process.env.GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME = 'a@example.test';
    delete process.env.GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD;
    assert.equal(envLoginKind('admin', false), null);
    assert.equal(envLoginKind('admin', true), 'clerk');
    process.env.GNOSIS_ECHO_ACCOUNT_ADMIN_PASSWORD = 'pw';
    assert.equal(envLoginKind('admin', false), 'password');
    assert.equal(envLoginKind('viewer', true), null);
  } finally {
    keys.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
  }
});

test('envLoginProblem: 環境変数でログインするのに _ORIGIN が無ければ理由を返す（値が無いアカウントは問わない）', () => {
  const keys = ['GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME', 'GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN'];
  const before = keys.map((k) => process.env[k]);
  try {
    process.env.GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME = 'a@example.test';
    delete process.env.GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN;
    assert.match(envLoginProblem('admin', true), /GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN/);
    assert.equal(envLoginProblem('admin', false), null);
    assert.equal(envLoginProblem('viewer', true), null);
    process.env.GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN = 'https://app.example.test';
    assert.equal(envLoginProblem('admin', true), null);
  } finally {
    keys.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
  }
});
