// 共有の持ち主とサインインの関係（owner-signout.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindsToForget, ownerSignedOut, syncAccount } from './owner-signout.ts';

test('同期に使うのは、持ち主がこの PC にいれば持ち主（使用中を替えても止めない）。いなければ使用中', () => {
  assert.equal(syncAccount('a', 'b', ['a', 'b']), 'a');
  assert.equal(syncAccount('a', 'a', ['a']), 'a');
  assert.equal(syncAccount('a', 'b', ['b']), 'b');
  assert.equal(syncAccount(undefined, 'b', ['b']), 'b');
  assert.equal(syncAccount(undefined, null, []), null);
});

test('持ち主が外れたと決めるのは、見ていた一覧から持ち主が消えたときだけ（起動直後・ほかの人の出入りでは消さない）', () => {
  assert.equal(ownerSignedOut('a', ['a', 'b'], ['b']), true);
  assert.equal(ownerSignedOut('a', ['a'], []), true);
  assert.equal(ownerSignedOut('a', null, []), false);
  assert.equal(ownerSignedOut('a', ['a', 'b'], ['a']), false);
  assert.equal(ownerSignedOut('a', ['b'], []), false);
  assert.equal(ownerSignedOut(undefined, ['a'], []), false);
});

test('消すのは入にしているログイン情報の種類だけ（AI の接続は消さない）', () => {
  assert.deepEqual(kindsToForget({ logins: true, totp: true, sessions: true, passkeys: true }), ['logins', 'totp', 'sessions', 'passkeys']);
  assert.deepEqual(kindsToForget({ logins: false, totp: true, sessions: false, passkeys: true }), ['totp', 'passkeys']);
  assert.deepEqual(kindsToForget({ ai: true } as never), []);
});
