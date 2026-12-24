import { useEffect, useRef, useState } from 'react';
import type { ReviewCandidatePage } from '../../main/review/types';
import { ipcErrorMessage } from './lib/attachments';
import { t } from './lib/i18n';

export function ReviewSourcePicker({ disabled, initialUrl, onStart, onManual, onRange, asChange = false }: {
  /** 押すと変更として足す（実行先は選ばない） */
  asChange?: boolean;
  disabled: boolean; initialUrl: string; onStart: (url: string, state?: 'open' | 'merged') => void; onManual: () => void; onRange: () => void;
}) {
  const [state, setState] = useState<'open' | 'merged'>('open');
  const [list, setList] = useState<ReviewCandidatePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [failedPage, setFailedPage] = useState(0);
  const [url, setUrl] = useState(initialUrl);
  const [branch, setBranch] = useState('');
  const [author, setAuthor] = useState('');
  const [text, setText] = useState('');
  const [applied, setApplied] = useState<{ author: string; text: string }>({ author: '', text: '' });
  const generation = useRef(0);
  const refresh = async (page = 1, targetBranch?: string | null, filter = applied) => {
    const n = ++generation.current;
    setLoading(true); setError(''); setFailedPage(0);
    if (page === 1) setList(null);
    try {
      const next = await window.echo.reviewCandidates(page, state, targetBranch, filter);
      if (n === generation.current) {
        setBranch(next.targetBranch);
        setList((previous) => page > 1 && previous?.repository.url === next.repository.url && previous.targetBranch === next.targetBranch ? { ...next, items: [...previous.items, ...next.items.filter((item) => !previous.items.some((old) => old.url === item.url))] } : next);
      }
    } catch (e) { if (n === generation.current) { setError(ipcErrorMessage(e)); setFailedPage(page); } }
    finally { if (n === generation.current) setLoading(false); }
  };
  useEffect(() => { void refresh(); return () => { generation.current++; }; }, [state]);
  return <div className="review-setup">
    <div className="review-source-heading"><label>{t('PR / MR')}<select aria-label={t('PR / MR の状態')} value={state} disabled={disabled} onChange={(e) => { if (e.target.value !== state) { setList(null); setState(e.target.value as 'open' | 'merged'); } }}><option value="open">{t('未マージ')}</option><option value="merged">{t('マージ済み')}</option></select></label><button type="button" disabled={loading || disabled} onClick={() => void refresh(1, branch || undefined)}>{t('一覧を更新')}</button></div>
    <form className="review-branch" onSubmit={(e) => { e.preventDefault(); void refresh(1, branch); }}>
      <label>{t('マージ先ブランチ')}<input type="text" required maxLength={255} value={branch} disabled={loading || disabled} onChange={(e) => setBranch(e.target.value)} placeholder="release" autoCapitalize="none" spellCheck={false} /></label>
      <button type="submit" disabled={loading || disabled || !branch || branch === list?.targetBranch}>{t('適用')}</button>
      <button type="button" disabled={loading || disabled} onClick={() => void refresh(1, null)}>{t('既定に戻す')}</button>
    </form>
    <form className="review-filter" onSubmit={(e) => { e.preventDefault(); const next = { author: author.trim(), text: text.trim() }; setApplied(next); void refresh(1, branch || undefined, next); }}>
      <label>{t('作成者')}<input type="text" maxLength={100} value={author} disabled={loading || disabled} onChange={(e) => setAuthor(e.target.value)} placeholder="username" autoCapitalize="none" spellCheck={false} /></label>
      <label>{t('題で探す')}<input type="search" maxLength={100} value={text} disabled={loading || disabled} onChange={(e) => setText(e.target.value)} /></label>
      <button type="submit" disabled={loading || disabled}>{t('絞り込む')}</button>
      <button type="button" disabled={loading || disabled || (!author && !text && !applied.author && !applied.text)} onClick={() => { const none = { author: '', text: '' }; setAuthor(''); setText(''); setApplied(none); void refresh(1, branch || undefined, none); }}>{t('絞り込みを解除')}</button>
    </form>
    {list && <div className="review-source">{list.repository.host} / {list.repository.repo}</div>}
    {loading && <p role="status">{t('PR / MR を取得中')}</p>}
    {error && <p className="review-error" role="alert">{error}</p>}
    {!loading && !error && list?.items.length === 0 && <p>{list.hasMore ? t('このページに対象の PR / MR はありません。続きを読み込めます') : state === 'open' ? applied.author || applied.text ? t('条件に合う PR / MR はありません') : t('未マージの PR / MR はありません') : applied.author || applied.text ? t('条件に合う PR / MR はありません') : t('マージ済みの PR / MR はありません')}</p>}
    {list && list.items.length > 0 && <div className="review-candidates">{list.items.map((item) => <button type="button" key={item.url} disabled={disabled || loading || failedPage === 1 || branch !== list.targetBranch} onClick={() => onStart(item.url, item.state === 'merged' ? 'merged' : 'open')}>
      <span className="review-candidate-title"><strong>{list.repository.provider === 'gitlab' ? '!' : '#'}{item.number} · {item.title}</strong><span>{asChange ? t('変更として足す') : item.state === 'merged' ? t('確認項目を開く') : t('実行先を選ぶ')}</span></span>
      <span>{item.state === 'merged' ? t('マージ済み') : item.draft ? t('下書き') : t('未マージ')}{item.author ? ` · ${item.author}` : ''} · {item.source ? `${item.source} → ` : '→ '}{item.target}</span>
      <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString()}</time>
    </button>)}</div>}
    {list?.hasMore && <button type="button" disabled={loading || disabled || branch !== list.targetBranch} onClick={() => void refresh(list.page + 1, list.targetBranch, applied)}>{t('さらに読み込む')}</button>}
    <details><summary>{t('URL で指定')}</summary><form onSubmit={(e) => { e.preventDefault(); onStart(url); }}>
      <label>{t('PR / MR の URL')}<input type="url" required value={url} placeholder="https://…/merge_requests/123" onChange={(e) => setUrl(e.target.value)} /></label>
      <button className="primary" type="submit" disabled={disabled || !url}>{asChange ? t('変更として足す') : t('実行先を選ぶ')}</button>
    </form></details>
    <div className="review-actions"><button className="review-manual" type="button" disabled={disabled} onClick={onRange}>{t('比較範囲から見る')}</button><button className="review-manual" type="button" disabled={disabled} onClick={onManual}>{t('手動で条件を指定')}</button></div>
  </div>;
}
