import { TRY_PAGE_ORIGIN } from '@gnosis-echo/core';
import { parseAppLink, type AppLink } from './app-link.ts';

/**
 * はじめるページ（gnosis-echo.com/start/、apps/site の startPage）との受け渡し。ページにアプリを操作する力は渡さない。
 *
 * - アプリ → ページ: つないであるかの真偽 3 つだけを echo:setup で知らせる（名前・メール・トークンは渡さない）
 * - ページ → アプリ: gnosis-echo://… のリンク。設定の欄や「新しいテスト先」を開くだけで、値は変えない（app-link.ts）
 */
export type SetupStatus = { repo: boolean; ai: boolean; account: boolean };

/** 知らせてよいページか（自社のサイトの /start/ だけ。日英） */
export function isSetupPage(url: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === TRY_PAGE_ORIGIN && /^(\/en)?\/start\/$/.test(u.pathname);
  } catch {
    return false;
  }
}

/** ページの世界で走らせる 1 文。真偽だけを組み直すので、ほかの値は混ざらない */
export function setupScript(s: SetupStatus): string {
  const detail = JSON.stringify({ repo: s.repo === true, ai: s.ai === true, account: s.account === true });
  return `window.dispatchEvent(new CustomEvent('echo:setup', { detail: ${detail} })); undefined`;
}

/**
 * 自社のサイトのページで押された gnosis-echo:// のリンク。OS に渡すと、開発版と配布版のうち別の echo が受けることがあるので、
 * 押された echo がそのまま受ける。ほかのサイトのページからのものは null（今までどおり OS に任せる）
 */
export function linkFromPage(pageUrl: string, target: string): AppLink | null {
  try {
    return new URL(pageUrl).origin === TRY_PAGE_ORIGIN ? parseAppLink(target) : null;
  } catch {
    return null;
  }
}
