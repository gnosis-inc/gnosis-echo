// 会話の切れ目（#1543）: しばらく触れていない会話の次は、新しい会話から始める
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REST_MS, leaveFor, newsCame, restDue, showsUpdate, touched } from '../out-test/chat-rest.js';

test('1 時間触れていなければ切れ目、それまでは同じ会話', () => {
  const c = touched(1000);
  assert.equal(restDue(c, 1000 + REST_MS - 1, false), false);
  assert.equal(restDue(c, 1000 + REST_MS, false), true);
});

test('待っていることがある会話は、何時間たっても残す', () => {
  assert.equal(restDue(touched(0), REST_MS * 24, true), false);
});

test('見ていない間に来た返事は、見るまで残す。見てから 1 時間で切れ目', () => {
  const c = newsCame(touched(0), 1000, false);
  assert.equal(restDue(c, REST_MS * 24, false), false);
  // 続けて見ている間に次の返事が来ても、前の分を見た印にはしない
  assert.equal(newsCame(c, 2000, true).unseen, true);
  const seen = touched(REST_MS * 24);
  assert.equal(restDue(seen, REST_MS * 24 + 1, false), false);
  assert.equal(restDue(seen, REST_MS * 25, false), true);
});

test('見ている間に来た返事は、来た時から数える', () => {
  const c = newsCame(touched(0), REST_MS, true);
  assert.equal(restDue(c, REST_MS + 1, false), false);
  assert.equal(restDue(c, REST_MS * 2, false), true);
});

test('新しい会話へ移ったら、離れた会話に返事が来ても引き戻さない。開き直せばまた出る', () => {
  const left = leaveFor([], 'a', undefined);
  assert.equal(showsUpdate(left, undefined, 'a'), false);
  // 作ったばかりの会話・CLI から来た会話は、離れた会話ではないので出す
  assert.equal(showsUpdate(left, undefined, 'b'), true);
  const back = leaveFor(left, undefined, 'a');
  assert.deepEqual(back, []);
  assert.equal(showsUpdate(back, 'a', 'a'), true);
});

test('別の会話を開いている間は、その会話の更新だけを出す。離れた会話は最後のものが直前', () => {
  const left = leaveFor(leaveFor(['a'], 'b', 'c'), 'c', 'd');
  assert.deepEqual(left, ['a', 'b', 'c']);
  assert.equal(showsUpdate(left, 'd', 'c'), false);
  assert.deepEqual(leaveFor(left, 'a', undefined), ['b', 'c', 'a']);
});
