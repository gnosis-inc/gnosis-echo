import { useEffect, useState } from 'react';
import type { CommonLoginInfo } from '@gnosis-echo/core';
import { t } from './lib/i18n.js';

/**
 * 右の欄の「認証」の「保存したログイン」。共通のセッションで人がログインして保存したユーザー名とパスワードと、echo のパスキーを
 * サイトごとに 1 つの行で（Chrome のパスワード マネージャーと同じ）。「ログインを忘れる」はパスワードを消す
 * （パスキーは別に「消す」。認証アプリの鍵は同じ「認証」の「認証アプリ」に 1 か所でまとめて持つ）。
 * 共通のセッションは自動で入れず、ログイン画面で人が押したときだけ入れる。
 * 値は main が返さないので、ここには出ない
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

const hostOf = (origin: string) => {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' ? `http://${u.host}` : u.host;
  } catch {
    return origin;
  }
};

export function CommonLoginsPanel({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [list, setList] = useState<CommonLoginInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.echo.commonLogins().then(setList);
    // 別の端末から届いたら出し直す
    return window.echo.onCommonLoginsChanged(() => void window.echo.commonLogins().then(setList));
  }, []);

  const run = async (fn: () => Promise<CommonLoginInfo[]>) => {
    setBusy(true);
    setError(null);
    try {
      setList(await fn());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  if (!list) return null;
  return (
    <section>
      <h3 className="set-h">{t('保存したログイン')}</h3>
      <ul {...flash('logins.list', 'set-list')}>
        {list.length === 0 && <li className="set-row common-login-none">{t('なし')}</li>}
        {list.map((l) => (
          <li key={l.origin} className="set-row common-login">
            <div className="common-login-head">
              <span className="set-k mono" title={l.savedAt}>
                {hostOf(l.origin)}
              </span>
              <span className="sp" />
              {l.saved && (
                <button className="link" disabled={busy} onClick={() => void run(() => window.echo.forgetCommonLogin(l.origin))}>
                  {t('ログインを忘れる')}
                </button>
              )}
            </div>
            {l.saved && (
              <div className="acc-auto">
                <span className="pill">{t('パスワード')}</span>
              </div>
            )}
            {(l.passkeys ?? []).map((k) => (
              <div key={k.id} className="acc-auto">
                <span className="pill">{t('パスキー')}</span>
                <span className="mono">{k.userName}</span>
                <span className="sp" />
                <button className="link" disabled={busy} onClick={() => void run(() => window.echo.deleteCommonPasskey(k.id))}>
                  {t('消す')}
                </button>
              </div>
            ))}
          </li>
        ))}
      </ul>
      {error && <div className="conn-result ng">{error}</div>}
    </section>
  );
}
