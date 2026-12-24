/**
 * テスト先のファイルを入れ替える git の操作（追いつく・ブランチの切り替え）を断る条件。
 * アプリの画面と CLI が同じ関数を使う（#1041）。流している途中のテストやサービスのコードを入れ替えないため。
 */
import { t } from './i18n';

/** アプリが同じテスト先でしていること。run: テストを流している・build: 確認項目を組み立てている */
export type AppBusy = 'run' | 'build';

/** 断る文（状態だけ）。いま入れ替えてよければ null */
export function fileSwapRefusal(busy: AppBusy | null | undefined): string | null {
  if (busy === 'run') return t('実行中はファイルを入れ替えられません');
  if (busy === 'build') return t('確認項目を組み立てている最中はファイルを入れ替えられません');
  return null;
}

/** アプリの状態から busy を決める（テストを流している方を先に見る） */
export function appBusyOf(s: { running: boolean; building: boolean }): AppBusy | null {
  return s.running ? 'run' : s.building ? 'build' : null;
}
