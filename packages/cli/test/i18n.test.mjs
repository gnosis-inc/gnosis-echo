// 英語化の抜け（../../../scripts/i18n-check.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nProblems } from '../../../scripts/i18n-check.mjs';
import { CLI_PARTS as PARTS } from '../dist/i18n.js';
import { CORE_PARTS } from '../../core/dist/i18n.js';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** 日本語のままでよいもの（画面に出さない・日本語の入力を読むための文字列）。相対パスごとに、その文字列を含む断片 */
// jobs.ts の返事の種類はアプリとの約束の値（画面の言葉ではない）
const ALLOW = { 'jobs.ts': ['答えた', '保留'] };

const p = i18nProblems({ roots: [src],  parts: PARTS, shared: CORE_PARTS, allow: ALLOW });

for (const [name, list] of Object.entries(p)) {
  test(`cli の英語化: ${name} が無い`, () => assert.deepEqual(list, []));
}
