import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCopyTo, saveCopyTo, unsentCopies } from '../out-test/issue-dest-choice.js';

const store = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};

test('覚えが無ければ複製はどこにも送らない。リポジトリごとに覚える', () => {
  const s = store();
  assert.deepEqual(loadCopyTo('r', s), []);
  saveCopyTo('r', ['a'], s);
  assert.deepEqual(loadCopyTo('r', s), ['a']);
  assert.deepEqual(loadCopyTo('other', s), []);
  assert.deepEqual(loadCopyTo('r', { getItem: () => '{' }), []);
});

test('届いた先を外す。結果の無い先は残す', () => {
  assert.deepEqual(unsentCopies(['a', 'b', 'c'], [{ id: 'a', ok: true }, { id: 'b', ok: false }]), ['b', 'c']);
  assert.deepEqual(unsentCopies(['a'], [{ id: 'a', ok: true }]), []);
  assert.deepEqual(unsentCopies([]), []);
});
