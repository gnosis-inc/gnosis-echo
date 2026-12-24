/** お試しの別の節への移動はログインの中断。実サイトの MFA・SSO の途中画面とは区別する。 */
export function outsideTryLogin(url: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === 'https://gnosis-echo.com' && /^\/(?:en\/)?try\/$/.test(u.pathname) && u.hash !== '#login';
  } catch {
    return false;
  }
}
