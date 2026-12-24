// 左の欄で AI が立てたタブをグループにまとめるテスト。lib/ を out-test/ に出してから読む（npm test が先にビルドする）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cliGroupLabel, groupTabs } from '../out-test/tab-groups.js';

const shape = (items) => items.map((x) => (x.kind === 'tab' ? x.tab.id : `${x.id}[${x.tabs.map((t) => t.id).join(',')}]`));

test('groupTabs: 人のタブはそのまま、同じ AI のタブは最初のタブの位置に 1 つのグループで', () => {
  const tabs = [{ id: 'a' }, { id: 'b', aiGroup: 'job:1' }, { id: 'c' }, { id: 'd', aiGroup: 'cli' }, { id: 'e', aiGroup: 'job:1' }];
  assert.deepEqual(shape(groupTabs(tabs)), ['a', 'job:1[b,e]', 'c', 'cli[d]']);
});

test('groupTabs: AI のタブが無ければグループを作らない', () => {
  assert.deepEqual(shape(groupTabs([{ id: 'a' }, { id: 'b' }])), ['a', 'b']);
  assert.deepEqual(groupTabs([]), []);
});

test('cliGroupLabel: 名乗った CLI のグループは「CLI-名前」、前の版の cli は「CLI」、AI のグループは null（#1438）', () => {
  assert.equal(cliGroupLabel('cli:claude-a'), 'CLI-claude-a');
  assert.equal(cliGroupLabel('cli'), 'CLI');
  assert.equal(cliGroupLabel('job:1'), null);
});
