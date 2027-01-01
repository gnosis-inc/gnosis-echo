// 「変更」の一覧の純粋な部分（lib/change-list.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago, filterRows, freshChanges, isMerged, splitTitle } from '../out-test/change-list.js';

test('題: 番号は 2 行目に回すので題から外す。マージの件名はブランチ名を題にする', () => {
  assert.deepEqual(splitTitle('本番リリースの手順を直す (#1795)'), { title: '本番リリースの手順を直す', number: '#1795' });
  assert.deepEqual(splitTitle('一覧を速くする (!34)'), { title: '一覧を速くする', number: '!34' });
  assert.deepEqual(splitTitle('Merge pull request #1763 from owner/fix/1762-release'), { title: 'fix/1762-release', number: '#1763' });
  assert.deepEqual(splitTitle("Merge branch 'feat/a' into 'main'"), { title: 'feat/a', number: null });
  assert.deepEqual(splitTitle('設定の保存で確認を出す'), { title: '設定の保存で確認を出す', number: null });
});

test('いつ: 分・時間・日、30 日より前は日付', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  assert.equal(ago('2026-11-29T11:59:30Z', now), 'たった今');
  assert.equal(ago('2026-11-29T11:00:00Z', now), '1 時間前');
  assert.equal(ago('2026-11-26T12:00:00Z', now), '3 日前');
  assert.equal(ago('nope', now), '');
  assert.notEqual(ago('2026-09-01T00:00:00Z', now), '');
});

test('一覧: 変更の行と PR を新しい順にまとめ、同じ PR は 1 行・まだ確かめていないマージコミットは PR の行に任せる', async () => {
  const { listRows } = await import('../out-test/change-list.js');
  const pr = (number, at, extra = {}) => ({ url: `https://github.com/example/app/pull/${number}`, number, updatedAt: at, ...extra });
  const change = (url, title, at, extra = {}) => ({ url, title, at, ...extra });
  const rows = listRows(
    [
      change('https://github.com/example/app/pull/5', 'PR の行', '2026-11-20T00:00:00Z', { run: 'r' }),
      change('echo-change:' + 'a'.repeat(40), 'Merge pull request #7 from owner/fix/x', '2026-11-26T00:00:00Z'),
      change('echo-change:' + 'b'.repeat(40), '手元のコミット', '2026-11-29T00:00:00Z'),
      change('echo-change:' + 'c'.repeat(40), '確かめた古いマージ (#7)', '2026-11-25T00:00:00Z', { run: 'r2' }),
      // 手元のコミットの題に番号があっても、マージコミットの件名でなければ隠さない
      change('echo-change:' + 'd'.repeat(40), '不具合を直す (#9)', '2026-11-24T00:00:00Z'),
    ],
    [pr(7, '2026-11-27T00:00:00Z', { mergedAt: '2026-11-26T00:00:00Z' }), pr(5, '2026-11-28T00:00:00Z'), pr(9, '2026-11-28T12:00:00Z')],
  );
  assert.deepEqual(rows.map((r) => [r.change?.title ?? null, r.pr?.number ?? null]), [
    ['手元のコミット', null],
    [null, 9],
    ['PR の行', 5],
    [null, 7],
    ['確かめた古いマージ (#7)', null],
    ['不具合を直す (#9)', null],
  ]);
});

test('isMerged・filterRows: マージ前/済みは PR の状態とマージのコミットの題で分け、言葉は題・番号・sha・ブランチ・作った人に全部当てる', () => {
  const c = (title, head = 'a'.repeat(40), branch = 'main') => ({ change: { title, head, branch, label: head.slice(0, 7) } });
  const rows = [
    c('一覧に列を足す', 'b'.repeat(40), 'feat/list'),
    c("Merge branch 'feat/weekly-summary' into 'develop'"),
    c('Merge pull request #12 from o/feat-x'),
    c('ボタンを直す (#13)'),
    { pr: { number: 7, title: 'ログインを直す', state: 'open', source: 'fix/login', target: 'main', author: 'alice' } },
    { pr: { number: 8, title: '古い画面を消す', state: 'merged', source: 'chore/old', target: 'main' } },
  ];
  assert.deepEqual(rows.map(isMerged), [false, true, true, true, false, true]);
  const titles = (list) => list.map((r) => r.change?.title ?? r.pr.title);
  assert.deepEqual(titles(filterRows(rows, { query: '', merge: 'open' })), ['一覧に列を足す', 'ログインを直す']);
  assert.equal(filterRows(rows, { query: '', merge: 'merged' }).length, 4);
  assert.equal(filterRows(rows, { query: '', merge: 'all' }).length, 6);
  assert.deepEqual(titles(filterRows(rows, { query: 'WEEKLY', merge: 'all' })), ["Merge branch 'feat/weekly-summary' into 'develop'"]);
  assert.deepEqual(titles(filterRows(rows, { query: '#7', merge: 'all' })), ['ログインを直す']);
  assert.deepEqual(titles(filterRows(rows, { query: 'alice fix', merge: 'all' })), ['ログインを直す']);
  assert.deepEqual(titles(filterRows(rows, { query: 'bbbbbbb', merge: 'all' })), ['一覧に列を足す']);
  assert.deepEqual(titles(filterRows(rows, { query: '', merge: 'all', states: new Set(['x']), stateOf: (r) => (r.pr ? 'x' : 'y') })), ['ログインを直す', '古い画面を消す']);
});

test('freshChanges: main の印が消えた後も、知らせていた変更を覚えている。開いた（ids から外した）ものと一覧から消えたものは出さない', () => {
  const ids = new Set();
  const a = { id: 'a', at: '2026-11-01T00:00:00Z' }, b = { id: 'b', at: '2026-11-02T00:00:00Z' }, c = { id: 'c', at: '2026-11-03T00:00:00Z' };
  const names = (list) => freshChanges(list, ids).map((x) => x.id);
  assert.deepEqual(names([{ ...a, unread: true }, { ...b, unread: true }, c]), ['b', 'a']);
  assert.deepEqual(names([a, b, c]), ['b', 'a']);
  ids.delete('b');
  assert.deepEqual(names([a, b, c]), ['a']);
  assert.deepEqual(names([b, c]), []);
});
