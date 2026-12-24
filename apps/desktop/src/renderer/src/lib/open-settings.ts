import type { SettingsTab } from './settings-search.js';

/** ほかの部品から設定の欄を開く（App が受けてそのタブへ移り、item の行を光らせる） */
export const OPEN_SETTINGS_EVENT = 'echo:open-settings';
/** workspace: プランの欄で見るワークスペース（メールの受信口のワークスペースを引き継ぐ） */
export type OpenSettingsDetail = { tab: SettingsTab; item?: string; workspace?: string };

export function openSettings(tab: SettingsTab, item?: string, workspace?: string): void {
  window.dispatchEvent(new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, { detail: { tab, item, workspace } }));
}
