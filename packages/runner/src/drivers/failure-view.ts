import type { Page } from 'playwright';
import { fitAria } from '@gnosis-echo/core';
import { withDeadline } from './guard';
import { t } from '../i18n';

/** 読み取りが失敗しても元の実行失敗を失わず、終了処理を待たせない。 */
export async function failureView(page: Page): Promise<{ url?: string; aria?: string }> {
  const url = page.url();
  try {
    const aria = await withDeadline(page.locator('body').ariaSnapshot({ timeout: 5000 }), 6000, () => t('失敗時の画面を読み取れませんでした'));
    // 開いているメニュー・ダイアログは残して縮める（#1096）
    return { url, aria: fitAria(aria, 40_000).text };
  } catch {
    return { url };
  }
}
