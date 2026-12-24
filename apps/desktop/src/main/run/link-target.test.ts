import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkTargetOf } from './link-target.ts';

/** 「場所@worktree」の @ より前を鍵にする（同じリポジトリの worktree は同じ鍵） */
const keyOf = (dir: string) => dir.split('@')[0]!;

test('linkTargetOf: 開いているテスト先を先に、無ければ左の一覧から選ぶ', () => {
  assert.equal(linkTargetOf('/shop', '/shop', ['/shop', '/blog'], keyOf), '/shop');
  // 前に出ているのが別のテスト先でも、一覧にあれば貸す
  assert.equal(linkTargetOf('/blog', '/shop', ['/shop', '/blog'], keyOf), '/blog');
  // テスト先を何も開いていないとき
  assert.equal(linkTargetOf('/blog', null, ['/blog'], keyOf), '/blog');
});

test('linkTargetOf: 別の worktree も同じテスト先とみなし、頼まれたフォルダそのものが一覧にあればそれを選ぶ', () => {
  assert.equal(linkTargetOf('/shop@b', '/shop@a', ['/shop@b'], keyOf), '/shop@a');
  assert.equal(linkTargetOf('/shop@b', '/blog', ['/shop@a', '/shop@b'], keyOf), '/shop@b');
  assert.equal(linkTargetOf('/shop@c', '/blog', ['/shop@a', '/shop@b'], keyOf), '/shop@a');
});

test('linkTargetOf: 一覧に無いテスト先には貸さない', () => {
  assert.equal(linkTargetOf('/other', '/shop', ['/shop', '/blog'], keyOf), null);
  assert.equal(linkTargetOf('/other', null, [], keyOf), null);
});
