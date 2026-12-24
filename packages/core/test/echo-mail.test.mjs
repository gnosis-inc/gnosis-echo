// echo-mail（サーバーが配るテスト用の受信箱）を読む: サーバーとの話し方・受信口としての読み方・契約が無いときの失敗
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchEchoMail, setEchoMailReader, setMailAuthorizer, readInbox, waitMessage, probeInbox, MailAccessError, Inbox, echoMailGrants, useMemoryKeyring } from '../dist/index.js';

// 許可は端末の秘密の置き場に置く。テストでは開発者のキーチェーンへ書かない
useMemoryKeyring();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-grant-'));
const opts = { projectRoot: root };

const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
const inbox = Inbox.parse({ id: 'mail', kind: 'echo-mail', workspace: 'org_paid' });
const box = { address: 'abcdefgh2345@mail.example.test', code: 'abcdefgh2345', domain: 'mail.example.test', retentionDays: 7, limits: { messages: 1000, bytes: 0 }, usage: { month: '2026-12', messages: 1, bytes: 10, dropped: 0 } };
const msg = (id, at, subject = '招待') => ({ id, to: 'abcdefgh2345+signup@mail.example.test', from: 'no-reply@app.example', subject, text: 'コード 123456', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, size: 10, receivedAt: at, expiresAt: '2026-12-17T00:00:00Z' });

test('project.yaml には id・kind・workspace だけ（符号や秘密は書けない）', () => {
  assert.equal(inbox.kind, 'echo-mail');
  assert.throws(() => Inbox.parse({ id: 'mail', kind: 'echo-mail', workspace: 'org_paid', code: 'abcdefgh2345' }));
  assert.throws(() => Inbox.parse({ id: 'mail', kind: 'echo-mail' }));
  assert.throws(() => Inbox.parse({ id: 'mail', kind: 'echo-mail', workspace: '../x' }));
});

test('受信箱・一覧をワークスペースの道で読み、形の違う返事とサーバーのエラー文は通さない', async () => {
  const got = await fetchEchoMail({ what: 'inbox', workspace: 'org_paid' }, 'https://echo.test', 'session', async (url, o) => {
    assert.equal(url, 'https://echo.test/v1/workspaces/org_paid/mail/inbox');
    assert.equal(o.headers.Authorization, 'Bearer session');
    return reply(box);
  });
  assert.equal(got.inbox.address, box.address);
  const list = await fetchEchoMail({ what: 'messages', workspace: 'org_paid', since: '2026-12-10T00:00:00.000Z', limit: 200 }, 'https://echo.test', 'session', async (url) => {
    assert.equal(url, 'https://echo.test/v1/workspaces/org_paid/mail/messages?since=2026-12-10T00%3A00%3A00.000Z&limit=200');
    return reply({ items: [msg('a', '2026-12-10T00:00:01Z')], dropped: 2 });
  });
  assert.deepEqual(list.items.map((m) => [m.id, m.subject]), [['a', '招待']]);
  assert.equal(list.dropped, 2);
  await assert.rejects(fetchEchoMail({ what: 'inbox', workspace: 'org_paid' }, 'https://echo.test', 'session', async () => reply({ ...box, address: 'evil@other.test' })), (e) => e instanceof MailAccessError && e.reason === 'invalid');
  await assert.rejects(fetchEchoMail({ what: 'inbox', workspace: 'org_paid' }, 'https://echo.test', 'session', async () => reply({ error: 'not_available', detail: 'no_contract' }, 403)), (e) => e.reason === 'no_contract');
  await assert.rejects(fetchEchoMail({ what: 'inbox', workspace: 'org_paid' }, 'https://echo.test', null), (e) => e.reason === 'signin');
  await assert.rejects(fetchEchoMail({ what: 'messages', workspace: 'org_paid', since: 'x', limit: 1 }, 'https://echo.test', 'session'), /Invalid/);
  await assert.rejects(fetchEchoMail({ what: 'inbox', workspace: 'org_paid' }, 'https://echo.test', 'session', async () => reply({ error: 'private-secret' }, 500)), (e) => !e.message.includes('private-secret'));
  // echo-mail を置いていないサーバー（道が無く 404）は「準備中」。置いてあるのに 404 なら「所属していない」
  const server = (features) => async (url) => url.endsWith('/.well-known/gnosis-echo') ? reply({ protocol: 1, features }) : reply({ error: 'not_found' }, 404);
  await assert.rejects(fetchEchoMail({ what: 'inbox', workspace: 'org_paid' }, 'https://echo.test', 'session', server(['blobs'])), (e) => e.reason === 'provider_unavailable');
  await assert.rejects(fetchEchoMail({ what: 'inbox', workspace: 'org_paid' }, 'https://echo.test', 'session', server(['blobs', 'mail'])), (e) => e.reason === 'not_member');
});

test('人がこの端末で接続するまで読まない。取り出した値は確かめたサイトにだけ。受信口が書き換わったらつなぎ直し', async () => {
  let reads = 0;
  setEchoMailReader(async () => { reads++; return { what: 'messages', items: [], dropped: 0 }; });
  echoMailGrants.disconnect(inbox, root);
  await assert.rejects(readInbox(inbox, new Date(), 1, opts), (e) => e.reason === 'not_connected');
  await assert.rejects(readInbox(inbox, new Date(), 1), (e) => e.reason === 'not_connected');
  assert.equal(reads, 0);
  assert.throws(() => echoMailGrants.allowedOrigins(inbox, root));
  assert.throws(() => echoMailGrants.connect(inbox, root, []));
  echoMailGrants.connect(inbox, root, ['https://app.example.test/login?x=1']);
  assert.deepEqual(echoMailGrants.allowedOrigins(inbox, root), ['https://app.example.test']);
  await readInbox(inbox, new Date(), 1, opts);
  assert.equal(reads, 1);
  // 他人が project.yaml のワークスペースを書き換えたら、前の許可では読まない
  const moved = Inbox.parse({ ...inbox, workspace: 'org_other' });
  assert.equal(echoMailGrants.status(moved, root).status, 'stale');
  await assert.rejects(readInbox(moved, new Date(), 1, opts), (e) => e.reason === 'not_connected');
  // 別のフォルダ（別のプロジェクト）の同じ id も別物
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-grant-'));
  assert.equal(echoMailGrants.status(inbox, other).status, 'none');
});

test('受信口として読む: 新しい順、送り手の Date でなくサーバーが受け取った時刻', async () => {
  echoMailGrants.connect(inbox, root, ['https://app.example.test']);
  setEchoMailReader(async (r) => {
    assert.deepEqual(r, { what: 'messages', workspace: 'org_paid', since: '2026-12-10T00:00:00.000Z', limit: 200 });
    return { what: 'messages', items: [msg('a', '2026-12-10T00:00:01Z', '古い'), msg('b', '2026-12-10T00:00:02Z', '新しい')], dropped: 0 };
  });
  const got = await readInbox(inbox, new Date('2026-12-10T00:00:00Z'), 30, opts);
  assert.deepEqual(got.map((m) => m.subject), ['新しい', '古い']);
  assert.equal(got[0].at.toISOString(), '2026-12-10T00:00:02.000Z');
  const one = await readInbox(inbox, new Date('2026-12-10T00:00:00Z'), 1, opts);
  assert.deepEqual(one.map((m) => m.subject), ['新しい']);
});

test('200 通より多く届いていても、頁をめくって新しい方を読む（境目の同じ時刻のメールも落とさない）', async () => {
  echoMailGrants.connect(inbox, root, ['https://app.example.test']);
  const all = Array.from({ length: 450 }, (_, i) => msg(`m${String(i).padStart(3, '0')}`, new Date(Date.parse('2026-12-10T00:00:00Z') + 1000 + Math.floor(i / 2) * 1000).toISOString(), `件名 ${i}`));
  const asked = [];
  setEchoMailReader(async (r) => {
    asked.push(r.since);
    const after = all.filter((m) => Date.parse(m.receivedAt) > Date.parse(r.since));
    return { what: 'messages', items: after.slice(0, r.limit), dropped: 0 };
  });
  const got = await readInbox(inbox, new Date('2026-12-10T00:00:00Z'), 200, opts);
  assert.equal(got.length, 200);
  // 新しい方の 200 通（件名 250〜449）がそろう
  assert.deepEqual(new Set(got.map((m) => m.subject)), new Set(Array.from({ length: 200 }, (_, i) => `件名 ${250 + i}`)));
  assert.ok(asked.length >= 3 && asked.length <= 4);
});

test('echo-mail 以外の受信口の読めないわけは、今までどおり時間切れまで待つ', async () => {
  const gmail = Inbox.parse({ id: 'g', kind: 'gmail', user: 'qa@example.test', oauth: 'google', workspace: 'org_paid' });
  let asked = 0;
  setMailAuthorizer(async () => { asked++; throw new MailAccessError('no', 'no_contract'); });
  const started = Date.now();
  await assert.rejects(waitMessage(gmail, {}, new Date(), 400, () => false, opts, 50));
  assert.ok(Date.now() - started >= 350);
  assert.ok(asked >= 2);
});

test('契約が無い・接続していないときは、expectMessage が時間切れを待たずにそのわけで失敗する', async () => {
  echoMailGrants.disconnect(inbox, root);
  const t0 = Date.now();
  await assert.rejects(waitMessage(inbox, {}, new Date(), 60_000, () => false, opts, 10), /まだ接続していません|Not connected/);
  assert.ok(Date.now() - t0 < 5000);
  echoMailGrants.connect(inbox, root, ['https://app.example.test']);
  let reads = 0;
  setEchoMailReader(async () => { reads++; throw new MailAccessError('no', 'no_contract'); });
  const started = Date.now();
  await assert.rejects(waitMessage(inbox, { subject: '招待' }, new Date(), 60_000, () => false, opts, 10), /echo-mail の契約がありません|no echo-mail subscription/);
  assert.equal(reads, 1);
  assert.ok(Date.now() - started < 5000);
  const p = await probeInbox(inbox, opts);
  assert.equal(p.ok, false);
  assert.equal(p.code, 'no_contract');
});

test('届かない・一時的に読めないときは待ち続ける（すぐには失敗しない）', async () => {
  let reads = 0;
  setEchoMailReader(async () => { reads++; if (reads === 1) throw new MailAccessError('down', 'unreachable'); return { what: 'messages', items: reads > 2 ? [msg('c', new Date().toISOString(), '招待')] : [], dropped: 0 }; });
  const m = await waitMessage(inbox, { subject: '招待' }, new Date(Date.now() - 1000), 5000, () => false, opts, 10);
  assert.equal(m.subject, '招待');
  assert.ok(reads >= 3);
});
