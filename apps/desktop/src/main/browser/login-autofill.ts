import type { WebContents } from 'electron';
import { runLoginFlow as runFlow, scanLoginPage, type AutofillResult, type LoginFill, type LoginPage, type LoginScan } from '@gnosis-echo/core';
import { mailCodeWhy, type MailCodeReason, type MailCodeSource } from './mail-code-login.ts';

/**
 * 保存したログインを入れる（流れそのものは core の login-flow。CLI の実行と同じもの）。ここはアプリの中のブラウザ（WebContents）から使う口。
 * 欄の見分けと入れる・送るはページの中の login-form-script（preload の隔離された世界）
 */

export type { AutofillResult, LoginScan };

/** contextIsolation のとき preload（記録スクリプト）が動く世界の番号（browser-host と同じ） */
const PRELOAD_WORLD_ID = 999;

export type LoginFlow = {
  /** 保存したログインの origin（ユーザー名・パスワードはこのページにだけ入れる） */
  origin: string;
  /** 2 段階認証のコードを入れてよいページの origin（totpOriginsFor） */
  codeOrigins: string[];
  fill: LoginFill;
  /** ユーザー名だけの画面とみなす弱い見立て（autocomplete で名乗っていない欄）も使ってよいか（URL がログインらしいとき） */
  weakUser: (url: string) => boolean;
  /** いまログイン画面か（URL の語・ログインの欄） */
  onLogin: (wc: WebContents) => Promise<boolean | null>;
  /** 認証アプリの鍵が無いとき、コードを結びつけた受信口から取る（origin のページにだけ入れる）。無ければ人に渡す */
  mailCode?: MailCodeSource | null;
  /** メールのコードを待ち始めた・入れた（帯に出す） */
  onMail?: (phase: 'waiting' | 'typed') => void;
};

type WcPage = LoginPage & { wc: WebContents };

function pageOf(wc: WebContents): WcPage {
  return {
    wc,
    closed: () => wc.isDestroyed(),
    loading: () => wc.isLoading(),
    url: () => wc.getURL(),
    evaluate: async <T>(code: string): Promise<T | null> => {
      if (wc.isDestroyed()) return null;
      try {
        return (await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code }], true)) as T;
      } catch {
        return null;
      }
    },
  };
}

/** いまの画面のログインの欄（値は読まない）。読み込み中・道具が入っていないページは null */
export function scanLogin(wc: WebContents): Promise<LoginScan | null> {
  return scanLoginPage(pageOf(wc));
}

export function runLoginFlow(wc: () => WebContents | null, flow: LoginFlow, cancelled: () => boolean): Promise<AutofillResult> {
  return runFlow<MailCodeReason>(
    () => {
      const w = wc();
      return w ? pageOf(w) : null;
    },
    { ...flow, onLogin: (p) => flow.onLogin((p as WcPage).wc), mailWhy: mailCodeWhy },
    cancelled,
  );
}
