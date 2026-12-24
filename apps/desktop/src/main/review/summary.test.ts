import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summaryInput, validateSummary, summarizeChange, SUMMARY_PATHS, SUMMARY_EXCERPT_FILES, SUMMARY_EXCERPT_CHARS } from './summary.ts';
import type { ReviewPr } from './types.ts';

const pr = (n: number): ReviewPr => ({
  url: 'https://github.com/o/r/pull/1', repo: 'o/r', number: 1, title: '一覧に列を足す', head: 'a'.repeat(40), base: 'main', ancestor: 'b'.repeat(40), body: '本文',
  files: Array.from({ length: n }, (_, i) => ({ path: `src/f${i}.ts`, status: 'modified', patch: 'x'.repeat(5000) })),
});

test('要約に渡す入力は、大きい変更でも一定の大きさに切る', () => {
  const input = summaryInput(pr(1000));
  assert.equal(input.files.length, SUMMARY_PATHS);
  assert.equal(input.filesOmitted, 1000 - SUMMARY_PATHS);
  assert.equal(input.excerpts.length, SUMMARY_EXCERPT_FILES);
  assert.ok(input.excerpts.every((e) => e.patch.length <= SUMMARY_EXCERPT_CHARS));
});

test('要約は空・長すぎるものを断る', () => {
  assert.equal(validateSummary({ summary: ' 列が増えます。 ' }), '列が増えます。');
  assert.throws(() => validateSummary({ summary: '  ' }));
  assert.throws(() => validateSummary({ summary: 'あ'.repeat(601) }));
  assert.throws(() => validateSummary(null));
});

test('summarizeChange は AI の返事を要約にし、拒否は投げる', async () => {
  const ok = { structured: async () => ({ refused: false, text: JSON.stringify({ summary: '列が増えます。' }) }) } as never;
  assert.equal(await summarizeChange(ok, pr(1), 'ja'), '列が増えます。');
  const no = { structured: async () => ({ refused: true, text: '' }) } as never;
  await assert.rejects(summarizeChange(no, pr(1), 'ja'));
});
