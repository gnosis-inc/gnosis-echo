import { useEffect, useState } from 'react';
import type { ResultsView } from '../../preload/index';
import { t } from './lib/i18n.js';
import { RESULT_KINDS, draftOf, editing, keyOf, placeOf, ready, type ResultsDraft } from './lib/results-form.js';

/**
 * 設定 → 結果の保存先。場所は project.yaml（チームで同じ）、鍵はこの PC だけ。
 * 「つなぐ」を押すと、置いて読めると確かめてから鍵を残す。git で場所だけ届いたときは、送り先を見て鍵を入れるまで送らない。
 */
const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : String(e));

export function ResultsSection({ rowProps }: { rowProps: (id: string, base: string) => Record<string, string> }) {
  const [view, setView] = useState<ResultsView | null>(null);
  const [draft, setDraft] = useState<ResultsDraft>(draftOf(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = (v: ResultsView) => {
    setView(v);
    setDraft(draftOf(v));
  };
  useEffect(() => {
    void window.echo.resultsStatus().then(show, (e: unknown) => setError(message(e)));
  }, []);
  const run = async (fn: () => Promise<ResultsView>) => {
    setBusy(true);
    setError(null);
    try {
      show(await fn());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  if (!view) return error ? <div className="conn-result ng">{error}</div> : null;

  const set = (patch: Partial<ResultsDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const field = (key: keyof ResultsDraft, label: string, o: { placeholder?: string; secret?: boolean } = {}) => (
    <label className="set-row">
      <span className="set-k">{label}</span>
      <input
        className="set-input"
        type={o.secret ? 'password' : 'text'}
        // new-password: ログインで打たない秘密の欄の印（ログイン画面と見分ける）
        autoComplete={o.secret ? 'new-password' : 'off'}
        spellCheck={false}
        value={String(draft[key])}
        placeholder={o.placeholder}
        disabled={busy}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );
  const state = { none: null, waiting: t('この PC では未接続'), moved: t('保存先が変わりました'), ready: t('接続済み') }[view.state];
  return (
    <section>
      <div className="set-rows">
        <div {...rowProps('results.place', 'set-row')}>
          <span className="set-k">{t('保存先')}</span>
          <select aria-label={t('保存先')} value={draft.kind} disabled={busy} onChange={(e) => set({ kind: e.target.value as ResultsDraft['kind'] })}>
            <option value="">{t('なし')}</option>
            {RESULT_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
          {state && <span className={`pill${view.state === 'ready' ? ' passed' : ''}`}>{state}</span>}
        </div>
        {view.where && view.place?.kind !== 'echo' && (
          <div className="set-row">
            <span className="set-k">{t('送り先')}</span>
            <span className="results-where">{view.where}</span>
          </div>
        )}
        {view.unsent.count > 0 && (
          <div className="set-row">
            <span className="set-k">{t('未送信')}</span>
            <span className="pill">{t('{n} 件', { n: view.unsent.count })}</span>
            {view.state === 'ready' && (
              <button disabled={busy} onClick={() => void run(() => window.echo.resultsSend())}>
                {t('送り直す')}
              </button>
            )}
            {view.unsent.error && <span className="conn-result ng">{view.unsent.error}</span>}
          </div>
        )}
        {draft.kind === 'echo' && (
          <div className="set-row">
            <span className="set-k">{t('ワークスペース')}</span>
            {view.workspaces.length || draft.workspace ? (
              <select aria-label={t('ワークスペース')} value={draft.workspace} disabled={busy} onChange={(e) => set({ workspace: e.target.value })}>
                <option value="" />
                {draft.workspace && !view.workspaces.some((w) => w.id === draft.workspace) && <option value={draft.workspace}>{draft.workspace}</option>}
                {view.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="pill">{view.signedIn ? t('個人（チームに入っていません）') : t('サインインしていません')}</span>
            )}
          </div>
        )}
        {(draft.kind === 'gcs' || draft.kind === 's3') && field('bucket', t('バケット'))}
        {draft.kind === 's3' && field('region', t('リージョン'), { placeholder: 'ap-northeast-1' })}
        {draft.kind === 's3' && field('endpoint', t('エンドポイント'), { placeholder: t('任意') })}
        {draft.kind === 'azure' && field('container', t('コンテナの URL'), { placeholder: 'https://<account>.blob.core.windows.net/<container>' })}
        {draft.kind && draft.kind !== 'echo' && field('folder', t('フォルダ'), { placeholder: t('任意') })}
        {draft.kind === 'gcs' && field('json', t('サービスアカウントの鍵'), { secret: true })}
        {draft.kind === 's3' && field('accessKeyId', t('アクセスキー ID'))}
        {draft.kind === 's3' && field('secretAccessKey', t('シークレットアクセスキー'), { secret: true })}
        {draft.kind === 'azure' && field('sas', 'SAS', { secret: true })}
        {draft.kind && (
          <label className="set-row">
            <span className="set-k">{t('写真も送る')}</span>
            <input type="checkbox" checked={draft.photos} disabled={busy} onChange={(e) => (view.place && !editing(draft, view) ? void run(() => window.echo.resultsPhotos(!draft.photos)) : set({ photos: e.target.checked }))} />
          </label>
        )}
        <div className="set-row">
          <span className="set-k" />
          <span className="s-btns">
            {draft.kind ? (
              <button className="primary" disabled={busy || !ready(draft)} onClick={() => void run(() => window.echo.resultsConnect(placeOf(draft), keyOf(draft), draft.photos))}>
                {busy ? t('確かめています…') : t('ここに送る')}
              </button>
            ) : (
              view.state !== 'none' && (
                <button disabled={busy} onClick={() => void run(() => window.echo.resultsClear())}>
                  {t('保存先をやめる')}
                </button>
              )
            )}
            {draft.kind && view.state === 'ready' && (
              <button disabled={busy} onClick={() => void run(() => window.echo.resultsDisconnect())}>
                {t('この PC の接続を外す')}
              </button>
            )}
          </span>
        </div>
      </div>
      {error && <div className="conn-result ng">{error}</div>}
    </section>
  );
}
