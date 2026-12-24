// project.yaml のアカウント・受信口の書き換え（アプリの画面と CLI の accounts / inbox が使う）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, addAccount, inboxSecretName, loadModel, removeAccount, removeInbox, saveInbox, updateAccount, writeScreen } from '../dist/index.js';

function makeProject() {
  const p = new Project(fs.mkdtempSync(`${os.tmpdir()}/echo-edit-`));
  p.writeConfig({ name: 'サンプル', baseUrl: 'http://127.0.0.1:4599', accounts: [{ id: 'admin', label: '管理者' }] });
  return p;
}

test('アカウント: 足す・書き換える・予約語と重複は断る', () => {
  const p = makeProject();
  addAccount(p, { id: 'member', label: 'メンバー', note: '  ' });
  assert.deepEqual(p.readConfig().accounts.map((a) => a.id), ['admin', 'member']);
  assert.equal(p.readConfig().accounts[1].note, undefined);
  assert.throws(() => addAccount(p, { id: 'member', label: 'x' }), /すでに|already/);
  assert.throws(() => addAccount(p, { id: 'default', label: 'x' }), /予約語|reserved/);
  updateAccount(p, { id: 'member', label: '一般' });
  assert.equal(p.readConfig().accounts[1].label, '一般');
  assert.throws(() => updateAccount(p, { id: 'nobody', label: 'x' }));
});

test('アカウント: 既定（accounts に無い default）は名前だけ defaultAccountLabel に入る', () => {
  const p = makeProject();
  updateAccount(p, { id: 'default', label: '  ふだんのブラウザ ' });
  assert.equal(p.readConfig().defaultAccountLabel, 'ふだんのブラウザ');
  assert.deepEqual(p.readConfig().accounts.map((a) => a.id), ['admin']);
  assert.throws(() => updateAccount(p, { id: 'default', label: '   ' }));
});

test('アカウント: 遷移図が使っていても消せる（参照を外す）。消すとログイン状態のファイルも消える', () => {
  const p = makeProject();
  addAccount(p, { id: 'member', label: 'メンバー' });
  writeScreen(p, { id: 's-top', title: 'トップ', path: '/', accounts: ['admin'], hands: [] });
  const session = path.join(fs.mkdtempSync(`${os.tmpdir()}/echo-sess-`), 'member.json');
  fs.writeFileSync(session, '{}');
  writeScreen(p, { id: 's-two', title: '二つ', path: '/two', accounts: ['admin', 'member'], hands: [] });
  removeAccount(p, 'admin', session);
  assert.deepEqual(p.readConfig().accounts.map((a) => a.id), ['member']);
  assert.equal(loadModel(p).model.screens.find((s) => s.id === 's-top').accounts, undefined);
  assert.deepEqual(loadModel(p).model.screens.find((s) => s.id === 's-two').accounts, ['member']);
  addAccount(p, { id: 'admin', label: '管理' });
  removeAccount(p, 'member', session);
  assert.deepEqual(p.readConfig().accounts.map((a) => a.id), ['admin']);
  assert.equal(fs.existsSync(session), false);
  assert.throws(() => removeAccount(p, 'member', session));
});

test('受信口: 足す・同じ位置で書き換える・消す', () => {
  const p = makeProject();
  saveInbox(p, { id: 'mail', kind: 'mailpit', url: 'http://localhost:8025' });
  saveInbox(p, { id: 'chat', kind: 'slack', channel: 'qa', tokenFrom: 'SLACK_TOKEN' });
  // was を付けずに同じ id = その受信口の書き換え（画面の編集）。別の id に名前を変えて既存とぶつかるなら断る
  saveInbox(p, { id: 'chat', kind: 'slack', channel: 'qa2', tokenFrom: 'SLACK_TOKEN' });
  assert.equal(p.readConfig().inboxes[1].channel, 'qa2');
  assert.throws(() => saveInbox(p, { id: 'chat', kind: 'mailpit', url: 'http://localhost:1' }, 'mail'), /すでに|already/);
  saveInbox(p, { id: 'mail2', kind: 'mailpit', url: 'http://localhost:8026' }, 'mail');
  assert.deepEqual(p.readConfig().inboxes.map((b) => b.id), ['mail2', 'chat']);
  assert.equal(inboxSecretName(p.readConfig().inboxes[1]), 'SLACK_TOKEN');
  assert.equal(inboxSecretName(p.readConfig().inboxes[0]), null);
  assert.throws(() => saveInbox(p, { id: 'bad', kind: 'mailpit', url: 'not a url' }));
  removeInbox(p, 'mail2');
  removeInbox(p, 'chat');
  assert.equal(p.readConfig().inboxes, undefined);
  assert.throws(() => removeInbox(p, 'chat'));
});
