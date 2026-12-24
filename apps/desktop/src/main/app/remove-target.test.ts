import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeTarget } from './remove-target.ts';

const keyOf = (dir: string) => dir.startsWith('/a') ? 'a' : dir;

test('最後のテスト先も閉じて空の一覧を保存する', () => {
  let current: string | null = '/a';
  let targets = ['/a'];
  const closed = removeTarget('/a', {
    targets, current, keyOf,
    close: () => { current = null; },
    save: (next) => { assert.equal(current, null); targets = next; },
  });
  assert.equal(closed, true);
  assert.deepEqual(targets, []);
});

test('開いているブランチから外すと同じテスト先の登録をすべて外す', () => {
  let targets = ['/a', '/a/branch', '/b'];
  let closed = false;
  removeTarget('/a/branch', {
    targets, current: '/a/branch', keyOf,
    close: () => { closed = true; }, save: (next) => { targets = next; },
  });
  assert.equal(closed, true);
  assert.deepEqual(targets, ['/b']);
});

test('メニューを開いた後に別のテスト先へ移っていても、移動先を閉じない', () => {
  let targets = ['/a', '/b'];
  assert.equal(removeTarget('/a', {
    targets, current: '/b', keyOf,
    close: () => assert.fail('別のテスト先は閉じない'), save: (next) => { targets = next; },
  }), false);
  assert.deepEqual(targets, ['/b']);
});

test('テスト先を閉じられなかったら登録を残し、理由を呼び出し元へ返す', () => {
  const busy = new Error('busy');
  assert.throws(() => removeTarget('/a', {
    targets: ['/a', '/b'], current: '/a', keyOf,
    close: () => { throw busy; }, save: () => assert.fail('登録を変えない'),
  }), (error) => error === busy);
});

test('すでに閉じたテスト先も一覧から外せる', () => {
  let targets = ['/a', '/b'];
  assert.equal(removeTarget('/a', {
    targets, current: null, keyOf,
    close: () => assert.fail('閉じる対象はない'), save: (next) => { targets = next; },
  }), false);
  assert.deepEqual(targets, ['/b']);
});
