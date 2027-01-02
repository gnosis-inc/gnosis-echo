import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResultSender } from './result-sender.ts';

test('送っている間に頼まれた分は、重ねずに終わってからもう一度送る', async () => {
  let active = 0;
  let max = 0;
  let calls = 0;
  const s = new ResultSender({
    send: async () => {
      calls++;
      max = Math.max(max, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { sent: 1 };
    },
    onError: () => assert.fail(),
  });
  await Promise.all([s.send('/a'), s.send('/a'), s.send('/a')]);
  assert.equal(calls, 2);
  assert.equal(max, 1);
});

test('同じ理由の失敗は 1 度だけ知らせ、直った後の失敗はまた知らせる', async () => {
  const errors: string[] = [];
  let error: string | undefined = 'だめ';
  const s = new ResultSender({
    send: async () => {
      if (error === 'throw') throw new Error('落ちた');
      return { sent: 0, ...(error ? { error } : {}) };
    },
    onError: (_root, e) => errors.push(e),
  });
  await s.send('/a');
  await s.send('/a');
  error = undefined;
  await s.send('/a');
  error = 'だめ';
  await s.send('/a');
  error = 'throw';
  await s.send('/a');
  assert.deepEqual(errors, ['だめ', 'だめ', '落ちた']);
});
