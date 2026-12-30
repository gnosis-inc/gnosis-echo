// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountToLogin, buildStart, chatStartAccount } from './build-account.ts';

test('buildStart: 計画の最初のアカウントで始める（会話が既定でも admin だけのテストは admin から）', () => {
  assert.deepEqual(buildStart({ chatAccount: 'default', itemAccounts: ['admin'], known: ['default', 'admin'] }), { accountId: 'admin' });
  assert.deepEqual(buildStart({ chatAccount: 'default', itemAccounts: ['admin', 'default'], known: ['default', 'admin'] }), { accountId: 'admin' });
});

test('buildStart: 計画に無い・知らないアカウントなら会話のアカウント', () => {
  assert.deepEqual(buildStart({ chatAccount: 'admin', itemAccounts: [], known: ['default', 'admin'] }), { accountId: 'admin' });
  assert.deepEqual(buildStart({ chatAccount: 'default', itemAccounts: ['ghost'], known: ['default', 'admin'] }), { accountId: 'default' });
});

test('buildStart: 起点は、会話のアカウントを使う項目だけが引き継ぐ', () => {
  const known = ['admin', 'member'];
  assert.deepEqual(buildStart({ chatAccount: 'admin', from: 'n-1', itemAccounts: [], known }), { accountId: 'admin', from: 'n-1' });
  assert.deepEqual(buildStart({ chatAccount: 'admin', from: 'n-1', itemAccounts: ['member', 'admin'], known }), { accountId: 'admin', from: 'n-1' });
  // 既定の起点から頼んでも、admin のテストは admin で。既定の経路は辿らせない
  assert.deepEqual(buildStart({ chatAccount: 'default', from: 'n-1', itemAccounts: ['admin'], known }), { accountId: 'admin' });
});

test('chatStartAccount: 選んでいなければテスト先の最初のアカウント。既定は保存があるか、アカウントの無いテスト先だけ', () => {
  const known = ['admin', 'member'];
  assert.equal(chatStartAccount({ known, defaultSaved: false }), 'admin');
  assert.equal(chatStartAccount({ picked: 'member', known, defaultSaved: false }), 'member');
  assert.equal(chatStartAccount({ picked: 'other-target', known, defaultSaved: true }), 'admin');
  assert.equal(chatStartAccount({ picked: 'default', known, defaultSaved: false }), 'admin');
  assert.equal(chatStartAccount({ picked: 'default', known, defaultSaved: true }), 'default');
  assert.equal(chatStartAccount({ known: [], defaultSaved: false }), 'default');
});

test('accountToLogin: 仕事のアカウントごとに、保存の無いものを 1 つずつ頼む（頼んだものは繰り返さない）', () => {
  const saved = (a: string) => a === 'admin';
  assert.equal(accountToLogin(['admin', 'member'], saved, new Set()), 'member');
  assert.equal(accountToLogin(['admin', 'member'], saved, new Set(['member'])), undefined);
  assert.equal(accountToLogin(['default'], () => false, new Set()), undefined);
});
