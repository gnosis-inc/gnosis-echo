// アプリの画面の「追いつく」が断られた後に、ボタンを戻すか（#1097）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catchUpKeyOf, nextRefusal } from '../out-test/catch-up-refusal.js';

const state = (patch = {}) => ({ head: 'a', targetHead: 'b', fetchedAt: '2026-11-24T00:00:00Z', block: null, overlaps: [], ...patch });

test('重なりで断られ、重なりを解いたら（状態は断られる前と同じでも）ボタンを戻す', () => {
  const before = catchUpKeyOf(state());
  let r = { message: '手元の変更と重なります', key: before, blockedSince: false };
  r = nextRefusal(r, false, catchUpKeyOf(state({ block: 'overlap', overlaps: ['x.yaml'] })));
  assert.equal(r?.blockedSince, true);
  assert.equal(nextRefusal(r, true, before), null);
});

test('実行中で断られた直後の取り直しでは理由を出したまま。取り直して状態が変われば戻す', () => {
  const key = catchUpKeyOf(state());
  const r = { message: '実行中です', key, blockedSince: false };
  assert.equal(nextRefusal(r, true, key), r);
  assert.equal(nextRefusal(r, true, catchUpKeyOf(state({ fetchedAt: '2026-11-24T00:05:00Z' }))), null);
});

test('断られていなければ何もしない。状態が無ければ鍵は空', () => {
  assert.equal(nextRefusal(null, true, 'k'), null);
  assert.equal(catchUpKeyOf(null), '');
});
