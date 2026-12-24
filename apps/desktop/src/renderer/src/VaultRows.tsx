import { useEffect, useState } from 'react';
import type { SyncStatus } from '../../main/app/account-sync';
import type { CiEntry, VaultAction, VaultDevice } from '../../main/app/vault';
import type { AiConnectionView } from '@gnosis-echo/ai';
import { t } from './lib/i18n.js';

/**
 * 設定 → サインイン の、秘密の共有（API キーで使う AI の接続・保存したログイン・認証アプリの鍵・共通のセッション）と端末の承認。
 * 端末を足すときは両方の画面に同じ 6 桁が出る。共有している端末と新しい端末の両方で「同じ番号」を押す。
 */

/** 開いている間に見に行く間隔（ほかの端末が足されたらすぐ出す） */
const POLL_MS = 5000;

const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export function VaultRows({
  sync,
  setSync,
  flash,
  project,
}: {
  sync: SyncStatus;
  setSync: (s: SyncStatus) => void;
  flash: (id: string, base: string) => Record<string, string>;
  /** CI の鍵を作るテスト先（いま開いているもの） */
  project: { path: string; name: string } | null;
}) {
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [copied, setCopied] = useState(false);
  // CI の鍵を作る欄: 開いているか・入れる AI の接続・テストの秘密
  const [ciForm, setCiForm] = useState(false);
  const [ciAi, setCiAi] = useState<string[]>([]);
  const [ciSecrets, setCiSecrets] = useState(true);
  const [conns, setConns] = useState<AiConnectionView[]>([]);
  const [confirmCi, setConfirmCi] = useState<string | null>(null);
  const v = sync.vault;
  const secrets = v?.secrets;
  // 入/切は保存した設定から（OS の鍵をまだ開いていない間も、入れたことが分かるように）
  const on = Object.keys(secrets ?? {}).length > 0;

  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => void window.echo.syncNow(), POLL_MS);
    return () => clearInterval(timer);
  }, [on]);

  const act = (a: VaultAction) => {
    setBusy(true);
    void window.echo
      .vaultAction(a)
      .then((s) => s && setSync(s))
      .finally(() => setBusy(false));
  };

  const device = (d: VaultDevice) => (
    <div key={d.id} className="set-row vault-device">
      <span className="set-k">{d.me ? t('{name}（この端末）', { name: d.name || t('名前の無い端末') }) : d.name || t('名前の無い端末')}</span>
      <span className="set-v">
        {d.code && <span className="vault-code">{spaced(d.code)}</span>}
        {d.state === 'ok' && !d.me && d.by && <span className="signin-email">{t('承認: {name}', { name: d.by })}</span>}
        {d.state === 'new' && t('承認を待っています')}
        {d.state === 'offered' && t('相手の画面に番号が出るのを待っています')}
        {d.state === 'approved' && t('相手の画面で「同じ番号」を待っています')}
      </span>
      <span className="ai-conn-actions">
        {d.state === 'new' && (
          <button className="primary" disabled={busy} onClick={() => act({ type: 'start', id: d.id })}>
            {t('承認を始める')}
          </button>
        )}
        {d.state === 'compare' && (
          <button className="primary" disabled={busy} onClick={() => act({ type: 'approve', id: d.id, pub: d.pub })}>
            {t('同じ番号なので承認')}
          </button>
        )}
        {(d.state === 'new' || d.state === 'offered' || d.state === 'compare') && d.commit && (
          <button disabled={busy} onClick={() => act({ type: 'deny', id: d.id, commit: d.commit! })}>
            {t('断る')}
          </button>
        )}
        {(d.state === 'ok' || d.state === 'approved') && !d.me && (
          <button
            className={confirmRevoke === d.id ? 'danger' : ''}
            disabled={busy}
            onClick={() => {
              if (confirmRevoke !== d.id) return setConfirmRevoke(d.id);
              setConfirmRevoke(null);
              act({ type: 'revoke', id: d.id });
            }}
          >
            {confirmRevoke === d.id ? t('もう一度押すと外す') : t('外す')}
          </button>
        )}
      </span>
    </div>
  );

  const ciRow = (c: CiEntry) => (
    <div key={c.box} className="set-row vault-device">
      <span className="set-k">{c.name}</span>
      <span className="set-v">
        {c.target}
        {c.kinds.ai.length > 0 && <span className="pill">AI</span>}
        {c.kinds.secrets && <span className="pill">{t('テストの秘密')}</span>}
      </span>
      <span className="ai-conn-actions">
        <button
          className={confirmCi === c.box ? 'danger' : ''}
          disabled={busy}
          onClick={() => {
            if (confirmCi !== c.box) return setConfirmCi(c.box);
            setConfirmCi(null);
            act({ type: 'ci-revoke', box: c.box });
          }}
        >
          {confirmCi === c.box ? t('もう一度押すと外す') : t('外す')}
        </button>
      </span>
    </div>
  );

  return (
    <>
      {(
        [
          ['ai', t('API キーで使う AI の接続を共有')],
          ['logins', t('保存したログインを共有')],
          ['totp', t('認証アプリの鍵を共有')],
          ['sessions', t('共通のセッションのログイン状態を共有')],
          ['passkeys', t('パスキーを共有')],
        ] as const
      ).map(([kind, label]) => (
        <div key={kind} {...flash(kind === 'ai' ? 'signin.secrets' : `signin.secrets.${kind}`, 'set-row')}>
          <label className="privacy-toggle set-toggle">
            <input
              type="checkbox"
              checked={!!secrets?.[kind]}
              disabled={busy}
              onChange={(e) => {
                setBusy(true);
                void window.echo
                  .setSyncSecret(kind, e.target.checked)
                  .then((s) => s && setSync(s))
                  .finally(() => setBusy(false));
              }}
            />
            <span className="set-toggle-text">
              <span className="set-name">{label}</span>
            </span>
          </label>
        </div>
      ))}
      {on && (v?.state === 'unavailable' || v?.state === 'waiting' || v?.error) && (
        <div className="set-row vault-device">
          <span className="set-v">
            {v?.state === 'unavailable' && <span className="pill">{t('この端末では秘密を暗号化して置けません')}</span>}
            {v?.state === 'waiting' && t('共有している端末の 設定 → アカウント で承認を待っています')}
            {v?.error && <span className="pill vault-error">{v.error}</span>}
          </span>
          {(v?.state === 'waiting' || v?.stuck) && (
            <span className="ai-conn-actions">
              {v.state === 'waiting' ? (
                <button disabled={busy} onClick={() => act({ type: 'confirm', ok: false })}>
                  {t('やり直す')}
                </button>
              ) : (
                <button disabled={busy} onClick={() => act({ type: 'reset' })}>
                  {t('承認からやり直す')}
                </button>
              )}
              {v.state === 'waiting' && v.alone && (
              <button
                className={confirmRebuild ? 'danger' : ''}
                disabled={busy}
                onClick={() => {
                  if (!confirmRebuild) return setConfirmRebuild(true);
                  setConfirmRebuild(false);
                  act({ type: 'rebuild' });
                }}
              >
                {confirmRebuild ? t('もう一度押すと作り直す') : t('共有を作り直す')}
              </button>
              )}
            </span>
          )}
        </div>
      )}
      {v?.state === 'confirm' && v.code && (
        <div className="set-row vault-device">
          <span className="set-k">{v.from ? t('「{name}」と見比べる', { name: v.from }) : t('この端末を足す')}</span>
          <span className="set-v">
            <span className="vault-code">{spaced(v.code)}</span>
            {v.confirmed && t('承認を待っています')}
          </span>
          <span className="ai-conn-actions">
            {!v.confirmed && (
              <button className="primary" disabled={busy} onClick={() => act({ type: 'confirm', ok: true })}>
                {t('同じ番号')}
              </button>
            )}
            <button disabled={busy} onClick={() => act({ type: 'confirm', ok: false })}>
              {v.confirmed ? t('やり直す') : t('違う番号')}
            </button>
          </span>
        </div>
      )}
      {v?.revoked !== undefined && (
        <div className="set-row">
          <span className="pill">{t('「{name}」を外しました。その端末が受け取ったキーとログインは使えるままです', { name: v.revoked })}</span>
        </div>
      )}
      {v?.state === 'ready' && v.devices?.map(device)}
      {(v?.state === 'ready' || v?.state === 'off') && (
        <>
          {v.state === 'ready' && v.ci?.map(ciRow)}
          {v.state === 'ready' && v.ciKey && (
            <div className="set-row vault-device">
              <span className="set-k">{t('「{name}」の echo の鍵', { name: v.ciKey.name })}</span>
              <span className="set-v">
                <code className="vault-ci-key">{v.ciKey.key}</code>
              </span>
              <span className="ai-conn-actions">
                <button className="primary" onClick={() => void navigator.clipboard.writeText(v.ciKey!.key).then(() => setCopied(true))}>
                  {copied ? t('写しました') : t('写す')}
                </button>
              </span>
            </div>
          )}
          {ciForm ? (
            <div className="set-row vault-device vault-ci-form">
              <span className="set-k">{t('CI の鍵')}</span>
              <span className="set-v vault-ci-choices">
                <span className="pill">{project ? project.name : t('テスト先を開いていません')}</span>
                {conns.map((c) => (
                  <label key={c.id} className="privacy-toggle">
                    <input type="checkbox" checked={ciAi.includes(c.id)} onChange={(e) => setCiAi((xs) => (e.target.checked ? [...xs, c.id] : xs.filter((x) => x !== c.id)))} />
                    <span>{c.label}</span>
                  </label>
                ))}
                <label className="privacy-toggle">
                  <input type="checkbox" checked={ciSecrets} onChange={(e) => setCiSecrets(e.target.checked)} />
                  <span>{t('テストの秘密')}</span>
                </label>
              </span>
              <span className="ai-conn-actions">
                <button
                  className="primary"
                  disabled={busy || !project || (!ciAi.length && !ciSecrets)}
                  onClick={() => {
                    if (!project) return;
                    setCopied(false);
                    setCiForm(false);
                    const n = (v?.ci ?? []).filter((c) => c.target === project.name).length;
                    act({ type: 'ci', name: n ? `CI ${n + 1}` : 'CI', target: project.path, kinds: { ai: ciAi, secrets: ciSecrets } });
                  }}
                >
                  {t('作る')}
                </button>
                <button disabled={busy} onClick={() => setCiForm(false)}>
                  {t('やめる')}
                </button>
              </span>
            </div>
          ) : (
            <div className="set-row vault-device">
              <span className="set-k">{t('CI の鍵')}</span>
              <span className="set-v">GNOSIS_ECHO_KEY</span>
              <span className="ai-conn-actions">
                <button
                  disabled={busy}
                  onClick={() => {
                    void window.echo.aiConnections().then((list) => {
                      const usable = list.filter((c) => c.kind !== 'chatgpt' && c.kind !== 'echo' && c.hasKey);
                      setConns(usable);
                      // 既定が箱に入れられない接続（echo の AI・ChatGPT プラン）なら、入れられるものの先頭を選んでおく
                      const def = usable.filter((c) => c.isDefault);
                      setCiAi((def.length ? def : usable.slice(0, 1)).map((c) => c.id));
                    });
                    setCiForm(true);
                  }}
                >
                  {t('CI の鍵を作る')}
                </button>
              </span>
            </div>
          )}
        </>
      )}
    </>
  );
}
