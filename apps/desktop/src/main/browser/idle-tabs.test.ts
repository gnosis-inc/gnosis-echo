import test from 'node:test';
import assert from 'node:assert/strict';
import { idleTabIds, type IdleTabView } from './idle-tabs.ts';

const tab = (id: string, usedAt: number, o: Partial<IdleTabView> = {}): IdleTabView => ({ id, usedAt, shown: false, pinned: false, by: 'human', ...o });

test('人のタブは、最後に使った 1 枚だけ残して閉じる', () => {
  assert.deepEqual(idleTabIds([tab('a', 1), tab('b', 3), tab('c', 2)], 100, 100), ['a', 'c']);
  assert.deepEqual(idleTabIds([tab('a', 1)], 100, 100), []);
});

test('人の前に出ているタブがあれば、それが最後に使った 1 枚', () => {
  assert.deepEqual(idleTabIds([tab('a', 1, { shown: true }), tab('b', 3)], 100, 100), ['b']);
});

test('AI・CLI のタブとテストが残したタブは 1 枚でも閉じる', () => {
  assert.deepEqual(idleTabIds([tab('ai', 60, { by: 'ai' }), tab('run', 60, { by: 'run' })], 50, 100), ['ai']);
  assert.deepEqual(idleTabIds([tab('ai', 1, { by: 'ai' }), tab('run', 1, { by: 'run' }), tab('me', 1)], 50, 100), ['ai', 'run']);
});

test('お気に入り・PR の確認のタブは閉じず、人の 1 枚にも数えない', () => {
  assert.deepEqual(idleTabIds([tab('fav', 9, { pinned: true }), tab('a', 1)], 100, 100), []);
});
