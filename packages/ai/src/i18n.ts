/**
 * AI まわり（AI の呼び出し・指示文・判断・タスクの進め方）が出す文の英語化。書き方は packages/core/src/i18n.ts と同じ。
 * アプリ（main）と CLI の両方から使う。言語は環境変数 GNOSIS_ECHO_LANG（アプリは起動の最初に決めて書く）
 */
import { CORE_PARTS, makeT } from '@gnosis-echo/core';
import { AI_PARTS } from './i18n/en/index.ts';

export type Lang = 'ja' | 'en';
export const { t, tc } = makeT({ ...CORE_PARTS, ...AI_PARTS });
export { AI_PARTS };
