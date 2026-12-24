import { useCallback, useEffect, useState } from 'react';
import type { WorkspaceStatus } from '../../main/app/workspaces';
import { t } from './lib/i18n.js';

/**
 * 設定 → サインイン → ワークスペース（チーム、#577）。
 * 所属はサーバーで引く。作る・招待する・管理するは既定のブラウザの Clerk の画面で行い、ここは切り替えとボタンだけ。
 * ブラウザから戻ってきたら（ウィンドウが前に来たら）読み直す。
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

const roleLabel = (role: string) => (role === 'admin' ? t('管理者') : role === 'member' ? t('メンバー') : role);

export function WorkspaceRows({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    void window.echo.workspacesStatus().then(setStatus, (e: unknown) => setError(message(e)));
  }, []);

  useEffect(() => {
    reload();
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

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

  if (!status) return null;
  const current = status.items.find((w) => w.id === status.current) ?? null;
  const portal = status.portal;
  const canPortal = portal?.enabled === true;
  return (
    <>
      <div {...flash('signin.workspace', 'set-row')}>
        <span className="set-k">{t('ワークスペース')}</span>
        <span className="set-v signin-who">
          {status.error ? (
            <span className="pill">{status.error}</span>
          ) : status.items.length > 1 ? (
            <select
              aria-label={t('ワークスペース')}
              value={status.current ?? ''}
              disabled={busy}
              onChange={(e) => void run(async () => setStatus(await window.echo.selectWorkspace(e.target.value)))}
            >
              {status.items.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          ) : current ? (
            <span>{current.name}</span>
          ) : (
            <span>{t('個人（チームに入っていません）')}</span>
          )}
          {current && (
            <span className="signin-email" title={current.id}>
              {[roleLabel(current.role), current.id].filter(Boolean).join(' · ')}
            </span>
          )}
        </span>
        <span className="ai-conn-actions">
          {canPortal && current && portal?.manage && (
            <button disabled={busy} onClick={() => void run(() => window.echo.openWorkspacePortal('manage'))}>
              {current.role === 'admin' ? t('メンバーを招待・管理') : t('チームを見る')}
            </button>
          )}
          {canPortal && portal?.create && (
            <button disabled={busy} onClick={() => void run(() => window.echo.openWorkspacePortal('create'))}>
              {t('ワークスペースを作る')}
            </button>
          )}
          <button disabled={busy} onClick={reload}>
            {t('読み直す')}
          </button>
        </span>
      </div>
      {portal && !portal.enabled && <div className="conn-result">{t('チームの機能はまだ有効になっていません（運営の設定待ち）')}</div>}
      {canPortal && status.items.length > 1 && <div className="conn-result">{t('ブラウザの画面は、ブラウザで選んでいるチームを開きます。違うときはブラウザ側で切り替えてください')}</div>}
      {error && <div className="conn-result ng">{error}</div>}
    </>
  );
}
