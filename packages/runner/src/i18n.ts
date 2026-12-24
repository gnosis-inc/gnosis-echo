/**
 * ランナーが出す文（失敗の理由・進み具合）の英語化。書き方は packages/core/src/i18n.ts と同じ。
 * 言語は親（アプリ・CLI）から受け継ぐ環境変数 GNOSIS_ECHO_LANG で決まる。
 */
import { CORE_PARTS, makeT } from '@gnosis-echo/core';
import { RUNNER_PARTS } from './i18n/en/index';

// core の辞書も引く（main の文が core と同じ日本語を使うことがある）
export const { t, tc } = makeT({ ...CORE_PARTS, ...RUNNER_PARTS });
export { RUNNER_PARTS };
