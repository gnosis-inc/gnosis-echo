// タブの中継口の認証に合言葉を返すのは、開いた中継口（127.0.0.1:<port>）に聞かれたときだけ（#1141）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proxyCredentials } from './net-proxy-auth.ts';

const relay = { name: 'customer-vpn', host: '127.0.0.1' as const, port: 4567, username: 'echo', password: 'p', server: 'http://127.0.0.1:4567' };
const relays = new Map([[4567, relay]]);

test('開いた中継口のプロキシの認証にだけ合言葉を返す', () => {
  assert.equal(proxyCredentials({ isProxy: true, host: '127.0.0.1', port: 4567 }, relays), relay);
  // サイトの Basic 認証・ほかのポート・ほかのプロキシには返さない
  assert.equal(proxyCredentials({ isProxy: false, host: '127.0.0.1', port: 4567 }, relays), undefined);
  assert.equal(proxyCredentials({ isProxy: true, host: '127.0.0.1', port: 9999 }, relays), undefined);
  assert.equal(proxyCredentials({ isProxy: true, host: 'proxy.example.test', port: 4567 }, relays), undefined);
});
