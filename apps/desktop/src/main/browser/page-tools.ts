import type { WebContents } from 'electron';
import { RECORDER_JS } from '@gnosis-echo/core';
import { VERIFY_JS } from '../../preload/verify-script';
import { DATA_JS } from '../../preload/data-script';

/**
 * 記録・確認・データ投入の道具を、preload が入れられなかったページに main から入れ直す。
 *
 * preload は道具を文字列の eval で入れるので、CSP で eval を禁じるページ（Google の管理コンソールなど。
 * Trusted Types の policy 名まで縛られていると policy も作れない）では入らず、記録も AI の読み書きもできない。
 * main の executeJavaScriptInIsolatedWorld はページの CSP に縛られないので、無ければこちらで入れる。
 * 道具はどれも二重に入らないようにしてあるので、何度呼んでもよい。
 */

/** contextIsolation のとき preload（記録スクリプト）が動く世界の番号（browser-host と同じ） */
const PRELOAD_WORLD_ID = 999;

export async function ensurePageTools(wc: WebContents): Promise<void> {
  if (wc.isDestroyed()) return;
  try {
    const has = await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: "typeof window.__echoOutline === 'function'" }]);
    if (has) return;
    await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: RECORDER_JS }, { code: VERIFY_JS }, { code: DATA_JS }]);
  } catch {
    // 読み込みの途中で移った・閉じた。次の読み込みでまた入れる
  }
}
