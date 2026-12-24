import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResponseCookies } from './response-cookies.ts';

test('ExtraInfo が先でも後でも、転送をまたいで応答の順に結び付く。値は保持しない', () => {
  const queue = new ResponseCookies();
  const got: unknown[] = [];
  queue.receive('tab:request', { 'Set-Cookie': 'first=TOPSECRET; Secure' });
  queue.expect('tab:request', (cookies) => got.push(cookies));
  queue.expect('tab:request', (cookies) => got.push(cookies));
  queue.receive('other:request', { 'set-cookie': 'other=TOPSECRET; HttpOnly' });
  queue.receive('tab:request', { 'Set-Cookie': 'second=TOPSECRET; HttpOnly' });
  assert.deepEqual(got, [
    [{ name: 'first', secure: true, httpOnly: false, expired: false }],
    [{ name: 'second', secure: false, httpOnly: true, expired: false }],
  ]);
  assert.ok(!JSON.stringify(got).includes('TOPSECRET'));
  queue.expect('other:request', (cookies) => got.push(cookies));
  assert.equal((got[2] as Array<{ name: string }>)[0].name, 'other');
});

test('Cookie が無い応答も順番に数える。閉じたセッションの待ちは捨てる', () => {
  const queue = new ResponseCookies();
  queue.receive('r', {});
  queue.expect('r', (cookies) => assert.deepEqual(cookies, []));
  queue.expect('r', () => assert.fail('古い応答に結び付けない'));
  queue.clear();
  queue.receive('r', { 'Set-Cookie': 'new=value' });
  queue.expect('r', (cookies) => assert.equal(cookies[0].name, 'new'));
});
