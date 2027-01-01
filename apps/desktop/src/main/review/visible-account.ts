import { t } from '../i18n.ts';

type Tab = { active: boolean; account: string; fresh?: number; login?: boolean; common?: boolean };
type Account = { id: string; label: string; saved: boolean };

/**
 * AI の確認に使うアカウント = 見えているタブのもの（タブが無ければ null）。
 * 共通のブラウザ・アカウントを選んでいない「ブラウザ n」からは、誰のログインで確かめるか決められないので始めない。
 * 断るときは、見ているブラウザと開けばよいブラウザを、左の欄・「＋ タブ」の一覧と同じ名前で言う（#1799）
 */
export function accountOfVisibleTab(tabs: Tab[], accounts: () => Account[]): string | null {
  const active = tabs.find((tab) => tab.active);
  if (!active) return null;
  if (!active.common && (!active.fresh || active.login)) return active.account || null;
  const browser = active.common ? t('共通のブラウザ') : t('ブラウザ {n}', { n: active.fresh ?? '' });
  const list = accounts(), pick = list.find((a) => a.saved) ?? list[0];
  throw new Error(pick
    ? t('いま見ている「{browser}」はアカウントが決まっていないので、誰のログインで確かめるか選べません。左の「＋ タブ」から「{target}」を開いて、もう一度始めてください', { browser, target: t('{account}のブラウザ', { account: pick.label }) })
    : t('いま見ている「{browser}」はアカウントが決まっていないので、誰のログインで確かめるか選べません', { browser }));
}
