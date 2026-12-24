import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobPresence } from '../renderer/src/lib/job-presence.ts';

test('長い応答待ちでも停止とせず、操作再開に追従する', () => {
  assert.deepEqual(jobPresence({ status: 'designing', now: { kind: 'think', since: '2000-01-01', text: '' } }), { label: 'waiting', moving: true });
  assert.equal(jobPresence({ status: 'designing', now: { kind: 'tool', since: '2000-01-01', text: '' } }).label, 'working');
});
test('終了や相談の状態が古い実行情報より優先される', () => {
  const now = { kind: 'think' as const, since: '2000-01-01', text: '' };
  const labels = { passed: 'done', fixed: 'done', held: 'held', failed: 'failed', stopped: 'stopped', consulting: 'human', queued: 'queued' } as const;
  for (const status of Object.keys(labels) as Array<keyof typeof labels>) {
    assert.deepEqual(jobPresence({ status, now }), { label: labels[status], moving: false });
  }
  assert.deepEqual(jobPresence({ status: 'designing', stopRequested: '2026-12-18' }), { label: 'stopping', moving: false });
  assert.equal(jobPresence({ status: 'designing' }).moving, true);
});
