import { useEffect, useState } from 'react';
import type { RelationEvidence } from '@gnosis-echo/core';
import type { ReviewRelated, ReviewRelatedDecision, ReviewRelatedRef, ReviewRelatedRow } from '../../main/review/types';
import { ipcErrorMessage } from './lib/attachments';
import { t } from './lib/i18n';

const MARKS_SHOWN = 4;
/** 根拠の印。通る画面はその画面名、部品・API はファイル名。多いときは +N に畳む */
function Marks({ evidence }: { evidence: RelationEvidence[] }) {
  const [open, setOpen] = useState(false);
  const shown = open ? evidence : evidence.slice(0, MARKS_SHOWN);
  const label = (e: RelationEvidence) => e.kind === 'route' ? e.detail : e.kind === 'part' ? `${t('部品')} ${e.detail}` : e.kind === 'api' ? `API ${e.detail}` : t('推定');
  return <>
    {shown.map((e, i) => <span key={i} className={`review-related-why is-${e.kind}`} title={e.kind === 'route' ? t('通る画面') : e.detail}>{label(e)}</span>)}
    {evidence.length > MARKS_SHOWN && !open && <button type="button" className="review-link" onClick={() => setOpen(true)}>+{evidence.length - MARKS_SHOWN}</button>}
  </>;
}

/**
 * 変更カードの右欄「関係する行」。変わった画面を通るテストと根拠。
 * 推定の行は「関係あり / 関係ない」、確認先が未特定のファイルは行に結ぶか「関係ない」、テストが無い変わった画面は「今回は見ない」を人に聞く。
 * 外した・見ないとしたものは「外した N」に畳んで残し、元に戻せる。テストが無いテスト先では何も出さない
 */
export function ReviewRelatedRows({ reference, refreshKey, onScreen, collapsed }: { reference: ReviewRelatedRef; refreshKey?: unknown; onScreen?: (screenId: string) => void; collapsed?: boolean }) {
  const [related, setRelated] = useState<ReviewRelated | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const key = JSON.stringify(reference);
  // 見る先（PR・確認）が替わったら、前の行と下書きを先に消す（取得が返るまで前の PR の行で操作させない）
  useEffect(() => {
    setRelated(null);
    setDrafts({});
  }, [key]);
  useEffect(() => {
    let alive = true;
    setError('');
    void window.echo.reviewRelated(reference).then((value) => { if (alive) setRelated(value); }).catch((e) => { if (alive) setError(ipcErrorMessage(e)); });
    return () => { alive = false; };
  }, [key, refreshKey]);
  const decide = async (decision: ReviewRelatedDecision) => {
    setBusy(true); setError('');
    try { setRelated(await window.echo.reviewRelatedDecide(reference, decision)); }
    catch (e) { setError(ipcErrorMessage(e)); }
    finally { setBusy(false); }
  };
  if (!related || related.items === 0) return error ? <div className="review-related" role="alert"><p>{error}</p></div> : null;
  const sure = related.rows.filter((r) => !r.estimated).length;
  const dismissedCount = related.dismissed.rows.length + related.dismissed.orphans.length + related.dismissed.files.length;
  const row = (r: ReviewRelatedRow, dismissed = false) => <div key={r.item.id} className={`review-related-row${r.estimated ? ' is-estimated' : ''}`}>
    <p><span className="review-related-number">#{r.item.number}</span>{r.item.content}</p>
    <div className="review-related-marks"><Marks evidence={r.evidence} /></div>
    <div className="review-actions">
      {dismissed ? <button type="button" disabled={busy} onClick={() => void decide({ kind: 'row', item: r.item.id, decision: null })}>{t('元に戻す')}</button> : <>
        {onScreen && r.screens[0] && <button type="button" disabled={busy} onClick={() => onScreen(r.screens[0])}>{t('画面を開く')}</button>}
        {r.estimated && <button type="button" disabled={busy} onClick={() => void decide({ kind: 'row', item: r.item.id, decision: 'added' })}>{t('関係あり')}</button>}
        {r.decision === 'added' && <button type="button" disabled={busy} onClick={() => void decide({ kind: 'row', item: r.item.id, decision: null })}>{t('推定に戻す')}</button>}
        <button type="button" disabled={busy} onClick={() => void decide({ kind: 'row', item: r.item.id, decision: 'removed' })}>{r.estimated ? t('関係ない') : t('外す')}</button>
      </>}
    </div>
  </div>;
  const heading = <>{t('関係する行')} · {t('テスト {n} / {total}', { n: sure, total: related.items })}</>;
  const body = <>
    {error && <div role="alert"><p>{error}</p></div>}
    {related.rows.length === 0 && related.orphans.length === 0 && <p className="review-badge">{t('変わった画面を通る行はありません')}</p>}
    {related.rows.map((r) => row(r))}
    {related.unmapped.length > 0 && <section className="review-related-ask">
      <h4>{t('確認先が未特定 {n}', { n: related.unmapped.length })}</h4>
      {related.unmapped.map((file) => <div key={file} className="review-related-unmapped">
        <code>{file}</code>
        <div className="review-actions">
          <select aria-label={t('結ぶ行')} value={drafts[file] ?? ''} disabled={busy} onChange={(e) => setDrafts((d) => ({ ...d, [file]: e.target.value }))}>
            <option value="">{t('結ぶ行')}</option>
            {related.candidates.map((c) => <option key={c.id} value={c.id}>#{c.number} {c.content}</option>)}
          </select>
          <button type="button" disabled={busy || !drafts[file]} onClick={() => void decide({ kind: 'unmapped', file, item: drafts[file] })}>{t('この行に結ぶ')}</button>
          <button type="button" disabled={busy} onClick={() => void decide({ kind: 'unmapped', file, item: 'none' })}>{t('関係ない')}</button>
        </div>
      </div>)}
    </section>}
    {related.orphans.length > 0 && <section className="review-related-ask">
      <h4>{t('テストが無い変わった画面')}</h4>
      {related.orphans.map((o) => <div key={o.id} className="review-related-orphan">
        <strong>{o.name}</strong>
        <div className="review-actions">
          <button type="button" disabled={busy} onClick={() => void decide({ kind: 'orphan', screen: o.id, decision: 'skip' })}>{t('今回は見ない')}</button>
        </div>
      </div>)}
    </section>}
    {dismissedCount > 0 && <details className="review-related-dismissed"><summary>{t('外した {n}', { n: dismissedCount })}</summary>
      {related.dismissed.rows.map((r) => row(r, true))}
      {related.dismissed.files.map((file) => <div key={file} className="review-related-unmapped"><code>{file}</code><div className="review-actions"><button type="button" disabled={busy} onClick={() => void decide({ kind: 'unmapped', file, item: null })}>{t('元に戻す')}</button></div></div>)}
      {related.dismissed.orphans.map((o) => <div key={o.id} className="review-related-orphan"><strong>{o.name}</strong><div className="review-actions"><button type="button" disabled={busy} onClick={() => void decide({ kind: 'orphan', screen: o.id, decision: null })}>{t('元に戻す')}</button></div></div>)}
    </details>}
  </>;
  // 結果の欄では畳む。開くまで中身を描かない（欄の他の入力欄と並ばないように）
  if (collapsed) return <details className="review-related review-targets" aria-label={t('関係する行')} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{heading}</summary>{open && body}</details>;
  return <div className="review-related" aria-label={t('関係する行')}><h3>{heading}</h3>{body}</div>;
}
