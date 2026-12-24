// ログインのメールのコードを読む受信口の結びつけ（#845）と、コードのメールの照合・待ち方。
// 結びつけは端末に置き、受信口の設定が変わったら使わない。候補はログイン ID 宛ての本当のアドレスだけ。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { holdMailCodeLink, inboxFingerprint, linkedInbox, listMailCodeLinks, mailCodeLinkFor, matchLoginMessage, removeMailCodeLink, setMailCodeLink, waitLoginCode } from '../dist/index.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'echo-mail-codes-'));
const pit = { id: 'dev-mail', kind: 'mailpit', url: 'http://127.0.0.1:8025' };
const msg = (over = {}) => ({ from: 'noreply@example.test', to: 'qa@example.test', subject: 'ログイン', at: new Date(), text: '認証コードは 482913 です', ...over });

test('サイト × ログイン ID に 1 つ。同じものは置き換え、ID は大文字小文字を区別しない', () => {
  const dir = tmp();
  const a = setMailCodeLink(dir, { origin: 'https://app.example.test/login', user: 'QA@example.test', inbox: pit, account: 'admin' });
  assert.equal(a.origin, 'https://app.example.test');
  assert.equal(mailCodeLinkFor(dir, 'https://app.example.test', 'qa@example.test')?.id, a.id);
  assert.equal(mailCodeLinkFor(dir, 'https://app.example.test', 'other@example.test'), undefined);
  assert.equal(mailCodeLinkFor(dir, 'https://other.example.test', 'qa@example.test'), undefined);
  const b = setMailCodeLink(dir, { origin: 'https://app.example.test', user: 'qa@example.test', inbox: { ...pit, id: 'other' } });
  assert.deepEqual(listMailCodeLinks(dir).map((l) => l.inbox), ['other']);
  removeMailCodeLink(dir, b.id);
  assert.deepEqual(listMailCodeLinks(dir), []);
});

test('Slack・origin でないものは結びつけない', () => {
  const dir = tmp();
  assert.throws(() => setMailCodeLink(dir, { origin: 'https://app.example.test', user: 'qa@example.test', inbox: { id: 's', kind: 'slack', channel: 'C1', tokenFrom: 'T' } }));
  assert.throws(() => setMailCodeLink(dir, { origin: 'ftp://x', user: 'qa@example.test', inbox: pit }));
});

test('受信口の設定が変わったら使わない（同じ id を別のサーバーに向けても効かない）・キーの順番には依らない', () => {
  const dir = tmp();
  const link = setMailCodeLink(dir, { origin: 'https://app.example.test', user: 'qa@example.test', inbox: pit });
  assert.equal(linkedInbox(link, [{ url: pit.url, kind: 'mailpit', id: 'dev-mail' }]).ok, true);
  assert.deepEqual(linkedInbox(link, [{ ...pit, url: 'http://attacker.example:8025' }]), { ok: false, reason: 'changed' });
  assert.deepEqual(linkedInbox(link, []), { ok: false, reason: 'missing' });
  assert.notEqual(inboxFingerprint(pit), inboxFingerprint({ ...pit, user: 'x', passwordFrom: 'P' }));
});

test('通らなかった印はファイルに残り、外せる。結び直すと消える', () => {
  const dir = tmp();
  const a = setMailCodeLink(dir, { origin: 'https://app.example.test', user: 'qa@example.test', inbox: pit });
  holdMailCodeLink(dir, a.id, true);
  assert.equal(mailCodeLinkFor(dir, 'https://app.example.test', 'qa@example.test')?.held, true);
  holdMailCodeLink(dir, a.id, false);
  assert.equal(mailCodeLinkFor(dir, 'https://app.example.test', 'qa@example.test')?.held, undefined);
  holdMailCodeLink(dir, a.id, true);
  setMailCodeLink(dir, { origin: 'https://app.example.test', user: 'qa@example.test', inbox: pit });
  assert.equal(mailCodeLinkFor(dir, 'https://app.example.test', 'qa@example.test')?.held, undefined);
});

test('壊れた行は読まない', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'mail-codes.json'), JSON.stringify({ items: [{ id: 'x', origin: 'javascript:1' }] }));
  assert.deepEqual(listMailCodeLinks(dir), []);
});

test('宛先・送り主がメールアドレスなら本当のアドレスの完全一致（表示名のなりすましは合わない）', () => {
  assert.equal(matchLoginMessage(msg({ to: 'QA <qa@example.test>' }), { to: 'qa@example.test' }), true);
  assert.equal(matchLoginMessage(msg({ to: '"qa@example.test" <evil@example.test>' }), { to: 'qa@example.test' }), false);
  assert.equal(matchLoginMessage(msg({ to: 'qa@example.test.evil' }), { to: 'qa@example.test' }), false);
  assert.equal(matchLoginMessage(msg({ to: 'a@example.test, qa@example.test' }), { to: 'qa@example.test' }), true);
  assert.equal(matchLoginMessage(msg(), { from: 'example.test' }), true);
});

test('waitLoginCode: 届いたら 1 つのコード、2 つ以上なら待たずに ambiguous、届かなければ none、読めなければ unreadable', async () => {
  let n = 0;
  const later = await waitLoginCode(async () => (++n < 3 ? [] : [msg()]), { to: 'qa@example.test' }, () => true, 2_000, () => false, 10);
  assert.equal(later.ok && later.code, '482913');
  const two = await waitLoginCode(async () => [msg(), msg({ text: 'code 111111' })], {}, () => true, 2_000, () => false, 10);
  assert.deepEqual(two, { ok: false, reason: 'ambiguous' });
  const other = await waitLoginCode(async () => [msg({ to: 'other@example.test' })], { to: 'qa@example.test' }, () => true, 100, () => false, 10);
  assert.deepEqual(other, { ok: false, reason: 'none' });
  const old = await waitLoginCode(async () => [msg()], {}, () => false, 100, () => false, 10);
  assert.deepEqual(old, { ok: false, reason: 'none' });
  const broken = await waitLoginCode(async () => { throw new Error('secret detail'); }, {}, () => true, 100, () => false, 10);
  assert.deepEqual(broken, { ok: false, reason: 'unreadable' });
});
