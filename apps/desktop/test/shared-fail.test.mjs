// 結果の画面の「共有部分で失敗しています」を出すか（#1131）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedFailure } from '../out-test/shared-fail.js';

const ok = (sourceNode, handId = sourceNode) => ({ status: 'passed', sourceNode, handId });
const fail = (sourceNode, handId = sourceNode) => ({ status: 'failed', sourceNode, handId });

test('節にその場で書いた手で落ちたら出さない（節の key はテストの id と違っても）', () => {
  assert.equal(sharedFailure('miss', [ok('open'), fail('shown')]), null);
});

test('遷移図の手を use で取り込んだ節で落ちたら出す', () => {
  const failed = fail('login', 'top.sign-in');
  assert.equal(sharedFailure('checkout', [ok('open'), failed]), failed);
});

test('別のテストを use で入れ子にした中で落ちたら出す', () => {
  const failed = fail('setup/agree');
  assert.equal(sharedFailure('checkout', [failed]), failed);
});

test('古い形（cases/）の実行は、手の元がテストの id と違えば出す', () => {
  const shared = { status: 'failed', sourceNode: 'login' };
  assert.equal(sharedFailure('checkout', [shared]), shared);
  assert.equal(sharedFailure('checkout', [{ status: 'failed', sourceNode: 'checkout' }]), null);
});

test('落ちた手が無い・元が分からないなら出さない', () => {
  assert.equal(sharedFailure('miss', [ok('open'), ok('shown')]), null);
  assert.equal(sharedFailure('miss', [{ status: 'failed' }]), null);
});
