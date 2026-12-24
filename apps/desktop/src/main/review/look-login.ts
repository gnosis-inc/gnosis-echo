import { urlLooksLikeLogin } from '@gnosis-echo/core';

/**
 * 見に行くで開いたタブがログイン切れで止まっているか（#984）。行き先そのものがログイン画面（ログイン画面を変える変更）なら、
 * ログイン画面にいるのは正しいので false。行き先が別でログイン画面にいるなら、別のサイトのログイン（SSO）でも true
 */
export function stuckOnLogin(base: string, wantedUrl: string, tabUrl: string): boolean {
  if (!/^https?:/.test(tabUrl) || urlLooksLikeLogin(wantedUrl, base)) return false;
  return urlLooksLikeLogin(tabUrl, base);
}

/**
 * 見に行くで開いたタブが落ち着くまで待ち、ログイン切れで止まったかを返す（#984）。
 * 新しいタブは移動が始まる前（空のページ）や読み込み中は判定しない。http のページで読み込みが終わった状態が 2 回続いてから見る。
 * 時間切れまで落ち着かなければ、最後の URL で見る（何も言わずに通すのは、そもそも開けなかったとき＝タブが無いときだけ）
 */
export async function waitForLook(
  read: () => { url: string; loading: boolean } | null,
  wantedUrl: string, base: string,
  opts: { timeoutMs?: number; stepMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<'ok' | 'login'> {
  const { timeoutMs = 10_000, stepMs = 500, sleep = (ms) => new Promise<void>((r) => setTimeout(r, ms)) } = opts;
  let settled = 0, last: { url: string; loading: boolean } | null = null;
  for (let waited = 0; ; waited += stepMs) {
    last = read();
    if (!last) return 'ok';
    settled = /^https?:/.test(last.url) && !last.loading ? settled + 1 : 0;
    if (settled >= 2 && !stuckOnLogin(base, wantedUrl, last.url)) return 'ok';
    if (waited >= timeoutMs) break;
    await sleep(stepMs);
  }
  return stuckOnLogin(base, wantedUrl, last.url) ? 'login' : 'ok';
}
