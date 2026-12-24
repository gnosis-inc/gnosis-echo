/**
 * CLI が出す文の英語化。書き方は packages/core/src/i18n.ts と同じ（日本語のまま t('…') で包み、辞書は ./i18n/en/）。
 * 言語は ./lang-boot.ts が起動の最初に決める。
 */
import { CORE_PARTS, makeT } from '@gnosis-echo/core';
import { CLI_PARTS } from './i18n/en/index';

// core の辞書も引く（main の文が core と同じ日本語を使うことがある）
export const { t, tc } = makeT({ ...CORE_PARTS, ...CLI_PARTS });
export { CLI_PARTS };
