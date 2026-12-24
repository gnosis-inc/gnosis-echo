// 英語化の抜け（../../../scripts/i18n-check.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nProblems } from '../../../scripts/i18n-check.mjs';
import { RUNNER_PARTS as PARTS } from '../dist/i18n.js';
import { CORE_PARTS } from '../../core/dist/i18n.js';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** 日本語のままでよいもの（画面に出さない・日本語の入力を読むための文字列）。相対パスごとに、その文字列を含む断片 */
const ALLOW = {
  // 遷移図の画面名。描画（map-layout.ts の shortTitle）がこの日本語を読み戻す
  'map.ts': ['"ダイアログ"', '"メニュー"', '"状態"', '"名前の無いボタン"', '`「${last.name}」`', 'を押した${kind}', '`（${base}）`'],
  // 記録の説明（日本語の版）からクリックの言い方を外す
  'record.ts': ['/をクリックする$/'],
  // 秘密の欄を名前・ラベルで見分ける（日本語の画面の欄名を読む）
  'drivers/task.ts': ['ワンタイム|認証コード|確認コード|検証コード|セキュリティコード|passw|パスワード|暗証'],
};

const p = i18nProblems({ roots: [src],  parts: PARTS, shared: CORE_PARTS, allow: ALLOW });

for (const [name, list] of Object.entries(p)) {
  test(`runner の英語化: ${name} が無い`, () => assert.deepEqual(list, []));
}
