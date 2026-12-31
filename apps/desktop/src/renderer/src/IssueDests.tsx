import { useEffect, useState } from 'react';
import type { IssueDestKind, IssueDestView } from '@gnosis-echo/core';
import { ipcErrorMessage } from './lib/attachments.js';
import { t } from './lib/i18n.js';

/**
 * Issue の送り先（Slack・Discord・Notion）。足す欄は「Issue を書く」画面と 設定 → 接続 で同じものを使う
 * （書きかけのまま足せるように。設定へ行くと書いたものが消える）。
 */

export const DEST_LABEL: Record<IssueDestKind, string> = { slack: 'Slack', discord: 'Discord', notion: 'Notion' };
const KINDS: IssueDestKind[] = ['slack', 'discord', 'notion'];
const placeholder = (kind: IssueDestKind) =>
  kind === 'slack' ? 'https://hooks.slack.com/services/…' : kind === 'discord' ? 'https://discord.com/api/webhooks/…' : t('Notion のページかデータベースの URL');

export function IssueDestForm(p: { onAdded: (list: IssueDestView[]) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<IssueDestKind>('slack');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      p.onAdded(await window.echo.addIssueDest({ kind, name, url }));
    } catch (e) {
      setError(ipcErrorMessage(e));
      setBusy(false);
    }
  };
  return (
    <form
      className="dest-form"
      data-testid="issue-dest-form"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <div className="is-chips" role="group" aria-label={t('送り先の種類')}>
        {KINDS.map((k) => (
          <button key={k} type="button" className={`is-chip ${kind === k ? 'on' : ''}`} aria-pressed={kind === k} onClick={() => { setKind(k); setUrl(''); setError(null); }}>
            {DEST_LABEL[k]}
          </button>
        ))}
      </div>
      {/* Webhook の URL は知っていれば投稿できる鍵なので伏せる */}
      <input
        className="is-input"
        type={kind === 'notion' ? 'text' : 'password'}
        autoComplete={kind === 'notion' ? 'off' : 'new-password'}
        autoFocus
        spellCheck={false}
        placeholder={placeholder(kind)}
        aria-label={kind === 'notion' ? t('ページの URL') : t('Webhook の URL')}
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <input className="is-input" placeholder={t('名前（チャンネル名など）')} aria-label={t('送り先の名前')} value={name} onChange={(e) => setName(e.target.value)} />
      {error && <div className="is-error" role="alert">{error}</div>}
      <div className="dest-form-actions">
        <button type="button" onClick={p.onCancel}>{t('キャンセル')}</button>
        <button type="submit" disabled={busy || !url.trim()}>{t('送り先を保存')}</button>
      </div>
    </form>
  );
}

/** 設定 → 接続 の「Issue の送り先」 */
export function IssueDestsSection({ flash }: { flash: (id: string, base: string) => Record<string, string> }) {
  const [list, setList] = useState<IssueDestView[]>([]);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    window.echo.issueDests().then(setList, (e) => setError(ipcErrorMessage(e)));
  }, []);
  const remove = (id: string) => {
    if (confirm !== id) return setConfirm(id);
    setConfirm(null);
    window.echo.removeIssueDest(id).then(setList, (e) => setError(ipcErrorMessage(e)));
  };
  return (
    <section {...flash('connections.issueDests', '')}>
      <h3 className="set-h">{t('Issue の送り先')}</h3>
      {list.length > 0 && (
        <ul className="set-list ai-conn-list">
          {list.map((d) => (
            <li key={d.id} className="ai-conn">
              <div className="set-row">
                <span className="set-name ai-conn-name">{d.name}</span>
                <span className="set-v ai-conn-meta">{DEST_LABEL[d.kind]}</span>
                <span className="ai-conn-actions">
                  <button className={confirm === d.id ? 'danger' : ''} onClick={() => remove(d.id)} onBlur={() => setConfirm(null)}>
                    {confirm === d.id ? t('もう一度押すと削除') : t('削除')}
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && <div className="conn-result ng">{error}</div>}
      {adding ? (
        <div className="ai-conn-form">
          <IssueDestForm onAdded={(l) => { setList(l); setAdding(false); }} onCancel={() => setAdding(false)} />
        </div>
      ) : (
        <button className="dest-add" onClick={() => setAdding(true)}>{t('＋ 送り先')}</button>
      )}
    </section>
  );
}
