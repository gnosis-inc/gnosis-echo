// 受信口のパスワード・トークンは、秘密の使えるページにある送り先にだけ送ること。
// project.yaml は受け取ったものなので、host を自分のサーバーにして手元の秘密を送らせられないようにする。
// 送り先が違えばつなぐ前に止まる（ここではネットワークに出ない）。値は環境変数で渡す（本物のキーチェーンを汚さない）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imapOrigin, inboxDestination, readInbox, toOrigin } from '../dist/index.js';

const NAME = `ECHO_TEST_INBOX_${process.pid}`;
process.env[`GNOSIS_ECHO_SECRET_${NAME}`] = 'app-password';
process.env[`GNOSIS_ECHO_ORIGINS_${NAME}`] = 'imap://imap.example.com';

const imap = (host, port) => ({ id: 'mail', kind: 'imap', host, ...(port ? { port } : {}), user: 'me@example.com', passwordFrom: NAME });

test('送り先: IMAP は imap://<ホスト>:<ポート>（無ければ 993）、大文字小文字はそろえる', () => {
  assert.equal(inboxDestination(imap('IMAP.Example.com')), 'imap://imap.example.com:993');
  assert.equal(inboxDestination(imap('imap.example.com', 143)), 'imap://imap.example.com:143');
  assert.equal(imapOrigin('Mail.Example.com', 993), 'imap://mail.example.com:993');
  assert.equal(toOrigin('imap://imap.example.com'), 'imap://imap.example.com:993');
  assert.equal(toOrigin('imap://imap.example.com:143'), 'imap://imap.example.com:143');
  assert.equal(inboxDestination({ id: 'n', kind: 'slack', channel: 'C1', tokenFrom: NAME }), 'https://slack.com');
});

test('IMAP: 使えるページに無いホスト・ポートには、つなぐ前に止まる', async () => {
  await assert.rejects(readInbox(imap('evil.example.net'), new Date()), /imap:\/\/evil\.example\.net:993/);
  await assert.rejects(readInbox(imap('imap.example.com', 143), new Date()), /imap:\/\/imap\.example\.com:143/);
});

test('Slack: 使えるページに slack.com が無いトークンは送らない', async () => {
  await assert.rejects(readInbox({ id: 'n', kind: 'slack', channel: 'C1', tokenFrom: NAME }, new Date()), /https:\/\/slack\.com/);
});
