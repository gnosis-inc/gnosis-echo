import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabTaken } from './tab-taken.ts';

test('確認・テストが使っていないタブは断らない', () => {
  assert.equal(tabTaken({ review: false, run: false }), null);
});

test('使っているタブは、何が使っているかを添えて断る', () => {
  assert.match(tabTaken({ review: true, run: false }) ?? '', /変更の確認|change review/);
  assert.match(tabTaken({ review: false, run: true }) ?? '', /テスト|test/);
});
