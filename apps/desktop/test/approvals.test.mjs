// CI の手動承認の画面の純粋な部分（lib/approvals.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobStatus, orderedChanges, planCounts } from '../out-test/approvals.js';

test('件数: 0 は出さず、削除・作り直しを先頭に赤で', () => {
  assert.deepEqual(planCounts({ create: 2, update: 0, delete: 1, replace: 3 }).map((c) => [c.key, c.n, c.danger]), [['delete', 1, true], ['replace', 3, true], ['create', 2, false]]);
  assert.deepEqual(planCounts({ create: 0, update: 0, delete: 0, replace: 0 }), []);
});

test('対象のアドレス: 削除・作り直し → 更新 → 作成、同じ action の中は元の順', () => {
  const rows = [{ action: 'create', address: 'a' }, { action: 'update', address: 'b' }, { action: 'delete', address: 'c' }, { action: 'replace', address: 'd' }, { action: 'delete', address: 'e' }, { action: 'read', address: 'f' }];
  assert.deepEqual(orderedChanges(rows).map((r) => r.address), ['c', 'e', 'd', 'b', 'a', 'f']);
});

test('ジョブの状態: 成功・失敗・取り消しで終わり、それ以外は待つ', () => {
  assert.equal(jobStatus('success').done, true);
  assert.equal(jobStatus('failed').tone, 'ng');
  assert.equal(jobStatus('canceled').done, true);
  assert.equal(jobStatus('pending').done, false);
  assert.equal(jobStatus('running').tone, 'run');
});
