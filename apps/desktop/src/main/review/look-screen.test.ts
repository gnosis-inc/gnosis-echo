import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observedScreenPath } from './screen-path.ts';
import { stuckOnLogin, waitForLook } from './look-login.ts';

const base = 'https://app.example.test/';

test('確認した画面の本当のパスを返す', () => {
  assert.equal(observedScreenPath(base, 'https://app.example.test/orders/12?token=x'), '/orders/12');
});
test('ログイン画面・別の環境・読めない URL は直さない', () => {
  assert.equal(observedScreenPath(base, 'https://app.example.test/login'), null);
  assert.equal(observedScreenPath(base, 'https://other.example.test/orders'), null);
  assert.equal(observedScreenPath(base, ''), null);
  assert.equal(observedScreenPath(base, 'https://app.example.test//evil.test/x'), null);
});
test('見に行くのタブがログイン切れで止まっているかを見分ける', () => {
  const orders = 'https://app.example.test/orders';
  assert.equal(stuckOnLogin(base, orders, 'https://app.example.test/login'), true);
  assert.equal(stuckOnLogin(base, orders, 'https://app.example.test/orders'), false);
  assert.equal(stuckOnLogin(base, orders, 'https://accounts.example.net/login'), true);
});
test('行き先がログイン画面そのものなら止めない', () => {
  assert.equal(stuckOnLogin(base, 'https://app.example.test/login', 'https://app.example.test/login'), false);
});

test('新しいタブは、移動が始まる前（空のページ）や読み込み中に終えず、あとでログイン画面へ移ったら理由を返す', async () => {
  const orders = 'https://app.example.test/orders';
  const script = [
    { url: 'about:blank', loading: false }, { url: 'about:blank', loading: false }, { url: orders, loading: true },
    { url: 'https://app.example.test/login', loading: false }, { url: 'https://app.example.test/login', loading: false },
  ];
  let n = 0;
  const read = () => script[Math.min(n++, script.length - 1)];
  assert.equal(await waitForLook(read, orders, base, { timeoutMs: 5000, stepMs: 1, sleep: async () => {} }), 'login');
});
test('開けたときは待たずに ok を返す。ずっとログイン画面なら時間切れで login', async () => {
  const orders = 'https://app.example.test/orders';
  assert.equal(await waitForLook(() => ({ url: orders, loading: false }), orders, base, { stepMs: 1, sleep: async () => {} }), 'ok');
  assert.equal(await waitForLook(() => ({ url: 'https://app.example.test/login', loading: false }), orders, base, { timeoutMs: 5, stepMs: 1, sleep: async () => {} }), 'login');
  assert.equal(await waitForLook(() => null, orders, base, { stepMs: 1, sleep: async () => {} }), 'ok');
});
