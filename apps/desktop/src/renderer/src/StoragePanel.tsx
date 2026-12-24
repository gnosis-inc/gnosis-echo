import { useEffect, useState } from 'react';
import type { AuditResult, StorageView } from '../../main/browser/browser-host';
import { locale, t } from './lib/i18n.js';

/**
 * 右タブ「データ」: いまのページの Cookie / localStorage / sessionStorage を見て、書き換える・消す・足す。
 * echo のブラウザに入っているこのサイトのパスキーも見て消せる（作るのはサイトの登録画面で）。
 * 値は資格情報を含むことがあるので押すまで伏せる。Cookie と localStorage の変更はログイン状態の保存にも書き戻る。
 */
type Kind = 'cookies' | 'localStorage' | 'sessionStorage' | 'passkeys';

export function StoragePanel({
  url,
  load,
  setCookie,
  setStorage,
  deletePasskey,
  audit,
  flash,
  busy,
  setError,
}: {
  /** いまの URL（変わったら読み直す） */
  url: string;
  load: () => Promise<StorageView | null>;
  setCookie: (input: { name: string; value: string | null; domain?: string; path?: string; expires?: number; httpOnly?: boolean; secure?: boolean }) => Promise<unknown>;
  setStorage: (kind: 'localStorage' | 'sessionStorage', name: string, value: string | null) => Promise<unknown>;
  deletePasskey: (id: string) => Promise<unknown>;
  /** アクセシビリティの簡易監査と、結果の要素を光らせる */
  audit: () => Promise<AuditResult | null>;
  flash: (target: Record<string, unknown>) => Promise<unknown>;
  busy: boolean;
  setError: (message: string | null) => void;
}) {
  const [view, setView] = useState<StorageView | null>(null);
  const [kind, setKind] = useState<Kind>('cookies');
  const [reveal, setReveal] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null);
  const [adding, setAdding] = useState<{ name: string; value: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [auditResult, setAuditResult] = useState<AuditResult | null>(null);
  useEffect(() => {
    let alive = true;
    audit()
      .then((a) => alive && setAuditResult(a))
      .catch(() => alive && setAuditResult(null));
    return () => {
      alive = false;
    };
  }, [url, tick]);

  useEffect(() => {
    let alive = true;
    load()
      .then((v) => alive && setView(v))
      .catch(() => alive && setView(null));
    return () => {
      alive = false;
    };
  }, [url, tick]);
  const refresh = () => setTick((t) => t + 1);
  const run = (p: Promise<unknown>) =>
    p.then(refresh).catch((e) => setError(e instanceof Error ? e.message : String(e)));

  const rows: Array<{ key: string; name: string; value: string; extra: string; remove: () => Promise<unknown>; save: (v: string) => Promise<unknown> }> = !view
    ? []
    : kind === 'passkeys'
      ? []
      : kind === 'cookies'
      ? view.cookies.map((c) => ({
          key: `c:${c.domain}:${c.path}:${c.name}`,
          name: c.name,
          value: c.value,
          extra: `${c.domain}${c.path !== '/' ? c.path : ''}${c.httpOnly ? ' · HttpOnly' : ''}${c.secure ? ' · Secure' : ''}${c.expires > 0 ? ` · ${t('〜{date}', { date: new Date(c.expires * 1000).toLocaleString(locale()) })}` : ` · ${t('セッション')}`}`,
          remove: () => setCookie({ name: c.name, value: null, domain: c.domain, path: c.path, secure: c.secure }),
          save: (v) => setCookie({ name: c.name, value: v, domain: c.domain, path: c.path, expires: c.expires, httpOnly: c.httpOnly, secure: c.secure }),
        }))
      : view[kind].map((e) => ({
          key: `${kind}:${e.name}`,
          name: e.name,
          value: e.value,
          extra: '',
          remove: () => setStorage(kind, e.name, null),
          save: (v) => setStorage(kind, e.name, v),
        }));

  const add = (name: string, value: string) => (kind === 'cookies' ? setCookie({ name, value }) : kind === 'passkeys' ? Promise.resolve() : setStorage(kind, name, value));

  return (
    <div className="hist stg">
      <details className="stg-section">
        <summary>{t('使いやすさを確かめる')}</summary>
          <div className="stg-audit">
            {auditResult === null && <div className="hist-empty">…</div>}
            {auditResult && auditResult.findings.length === 0 && <div className="hist-empty ok">{t('見つかりませんでした')}</div>}
            {auditResult &&
              Object.entries(auditResult.counts).map(([k, n]) => (
                <div key={k} className="stg-audit-group">
                  <div className="rep-h">
                    <span>
                      {auditResult.labels[k] ?? k} {n}
                    </span>
                  </div>
                  {auditResult.findings
                    .filter((f) => f.kind === k)
                    .map((f, i) => (
                      <button key={i} type="button" className="stg-audit-row" onClick={() => void flash(f.target)}>
                        <span className="hist-text">
                          <span className="hist-main">{f.label}</span>
                          <span className="hist-sub">{f.detail}</span>
                        </span>
                      </button>
                    ))}
                </div>
              ))}
          </div>
        <div className="hist-foot">
          <button type="button" onClick={refresh}>{t('読み直す')}</button>
        </div>
      </details>
      <details className="stg-section">
        <summary>{t('サイトのデータ')}</summary>
      <div className="rep-scope" role="tablist" aria-label={t('種類')}>
        {(
          [
            ['cookies', t('クッキー {n}', { n: view?.cookies.length ?? 0 })],
            ['localStorage', `localStorage ${view?.localStorage.length ?? 0}`],
            ['sessionStorage', `sessionStorage ${view?.sessionStorage.length ?? 0}`],
            ['passkeys', t('パスキー {n}', { n: view?.passkeys.length ?? 0 })],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={kind === id} className={kind === id ? 'on' : ''} onClick={() => setKind(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="rep-body stg-body">
        {view && view.origin && <div className="stg-origin">{view.origin}</div>}
        {kind === 'passkeys' && view && view.passkeys.length === 0 && <div className="hist-empty">{t('ありません')}</div>}
        {kind === 'passkeys' && view && view.passkeys.length > 0 && (
          <table className="mp-dev stg-table">
            <tbody>
              {view.passkeys.map((k) => (
                <tr key={k.id}>
                  <td className="k">
                    {k.userName || k.id.slice(0, 12)}
                    <small>{k.rpId}</small>
                  </td>
                  <td className="a">
                    <button type="button" className="hist-sp-del" aria-label={t('消す')} disabled={busy} onClick={() => void run(deletePasskey(k.id))}>
                      <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {kind !== 'passkeys' && rows.length === 0 && <div className="hist-empty">{view === null ? '…' : t('ありません')}</div>}
        {rows.length > 0 && (
          <table className="mp-dev stg-table">
            <tbody>
              {rows.map((r) => {
                const shown = reveal.has(r.key);
                const ed = editing?.key === r.key;
                return (
                  <tr key={r.key}>
                    <td className="k">
                      {r.name}
                      {r.extra && <small>{r.extra}</small>}
                    </td>
                    <td className="v">
                      {ed ? (
                        <span className="stg-edit">
                          <input
                            type="text"
                            aria-label={t('値')}
                            autoFocus
                            value={editing.value}
                            onChange={(e) => setEditing({ key: r.key, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                void run(r.save(editing.value));
                                setEditing(null);
                              } else if (e.key === 'Escape') setEditing(null);
                            }}
                          />
                          <button type="button" className="primary" onClick={() => { void run(r.save(editing.value)); setEditing(null); }}>
                            {t('保存')}
                          </button>
                          <button type="button" onClick={() => setEditing(null)}>
                            {t('取消')}
                          </button>
                        </span>
                      ) : shown ? (
                        <code>{r.value}</code>
                      ) : (
                        <button className="link" type="button" onClick={() => setReveal((prev) => new Set(prev).add(r.key))} title={t('資格情報を含むことがあるので、押すまで伏せています')}>
                          {t('●●●（{n} 文字）見る', { n: r.value.length })}
                        </button>
                      )}
                    </td>
                    <td className="a">
                      {!ed && (
                        <>
                          <button type="button" disabled={busy} onClick={() => setEditing({ key: r.key, value: r.value })}>
                            {t('変える')}
                          </button>
                          <button type="button" className="hist-sp-del" aria-label={t('消す')} disabled={busy} onClick={() => void run(r.remove())}>
                            <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="hist-foot">
        {adding ? (
          <>
            <input className="hist-mark-input stg-name" type="text" aria-label={t('名前')} placeholder={t('名前')} autoFocus value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} />
            <input
              className="hist-mark-input"
              type="text"
              aria-label={t('値')}
              placeholder={t('値')}
              value={adding.value}
              onChange={(e) => setAdding({ ...adding, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && adding.name.trim()) {
                  void run(add(adding.name.trim(), adding.value));
                  setAdding(null);
                } else if (e.key === 'Escape') setAdding(null);
              }}
            />
            <button type="button" className="primary" disabled={!adding.name.trim()} onClick={() => { void run(add(adding.name.trim(), adding.value)); setAdding(null); }}>
              {t('足す')}
            </button>
            <button type="button" onClick={() => setAdding(null)}>
              {t('取消')}
            </button>
          </>
        ) : (
          <>
            <span className="sp" />
            {kind !== 'passkeys' && (
              <button type="button" disabled={busy || !view?.origin} onClick={() => setAdding({ name: '', value: '' })}>
                {t('足す')}
              </button>
            )}
            <button type="button" onClick={refresh}>
              {t('読み直す')}
            </button>
          </>
        )}
      </div>
      </details>
    </div>
  );
}
