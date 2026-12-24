// `npm test -w @gnosis-echo/desktop`。前の並びを戻すのは起動して最初に開いたテスト先だけ（#1346）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchRestore } from './launch-restore.ts';

test('起動して最初に開いたテスト先だけ前の並びを戻す', () => {
  const may = launchRestore();
  assert.equal(may('/a'), true);
  // 別のテスト先に替えても、そのテスト先の前のタブは開き直さない
  assert.equal(may('/b'), false);
  // 最初のテスト先の戻しが途中で止まっていたら、戻ってきたときに残りを戻せる
  assert.equal(may('/a'), true);
  assert.equal(may('/b'), false);
});
