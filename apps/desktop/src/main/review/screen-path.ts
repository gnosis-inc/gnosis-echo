import { urlLooksLikeLogin } from '@gnosis-echo/core';

/**
 * 確認し終えた画面の本当のパス（#984）。AI が地図に無い新しい画面を返すとパスは `/` から始まる。
 * 確認したページの URL が同じ環境の中にあって、ログイン画面でなければ、そのパスだけを返す（検索語は一回きりの値が入りうるので残さない）。違えば null（今のパスのまま）
 */
export function observedScreenPath(base: string, seenUrl: string): string | null {
  let seen: URL, root: URL;
  try { seen = new URL(seenUrl); root = new URL(base); } catch { return null; }
  if (seen.origin !== root.origin || urlLooksLikeLogin(seen.toString(), base)) return null;
  // `//host` で始まるパスは、あとで基準の URL に付けると別のサイトになる
  return seen.pathname.startsWith('//') ? null : seen.pathname;
}
