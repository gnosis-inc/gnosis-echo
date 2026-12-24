// AI まわりの英語化の抜け（scripts/i18n-check.mjs）。core の辞書も引いてよい
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nProblems } from '../../../scripts/i18n-check.mjs';
import { CORE_PARTS } from '../../core/dist/i18n.js';
import { AI_PARTS } from './i18n/en/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

const p = i18nProblems({
  roots: [here],
  // 日本語の組み込みプロンプトそのもの（英語は system-prompts-en.ts）。この中のエラー文は手で t() に包む
  skip: ['system-prompts.ts', 'system-prompts-en.ts'],
  parts: AI_PARTS,
  shared: CORE_PARTS,
});

for (const [name, list] of Object.entries(p)) {
  test(`ai の英語化: ${name} が無い`, () => assert.deepEqual(list, []));
}
