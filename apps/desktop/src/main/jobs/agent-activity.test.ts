import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCall, pushActivity, resultLine } from './agent-activity.ts';
import { ACTIVITY_MAX, type Job } from './job-types.ts';

test('道具の呼び出しを利用者が読める 1 行にする', () => {
  assert.equal(describeCall('look', {}), '画面を見る');
  assert.equal(describeCall('act', { steps: [{ action: 'click', describe: '「保存」を押す' }, { action: 'expectVisible' }] }), '操作: 「保存」を押す → expectVisible');
  assert.equal(describeCall('find', { query: '検索欄' }), '画面から「検索欄」を探す');
  assert.equal(describeCall('unknown_tool', {}), 'unknown_tool');
});

test('結果は操作系と失敗だけ 1 行目を見せる', () => {
  assert.deepEqual(resultLine('act', [{ type: 'text', text: '✅ 2 手通りました\n画面…' }]), { result: '✅ 2 手通りました', ok: true });
  assert.deepEqual(resultLine('look', [{ type: 'text', text: '# いまの画面\n…' }]), { ok: true });
  assert.deepEqual(resultLine('look', [{ type: 'text', text: '❌ ブラウザが閉じています' }]), { result: '❌ ブラウザが閉じています', ok: false });
});

test('動きは上限を超えたら古いものから捨てる', () => {
  const job = {} as Job;
  for (let i = 0; i < ACTIVITY_MAX + 5; i++) pushActivity(job, { kind: 'said', text: String(i) });
  assert.equal(job.activity!.length, ACTIVITY_MAX);
  assert.equal(job.activity![0].text, '5');
});
