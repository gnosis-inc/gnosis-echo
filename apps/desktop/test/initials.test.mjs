// 左端の帯の丸に出す頭文字のテスト（テスト先・アカウント）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountInitials, targetInitials } from '../out-test/initials.js';

test('テスト先は英数字の語の頭 2 つ、それ以外は先頭 2 文字', () => {
  assert.equal(targetInitials('gnosis echo'), 'GE');
  assert.equal(targetInitials('example'), 'EX');
  assert.equal(targetInitials('試すページ'), '試す');
});

test('アカウントは名前、なければメールの @ の前から', () => {
  assert.equal(accountInitials({ name: 'Sota Mamiya', email: 'a@example.com' }), 'SM');
  assert.equal(accountInitials({ email: 'taro.yamada@example.com' }), 'TY');
  assert.equal(accountInitials({ name: '  ', email: 'hanako@example.com' }), 'HA');
  assert.equal(accountInitials({ name: '山田 花子' }), '山田');
});

test('サインインしていなければ文字を出さない（人の形を出す）', () => {
  assert.equal(accountInitials(null), null);
  assert.equal(accountInitials({}), null);
});
