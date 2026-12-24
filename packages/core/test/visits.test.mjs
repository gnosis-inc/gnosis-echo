// 開いたページ（URL 欄の予測の元）の記録と、打ちかけの入力からの予測
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addVisit, parseSearchSuggestions, readVisits, retitleVisit, suggestUrls, writeVisits } from '../dist/index.js';

const now = new Date('2026-10-26T12:00:00Z');
const daysAgo = (n) => new Date(now.getTime() - n * 86_400_000);

test('開いた: 同じ URL は回数を足して先頭に、http(s) 以外は残さない。書いて読める', () => {
  let list = addVisit([], { url: 'https://example.com/', title: 'Example' }, daysAgo(2));
  list = addVisit(list, { url: 'https://example.com/a' }, daysAgo(1));
  list = addVisit(list, { url: 'https://example.com/' }, now);
  list = addVisit(list, { url: 'https://example.com/' }, new Date(now.getTime() + 1000));
  list = addVisit(list, { url: 'about:blank' }, now);
  assert.deepEqual(list.map((v) => [v.url, v.count, v.title]), [
    ['https://example.com/', 2, 'Example'],
    ['https://example.com/a', 1, undefined],
  ]);
  list = retitleVisit(list, 'https://example.com/a', 'A');
  assert.equal(list[1].title, 'A');
  assert.equal(retitleVisit(list, 'https://example.com/a', 'A'), list);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-visits-'));
  assert.deepEqual(readVisits(dir), []);
  writeVisits(dir, list);
  assert.deepEqual(readVisits(dir), list);
});

test('予測: URL の頭に合うものが先、同じ段は回数と新しさ', () => {
  const visits = [
    { url: 'https://docs.example.com/github', title: 'GitHub 連携', count: 30, last: now.toISOString() },
    { url: 'https://github.com/', title: 'GitHub', count: 3, last: daysAgo(1).toISOString() },
    { url: 'https://www.github.com/org/repo', title: 'repo', count: 1, last: daysAgo(30).toISOString() },
    { url: 'https://gist.github.com/x', title: 'gist', count: 50, last: now.toISOString() },
  ];
  assert.deepEqual(
    suggestUrls('github', visits, [], 6, now).map((s) => s.url),
    ['https://github.com/', 'https://www.github.com/org/repo', 'https://gist.github.com/x', 'https://docs.example.com/github'],
  );
  assert.deepEqual(suggestUrls('https://gith', visits, [], 6, now).map((s) => s.url)[0], 'https://github.com/');
  assert.deepEqual(suggestUrls('', visits, [], 6, now), []);
});

test('予測: 語は全部が URL か題に入っているもの。ブックマークも混ぜる', () => {
  const visits = [{ url: 'https://app.example.com/settings', title: '設定 - 管理画面', count: 1, last: now.toISOString() }];
  const bookmarks = [{ id: 'b1', title: '受信箱', url: 'https://mail.example.com/', t: daysAgo(10).toISOString() }];
  assert.deepEqual(suggestUrls('管理 設定', visits, bookmarks, 6, now).map((s) => s.url), ['https://app.example.com/settings']);
  assert.deepEqual(suggestUrls('管理 メール', visits, bookmarks, 6, now), []);
  assert.deepEqual(suggestUrls('受信', visits, bookmarks, 6, now), [{ kind: 'bookmark', url: 'https://mail.example.com/', title: '受信箱' }]);
});

test('検索の予測の応答を読む', () => {
  assert.deepEqual(parseSearchSuggestions(['play', ['playwright', 'playstation', '']]), ['playwright', 'playstation']);
  assert.deepEqual(parseSearchSuggestions({}), []);
});
