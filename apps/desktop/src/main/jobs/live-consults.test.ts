import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveConsults } from './live-consults.ts';
import type { ExploreSession } from '../browser/explore-session.ts';

function fakeSession() {
  const s = {
    closed: false,
    shown: [] as boolean[],
    waiting: [] as boolean[],
    close() {
      s.closed = true;
    },
    async watchFrames(_key: string, fn: unknown) {
      s.shown.push(fn !== null);
    },
    waitingForHuman(on: boolean) {
      s.waiting.push(on);
    },
    input() {},
  };
  return s;
}

test('開いたまま待つブラウザが上限を超えたら、見ていない古いものから閉じて知らせる', async () => {
  const lc = new LiveConsults({ max: 2, idleMs: 60_000, emitFrame: () => undefined, changed: () => undefined });
  const evicted: string[] = [];
  const a = fakeSession(), b = fakeSession(), c = fakeSession();
  lc.add('a', a as unknown as ExploreSession, () => evicted.push('a'));
  await new Promise((r) => setTimeout(r, 2));
  lc.add('b', b as unknown as ExploreSession, () => evicted.push('b'));
  await lc.watch('a', true); // 見ている相談は閉じない
  await new Promise((r) => setTimeout(r, 2));
  lc.add('c', c as unknown as ExploreSession, () => evicted.push('c'));
  assert.deepEqual(evicted, ['b']);
  assert.equal(b.closed, true);
  assert.equal(a.closed, false);
  // 答えが来たら預かりをやめる（ブラウザは仕事が使い続けるので閉じない）
  lc.remove('c');
  assert.equal(c.closed, false);
  assert.equal(lc.has('c'), false);
  lc.closeAll();
});

test('答えが長く来なければ閉じる。画面を開いている間は数えない', async () => {
  const lc = new LiveConsults({ max: 5, idleMs: 30, emitFrame: () => undefined, changed: () => undefined });
  const evicted: string[] = [];
  const a = fakeSession(), b = fakeSession();
  lc.add('a', a as unknown as ExploreSession, () => evicted.push('a'));
  lc.add('b', b as unknown as ExploreSession, () => evicted.push('b'));
  assert.equal(await lc.watch('b', true), true);
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(evicted, ['a']);
  assert.equal(await lc.watch('a', true), false);
  assert.deepEqual(b.shown, [true]);
  lc.closeAll();
});
