import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutoCatchUp, type AutoCatchUpDeps } from './auto-catch-up.ts';

type State = Awaited<ReturnType<AutoCatchUpDeps['state']>>;

function setup(o: { state: State; busy?: string | null; result?: Awaited<ReturnType<AutoCatchUpDeps['catchUp']>> | Error }) {
  const calls = { catchUp: 0, caughtUp: 0 };
  const deps = {
    state: o.state,
    busy: o.busy ?? null,
    result: o.result ?? ({ ok: true } as const),
  };
  const auto = new AutoCatchUp({
    state: async () => deps.state,
    busy: () => deps.busy,
    catchUp: async () => {
      calls.catchUp++;
      if (deps.result instanceof Error) throw deps.result;
      return deps.result;
    },
    onCaughtUp: () => calls.caughtUp++,
  });
  return { auto, calls, deps };
}

const behind = { behind: 3, canFastForward: true, head: 'a', targetHead: 'b' };

test('AutoCatchUp: 遅れていて早送りできれば追いつき、画面に知らせる', async () => {
  const { auto, calls } = setup({ state: behind });
  assert.equal(await auto.tryNow(), true);
  assert.deepEqual(calls, { catchUp: 1, caughtUp: 1 });
});

test('AutoCatchUp: 遅れていない・早送りできないときは何もしない', async () => {
  for (const state of [null, { ...behind, behind: 0 }, { ...behind, canFastForward: false }]) {
    const { auto, calls } = setup({ state });
    assert.equal(await auto.tryNow(), false);
    assert.equal(calls.catchUp, 0);
  }
});

test('AutoCatchUp: 実行中・組み立て中は入れ替えず、終わったらまた試す', async () => {
  const { auto, calls, deps } = setup({ state: behind, busy: '実行中' });
  assert.equal(await auto.tryNow(), false);
  assert.equal(calls.catchUp, 0);
  deps.busy = null;
  assert.equal(await auto.tryNow(), true);
  assert.equal(calls.catchUp, 1);
});

test('AutoCatchUp: 重なりで断られたら同じ遅れのあいだは試し直さない。先頭が動いたらまた試す', async () => {
  const { auto, calls, deps } = setup({ state: behind, result: { ok: false, reason: 'overlap' } });
  await auto.tryNow();
  await auto.tryNow();
  assert.equal(calls.catchUp, 1);
  deps.state = { ...behind, targetHead: 'c' };
  deps.result = { ok: true };
  assert.equal(await auto.tryNow(), true);
  assert.equal(calls.catchUp, 2);
});

test('AutoCatchUp: 直前に実行が始まって断られた（busy）・投げたときは、次のきっかけでまた試す', async () => {
  const { auto, calls, deps } = setup({ state: behind, result: { ok: false, reason: 'busy' } });
  await auto.tryNow();
  deps.result = new Error('git の操作が終わるまで待ってください');
  await auto.tryNow();
  deps.result = { ok: true };
  assert.equal(await auto.tryNow(), true);
  assert.equal(calls.catchUp, 3);
});

test('AutoCatchUp: 重なった呼び出しは走っている回を待つ', async () => {
  const { auto, calls } = setup({ state: behind });
  const [a, b] = await Promise.all([auto.tryNow(), auto.tryNow()]);
  assert.equal(a, true);
  assert.equal(b, true);
  assert.equal(calls.catchUp, 1);
});
