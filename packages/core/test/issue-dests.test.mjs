// Issue の送り先（Slack・Discord・Notion）。通信は偽の fetch で受け、外には送らない。
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { addIssueDest, listIssueDests, notionIdOf, pickIssueDests, removeIssueDest, sendIssueToDests, setConnectionToken, slackText, useMemoryKeyring, webhookUrl } from '../dist/index.js';

const SLACK = 'https://hooks.slack.com/services/T0/B0/dummy';
const DISCORD = 'https://discord.com/api/webhooks/123/dummy-x';
const ISSUE = 'https://github.com/a/b/issues/1';
const PAGE = 'a'.repeat(32);
const DB = 'b'.repeat(32);

beforeEach(() => useMemoryKeyring());

function fake(answer) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, ...init });
    const [status, body] = answer(url, init, calls.length);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { f, calls };
}
const idOf = (list, name) => list.find((d) => d.name === name).id;

test('Webhook の URL は本物の形だけ通す', () => {
  assert.equal(webhookUrl('slack', ` ${SLACK} `), SLACK);
  assert.equal(webhookUrl('discord', `${DISCORD}?thread_id=9&wait=false`), `${DISCORD}?thread_id=9`);
  for (const bad of ['http://hooks.slack.com/services/T0/B0/x', 'https://hooks.slack.com.evil.example/services/T0/B0/x', 'https://u:p@hooks.slack.com/services/T0/B0/x', 'https://hooks.slack.com/', DISCORD, 'x']) assert.equal(webhookUrl('slack', bad), null, bad);
  assert.equal(webhookUrl('discord', SLACK), null);
});

test('Notion の URL から id（ビューの id は見ない）', () => {
  assert.equal(notionIdOf(`https://www.notion.so/ws/Title-${PAGE}?v=${DB}`), PAGE);
  assert.equal(notionIdOf(`https://app.notion.com/p/${DB}?p=${PAGE}`), PAGE);
  assert.equal(notionIdOf('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), PAGE);
  assert.equal(notionIdOf(`https://evil.example/${PAGE}`), null);
  assert.equal(notionIdOf('https://www.notion.so/'), null);
});

test('足す・選ぶ・消す。一覧に URL は出ない・同じ名前は断る', async () => {
  const list = await addIssueDest({ kind: 'slack', name: '開発', url: SLACK });
  assert.ok(!JSON.stringify(list).includes('hooks.slack.com'));
  await assert.rejects(addIssueDest({ kind: 'discord', name: '開発', url: DISCORD }), /同じ名前/);
  await assert.rejects(addIssueDest({ kind: 'slack', name: 'x', url: 'https://example.com/services/a/b/c' }), /Slack の Incoming Webhook/);
  assert.equal(pickIssueDests(['開発'])[0].kind, 'slack');
  assert.throws(() => pickIssueDests(['無い']), /あるのは 開発/);
  removeIssueDest(list[0].id);
  assert.deepEqual(listIssueDests(), []);
});

test('Slack: 記号を逃がして呼び出しを効かなくし、長い本文は切る', () => {
  const r = slackText({ title: 'a <b>', body: '## 画面\n<!channel> **大事**', issueUrl: ISSUE });
  assert.equal(r.text, '*a &lt;b&gt;*\nhttps://github.com/a/b/issues/1\n\n*画面*\n&lt;!channel&gt; *大事*');
  const long = slackText({ title: 't', body: '&'.repeat(5000), issueUrl: ISSUE });
  assert.equal(long.cut, true);
  assert.ok(long.text.length <= 4000);
  assert.match(long.text, /&amp;…$/);
});

test('Discord: 写しと全文を添え、誰も呼び出さない。フォーラムはスレッドの題を付けて送り直す', async () => {
  const id = idOf(await addIssueDest({ kind: 'discord', name: 'D', url: DISCORD }), 'D');
  const { f, calls } = fake((_u, _i, n) => (n === 1 ? [400, { code: 220001, message: 'thread' }] : [200, { id: '1' }]));
  const { sent } = await sendIssueToDests([id], { title: '題', issueUrl: ISSUE, body: '@everyone '.repeat(900), png: new Uint8Array([1, 2]) }, f);
  assert.equal(sent[0].ok, true);
  assert.equal(calls.length, 2);
  const p = JSON.parse(calls[1].body.get('payload_json'));
  assert.deepEqual(p.allowed_mentions, { parse: [] });
  assert.equal(p.thread_name, '題');
  assert.equal(p.embeds[0].url, ISSUE);
  assert.ok(p.embeds[0].description.length <= 4096);
  assert.equal(calls[1].body.get('files[0]').size, 2);
  assert.equal((await calls[1].body.get('files[1]').text()).length, '@everyone '.repeat(900).trim().length);
  assert.equal(calls[1].redirect, 'error');
});

test('Notion: データベースを確かめて足し、写しつきのページを作る', async () => {
  setConnectionToken('notion', 'dummy-token');
  const { f, calls } = fake((u) => {
    if (u.endsWith(`/databases/${DB}`)) return [200, { title: [{ plain_text: '不具合' }], data_sources: [{ id: 'ds1' }] }];
    if (u.endsWith('/file_uploads')) return [200, { id: 'up1' }];
    if (u.endsWith('/pages')) return [200, { id: 'pg1', url: `https://www.notion.so/${PAGE}` }];
    return [200, {}];
  });
  const id = idOf(await addIssueDest({ kind: 'notion', name: '', url: `https://www.notion.so/${DB}` }, f), '不具合');
  const { sent } = await sendIssueToDests([id], { title: '題', issueUrl: ISSUE, body: '本文', png: new Uint8Array([1]) }, f);
  assert.deepEqual({ ok: sent[0].ok, url: sent[0].url }, { ok: true, url: `https://www.notion.so/${PAGE}` });
  const made = JSON.parse(calls.find((c) => c.url.endsWith('/pages')).body);
  assert.deepEqual(made.parent, { type: 'data_source_id', data_source_id: 'ds1' });
  assert.equal(made.markdown, `${ISSUE}\n\n本文`);
  assert.ok(calls.at(-1).url.endsWith('/blocks/pg1/children'));
});

test('Notion: 写しだけ付かなかったときは、送れた扱いで理由を添える（2 枚目を作らせない）', async () => {
  setConnectionToken('notion', 'dummy-token');
  const { f } = fake((u) => (u.endsWith(`/databases/${PAGE}`) ? [404, {}] : u.includes('/blocks/') ? [500, {}] : [200, { id: 'x', properties: {} }]));
  const id = idOf(await addIssueDest({ kind: 'notion', name: 'N', url: PAGE }, f), 'N');
  const { sent } = await sendIssueToDests([id], { title: '題', issueUrl: ISSUE, body: '', png: new Uint8Array([1]) }, f);
  assert.equal(sent[0].ok, true);
  assert.match(sent[0].reason, /写しを付けられませんでした/);
});

test('1 つの失敗でほかを止めない・理由に URL を出さない・秘密を伏せる', async () => {
  await addIssueDest({ kind: 'slack', name: 'S', url: SLACK });
  const list = await addIssueDest({ kind: 'discord', name: 'D', url: DISCORD });
  const { f, calls } = fake((u) => {
    if (u.includes('discord')) throw new TypeError(`fetch failed ${u}`);
    return [200, 'ok'];
  });
  const token = `ghp_${'a1B2'.repeat(9)}`;
  const { sent, masked } = await sendIssueToDests(list.map((d) => d.id), { title: '題', issueUrl: ISSUE, body: token }, f);
  assert.deepEqual(sent.map((s) => s.ok), [true, false]);
  assert.ok(!JSON.stringify(sent).includes('webhooks'));
  assert.equal(masked, 1);
  assert.ok(!calls.some((c) => typeof c.body === 'string' && c.body.includes(token)));
  const dead = await sendIssueToDests([list[0].id], { title: '題', issueUrl: ISSUE, body: '' }, fake(() => [404, 'no_service']).f);
  assert.match(dead.sent[0].reason, /Webhook が使えません/);
});
