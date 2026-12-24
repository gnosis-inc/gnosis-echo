import { useEffect, useState } from 'react';
import { t } from './lib/i18n.js';

/**
 * 右の欄の「認証」の「認証アプリ」。2 段階認証の鍵をサイト × ログイン ID で 1 か所に持ち、どのブラウザからでも使う
 * （ブラウザの枠の下の「入力」→「認証アプリのコードを入れる」・自動ログイン）。鍵の値は main が返さない。表示用のコードだけを読み、サイトを開いていなくても使える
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

type Here = Awaited<ReturnType<typeof window.echo.authHere>>;
type Codes = Awaited<ReturnType<typeof window.echo.authenticatorCodes>>;

export function AuthenticatorsPanel({ here, busy: typingBusy, typing, onType, copy }: {
  here: Here; busy: boolean; typing: { id: string; next: boolean } | null; onType: (id: string, next?: boolean) => Promise<void>; copy: (text: string) => void;
}) {
  const [list, setList] = useState<Codes | null>(null);
  const [now, setNow] = useState(Date.now);
  const [reload, setReload] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  /** 押したときに main が言った待ちの終わり（コードを入れる = wait、次のコード = fresh。過ぎていれば待ちを出さない） */
  const [until, setUntil] = useState(0);
  const [asking, setAsking] = useState(false);
  // 押したときに main から待ち秒を読み直す（一覧は 1 秒ごとなので、直前に入れた・自動ログインが入れたコードの分が古いことがある）。読めなければ一覧の値
  const type = async (a: Codes[number], next: boolean) => {
    setAsking(true);
    try {
      const now = await window.echo.authenticatorCodes().then((items) => items.find((x) => x.id === a.id) ?? a, () => a);
      setUntil(Date.now() + (next ? now.fresh : now.wait) * 1000);
    } finally {
      setAsking(false);
    }
    await onType(a.id, next);
  };
  const [site, setSite] = useState('');
  const [key, setKey] = useState('');
  const [user, setUser] = useState('');
  /** 手で鍵を入れる欄（ふだんは隠し、見出しの ＋ で出す） */
  const [adding, setAdding] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    let request = 0;
    // 旧版の鍵を起動時に読めなかった場合も、欄を開くたびに移行を再試行する。
    const migrated = window.echo.authenticators();
    const load = () => {
      setNow(Date.now());
      const current = ++request;
      if (document.visibilityState === 'hidden') {
        setList((prev) => prev?.map((a) => ({ ...a, code: null })) ?? null);
        return;
      }
      void migrated.then(() => window.echo.authenticatorCodes()).then((items) => {
        if (alive && current === request) { setList(items); setCodeError(null); }
      }).catch((e) => {
        if (alive && current === request) { setList((prev) => prev?.map((a) => ({ ...a, code: null })) ?? []); setCodeError(message(e)); }
      });
    };
    load();
    const timer = setInterval(load, 1000);
    const changed = () => {
      setList((prev) => prev?.map((a) => ({ ...a, code: null })) ?? null);
      load();
    };
    const off = window.echo.onAuthenticatorsChanged(changed);
    document.addEventListener('visibilitychange', load);
    return () => { alive = false; clearInterval(timer); off(); document.removeEventListener('visibilitychange', load); };
  }, [reload]);

  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      if (await fn()) {
        setList((prev) => prev?.map((a) => ({ ...a, code: null })) ?? null);
        setReload((n) => n + 1);
        after?.();
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  if (!list) return null;
  return (
    <section className="authenticators">
      <div className="auth-keys-head">
        <h3 className="set-h">{t('認証アプリ')}</h3>
        <button type="button" className="link auth-add" aria-label={t('鍵を手で入れる')} title={t('鍵を手で入れる')} aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
          {adding ? '−' : '+'}
        </button>
      </div>
      <ul className="accounts">
        {list.map((a) => {
          const left = Math.max(0, Math.ceil((a.expiresAt - now) / 1000));
          const code = left > 0 ? a.code : null;
          const chosen = here?.keys.some((k) => k.id === a.id && k.chosen);
          return (
          <li key={a.id} className={`acc auth-key ${chosen ? 'on' : ''}`}>
            <div className="acc-top">
              <div className="auth-key-who">
                <span className="acc-label" title={a.label}>
                  {a.user ?? a.label ?? t('ID なし')}
                </span>
                <span className="mono acc-site">{hostOf(a.origin)}</span>
              </div>
              <button className="link" disabled={busy || typingBusy} onClick={() => void run(() => window.echo.removeAuthenticator(a.id))}>
                {t('消す')}
              </button>
            </div>
            {chosen && <span className="pill passed">{t('このブラウザで使う')}</span>}
            <div className="auth-code-row">
              <span className="auth-code mono">{code ? `${code.slice(0, Math.ceil(code.length / 2))} ${code.slice(Math.ceil(code.length / 2))}` : '------'}</span>
              <span className="auth-left" style={{ ['--left' as string]: `${(left / a.period) * 100}%` }}>{t('{n} 秒', { n: left })}</span>
              <span className="sp" />
              <button disabled={busy || typingBusy || !code} onClick={() => {
                if (!code || Date.now() >= a.expiresAt) return;
                copy(code); setCopied(a.id);
                setTimeout(() => setCopied((c) => c === a.id ? null : c), 1500);
              }}>{copied === a.id ? t('コピーしました') : t('コピー')}</button>
              {here?.origin === a.origin && <>
                <button className="primary" disabled={busy || typingBusy || asking || !code} onClick={() => void type(a, false)}>{t('コードを入れる')}</button>
                <button disabled={busy || typingBusy || asking || !code} onClick={() => void type(a, true)}>{t('次のコードを入れる')}</button>
              </>}
            </div>
            {typing?.id === a.id && until > now && <div role="status">
              {t('コードの更新を待って入力します。残り {n} 秒', { n: Math.ceil((until - now) / 1000) })}
              <button onClick={() => void window.echo.authCancelType()}>{t('止める')}</button>
            </div>}
          </li>
        ); })}
        {list.length === 0 && <li className="empty">{t('なし')}</li>}
      </ul>
      {adding && (
      <form
        className="acc-totp"
        onSubmit={(e) => {
          e.preventDefault();
          if (!site.trim() || !key.trim()) return;
          void run(
            () => window.echo.addAuthenticator(site.trim(), key.trim(), user.trim() || undefined),
            () => {
              setKey('');
              setUser('');
              setAdding(false);
            },
          );
        }}
      >
        <input type="url" placeholder={t('サイトの URL')} value={site} disabled={busy} onChange={(e) => setSite(e.target.value)} />
        <input type="text" autoComplete="off" placeholder={t('ログイン ID')} value={user} disabled={busy} onChange={(e) => setUser(e.target.value)} />
        <input type="password" autoComplete="new-password" placeholder={t('認証アプリの鍵')} value={key} disabled={busy} onChange={(e) => setKey(e.target.value)} />
        <button type="submit" disabled={busy || !site.trim() || !key.trim()}>
          {t('入れる')}
        </button>
      </form>
      )}
      {codeError && <div className="conn-result ng">{codeError}</div>}
      {error && <div className="conn-result ng">{error}</div>}
    </section>
  );
}
