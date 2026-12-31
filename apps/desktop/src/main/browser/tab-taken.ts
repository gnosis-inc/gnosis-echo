import { t } from '../i18n.ts';

/**
 * AI（会話・CLI）が操作しようとしたタブを、変更の確認・テストの実行が使っているなら、断る理由。空いていれば null。
 * 確認・テストが動いていても、ほかのタブの操作は止めない（#1734）
 */
export function tabTaken(by: { review: boolean; run: boolean }): string | null {
  if (by.review) return t('このタブは変更の確認が使っています。ほかのタブなら操作できます');
  if (by.run) return t('このタブは実行中のテストが使っています。ほかのタブなら操作できます');
  return null;
}
