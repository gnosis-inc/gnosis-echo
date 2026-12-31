import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemoteWatch } from './remote-watch.ts';

type Outcome = { ok: boolean | null; at: string; remote: string | null; failure?: { kind: 'auth' | 'network'; message: string } };

function setup(results: Outcome[]) {
  const calls: string[] = [];
  const changes: string[] = [];
  const pending: (() => void)[] = [];
  const watch = new RemoteWatch(
    async (root) => {
      calls.push(root);
      const result = results.shift() ?? null;
      await new Promise<void>((r) => pending.push(r));
      return result as never;
    },
    (root) => changes.push(root),
    60 * 60_000,
  );
  const finish = async () => {
    for (let i = 0; i < 1000 && pending.length === 0; i++) await new Promise((r) => setImmediate(r));
    pending.shift()?.();
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  return { watch, calls, changes, finish };
}

test('RemoteWatch: 開いたら取得し、重なった呼び出しは走っている回を待つ', async () => {
  const { watch, calls, finish } = setup([{ ok: true, at: '2026-11-21T00:00:00.000Z', remote: 'origin' }]);
  watch.watch('/r');
  assert.equal(watch.current.fetching, true);
  const again = watch.fetch();
  await finish();
  assert.equal((await again)?.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(watch.current.fetching, false);
  assert.equal(watch.current.lastOkAt, '2026-11-21T00:00:00.000Z');
  watch.close();
});

test('RemoteWatch: ロックが重なった回は失敗として見せず、前の結果を残す', async () => {
  const { watch, finish } = setup([
    { ok: true, at: 'a', remote: 'origin' },
    { ok: null, at: 'b', remote: 'origin' },
  ]);
  watch.watch('/r');
  await finish();
  const p = watch.fetch();
  await finish();
  await p;
  assert.equal(watch.current.last?.ok, true);
  assert.equal(watch.current.last?.at, 'a');
  watch.close();
});

test('RemoteWatch: 認証の失敗では自動の取得を休み、人の「もう一度」で解く', async () => {
  const { watch, finish } = setup([
    { ok: false, at: 'a', remote: 'origin', failure: { kind: 'auth', message: 'x' } },
    { ok: false, at: 'b', remote: 'origin', failure: { kind: 'network', message: 'y' } },
  ]);
  watch.watch('/r');
  await finish();
  assert.equal(watch.current.paused, true);
  assert.equal(watch.current.lastOkAt, null);
  const p = watch.fetch({ manual: true });
  assert.equal(watch.current.paused, false);
  await finish();
  await p;
  assert.equal(watch.current.paused, false, 'つながらないだけなら休まない');
  assert.equal(watch.current.last?.failure?.kind, 'network');
  watch.close();
});

test('RemoteWatch: テスト先を替えたら古い回の結果は捨てる', async () => {
  const { watch, finish, changes } = setup([{ ok: true, at: 'old', remote: 'origin' }, { ok: true, at: 'new', remote: 'origin' }]);
  watch.watch('/a');
  watch.watch('/b');
  await finish();
  await finish();
  assert.equal(watch.current.last?.at, 'new');
  assert.ok(changes.includes('/b'));
  watch.close();
});

test('RemoteWatch: 追跡が切のテスト先は開いても取得せず、人が押したときだけ取得する', async () => {
  const { watch, calls, finish } = setup([{ ok: true, at: 'a', remote: 'origin' }]);
  watch.watch('/r', false);
  assert.equal(calls.length, 0);
  const p = watch.fetch({ manual: true });
  await finish();
  assert.equal((await p)?.ok, true);
  assert.equal(calls.length, 1);
  watch.close();
});
