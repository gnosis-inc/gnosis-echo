import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from './i18n';

/**
 * Claude Code の hook（開発中の自動起動 #758 の主なトリガー）。PostToolUse の Bash の後に、コミットらしい git の操作のときだけ
 * （見るのは JSON の tool_input から tool_response までの間 = 打ったコマンド。tool_response の出力（git status の「nothing to commit」など）では動かない）
 * `gnosis-echo changes start --auto` を呼ぶ。--auto はすぐ返り（Claude Code を待たせない）、いま開いているテスト先のブランチで
 * 設定「自動で確かめる」の「手元でコミットしたとき」が入のときだけ AI を流す（切なら左の欄に変更の行を足すだけ）。
 * 書く先は本人のユーザー設定（~/.claude/settings.json）だけ。プロジェクトの .claude に入れるとコミットされて他の人の環境で動く
 */
export const HOOK_COMMAND =
  "sh -c 'case \"$(cat)\" in *tool_input*git*commit*tool_response*|*tool_input*git*merge*tool_response*|*tool_input*git*rebase*tool_response*|*tool_input*git*cherry-pick*tool_response*|*tool_input*git*pull*tool_response*) gnosis-echo changes start --auto >/dev/null 2>&1 || true;; esac'";
const HOOK_MARK = 'gnosis-echo changes start --auto';

type HookEntry = { matcher?: string; hooks?: Array<{ type?: string; command?: string; timeout?: number }> };
type Settings = Record<string, unknown> & { hooks?: Record<string, unknown> & { PostToolUse?: HookEntry[] } };

export const hookEntry = (): HookEntry => ({ matcher: 'Bash', hooks: [{ type: 'command', command: HOOK_COMMAND, timeout: 30 }] });

export function userSettingsPath(home = os.homedir()): string {
  return path.join(home, '.claude', 'settings.json');
}

/** 設定の JSON に hook を足す（あれば何もしない）。返り値は書く中身と、足したか */
export function withHook(raw: string): { text: string; added: boolean } {
  let settings: Settings;
  try {
    settings = raw.trim() ? (JSON.parse(raw) as Settings) : {};
  } catch {
    throw new Error(t('Claude Code の設定（settings.json）を JSON として読めません。手で直してから入れ直してください'));
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error(t('Claude Code の設定（settings.json）を JSON として読めません。手で直してから入れ直してください'));
  const hooks = (settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks) ? settings.hooks : {}) as NonNullable<Settings['hooks']>;
  const list = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse : [];
  if (hasHook(list)) return { text: raw, added: false };
  settings.hooks = { ...hooks, PostToolUse: [...list, hookEntry()] };
  return { text: `${JSON.stringify(settings, null, 2)}\n`, added: true };
}

/** 設定の JSON から hook を外す */
export function withoutHook(raw: string): { text: string; removed: boolean } {
  let settings: Settings;
  try {
    settings = raw.trim() ? (JSON.parse(raw) as Settings) : {};
  } catch {
    throw new Error(t('Claude Code の設定（settings.json）を JSON として読めません。手で直してから入れ直してください'));
  }
  const list = settings.hooks?.PostToolUse;
  if (!Array.isArray(list) || !hasHook(list)) return { text: raw, removed: false };
  const kept = list.filter((e) => !(e.hooks ?? []).some((h) => String(h.command ?? '').includes(HOOK_MARK)));
  settings.hooks = { ...settings.hooks, PostToolUse: kept };
  if (kept.length === 0) delete settings.hooks.PostToolUse;
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  return { text: `${JSON.stringify(settings, null, 2)}\n`, removed: true };
}

export const hasHook = (list: HookEntry[]): boolean => list.some((e) => (e.hooks ?? []).some((h) => String(h.command ?? '').includes(HOOK_MARK)));

export function installHook(file: string): { file: string; added: boolean } {
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const { text, added } = withHook(raw);
  if (added) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
  }
  return { file, added };
}

export function removeHook(file: string): { file: string; removed: boolean } {
  if (!fs.existsSync(file)) return { file, removed: false };
  const { text, removed } = withoutHook(fs.readFileSync(file, 'utf8'));
  if (removed) fs.writeFileSync(file, text, 'utf8');
  return { file, removed };
}

export function hookInstalled(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  try {
    const list = (JSON.parse(fs.readFileSync(file, 'utf8')) as Settings).hooks?.PostToolUse;
    return Array.isArray(list) && hasHook(list);
  } catch {
    return false;
  }
}
