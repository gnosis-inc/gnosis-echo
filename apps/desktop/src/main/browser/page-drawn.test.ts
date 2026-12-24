import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whileDrawn, type DrawnPage } from './page-drawn.ts';

/** 描画の抑えを外すと見えている扱いになるページ（hiddenAlways = 外しても隠れたまま） */
function page(hidden: boolean, hiddenAlways = false) {
  const calls: boolean[] = [];
  let throttle = true;
  const wc: DrawnPage = {
    isDestroyed: () => false,
    getBackgroundThrottling: () => throttle,
    setBackgroundThrottling: (v) => {
      throttle = v;
      calls.push(v);
    },
    executeJavaScript: async () => (hiddenAlways || (hidden && throttle) ? 'hidden' : 'visible'),
  };
  return { wc, calls };
}

test('見えているページはそのまま動かし、設定に触らない', async () => {
  const { wc, calls } = page(false);
  assert.deepEqual(await whileDrawn(wc, async (woke) => woke), { drawn: true, value: false });
  assert.deepEqual(calls, []);
});

test('ウィンドウが隠れていたら、その間だけ描かせて動かし、元に戻す', async () => {
  const { wc, calls } = page(true);
  assert.deepEqual(await whileDrawn(wc, async (woke) => woke), { drawn: true, value: true });
  assert.deepEqual(calls, [false, true]);
});

test('描かせても隠れたままなら動かさず drawn: false を返す', async () => {
  const { wc, calls } = page(true, true);
  let ran = false;
  const r = await whileDrawn(wc, async () => (ran = true));
  assert.deepEqual(r, { drawn: false });
  assert.equal(ran, false);
  assert.deepEqual(calls, [false, true]);
});

test('重なった呼び出しは、最後が終わってから元に戻す', async () => {
  const { wc, calls } = page(true);
  let release!: () => void;
  const first = whileDrawn(wc, () => new Promise<void>((r) => (release = r)));
  await new Promise((r) => setTimeout(r, 10));
  await whileDrawn(wc, async () => undefined);
  assert.equal(wc.getBackgroundThrottling(), false);
  release();
  await first;
  assert.equal(wc.getBackgroundThrottling(), true);
  assert.equal(calls.at(-1), true);
});
