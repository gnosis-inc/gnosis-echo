import { AiError } from '@gnosis-echo/ai';
import { t } from '../i18n.ts';

/**
 * 会話が失敗で終わったときに出す文。
 * 利用上限・クレジット切れは、話しかけ直しても言い方を変えても通らない。次にすることは AiError の文が言うので、それだけを出す
 */
export function chatFailureText(e: unknown): string {
  const error = e instanceof Error ? e.message : String(e);
  if (e instanceof AiError && e.limit) return t('うまくいきませんでした: {error}', { error });
  return t('うまくいきませんでした: {error}。もう一度話しかけるか、言い方を変えてみてください。', { error });
}
