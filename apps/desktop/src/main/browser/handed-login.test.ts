import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handedBounced, handedLoginDone } from './handed-login.ts';

test('コードの入力待ち: 欄があるうち・探せないうちはログインできたと見ない', () => {
  for (const field of [true, null]) {
    assert.equal(handedLoginDone({ field, seen: true, before: 'a', now: 'b' }), false);
  }
});

test('コードの入力待ち: 欄を見てから消えたら、印が変わらなくても（サーバー側だけで済むログイン）できたと見る', () => {
  assert.equal(handedLoginDone({ field: false, seen: true, before: 'a', now: 'a' }), true);
  assert.equal(handedLoginDone({ field: false, seen: true, before: null, now: null }), true);
});

test('コードの入力待ち: 欄を見ないまま無いときは、印が変わったときだけできたと見る（パスワードを送った直後の途中の画面では待つ）', () => {
  assert.equal(handedLoginDone({ field: false, seen: false, before: 'a', now: 'a' }), false);
  assert.equal(handedLoginDone({ field: false, seen: false, before: null, now: 'b' }), false, '渡したときの印が読めていなければ比べない');
  assert.equal(handedLoginDone({ field: false, seen: false, before: 'a', now: null }), false);
  assert.equal(handedLoginDone({ field: false, seen: false, before: 'a', now: 'b' }), true);
});

const bounce = { field: false, seen: true, onLogin: true, start: true } as const;

test('コードの入力待ち: 欄を見てから消えて最初のログイン画面（ログインの欄が見える）なら、戻されたと見て待ちをやめる', () => {
  assert.equal(handedBounced(bounce), true);
});

test('コードの入力待ち: 欄が見えている・探せない・ログイン画面でない・読めないうちは、戻されたと見ない', () => {
  assert.equal(handedBounced({ ...bounce, field: true }), false, 'コードの画面そのものがログイン画面に見えるサイト');
  assert.equal(handedBounced({ ...bounce, field: null }), false);
  assert.equal(handedBounced({ ...bounce, onLogin: false }), false);
  assert.equal(handedBounced({ ...bounce, onLogin: null }), false);
});

test('コードの入力待ち: 欄を一度も見ないままのログイン画面は、パスワードを送った直後の途中かもしれないので待つ', () => {
  assert.equal(handedBounced({ ...bounce, seen: false }), false);
});

test('コードの入力待ち: コードを送ったあと欄を隠して確かめている途中（URL は login のまま・最初の欄は無い）では流し直さない', () => {
  assert.equal(handedBounced({ ...bounce, start: false }), false);
  assert.equal(handedBounced({ ...bounce, start: null }), false, '最初の欄を探せないうちも待つ');
});
