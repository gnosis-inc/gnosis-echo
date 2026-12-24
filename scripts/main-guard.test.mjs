import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ISSUE_MARK, PR_MARK, mergedPrOf, plan, prComment, redComment, resultOf, runState } from './main-guard.mjs';

test('main の CI を 緑・赤・動かなかった に分け、取り消しは判断しない', () => {
  assert.equal(runState({ conclusion: 'success' }, []), 'green');
  assert.equal(runState({ conclusion: 'failure' }, [{ steps: [{ name: 'a' }] }]), 'red');
  assert.equal(runState({ conclusion: 'timed_out' }, [{ steps: [{ name: 'a' }] }]), 'red');
  // 課金の停止ではジョブが始まらず、手順が 1 つも無い
  assert.equal(runState({ conclusion: 'failure' }, [{ steps: [] }, {}]), 'not-run');
  assert.equal(runState({ conclusion: 'startup_failure' }, []), 'not-run');
  assert.equal(runState({ conclusion: 'cancelled' }, []), null);
  assert.equal(runState({ conclusion: null }, []), null);
});

test('入った PR は、その commit をマージで作った main 向けのものだけ', () => {
  const pulls = [
    { number: 1, merged_at: null, merge_commit_sha: 'abc', base: { ref: 'main' } },
    { number: 2, merged_at: 'x', merge_commit_sha: 'other', base: { ref: 'main' } },
    { number: 3, merged_at: 'x', merge_commit_sha: 'abc', base: { ref: 'release' } },
    { number: 4, merged_at: 'x', merge_commit_sha: 'abc', base: { ref: 'main' } },
  ];
  assert.equal(mergedPrOf('abc', pulls).number, 4);
  assert.equal(mergedPrOf('zzz', pulls), null);
});

test('PR の result は Actions の一番新しいもの。無ければ missing', () => {
  const gha = { slug: 'github-actions' };
  assert.equal(resultOf([]), 'missing');
  // 他の App が同じ名前で緑にしても数えない
  assert.equal(resultOf([{ name: 'result', app: { slug: 'evil' }, status: 'completed', conclusion: 'success' }]), 'missing');
  assert.equal(
    resultOf([
      { name: 'result', app: gha, status: 'completed', conclusion: 'failure', started_at: '2026-11-01T00:00:00Z' },
      { name: 'result', app: gha, status: 'completed', conclusion: 'success', started_at: '2026-11-02T00:00:00Z' },
    ]),
    'success',
  );
  assert.equal(resultOf([{ name: 'result', app: gha, status: 'in_progress', started_at: '2026-11-02T00:00:00Z' }]), 'pending');
});

test('赤ければ Issue を 1 つだけ開いて追記し、緑で閉じ、赤いまま入った PR には 1 度だけ知らせる', () => {
  assert.deepEqual(plan({ state: 'red', openIssue: null }), [{ do: 'open-issue' }]);
  assert.deepEqual(plan({ state: 'not-run', openIssue: { number: 9 } }), [{ do: 'comment-issue', number: 9 }]);
  assert.deepEqual(plan({ state: 'green', openIssue: { number: 9 } }), [{ do: 'close-issue', number: 9 }]);
  assert.deepEqual(plan({ state: 'green', openIssue: null, pr: { number: 5 }, prResult: 'success' }), []);
  assert.deepEqual(plan({ state: 'green', openIssue: null, pr: { number: 5 }, prResult: 'failure' }), [{ do: 'tell-pr', number: 5 }]);
  assert.deepEqual(plan({ state: 'green', openIssue: null, pr: { number: 5 }, prResult: 'missing', prAlreadyTold: true }), []);
  assert.deepEqual(plan({ state: null, openIssue: { number: 9 } }), []);
});

test('知らせる文は印で始まり、動かなかったと落ちたを分けて書く', () => {
  const red = redComment({ state: 'red', sha: '0123456789', runUrl: 'u', pr: { number: 7 } });
  const notRun = redComment({ state: 'not-run', sha: '0123456789', runUrl: 'u' });
  assert.ok(red.startsWith(ISSUE_MARK) && red.includes('#7') && red.includes('0123456'));
  assert.ok(notRun.includes('支払い') && !notRun.includes('テストが落ち'));
  assert.ok(prComment({ result: 'missing', sha: 'abcdef12' }).startsWith(PR_MARK));
  assert.ok(prComment({ result: 'missing', sha: 'abcdef12' }).includes('動かないまま'));
  assert.ok(prComment({ result: 'failure', sha: 'abcdef12' }).includes('failure のまま'));
});
