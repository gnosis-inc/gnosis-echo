/**
 * 画面の言語。設定で決めていなければ OS の言語に合わせる（日本語なら日本語、それ以外は英語）。
 * electron に依存しない（node:test でそのまま走る）。
 */
export type Lang = 'ja' | 'en';
/** 設定に残す値。'system' は OS に合わせる */
export type LanguageSetting = 'system' | Lang;

export const isLanguageSetting = (v: unknown): v is LanguageSetting => v === 'system' || v === 'ja' || v === 'en';

/** systemLanguages は app.getPreferredSystemLanguages()（好みの順、'ja-JP' など） */
export function resolveLang(setting: LanguageSetting | undefined, systemLanguages: readonly string[]): Lang {
  if (setting === 'ja' || setting === 'en') return setting;
  return /^ja\b/i.test(systemLanguages[0] ?? '') ? 'ja' : 'en';
}

/**
 * OS の言語の並びに、起動の --lang（Chromium の言語の指定）を先頭に足す。
 * mac の画面の言語は OS の設定で決まり環境変数で替えられないので、決まった言語で起動したいとき（echo-test/desktop など）は --lang=ja を渡す
 */
export function preferredLanguages(langSwitch: string, systemLanguages: readonly string[]): string[] {
  return langSwitch ? [langSwitch, ...systemLanguages] : [...systemLanguages];
}
