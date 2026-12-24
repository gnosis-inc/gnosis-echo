import { useEffect, useRef, useState } from 'react';
import type { ReviewRange, ReviewRangeRefs, ReviewRangeSummary } from '../../main/review/types';
import { ipcErrorMessage } from './lib/attachments';
import { t } from './lib/i18n';

const kindLabel = (kind: ReviewRange['from']['kind']) => kind === 'tag' ? t('タグ') : kind === 'branch' ? t('ブランチ') : kind === 'date' ? t('日付') : t('コミット');
const short = (sha: string) => sha.slice(0, 7);

/** Pick the previous and the current version, then list every change between them with its PR / MR. */
export function ReviewRangePicker({ disabled, onBack, initialRangeId }: { disabled: boolean; onBack: () => void; /** 左の欄のリリース候補から来た: この保存した範囲をすぐ出す */ initialRangeId?: string }) {
  const [refs, setRefs] = useState<ReviewRangeRefs>({ tags: [], branches: [] });
  const [saved, setSaved] = useState<ReviewRangeSummary[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [range, setRange] = useState<ReviewRange | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const refresh = async () => {
    const n = ++generation.current;
    try {
      const [nextRefs, nextSaved] = await Promise.all([window.echo.reviewRangeRefs(), window.echo.reviewRangeList()]);
      if (n !== generation.current) return;
      setRefs(nextRefs); setSaved(nextSaved);
      if (!from && nextRefs.tags[0]) setFrom(nextRefs.tags[0]);
      if (!to && nextRefs.branches[0]) setTo(nextRefs.branches[0]);
    } catch (e) { if (n === generation.current) setError(ipcErrorMessage(e)); }
  };
  // 版の候補を読んでから、左の欄のリリース候補から来たときはその保存した範囲を出す（続けて走らせ、世代を取り合わない）
  useEffect(() => {
    void (async () => { await refresh(); if (initialRangeId) await act(() => window.echo.reviewRangeRead(initialRangeId)); })();
    return () => { generation.current++; };
  }, []);
  const act = async (work: () => Promise<ReviewRange>) => {
    const n = ++generation.current;
    setLoading(true); setError(''); setRange(null);
    try {
      const next = await work();
      if (n !== generation.current) return;
      setRange(next); setFrom(next.from.input); setTo(next.to.input);
      setSaved(await window.echo.reviewRangeList());
    } catch (e) { if (n === generation.current) setError(ipcErrorMessage(e)); }
    finally { if (n === generation.current) setLoading(false); }
  };
  const busy = disabled || loading;
  const net = range ? new Set(range.files.map((f) => f.path)) : new Set<string>();
  return <div className="review-setup review-range">
    <div className="review-source-heading"><h3>{t('比較範囲')}</h3><button type="button" disabled={busy} onClick={onBack}>{t('PR / MR の一覧へ戻る')}</button></div>
    <form className="review-form-grid" onSubmit={(e) => { e.preventDefault(); void act(() => window.echo.reviewRangeStart(from, to)); }}>
      <label>{t('前回の版')}<input list="review-range-from" required value={from} disabled={busy} onChange={(e) => setFrom(e.target.value)} /></label>
      <datalist id="review-range-from">{refs.tags.map((name) => <option key={`t-${name}`} value={name} />)}{refs.branches.map((name) => <option key={`b-${name}`} value={name} />)}</datalist>
      <label>{t('今回の版')}<input list="review-range-to" required value={to} disabled={busy} onChange={(e) => setTo(e.target.value)} /></label>
      <datalist id="review-range-to">{refs.branches.map((name) => <option key={`b-${name}`} value={name} />)}{refs.tags.map((name) => <option key={`t-${name}`} value={name} />)}</datalist>
      <button className="primary" type="submit" disabled={busy || !from || !to}>{t('範囲を読む')}</button>
    </form>
    {saved.length > 0 && <select className="review-history" aria-label={t('読んだ範囲')} value={range?.id ?? ''} disabled={busy} onChange={(e) => { if (e.target.value) void act(() => window.echo.reviewRangeRead(e.target.value)); }}>
      <option value="" disabled>{t('読んだ範囲')}</option>
      {saved.map((s) => <option key={s.id} value={s.id}>{s.from.input} → {s.to.input} · {short(s.to.sha)} · {new Date(s.at).toLocaleString()}{s.superseded ? ` · ${t('版が進んだ')}` : ''}</option>)}
    </select>}
    {loading && <p role="status">{t('git の履歴を読んでいます')}</p>}
    {error && <p className="review-error" role="alert">{error}</p>}
    {range && <section className="review-range-result" aria-label={t('比較範囲')}>
      {range.superseded && <div className="review-notice">{t('この範囲を読んだ後に今回の版が進みました')} · {short(range.superseded.sha)}</div>}
      <div className="review-pr-info">
        <span>{t('前回の版')}: {range.from.input} <code>{short(range.from.sha)}</code> · {kindLabel(range.from.kind)}</span>
        <span>{t('今回の版')}: {range.to.input} <code>{short(range.to.sha)}</code> · {kindLabel(range.to.kind)}{range.to.kind === 'branch' ? ` · ${t('読んだ時点に固定')}` : ''}</span>
        {range.ancestor !== range.from.sha && <span>{t('共通祖先')}: <code>{short(range.ancestor)}</code></span>}
        <span>{t('変更')}: {range.changes.length} · {t('正味の変更ファイル')}: {range.files.length}</span>
      </div>
      {range.changes.length === 0 && <p className="review-empty">{t('この範囲に変更はありません')}</p>}
      {range.changes.length > 0 && <ol className="review-range-changes">{range.changes.map((change) => {
        const cancelled = Boolean(change.revertedBy) || (change.reverts !== undefined && range.changes.some((c) => c.revertedBy === change.sha));
        const outside = !change.empty && !cancelled && change.files.every((f) => !net.has(f.path));
        return <li key={change.sha} className={cancelled ? 'review-range-cancelled' : ''}>
          <div className="review-candidate-title">
            {change.pr ? <button type="button" className="review-link" disabled={disabled} onClick={() => void window.echo.reviewRangeOpen(range.id, change.sha).catch((e) => setError(ipcErrorMessage(e)))}>{change.pr.provider === 'gitlab' ? '!' : '#'}{change.pr.number}</button> : <span className="review-badge">{t('PR / MR なし')}</span>}
            <strong>{change.subject}</strong>
          </div>
          <div className="review-range-meta">
            <code>{short(change.sha)}</code>
            <time dateTime={change.at}>{new Date(change.at).toLocaleString()}</time>
            <span>{t('変更ファイル')}: {change.files.length}</span>
            {change.empty && <span className="review-badge">{t('空差分')}</span>}
            {change.revertedBy && <span className="review-badge">{t('取り消された')} · {short(change.revertedBy)}</span>}
            {change.reverts && <span className="review-badge">{t('取り消し')} · {short(change.reverts)}</span>}
            {outside && <span className="review-badge">{t('正味の差分に残らない')}</span>}
          </div>
        </li>;
      })}</ol>}
    </section>}
  </div>;
}
