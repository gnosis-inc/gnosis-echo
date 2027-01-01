// AI の確認を始めるとき、見えているタブからアカウントを決める・決められなければ何をすればよいかを言う（#1799）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountOfVisibleTab } from './visible-account.ts';

const accounts = () => [
  { id: 'member', label: 'メンバー', saved: false },
  { id: 'admin', label: '管理者', saved: true },
];

test('見えているタブのアカウントで始める（ログインを選んだ新しいブラウザも）', () => {
  assert.equal(accountOfVisibleTab([{ active: false, account: 'member' }, { active: true, account: 'admin' }], accounts), 'admin');
  assert.equal(accountOfVisibleTab([{ active: true, account: 'admin', fresh: 3, login: true }], accounts), 'admin');
  assert.equal(accountOfVisibleTab([], accounts), null);
});

test('アカウントの無いブラウザなら、見ているブラウザと開けばよいブラウザを画面の名前で言う', () => {
  assert.throws(() => accountOfVisibleTab([{ active: true, account: 'default', fresh: 12 }], accounts), /「ブラウザ 12」.*「＋ タブ」から「管理者のブラウザ」を開いて/);
  assert.throws(() => accountOfVisibleTab([{ active: true, account: 'default', common: true }], accounts), /「共通のブラウザ」.*「管理者のブラウザ」を開いて/);
  // ログインを保存したアカウントが無ければ、一覧の最初のもの
  assert.throws(() => accountOfVisibleTab([{ active: true, account: 'default', fresh: 1 }], () => accounts().slice(0, 1)), /「メンバーのブラウザ」/);
  assert.throws(() => accountOfVisibleTab([{ active: true, account: 'default', common: true }], () => []), (e: Error) => !e.message.includes('＋ タブ'));
});
