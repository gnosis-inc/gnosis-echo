/**
 * echo の画面の配色（明るい・暗い）。electron に依存しない（node:test でそのまま走る）。
 *
 * nativeTheme.themeSource は変えない。変えると、echo の中で開いているテスト先のページの prefers-color-scheme まで変わり、
 * echo の見た目の好みでテストの結果が変わってしまう。echo の画面だけを renderer の data-theme（lib/theme.ts）で固定する。
 */
export type ThemeSetting = 'system' | 'light' | 'dark';

export const isThemeSetting = (v: unknown): v is ThemeSetting => v === 'system' || v === 'light' || v === 'dark';

/** osDark は nativeTheme.shouldUseDarkColors（themeSource を変えないので OS の明暗） */
export const usesDark = (setting: ThemeSetting | undefined, osDark: boolean): boolean =>
  setting === 'dark' || (setting !== 'light' && osDark);

/** 画面が描かれるまでの窓の地の色と、Windows / Linux の右上のボタンの色。styles.css の --bg / --panel / --fg と揃える（theme.test.ts が確かめる） */
export const windowColors = (dark: boolean): { bg: string; panel: string; fg: string } =>
  dark ? { bg: '#14161b', panel: '#1c1f26', fg: '#e4e7ed' } : { bg: '#f4f5f8', panel: '#ffffff', fg: '#22272f' };
