// 左の欄に出す AI の行（別のテスト先の実行を含む）を決める lib/ai-here.ts の確かめ (#1551)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiViewsHere } from '../out-test/ai-here.js';

const run = { id: 'run:cli-1', kind: 'run', project: '/behind', tabId: 't2' };
const ids = (...a) => aiViewsHere(...a).map((v) => v.id);

test('aiViewsHere: 別のテスト先で動いている実行も、タブが並んでいれば出す（見出しと印が付く）', () => {
  assert.deepEqual(ids([run], '/front', [{ id: 't1' }, { id: 't2' }]), ['run:cli-1']);
  // 今のタブが替わっても、同じグループのタブが残っていれば出す
  assert.deepEqual(ids([run], '/front', [{ id: 't9', aiGroup: 'run:cli-1' }]), ['run:cli-1']);
});

test('aiViewsHere: 別のテスト先で動いているものは、種類によらずタブが無くても出す（自前のブラウザの実行・人の操作待ち・探検）', () => {
  assert.deepEqual(ids([{ ...run, tabId: undefined, running: true }], '/front', []), ['run:cli-1']);
  assert.deepEqual(ids([{ ...run, tabId: undefined, waiting: true }], '/front', []), ['run:cli-1']);
  assert.deepEqual(ids([{ ...run, kind: 'explore', running: true }], '/front', []), ['run:cli-1']);
});

test('aiViewsHere: 別のテスト先の、終わったものは出さない（タブの残った実行だけは出す）', () => {
  assert.deepEqual(ids([run], '/front', [{ id: 't1' }]), []);
  assert.deepEqual(ids([{ ...run, id: 'explore', kind: 'explore' }], '/front', [{ id: 't2' }]), []);
});

test('aiViewsHere: 今のテスト先のものと、テスト先を持たないものは、タブが無くても出す', () => {
  assert.deepEqual(ids([{ id: 'a', kind: 'explore', project: '/front' }, { id: 'b', kind: 'job' }], '/front', []), ['a', 'b']);
});
