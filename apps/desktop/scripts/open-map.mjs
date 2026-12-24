/** 設定 ▸ 対象サービス の「遷移図を開く」を押して、本文に遷移図を出す（左の並びには無い #1544） */
export const openMap = async (page) => {
  await page.locator('.trail-account').click();
  await page.locator('.settings-nav-item').filter({ hasText: /^(対象サービス|Target Service)$/ }).click();
  await page.locator('[data-open-map]').click();
};
