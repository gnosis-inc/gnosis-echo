/**
 * チュートリアル: 試すページ（gnosis-echo.com/try/）を見ている間、ページの節に合わせてアプリの押す場所に印を付ける。
 * 今の節はページの URL の #（/try/#login）で、ページの節の id と同じ並び（apps/site/src/try-text.mjs の TRY_SECTIONS）。
 */

export const TRY_SECTIONS = ['login', 'form', 'files', 'drag', 'popup', 'network'] as const;
export type TrySection = (typeof TRY_SECTIONS)[number];

const TRY_ORIGIN = 'https://gnosis-echo.com';

/** echo のサイトのページか。「新しいテスト先」の URL の初めの値にしない（案内のページから押したときに、案内のページ自体が入らないように） */
export const isEchoSite = (url: string | null | undefined): boolean => (url ?? '').startsWith(`${TRY_ORIGIN}/`);

/** 試すページの何番目の節か（0 から）。試すページでなければ null。# が無ければフォームの節、別窓のページは「別窓」の節 */
export function trySectionOf(url: string | null | undefined): number | null {
  let u: URL;
  try {
    u = new URL(url ?? '');
  } catch {
    return null;
  }
  if (u.origin !== TRY_ORIGIN) return null;
  const p = u.pathname.replace(/^\/en(?=\/)/, '');
  if (p === '/try/popup/') return TRY_SECTIONS.indexOf('popup');
  if (p !== '/try/') return null;
  const i = TRY_SECTIONS.indexOf(u.hash.slice(1) as TrySection);
  return i < 0 ? TRY_SECTIONS.indexOf('form') : i;
}
