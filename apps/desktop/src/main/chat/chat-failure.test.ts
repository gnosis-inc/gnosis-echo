import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeAiError } from '@gnosis-echo/ai';
import { chatFailureText } from './chat-failure.ts';

test('クレジット切れで止まったら、話しかけ直しや言い方の変更を勧めず、プランと別の AI を案内する', () => {
  const body = { error: 'not_available', detail: 'no_credits' };
  const text = chatFailureText(describeAiError('echo', Object.assign(new Error('403'), { status: 403, error: body }), { echo: true }));
  assert.match(text, /^うまくいきませんでした: .*クレジットが足りません。設定 → プラン .*別の AI/);
  assert.doesNotMatch(text, /もう一度話しかける|言い方を変えて/);
});

test('利用上限（429）も、言い方の変更を勧めない', () => {
  const text = chatFailureText(describeAiError('Claude', Object.assign(new Error('429'), { status: 429 })));
  assert.match(text, /利用上限/);
  assert.doesNotMatch(text, /言い方を変えて/);
});

test('そのほかの失敗は、いままでどおり話しかけ直しを勧める', () => {
  assert.equal(chatFailureText(new Error('なにか')), 'うまくいきませんでした: なにか。もう一度話しかけるか、言い方を変えてみてください。');
});
