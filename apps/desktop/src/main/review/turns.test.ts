import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewTurns, TurnCancelled } from './turns.ts';

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
function line() {
  const state = { busy: false };
  const turns = new ReviewTurns(() => state.busy);
  turns.pollMs = 2;
  return { state, turns };
}

test('空いていればその場で始め、動いている間に頼まれたものは頼まれた順に 1 件ずつ始める', async () => {
  const { state, turns } = line();
  const began: string[] = [];
  const start = (key: string) => turns.take(key, async () => { began.push(key); state.busy = true; });
  const first = start('a');
  assert.deepEqual(began, ['a'], '待たずに始まる');
  await first;
  const rest = [start('b'), start('c')];
  assert.equal(turns.waiting('b'), true);
  await assert.rejects(start('b'), /もう順番を待っています/);
  await tick();
  assert.deepEqual(began, ['a']);
  state.busy = false;
  await tick();
  assert.deepEqual(began, ['a', 'b'], 'b が動いている間 c は待つ');
  assert.equal(turns.waiting('c'), true);
  state.busy = false;
  await Promise.all(rest);
  assert.deepEqual(began, ['a', 'b', 'c']);
});

test('待っているものを止めると列から外れ、後ろが進む。始まったものは列からは止められない', async () => {
  const { state, turns } = line();
  state.busy = true;
  let release = () => {};
  const a = turns.take('a', async () => assert.fail('止めたものは始めない'));
  const b = turns.take('b', () => new Promise<void>((r) => { release = r; }));
  const stopped = assert.rejects(a, TurnCancelled);
  assert.equal(turns.cancel('a'), true);
  assert.equal(turns.has('a'), false);
  await stopped;
  state.busy = false;
  await tick();
  assert.equal(turns.waiting('b'), false);
  assert.equal(turns.has('b'), true, '始めている最中');
  assert.equal(turns.cancel('b'), false);
  release();
  await b;
  assert.equal(turns.has('b'), false);
});

test('待っている間に前提が崩れた・始めるのに失敗したら、その理由で終わり、後ろは進む', async () => {
  const { state, turns } = line();
  state.busy = true;
  let moved = false;
  const a = assert.rejects(turns.take('a', async () => assert.fail('始めない'), () => { if (moved) throw new Error('テスト先が変更されました'); }), /テスト先が変更/);
  const b = assert.rejects(turns.take('b', async () => { throw new Error('AI なし'); }), /AI なし/);
  const c = turns.take('c', async () => 'ok');
  moved = true;
  await a;
  state.busy = false;
  await b;
  assert.equal(await c, 'ok');
});
