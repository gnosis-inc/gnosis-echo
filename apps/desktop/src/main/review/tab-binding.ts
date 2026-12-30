import { DEFAULT_ACCOUNT } from '@gnosis-echo/core';
import type { BrowserState } from '../browser/browser-host.ts';
import type { ReviewRun } from './types.ts';
import { t } from '../i18n.ts';

/**
 * PR の AI 確認が縛るタブの決まり（#733）。AI は押したときのタブ（#732 の PR 用のタブ）だけを読む・操作する。
 * 人が別のタブを見ていても続け、そのタブが閉じた・アカウントやセッションが替わった・登録した環境の外へ出たら止める。
 * electron に依存しない。
 */

/** 縛ったタブ。fresh = 新しいセッションの番号（実行先を明示した確認の空のセッション） */
export type BoundTab = { tab: string; account: string; fresh?: number };

/** 縛ったタブの状態がそのまま使えるか。使えなければ止める理由（そのまま利用者に出す） */
export function boundTabProblem(binding: BoundTab, state: BrowserState | null, run: Pick<ReviewRun, 'automation' | 'settings'>, baseUrl: string): string | null {
  if (!state) return t('PR の確認のタブが閉じられたので、自動確認を止めました');
  if (!state.tabs.some((x) => x.id === binding.tab && x.account === binding.account && x.fresh === binding.fresh)) return t('操作するタブが変わりました。自動確認を再開してください');
  if (run.automation?.mode === 'inputs' && ((state.account || DEFAULT_ACCOUNT) !== run.settings.role || !sameOrigin(baseUrl, run.settings.after))) return t('異常値を試す環境とアカウントを確認してください');
  if (!sameOrigin(state.url, run.settings.after)) return t('登録した環境の中で自動確認を再開してください');
  return null;
}

/**
 * 次の対象画面を、縛ったタブのまま開き直さずに確かめられるか（見えていなくてよい）。
 * 実行先を明示した確認は、そのアカウント・origin の空のセッション（fresh）のタブだけ。ほかはアカウントのログイン情報で入っているブラウザのタブ
 */
export function pinnedTabUsable(state: BrowserState, tabId: string, run: Pick<ReviewRun, 'automation' | 'environment'>, baseUrl: string, fresh: number | undefined): boolean {
  const entry = state.tabs.find((tab) => tab.id === tabId);
  if (!entry || !run.automation || entry.common || state.account !== run.automation.account || !sameOrigin(state.url, baseUrl)) return false;
  return run.environment ? fresh !== undefined && entry.fresh === fresh : !entry.fresh || entry.login === true;
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}
