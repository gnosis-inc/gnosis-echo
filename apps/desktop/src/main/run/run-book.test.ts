// `npm test -w @gnosis-echo/desktop`。実行の帳面: 裏の実行（#1196）の印と、回ごとの要約
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunBook } from './run-book.ts';

const start = (runId: string, projectRoot: string) => ({ type: 'queue:start' as const, runId, caseIds: ['a'], projectRoot });
const end = (runId: string, passed = 1, failed = 0, cancelled = false) => ({ type: 'queue:end' as const, runId, passed, failed, skipped: 0, cancelled, newlyFailed: [] });

test('裏の実行の知らせは画面へ送らない印を返し、終われば印が外れる', () => {
  const book = new RunBook();
  assert.equal(book.note(start('fg', '/a')), false);
  assert.equal(book.note(end('fg')), false);

  book.beginBackground('/b');
  assert.equal(book.note(start('bg', '/b')), true);
  assert.equal(book.backgroundRunId, 'bg');
  assert.equal(book.backgroundRoot, '/b');
  assert.deepEqual(book.running && { root: book.running.projectRoot, background: book.running.background }, { root: '/b', background: true });
  assert.equal(book.note({ type: 'run:skipped', caseId: 'login', reason: '裏の実行なので飛ばしました' }), true);
  assert.equal(book.note(end('bg', 1, 0)), true);
  // 終わったら印は外れ、次の回は画面の実行
  assert.equal(book.backgroundRoot, null);
  assert.equal(book.note(start('fg2', '/a')), false);
});

test('回ごとの要約を新しい順に残し、間に別の回が終わっても始めた回の飛ばしたテストを引ける', () => {
  const book = new RunBook();
  book.beginBackground('/b');
  book.note(start('bg', '/b'));
  book.note({ type: 'run:skipped', caseId: 'login', reason: 'r' });
  book.note(end('bg', 1, 0));
  book.note(start('next', '/a'));
  book.note(end('next', 0, 1, true));
  assert.deepEqual(book.finished.map((x) => x.runId), ['next', 'bg']);
  assert.deepEqual(book.finished.find((x) => x.runId === 'bg'), { runId: 'bg', projectRoot: '/b', background: true, passed: 1, failed: 0, skipped: [{ caseId: 'login', reason: 'r' }], cancelled: false });
  assert.equal(book.finished[0]?.cancelled, true);
  for (let i = 0; i < 30; i++) {
    book.note(start(`r${i}`, '/a'));
    book.note(end(`r${i}`));
  }
  assert.equal(book.finished.length, 20);
});

test('始める前に断られた・後から始まった別の回の印は外さない', () => {
  const book = new RunBook();
  book.beginBackground('/b');
  book.endBackground();
  assert.equal(book.backgroundRoot, null);
  book.beginBackground('/b');
  book.note(start('bg', '/b'));
  // 別の runId の後始末では外さない
  book.endBackground('other');
  assert.equal(book.backgroundRoot, '/b');
  book.endBackground('bg');
  assert.equal(book.backgroundRoot, null);
});
