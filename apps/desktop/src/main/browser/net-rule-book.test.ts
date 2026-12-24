import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NetRuleBook } from './net-rule-book.ts';

const make = () => {
  const writes: Array<{ root: string; n: number; times?: number }> = [];
  const changes: string[] = [];
  const book = new NetRuleBook({
    changed: (_r, why) => changes.push(why),
    read: () => [],
    write: (root, rules) => writes.push({ root, n: rules.length, times: rules[0]?.times }),
  });
  return { book, writes, changes };
};

test('置き換えると書いて知らせる。読めない細工は捨てる', () => {
  const { book, writes, changes } = make();
  const got = book.set('/p', [{ pattern: '*/api/*', action: { kind: 'hold' } }, { pattern: '', action: { kind: 'hold' } }]);
  assert.equal(got.length, 1);
  assert.deepEqual(writes, [{ root: '/p', n: 1, times: undefined }]);
  assert.deepEqual(changes, ['set']);
});

test('「次の N 回」は当たるたび減り、0 で切れたらすぐ書く', () => {
  const { book, writes, changes } = make();
  const [r] = book.set('/p', [{ pattern: '*', action: { kind: 'fail', status: 500 }, times: 2 }]);
  book.hit('/p', r.id);
  assert.equal(book.list('/p')[0].times, 1);
  assert.equal(book.list('/p')[0].hits, 1);
  book.hit('/p', r.id);
  assert.equal(book.list('/p')[0].times, 0);
  assert.deepEqual(changes, ['set', 'hit', 'exhausted']);
  assert.equal(writes.at(-1)?.times, 0);
  book.flush();
});

test('プロジェクトを替えると読み直す', () => {
  const { book } = make();
  book.set('/p', [{ pattern: '*', action: { kind: 'hold' } }]);
  assert.equal(book.list('/q').length, 0);
});
