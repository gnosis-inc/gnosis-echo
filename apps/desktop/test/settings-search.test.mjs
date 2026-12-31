// 設定検索のテスト。lib/ を tsc で out-test/ に出してから読む。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_ITEMS, SETTINGS_SECTIONS, SETTINGS_TABS, isBetaTab, searchSettings } from '../out-test/settings-search.js';
import { highlightRanges, scoreFields } from '../out-test/search.js';

test('定義: id が重複せず、タブは既知のもの', () => {
  const ids = SETTINGS_ITEMS.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
  const tabs = new Set(SETTINGS_TABS.map((t) => t.key));
  for (const i of SETTINGS_ITEMS) assert.ok(tabs.has(i.tab), i.id);
});

test('左の並び: どの分類もまとまりのどれかに入り、検索から開ける項目を持つ', () => {
  for (const s of SETTINGS_SECTIONS) assert.ok(SETTINGS_TABS.some((t) => t.section === s), s);
  for (const t of SETTINGS_TABS) {
    assert.ok(SETTINGS_SECTIONS.includes(t.section), t.key);
    assert.ok(SETTINGS_ITEMS.some((i) => i.tab === t.key), t.key);
  }
});

test('実験的機能: 一番下のまとまりで、ベータの札が付き、「ベータ」「実験的機能」でも探せる（#1736）', () => {
  assert.equal(SETTINGS_SECTIONS.at(-1), 'experimental');
  assert.deepEqual(SETTINGS_TABS.filter((t) => isBetaTab(t.key)).map((t) => t.key), ['prompts']);
  for (const query of ['ベータ', '実験的機能']) assert.ok(searchSettings(query).countByTab.prompts, query);
});

test('まとめた分類: 前の分類の名前でも移った先に当たる（#1648）', () => {
  for (const [query, id, tab] of [['この PC の名前', 'you.host', 'general'], ['画面の言語', 'language.ui', 'general'], ['シークレット', 'secrets.list', 'materials'], ['受信口', 'inboxes.list', 'materials'], ['手元の CI', 'ciHost.pause', 'run'], ['共通のログイン', 'logins.carry', 'browser']]) {
    const hit = searchSettings(query).hits.find((h) => h.item.id === id);
    assert.equal(hit?.item.tab, tab, query);
  }
});

test('空の問い合わせは何も返さない', () => {
  assert.deepEqual(searchSettings(''), { hits: [], countByTab: {} });
  assert.deepEqual(searchSettings('   ').hits, []);
});

test('"url" は対象サービスの URL が先頭。大文字小文字は問わない', () => {
  const r = searchSettings('URL');
  assert.equal(r.hits[0].item.id, 'service.url');
  assert.equal(r.countByTab.service, 1);
});

test('言いかえ語で当たる: 「アドレス」「ドメイン」→ URL、「テレメトリ」→ プライバシー', () => {
  assert.equal(searchSettings('アドレス').hits[0].item.id, 'service.url');
  assert.equal(searchSettings('ドメイン').hits[0].item.id, 'service.url');
  assert.equal(searchSettings('テレメトリ').hits[0].item.id, 'privacy.telemetry');
  // カタカナ・ひらがなは同一視
  assert.equal(searchSettings('てれめとり').hits[0].item.id, 'privacy.telemetry');
});

test('分類名で当たると、その分類の項目がすべて出る', () => {
  const r = searchSettings('接続');
  const conn = SETTINGS_ITEMS.filter((i) => i.tab === 'connections').length;
  assert.equal(r.countByTab.connections, conn);
  // 分類名一致は名前一致より重い
  assert.equal(r.hits[0].item.tab, 'connections');
});

test('複数語は AND。当たらない語が 1 つでもあれば不一致', () => {
  assert.ok(searchSettings('github token').hits.some((h) => h.item.id === 'connections.github'));
  assert.equal(searchSettings('github 存在しない語').hits.length, 0);
});

test('完全一致 > 前方一致 > 部分一致', () => {
  const exact = scoreFields('notion', [['title', 'Notion']]);
  const prefix = scoreFields('not', [['title', 'Notion']]);
  const partial = scoreFields('tio', [['title', 'Notion']]);
  assert.ok(exact > prefix && prefix > partial && partial > 0);
  assert.equal(scoreFields('xyz', [['title', 'Notion']]), 0);
});

test('強調範囲: 当たった位置を元の文字列の位置で返し、重なりは畳む', () => {
  assert.deepEqual(highlightRanges('ログ', 'ログイン：ログアウトできる'), [
    [0, 2],
    [5, 7],
  ]);
  assert.deepEqual(highlightRanges('log', 'Login log'), [
    [0, 3],
    [6, 9],
  ]);
  assert.deepEqual(highlightRanges('', 'abc'), []);
});
