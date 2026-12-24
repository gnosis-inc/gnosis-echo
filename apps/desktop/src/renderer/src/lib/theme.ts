/**
 * 画面の配色。何も付けなければ OS の明暗に従い（styles.css の color-scheme: light dark）、固定したときだけ <html data-theme> を付ける。
 * 別窓・ページの上に重ねる部品（PopoutWindow の dressWindow）は元の窓の data-theme を写す。
 */
export type ThemeSetting = 'system' | 'light' | 'dark';

export const asTheme = (v: unknown): ThemeSetting => (v === 'light' || v === 'dark' ? v : 'system');

export function applyTheme(value: unknown, root: { dataset: DOMStringMap }): void {
  const theme = asTheme(value);
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
}
