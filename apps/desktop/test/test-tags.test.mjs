// テストのタグの画面の決まり: 行に見せる数・絞り込み（AND）・候補の順
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterByTags, shownTags, tagCandidates, tagFromInput, toggleTag } from '../out-test/test-tags.js';

const tests = [
  { id: 'a', tags: ['smoke', 'login'], problems: [] },
  { id: 'b', tags: ['smoke'], problems: [] },
  { id: 'c', tags: ['nightly', 'login'], problems: ['x'] },
  { id: 'd', tags: [], problems: [] },
];

test('行に見せる分と残りの数', () => {
  assert.deepEqual(shownTags(['a', 'b', 'c', 'd', 'e'], 3), { shown: ['a', 'b', 'c'], more: 2 });
  assert.deepEqual(shownTags(['a'], 3), { shown: ['a'], more: 0 });
  assert.deepEqual(shownTags([], 3), { shown: [], more: 0 });
});

test('絞り込みは選んだタグを全部持つもの（AND）。選んでいなければ全部', () => {
  assert.deepEqual(filterByTags(tests, []).map((x) => x.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(filterByTags(tests, ['smoke']).map((x) => x.id), ['a', 'b']);
  assert.deepEqual(filterByTags(tests, ['smoke', 'login']).map((x) => x.id), ['a']);
  assert.deepEqual(filterByTags(tests, ['nope']).map((x) => x.id), []);
});

test('候補は使っている本数の多い順、同じなら名前順', () => {
  assert.deepEqual(tagCandidates(tests), ['login', 'smoke', 'nightly']);
  assert.deepEqual(tagCandidates([]), []);
});

test('絞り込みのタグは押すたびに付け外し', () => {
  assert.deepEqual(toggleTag([], 'smoke'), ['smoke']);
  assert.deepEqual(toggleTag(['smoke'], 'login'), ['smoke', 'login']);
  assert.deepEqual(toggleTag(['smoke', 'login'], 'smoke'), ['login']);
});

test('入力欄の文字は core の決まりで小文字にそろえ、合わなければ null', () => {
  assert.equal(tagFromInput(' Smoke '), 'smoke');
  assert.equal(tagFromInput('ログイン'), null);
  assert.equal(tagFromInput(''), null);
});
