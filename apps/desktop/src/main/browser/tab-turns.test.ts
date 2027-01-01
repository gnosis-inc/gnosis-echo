import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PageAiViews, TabTurns, type PageAiView } from './tab-turns.ts';

const gate = () => {
  let open = () => { /* 下で入れる */ };
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

test('別のタブの操作は、ほかのタブの読み込み待ちに付き合わない', async () => {
  const turns = new TabTurns();
  const slow = gate();
  const first = turns.run(() => 'a', () => slow.wait.then(() => 'a'));
  assert.equal(await turns.run(() => 'b', async () => 'b'), 'b');
  slow.open();
  assert.equal(await first, 'a');
});

test('同じタブの操作は頼まれた順に 1 つずつ。失敗しても次へ進む', async () => {
  const turns = new TabTurns();
  const slow = gate();
  const log: string[] = [];
  const first = turns.run(() => 'a', async () => { log.push('1 始'); await slow.wait; log.push('1 終'); throw new Error('x'); });
  const failed = assert.rejects(first, /x/);
  const second = turns.run(() => 'a', async () => void log.push('2'));
  const third = turns.run(() => 'a', async () => void log.push('3'));
  await tick();
  assert.deepEqual(log, ['1 始']);
  slow.open();
  await Promise.all([failed, second, third]);
  assert.deepEqual(log, ['1 始', '1 終', '2', '3']);
});

test('待つ間に見えているタブが替わったら、替わった先のタブの列に並び直す', async () => {
  const turns = new TabTurns();
  const a = gate();
  const b = gate();
  let active = 'a';
  let ran = false;
  const onA = turns.run(() => 'a', () => a.wait);
  const onB = turns.run(() => 'b', () => b.wait);
  const shown = turns.run(() => active, async () => { ran = true; });
  active = 'b';
  a.open();
  await onA;
  await tick();
  assert.equal(ran, false);
  b.open();
  await Promise.all([onB, shown]);
  assert.equal(ran, true);
});

test('変更の確認がタブを開いている間は、開き終わるまで触らない', async () => {
  const turns = new TabTurns();
  const opening = gate();
  let pending: Promise<unknown> | null = opening.wait.then(() => { pending = null; });
  let ran = false;
  const run = turns.run(() => 'a', async () => { ran = true; }, () => pending);
  await tick();
  assert.equal(ran, false);
  opening.open();
  await run;
  assert.equal(ran, true);
});

test('片方の操作が終わっても、並んで動くもう片方の表示は残る', () => {
  let shown: PageAiView[] = [];
  const views = new PageAiViews((v) => (shown = v));
  views.show({ now: '押す', running: true, by: 'CLI-a', tabId: 't1' });
  views.show({ now: '入れる', running: true, by: 'CLI-b', tabId: 't2' });
  views.end((v) => v.by === 'CLI-a');
  assert.deepEqual(shown.map((v) => v.by), ['CLI-b']);
  views.end((v) => v.by === 'CLI-b');
  assert.deepEqual(shown, []);
});
