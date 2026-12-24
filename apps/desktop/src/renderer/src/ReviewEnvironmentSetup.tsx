import { useEffect, useState } from 'react';
import type { ReviewEnvironment, ReviewPr, ReviewRun } from '../../main/review/types';
import { OriginCheck, useOriginConfirmed } from './OriginCheck';
import { ipcErrorMessage } from './lib/attachments';
import { reviewLabel } from '../../main/review/state';
import { t } from './lib/i18n';

export function ReviewEnvironmentSetup({ url, defaultUrl, account, previous, initialEnvironment, savedUrls, onUrlsChange, disabled, onStart, onBack }: {
  url: string; defaultUrl: string; account: string; previous?: ReviewRun; initialEnvironment?: ReviewEnvironment; disabled: boolean;
  savedUrls: Partial<Record<ReviewEnvironment['kind'], string>>; onUrlsChange: (urls: Record<ReviewEnvironment['kind'], string>) => void;
  onStart: (environment: ReviewEnvironment) => Promise<void>; onBack: () => void;
}) {
  const [pr, setPr] = useState<ReviewPr | null>(previous?.pr ?? null);
  const [kind, setKind] = useState<ReviewEnvironment['kind']>(initialEnvironment?.kind ?? 'local');
  const [urls, setUrls] = useState({ local: 'http://localhost:3000', server: defaultUrl, ...savedUrls, ...(initialEnvironment ? { [initialEnvironment.kind]: initialEnvironment.url } : {}) });
  const [claimedSha, setClaimedSha] = useState(initialEnvironment?.claimedSha ?? '');
  const [permission, setPermission] = useState(false);
  const [error, setError] = useState('');
  const base = urls[kind], confirmed = useOriginConfirmed(base);
  useEffect(() => {
    if (previous) return;
    let alive = true;
    void window.echo.reviewInspect(url).then((value) => { if (alive) setPr(value); }).catch((e) => { if (alive) setError(ipcErrorMessage(e)); });
    return () => { alive = false; };
  }, [url, previous]);
  return <form className="review-setup review-environment-setup" onSubmit={(e) => {
    e.preventDefault(); setError('');
    void (async () => {
      if (!confirmed) { if (!permission) return; await window.echo.confirmOrigin(base); }
      await onStart({ kind, url: base, claimedSha });
    })().catch((e) => setError(ipcErrorMessage(e)));
  }}>
    <h3>{pr ? `${reviewLabel(pr)} · ${pr.title}` : t('PR / MR を取得中')}</h3>
    {error && <p className="review-error" role="alert">{error}</p>}
    {pr && <details><summary>{t('比較する版')}</summary><label>{t('共通祖先')}<input readOnly value={pr.ancestor} /></label><label>{t('変更後の版')}<input readOnly value={pr.head} /></label><label>{t('取り込み先')}<input readOnly value={pr.base} /></label></details>}
    <label>{t('実行先')}<select value={kind} disabled={disabled} onChange={(e) => { setKind(e.target.value as ReviewEnvironment['kind']); setClaimedSha(''); setPermission(false); }}><option value="local">{t('ローカル')}</option><option value="server">{t('サーバー')}</option></select></label>
    <label>{t('実行先 URL')}<input type="url" required disabled={disabled} value={base} onChange={(e) => { const next = { ...urls, [kind]: e.target.value }; setUrls(next); onUrlsChange(next); setClaimedSha(''); setPermission(false); }} /></label>
    <label>{t('配置した版の申告')}<input disabled={disabled} pattern="[a-f0-9]{40}" placeholder={t('40 桁の SHA・不明なら空欄')} value={claimedSha} onChange={(e) => setClaimedSha(e.target.value)} /></label>
    <p role="status">{claimedSha && pr && claimedSha !== pr.head ? t('対象の版と不一致・参考結果') : t('配置された版は未確認・参考結果')}</p>
    <p>{t('アカウント')}: {previous?.automation?.account ?? account}</p>
    {confirmed === false && <OriginCheck url={base} checked={permission} onChange={setPermission} />}
    <div className="review-actions"><button type="submit" className="primary" disabled={disabled || !pr || confirmed === null || (!confirmed && !permission)}>{previous ? t('同じ確認項目で実行') : t('確認項目を開く')}</button><button type="button" disabled={disabled} onClick={onBack}>{t('戻る')}</button></div>
  </form>;
}
