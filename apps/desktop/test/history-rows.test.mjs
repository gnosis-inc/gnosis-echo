// 操作の履歴の renderer 側の扱い（区切りごとのまとめ・今日見た画面のパス）のテスト。AI に渡す形は core の history-ai.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, currentSection, groupHistory, pathnameWithin, screenPathKey, seenPaths } from '../out-test/history-rows.js';

const base = { t: '2026-10-25T14:12:00+09:00', account: 'admin', device: 'pc' };
const nav = (id, url, how = 'link', title) => ({ ...base, id, kind: 'nav', url, how, title });
const step = (id, step, over = {}) => ({ ...base, id, kind: 'step', url: 'https://app.example.test/settings', step, ...over });
const mark = (id, title) => ({ ...base, id, kind: 'mark', title });

test('区切りごとにまとめる。先頭の区切りより前は見出し無し', () => {
  const items = [nav('n1', 'https://app.example.test/', 'open'), mark('m1', '招待の確認'), step('s1', { action: 'click', describe: '「設定」をクリックする' }), mark('m2', '一覧'), step('s2', { action: 'click', describe: '「予約一覧」をクリックする' })];
  const g = groupHistory(items);
  assert.equal(g.length, 3);
  assert.equal(g[0].mark, null);
  assert.deepEqual(g[0].rows.map((r) => r.id), ['n1']);
  assert.equal(g[1].mark.title, '招待の確認');
  assert.deepEqual(currentSection(items).rows.map((r) => r.id), ['s2']);
  assert.equal(currentSection([]).rows.length, 0);
});

test('見た画面のパス: 対象の中だけ・クエリ無し・着いた先も数える', () => {
  const items = [
    nav('n1', 'https://app.example.test/?x=1', 'open'),
    step('s1', { action: 'click', describe: 'x' }, { url: 'https://app.example.test/list/', moved: { url: 'https://app.example.test/settings' } }),
    nav('n2', 'https://sso.other.test/login', 'link'),
    mark('m', 'x'),
  ];
  assert.deepEqual([...seenPaths(items, 'https://app.example.test')].sort(), ['/', '/list', '/settings']);
  assert.equal(pathnameWithin('https://app.example.test/a/b/?q', 'https://app.example.test/'), '/a/b');
  assert.equal(screenPathKey('/reservations/'), '/reservations');
  assert.equal(screenPathKey('/'), '/');
});

test('時刻は HH:MM。読めなければ空', () => {
  assert.match(clock('2026-10-25T14:12:00+09:00'), /^\d{2}:\d{2}$/);
  assert.equal(clock('x'), '');
});
