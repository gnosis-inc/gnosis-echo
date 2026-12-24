// URL 欄の入力を開ける URL にする。普通のブラウザと同じく、URL に見えなければ検索する

export const SEARCH_URL = 'https://www.google.com/search?q=';

/** 「//」なしで書くスキーム（about:blank・mailto: など） */
const BARE_SCHEMES = /^(?:about|data|file|blob|javascript|mailto|tel|view-source|chrome|devtools):/i;

/** ホスト名だけで URL とみなすもの（localhost・IP） */
const LOCAL_HOST = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#]|$)/i;

/** 「example.com」「a.b.co.jp:8080/x」のような、ドットとそれらしい末尾を持つホスト */
const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*\.?(?::\d+)?(?:[/?#]|$)/i;

export function resolveInput(input: string, baseUrl: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || BARE_SCHEMES.test(s)) return s;
  if (s.startsWith('/') && baseUrl) {
    try {
      return new URL(s, baseUrl).toString();
    } catch {
      return null;
    }
  }
  if (!/\s/.test(s)) {
    // localhost・IP は https で立っていないことが多い
    if (LOCAL_HOST.test(s)) return `http://${s}`;
    if (DOMAIN.test(s)) return `https://${s}`;
  }
  return searchUrl(s);
}

/** 検索のページ（右クリックの「〜を検索」も） */
export function searchUrl(q: string): string {
  return SEARCH_URL + encodeURIComponent(q.trim());
}
