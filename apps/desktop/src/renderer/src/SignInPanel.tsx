import { useEffect, useState } from 'react';
import type { AuthStatus } from '../../main/app/auth';
import type { SyncStatus } from '../../main/app/account-sync';
import { t } from './lib/i18n.js';
import { VaultRows } from './VaultRows';
import { WorkspaceRows } from './WorkspaceRows';

/**
 * 設定 → サインイン。gnosis-echo そのものへのサインイン（対象サービスの「アカウント」とは別）。
 * 入力はブラウザ側（Clerk の画面）で行い、ここはボタンと状態だけ。戻りはディープリンクで main が受ける。
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function SignInPanel({ flash, project }: { flash: (id: string, base: string) => Record<string, string>; project: { path: string; name: string } | null }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sync, setSync] = useState<SyncStatus | null>(null);

  useEffect(() => {
    // 開いたら一度同期する（承認を待っている端末をすぐ出す）
    void window.echo.syncStatus().then((s) => {
      setSync(s);
      if (s && s.state !== 'off') void window.echo.syncNow();
    });
    return window.echo.onSyncChanged(setSync);
  }, []);

  useEffect(() => {
    void window.echo.authStatus().then(setStatus);
    const offChanged = window.echo.onAuthChanged((s) => {
      setStatus(s);
      if (s.signedIn) setError(null);
    });
    const offError = window.echo.onAuthError(setError);
    return () => {
      offChanged();
      offError();
    };
  }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const user = status?.user;
  const accounts = status?.accounts ?? (user ? [user] : []);
  const who = (u: { id: string; name?: string; email?: string }) => (
    <>
      <span>{u.name ?? u.email ?? u.id}</span>
      {u.name && u.email && <span className="signin-email">{u.email}</span>}
    </>
  );
  const pendingButtons = (add: boolean) => (
    <>
      <button disabled={busy} onClick={() => void run(() => window.echo.signIn(add))}>
        {t('ブラウザを開き直す')}
      </button>
      <button onClick={() => void window.echo.cancelSignIn()}>{t('やめる')}</button>
    </>
  );
  return (
    <section>
      <h3 className="set-h">{t('サインイン')}</h3>
      <div className="set-rows">
        {accounts.length === 0 ? (
          <div {...flash('signin.account', 'set-row')}>
            <span className="set-k">gnosis-echo</span>
            <span className="set-v signin-who">
              {status?.pending ? t('ブラウザでサインイン中') : status && !status.configured ? <span className="pill">{t('発行元が未設定')}</span> : t('サインインしていません')}
            </span>
            <span className="ai-conn-actions">
              {status?.pending ? (
                pendingButtons(false)
              ) : (
                <button className="primary" disabled={busy || !status?.configured} onClick={() => void run(() => window.echo.signIn())}>
                  {t('サインイン')}
                </button>
              )}
            </span>
          </div>
        ) : (
          <>
            {accounts.map((a, i) => {
              const active = a.id === user?.id;
              return (
                <div key={a.id} {...flash(i === 0 ? 'signin.account' : `signin.account.${a.id}`, `set-row${active ? ' signin-active' : ''}`)} data-account={a.id}>
                  <span className="set-k">{i === 0 ? 'gnosis-echo' : ''}</span>
                  <span className="set-v signin-who">
                    {who(a)}
                    {active && <span className="pill">{t('使用中')}</span>}
                  </span>
                  <span className="ai-conn-actions">
                    {!active && (
                      <button disabled={busy} onClick={() => void run(() => window.echo.switchAccount(a.id))}>
                        {t('切り替え')}
                      </button>
                    )}
                    <button disabled={busy} onClick={() => void run(() => window.echo.signOut(a.id))}>
                      {t('サインアウト')}
                    </button>
                  </span>
                </div>
              );
            })}
            <div {...flash('signin.add', 'set-row')}>
              <span className="set-k" />
              <span className="set-v signin-who">{status?.pending ? t('ブラウザでサインイン中') : null}</span>
              <span className="ai-conn-actions">
                {status?.pending ? (
                  pendingButtons(true)
                ) : (
                  <button disabled={busy || !status?.configured} onClick={() => void run(() => window.echo.signIn(true))}>
                    {t('別のアカウントを追加')}
                  </button>
                )}
              </span>
            </div>
          </>
        )}
        {user && <WorkspaceRows key={user.id} flash={flash} />}
        {user && sync && (
          <div {...flash('signin.sync', 'set-row')}>
            <label className="privacy-toggle set-toggle">
              <input type="checkbox" checked={sync.enabled} onChange={(e) => void window.echo.setSyncEnabled(e.target.checked).then((s) => s && setSync(s))} />
              <span className="set-toggle-text">
                <span className="set-name">{t('設定とお気に入りを共有')}</span>
              </span>
            </label>
            <span className="set-v">
              {sync.state === 'syncing'
                ? t('同期中')
                : sync.error
                  ? <span className="pill">{sync.error}</span>
                  : sync.lastSyncAt
                    ? t('同期済み {time}', { time: new Date(sync.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
                    : null}
            </span>
            <span className="ai-conn-actions">
              {sync.otherAccount && (
                <button onClick={() => void window.echo.setSyncEnabled(true).then((s) => s && setSync(s))}>
                  {t('このアカウントで共有')}
                </button>
              )}
              {sync.state !== 'off' && (
                <button disabled={sync.state === 'syncing'} onClick={() => void window.echo.syncNow()}>
                  {t('今すぐ同期')}
                </button>
              )}
            </span>
          </div>
        )}
        {user && sync && sync.state !== 'off' && <VaultRows sync={sync} setSync={setSync} flash={flash} project={project} />}
        {error && <div className="conn-result ng">{error}</div>}
      </div>
    </section>
  );
}
