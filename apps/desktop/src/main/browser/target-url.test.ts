// `npm test -w @gnosis-echo/desktop`。テスト先の URL を変えたとき、どのタブを新しい URL へ移すか（#1726）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movesWithTarget } from './target-url.ts';

const from = 'https://old.example.com/';
const to = 'https://new.example.com/';

test('前のテスト先のサイトを開いているタブは移す（どのページでも）', () => {
  assert.equal(movesWithTarget('https://old.example.com/', from, to), true);
  assert.equal(movesWithTarget('https://old.example.com/items?page=2', from, to), true);
});

test('別のサイト・まだ何も開いていないタブは動かさない', () => {
  assert.equal(movesWithTarget('https://docs.example.org/', from, to), false);
  assert.equal(movesWithTarget('https://new.example.com/', from, to), false);
  assert.equal(movesWithTarget('about:blank', from, to), false);
  assert.equal(movesWithTarget('', from, to), false);
});

test('サイトが同じなら動かさない。スキームやポートだけの違いは別のサイト', () => {
  assert.equal(movesWithTarget(from, from, 'https://old.example.com/ja'), false);
  assert.equal(movesWithTarget('http://localhost:3000/a', 'http://localhost:3000', 'http://localhost:4000'), true);
  assert.equal(movesWithTarget('http://old.example.com/', 'http://old.example.com', from), true);
});

test('URL を空にした・読めない URL なら動かさない', () => {
  assert.equal(movesWithTarget(from, from, ''), false);
  assert.equal(movesWithTarget(from, '', to), false);
});
