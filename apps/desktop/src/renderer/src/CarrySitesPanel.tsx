import { useEffect, useState } from 'react';
import { groupCarrySites, type CarrySiteGroup } from '@gnosis-echo/core/carry-site-groups';
import { t } from './lib/i18n.js';

/**
 * 設定（アカウント）の「共通のログイン」。このサイトたち（Google・Vercel など）のログインは echo の中で 1 つで、
 * どのブラウザ（共通のセッション・アカウント・新しいアカウント）でも同じものを使う。
 * テスト先そのもののサイトは一覧にあっても共通にしない（main が決める）
 */

const groupLabel = (id: CarrySiteGroup): string =>
  id === 'login' ? t('ログイン') : id === 'social' ? t('SNS') : id === 'dev' ? t('開発') : t('その他');

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function CarrySitesPanel({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [sites, setSites] = useState<string[] | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.echo.carrySites().then(setSites);
  }, []);

  const save = async (next: string[]): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      setSites(await window.echo.setCarrySites(next));
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!sites) return null;
  return (
    <section>
      <h3 className="set-h">{t('共通のログイン')}</h3>
      <div {...flash('logins.carry', 'carry-groups')}>
        {sites.length === 0 && <div className="carry-site-none">{t('なし')}</div>}
        {groupCarrySites(sites).map((g) => (
          <div key={g.id} className="carry-group">
            <div className="carry-group-h">{groupLabel(g.id)}</div>
            <ul className="carry-chips">
              {g.sites.map((s) => (
                <li key={s} className="carry-site">
                  <span className="set-k mono">{s}</span>
                  <button
                    className="carry-x"
                    title={t('外す')}
                    aria-label={`${t('外す')} ${s}`}
                    disabled={busy}
                    onClick={() => void save(sites.filter((x) => x !== s))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <form
        className="acc-totp"
        onSubmit={(e) => {
          e.preventDefault();
          const text = draft.trim();
          if (!text) return;
          void save([...sites, text]).then((ok) => ok && setDraft(''));
        }}
      >
        <input type="text" autoComplete="off" spellCheck={false} placeholder="example.com" value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit" disabled={busy || !draft.trim()}>
          {t('足す')}
        </button>
      </form>
      {error && <div className="conn-result ng">{error}</div>}
    </section>
  );
}
