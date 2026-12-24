import fs from 'node:fs';
import path from 'node:path';
import type { Shell } from 'electron';

/**
 * Windows のアプリの識別子（AppUserModelID）。通知に要る。electron-builder.yml の appId と揃える。
 * タスクバーは、同じ識別子のショートカットがあると窓のアイコンではなくそのショートカットのアイコンを出す
 */
export const WINDOWS_APP_ID = 'jp.gnosis.echo';

/** インストーラーが作る場所と、タスクバーにピン留めしたときに Windows が作る場所 */
export function shortcutPaths(appData: string, desktop: string): string[] {
  const name = 'gnosis-echo.lnk';
  return [
    path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', name),
    path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', name),
    path.join(desktop, name),
  ];
}

/**
 * 行き先の exe が無くなった echo のショートカットを、いま動いている echo に向け直す（#1564）。
 * アプリのフォルダを移したあとなどに残っていると、タスクバーが Windows の既定のアイコンになる（窓の icon も setAppDetails も効かない）。
 * 行き先が生きているもの・ほかのアプリのものは触らない。戻り値は直したショートカット
 */
export function repairShortcuts(
  shell: Pick<Shell, 'readShortcutLink' | 'writeShortcutLink'>,
  links: string[],
  exe: string,
  exists: (file: string) => boolean = fs.existsSync,
): string[] {
  return links.filter((link) => {
    try {
      if (!exists(link)) return false;
      const now = shell.readShortcutLink(link);
      if (now.appUserModelId !== WINDOWS_APP_ID || exists(now.target)) return false;
      return shell.writeShortcutLink(link, 'update', { target: exe, cwd: path.dirname(exe), icon: exe, iconIndex: 0, appUserModelId: WINDOWS_APP_ID });
    } catch {
      return false; // 読めない・書けないショートカットのために起動を止めない
    }
  });
}
