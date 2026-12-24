/**
 * main が出す文（ダイアログ・メニュー・エラー・進み具合・AI に渡す道具の説明）の英語化。
 * 書き方は packages/core/src/i18n.ts と同じ: 日本語のまま t('…') で包み、辞書は ./i18n/en/。
 * 言語は起動の最初（./app/lang-boot.ts）に決まり、変えると再起動する。
 */
import { CORE_PARTS, makeT } from '@gnosis-echo/core';
import { AI_PARTS } from '@gnosis-echo/ai';
import { MAIN_PARTS } from './i18n/en/index.ts';

// core と AI まわり（@gnosis-echo/ai）の辞書も引く（main の文が同じ日本語を使うことがある）
export const { t, tc } = makeT({ ...CORE_PARTS, ...AI_PARTS, ...MAIN_PARTS });
export { MAIN_PARTS };
