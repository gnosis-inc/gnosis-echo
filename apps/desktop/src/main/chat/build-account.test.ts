// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStartAccount } from './build-account.ts';

test('buildStartAccount: 計画の最初のアカウントで始める（会話が既定でも admin だけのテストは admin から）', () => {
  assert.equal(buildStartAccount({ chatAccount: 'default', itemAccounts: ['admin'], known: ['default', 'admin'] }), 'admin');
  assert.equal(buildStartAccount({ chatAccount: 'default', itemAccounts: ['admin', 'default'], known: ['default', 'admin'] }), 'admin');
});

test('buildStartAccount: 計画に無い・知らないアカウントなら会話のアカウント', () => {
  assert.equal(buildStartAccount({ chatAccount: 'admin', itemAccounts: [], known: ['default', 'admin'] }), 'admin');
  assert.equal(buildStartAccount({ chatAccount: 'default', itemAccounts: ['ghost'], known: ['default', 'admin'] }), 'default');
});

test('buildStartAccount: 起点のノードから作るときは会話のアカウントのまま', () => {
  assert.equal(buildStartAccount({ chatAccount: 'default', from: 'n-1', itemAccounts: ['admin'], known: ['default', 'admin'] }), 'default');
});
