// main・preload の英語化の抜け（scripts/i18n-check.mjs）。core の辞書も引いてよい
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nProblems } from '../../../../scripts/i18n-check.mjs';
import { CORE_PARTS } from '../../../../packages/core/dist/i18n.js';
import { MAIN_PARTS } from './i18n/en/index.ts';
import { AI_PARTS } from '../../../../packages/ai/src/i18n/en/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 日本語のままでよいもの（画面に出さない・日本語の入力を読むための文字列）。相対パスごとに、その文字列を含む断片 */
const ALLOW: Record<string, string[]> = {
  // 記録の説明（日本語の版）からクリックの言い方を外す・要素の名前を取り出す
  'browser/browser-host.ts': ['/をクリックする$/', '/[「"](.+?)[」"]/'],
  // AI の問い合わせの文（日本語でも英語でも来る）から、要素の種類と語を読む
  'jobs/agent-screen.ts': ['*'],
  // 保存する答えの値（描画の Chat.tsx と比べ合わせる）
  'jobs/job-types.ts': ['"答えた"', '"この項目は保留にする"', '"止めた"'],
  // ページの欄の名前・説明からコードの欄を見分ける（日本語のページ用）
  // Actual Japanese control labels are safety input, not UI copy.
  'review/action-policy.ts': ['削除|消去|購入|支払|決済|送信|招待|権限.{0,8}(変更|付与)|パスワード|スケジュール.{0,8}(作成|登録)'],
  // PR 本文の見出しから確認手順の節を見分ける（日本語の本文用）
  'review/checklist.ts': ['/確認|確かめ|検証|テスト|手順|動作|再現|'],
  // Match author-written Japanese PR headings; these are input patterns, not UI labels.
  'review/guide.ts': ['確認手順|動作確認|確認方法|テスト手順|検証手順|確かめたこと'],
  'browser/totp-qr.ts': ['|認証|コード|確認/i', '|2 ?段階|二段階|認証アプリ|多要素/i'],
};

const p = i18nProblems({
  roots: [here, path.join(here, '../preload')],
  parts: MAIN_PARTS,
  shared: { ...CORE_PARTS, ...AI_PARTS },
  allow: ALLOW,
});

for (const [name, list] of Object.entries(p)) {
  test(`main の英語化: ${name} が無い`, () => assert.deepEqual(list, []));
}
