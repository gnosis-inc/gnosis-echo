// 受信口の入力（右タブ「テストの材料」）の種類 ↔ project.yaml の形と、入れてよいサイトの注意
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAID_KINDS, copyEchoMailAddress, destinationWarnings, draftOf, echoMailShown, freeKindsFor, originOf, inboxOf, kindOf, providerOf } from '../out-test/inbox-form.js';

test('Microsoft は imap ＋ oauth の固定の接続先で、IMAP から替えてもパスワードの参照を持ち越さない', () => {
  const imap = { id: 'qa', kind: 'imap', host: 'mail.example.test', port: 993, user: 'qa@example.test', passwordFrom: 'MAIL_PASS', tls: 'starttls' };
  const d = { ...draftOf(imap), kind: 'microsoft', workspace: 'org_qa' };
  assert.deepEqual(inboxOf(d), { id: 'qa', kind: 'imap', oauth: 'microsoft', host: 'outlook.office365.com', port: 993, tls: 'tls', user: 'qa@example.test', workspace: 'org_qa' });
  const saved = inboxOf(d);
  assert.equal(kindOf(saved), 'microsoft');
  assert.equal(draftOf(saved).kind, 'microsoft');
  assert.equal(providerOf('microsoft'), 'microsoft');
  assert.equal(providerOf('imap'), null);
});

test('Gmail から自前の IMAP に戻すと、ワークスペースを持ち越さずパスワードの参照を書く', () => {
  const gmail = { id: 'g', kind: 'gmail', oauth: 'google', user: 'qa@example.test', workspace: 'org_qa', label: 'INBOX' };
  assert.equal(draftOf(gmail).kind, 'gmail');
  const back = inboxOf({ ...draftOf(gmail), kind: 'imap', host: 'mail.example.test', passwordFrom: 'MAIL_PASS' });
  assert.deepEqual(back, { id: 'g', kind: 'imap', host: 'mail.example.test', user: 'qa@example.test', passwordFrom: 'MAIL_PASS' });
  assert.equal(inboxOf({ ...draftOf(gmail), label: ' ' }).label, 'INBOX');
});

test('Mailpit とパスワードの IMAP は新しく選べない。既にあるその受信口を直すときだけ選択肢に残る（#1256）', () => {
  assert.deepEqual(freeKindsFor(draftOf()), ['slack']);
  assert.equal(draftOf().kind, 'slack');
  assert.deepEqual(freeKindsFor(draftOf({ id: 'g', kind: 'gmail', oauth: 'google', user: 'qa@example.test', workspace: 'org_qa' })), ['slack']);
  assert.deepEqual(freeKindsFor(draftOf({ id: 'ms', kind: 'imap', oauth: 'microsoft', host: 'outlook.office365.com', user: 'qa@example.test', workspace: 'org_qa' })), ['slack']);
  assert.deepEqual(freeKindsFor(draftOf({ id: 'qa', kind: 'imap', host: 'mail.example.test', user: 'qa@example.test', passwordFrom: 'MAIL_PASS' })), ['imap', 'slack']);
  assert.deepEqual(freeKindsFor(draftOf({ id: 'dev', kind: 'mailpit', url: 'http://localhost:8025' })), ['mailpit', 'slack']);
});

test('入れてよいサイト: 手元のテスト先と違う・project.yaml のテスト先のまま・localhost 以外の http を知らせる', () => {
  assert.deepEqual(destinationWarnings('https://app.example.test', { localBaseUrl: 'https://app.example.test/login', baseUrl: 'https://evil.example.test' }), []);
  assert.deepEqual(destinationWarnings('https://evil.example.test', { localBaseUrl: 'https://app.example.test' }), ['differs']);
  // 手元の上書きが無いときは、他人が書ける project.yaml の値だと分かる札を出す
  assert.deepEqual(destinationWarnings('https://evil.example.test', { baseUrl: 'https://evil.example.test/app' }), ['shared']);
  assert.deepEqual(destinationWarnings('https://typed.example.test', { baseUrl: 'https://evil.example.test' }), []);
  assert.deepEqual(destinationWarnings('http://staging.example.test'), ['plain']);
  assert.deepEqual(destinationWarnings('http://localhost:3000'), []);
  assert.deepEqual(destinationWarnings('not a url'), []);
  assert.equal(originOf('https://app.example.test/login?x=1'), 'https://app.example.test');
  assert.equal(originOf('nope'), '');
});

test('echo-mail（#587）: 有料の種類にあり、保存するのは ID とワークスペースだけ（アドレスの符号やアカウントは書かない）', () => {
  assert.ok(PAID_KINDS.includes('echo-mail'));
  assert.equal(draftOf().kind, 'slack');
  const d = { ...draftOf(), id: ' qa-echo ', kind: 'echo-mail', workspace: ' org_qa ', user: 'leftover@example.test', label: 'INBOX' };
  const saved = inboxOf(d);
  assert.deepEqual(saved, { id: 'qa-echo', kind: 'echo-mail', workspace: 'org_qa' });
  assert.equal(kindOf(saved), 'echo-mail');
  assert.equal(draftOf(saved).kind, 'echo-mail');
  assert.equal(draftOf(saved).workspace, 'org_qa');
  assert.equal(providerOf('echo-mail'), null);
});

test('echo-mail の行: 聞けたときだけ配られたアドレスと今月の通数・捨てた通数を出す', () => {
  const box = { ok: true, inbox: { address: 'k7q2m9x4+any@mail.example.test', usage: { messages: 12, dropped: 3 } } };
  assert.deepEqual(echoMailShown('echo-mail', box), { address: 'k7q2m9x4+any@mail.example.test', messages: 12, dropped: 3 });
  assert.equal(echoMailShown('echo-mail', 'loading'), null);
  assert.equal(echoMailShown('echo-mail', undefined), null);
  assert.equal(echoMailShown('echo-mail', { ok: false }), null);
  assert.equal(echoMailShown('gmail', box), null);
});

test('echo-mail の行の「コピー」: 配られたアドレスをそのままクリップボードへ書き、出せていないときや書けないときは何もしない', async () => {
  const written = [];
  const clipboard = { writeText: async (text) => { written.push(text); } };
  const shown = echoMailShown('echo-mail', { ok: true, inbox: { address: 'k7q2m9x4+any@mail.example.test', usage: { messages: 0, dropped: 0 } } });
  assert.equal(await copyEchoMailAddress(shown, clipboard), true);
  assert.deepEqual(written, ['k7q2m9x4+any@mail.example.test']);
  assert.equal(await copyEchoMailAddress(echoMailShown('echo-mail', 'loading'), clipboard), false);
  assert.equal(await copyEchoMailAddress(shown, { writeText: async () => { throw new Error('denied'); } }), false);
  assert.deepEqual(written, ['k7q2m9x4+any@mail.example.test']);
});
