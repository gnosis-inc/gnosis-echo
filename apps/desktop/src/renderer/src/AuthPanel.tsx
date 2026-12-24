import { useEffect, useState, type ReactNode } from 'react';
import { t } from './lib/i18n.js';
import { AuthenticatorsPanel } from './AuthenticatorsPanel';
import { CommonLoginsPanel } from './CommonLoginsPanel';

/**
 * 右の欄の「認証」。ログインまわりを 1 か所にまとめる:
 * - 認証アプリ: 全サイトのコード・コピー、今のサイトの入力（コードは人の画面だけ。AI・CLI には渡さない）。次のコードは今のコードが通らないとき用で、待たずに次の区切りのコードを入れる
 * - このページのサイト・ブラウザと、画面の QR から登録
 * - アカウント（テスト先を開いているとき）・保存したログイン
 */

type Here = Awaited<ReturnType<typeof window.echo.authHere>>;

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

const hostOf = (origin: string) => {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' ? `http://${u.host}` : u.host;
  } catch {
    return origin;
  }
};

/** 設定のときの目印（flash）は使わないので、置き場の className だけ返す */
const plain = (_id: string, base: string) => ({ className: base });

export function AuthPanel({ url, browser, accounts, copy }: { url: string; browser: string | null; accounts: ReactNode; copy: (text: string) => void }) {
  const [here, setHere] = useState<Here>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 入れている鍵と、押したボタン（next = 次のコード）。待つ間だけ残り秒と「止める」を出す
  const [typing, setTyping] = useState<{ id: string; next: boolean } | null>(null);
  useEffect(() => () => { void window.echo.authCancelType(); }, [url, browser]);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      void window.echo.authHere().then((h) => alive && setHere(h)).catch(() => alive && setHere(null));
    };
    load();
    const off = window.echo.onAuthenticatorsChanged(load);
    document.addEventListener('visibilitychange', load);
    return () => { alive = false; off(); document.removeEventListener('visibilitychange', load); };
  }, [url, browser, reload]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setReload((n) => n + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const typeCode = (id: string, next = false) => run(async () => {
    setTyping({ id, next });
    try { await window.echo.authType(id, next); } finally { setTyping(null); }
  });

  return (
    <div className="auth-panel">
      <AuthenticatorsPanel here={here} busy={busy} typing={typing} onType={typeCode} copy={copy} />
      <section className="auth-here">
        <div className="auth-site">
          <span className="mono">{here ? hostOf(here.origin) : t('ページなし')}</span>
          {browser && <span className="auth-browser">{browser}</span>}
        </div>
        {here && (
          <button disabled={busy} onClick={() => void run(() => window.echo.authQr())}>
            {t('画面の QR から登録')}
          </button>
        )}
        {error && <div className="conn-result ng">{error}</div>}
      </section>
      {accounts && (
        <section>
          <h3 className="set-h">{t('アカウント')}</h3>
          {accounts}
        </section>
      )}
      <CommonLoginsPanel flash={plain} />
    </div>
  );
}
