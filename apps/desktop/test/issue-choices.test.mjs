// Issue を書く画面の担当者・ラベルなどの選び方（#1548）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueChoices, keepKnown, pickedOf, quickChoices, textOn, togglePick } from '../out-test/issue-choices.js';

const options = {
  assignees: [{ login: 'alice', id: 1, name: 'Alice' }],
  labels: [{ name: 'bug', color: '#ff0000' }, { name: 'ui' }],
  milestones: [{ title: 'v1', id: 3 }, { title: 'v2', id: 4 }],
  types: [],
};

test('ラベルは足し外し、マイルストーンは 1 つだけで入れ替わる', () => {
  let f = togglePick({}, 'labels', 'bug');
  f = togglePick(f, 'labels', 'ui');
  assert.deepEqual(pickedOf(f, 'labels'), ['bug', 'ui']);
  assert.deepEqual(pickedOf(togglePick(f, 'labels', 'bug'), 'labels'), ['ui']);
  f = togglePick(togglePick(f, 'milestone', 'v1'), 'milestone', 'v2');
  assert.deepEqual(pickedOf(f, 'milestone'), ['v2']);
  assert.deepEqual(pickedOf(togglePick(f, 'milestone', 'v2'), 'milestone'), []);
});

test('別の出す先で選んだものは送らない', () => {
  assert.deepEqual(keepKnown({ assignees: ['alice', 'zed'], labels: ['nai'], milestone: 'v1', type: 'Bug' }, options), { assignees: ['alice'], milestone: 'v1' });
});

test('候補に名前と色を添える', () => {
  assert.deepEqual(issueChoices(options, 'assignees'), [{ value: 'alice', name: 'Alice' }]);
  assert.deepEqual(issueChoices(options, 'labels')[0], { value: 'bug', color: '#ff0000' });
  assert.deepEqual(issueChoices(options, 'type'), []);
});

test('担当者は自分 → 最近よく担当している人の順。ほかの人は並べず「ほか」に回し、選んだ人は残す', () => {
  const people = ['ann', 'bob', 'cat', 'dan', 'eve', 'fay', 'me'].map((login, id) => ({ login, id }));
  const all = issueChoices({ ...options, assignees: people, me: 'me', recent: { assignees: ['dan', 'gone'], labels: [] } }, 'assignees');
  assert.deepEqual(all.map((c) => c.value), ['me', 'dan', 'ann', 'bob', 'cat', 'eve', 'fay']);
  assert.deepEqual(quickChoices(all, [], 'assignees').map((c) => c.value), ['me', 'dan']);
  assert.deepEqual(quickChoices(all, ['eve'], 'assignees').map((c) => c.value), ['me', 'dan', 'eve']);
});

test('ラベルの色: 形の違う値は使わず、塗った札の文字は読める色にする', () => {
  assert.deepEqual(issueChoices({ ...options, labels: [{ name: 'x', color: 'url(https://evil.example)' }] }, 'labels'), [{ value: 'x' }]);
  assert.equal(textOn('#fef2c0'), '#1b1f24');
  assert.equal(textOn('#b60205'), '#ffffff');
});
