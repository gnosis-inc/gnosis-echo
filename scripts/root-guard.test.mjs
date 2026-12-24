import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { ALLOWED, unknownAtRoot } from './root-guard.mjs';

test('一覧に無い一番上のものだけを出す（下のフォルダは見ない）', () => {
  assert.deepEqual(unknownAtRoot(['README.md', 'apps/desktop/a.ts', 'notes.txt', 'tmp/x.log', 'docs/new.md']), ['notes.txt', 'tmp']);
  assert.deepEqual(unknownAtRoot([]), []);
});

test('今のリポジトリの一番上は、全部一覧にある', () => {
  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.deepEqual(unknownAtRoot(tracked), []);
  // 一覧に、もう無いものを残していない
  const top = new Set(tracked.map((p) => p.split('/')[0]));
  assert.deepEqual(ALLOWED.filter((a) => !top.has(a)), []);
});
