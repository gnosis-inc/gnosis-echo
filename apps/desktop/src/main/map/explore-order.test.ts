// `npm test -w @gnosis-echo/desktop`。探検の順番（自動の探検の頼みを、走っている探検に対してどう扱うか）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoExploreAction, enqueueAuto } from './explore-order.ts';

const want = { projectRoot: '/targets/mine', accountId: 'default' };

test('何も走っていなければすぐ始める', () => {
  assert.equal(autoExploreAction(null, want), 'start');
});

test('同じテスト先・同じアカウントが走っていれば何もしない', () => {
  assert.equal(autoExploreAction({ projectRoot: '/targets/mine', accountId: 'default', auto: true }, want), 'skip');
});

test('同じテスト先の別のアカウントは、終わってから', () => {
  assert.equal(autoExploreAction({ projectRoot: '/targets/mine', accountId: 'admin', auto: true }, want), 'wait');
});

test('別のテスト先の自動の探検（初回の試すページ）は、やめて開いた方を先にする', () => {
  assert.equal(autoExploreAction({ projectRoot: '/targets/gnosis-echo', accountId: 'default', auto: true }, want), 'replace');
});

test('人や仕事が始めた探検はやめず、終わってから', () => {
  assert.equal(autoExploreAction({ projectRoot: '/targets/gnosis-echo', accountId: 'default', auto: false }, want), 'wait');
});

test('待ちの並び: replace は先頭、wait は後ろ、同じ頼みは 1 つにまとめる', () => {
  const a = { projectRoot: '/a', accountId: 'default' };
  const b = { projectRoot: '/b', accountId: 'default' };
  const c = { projectRoot: '/c', accountId: 'default' };
  let q = enqueueAuto([], a, 'wait');
  q = enqueueAuto(q, b, 'wait');
  assert.deepEqual(q, [a, b]);
  q = enqueueAuto(q, c, 'replace');
  assert.deepEqual(q, [c, a, b]);
  q = enqueueAuto(q, { ...a }, 'replace');
  assert.deepEqual(q, [a, c, b]);
  q = enqueueAuto(q, { ...b }, 'wait');
  assert.deepEqual(q, [a, c, b]);
});
