import { useEffect, useRef, useState } from 'react';
import type { ReviewCheckCandidate, ReviewCheckItem, ReviewCheckKind, ReviewCheckOutcome, ReviewChecklist as Checklist, ReviewEnvironment } from '../../main/review/types';
import type { BrowserState } from '../../main/browser/browser-host';
import { ipcErrorMessage } from './lib/attachments';
import { reviewLabel } from '../../main/review/state';
import { t } from './lib/i18n';

type Draft = { kind: ReviewCheckKind; action: string; expected: string; screen: string; origin: ReviewCheckItem['origin']; basis?: string };
type Outcome = { state: ReviewCheckOutcome; note: string };
type Drafts = { edits: Record<string, Draft>; outcomes: Record<string, Outcome> };
const kindLabel = (kind: ReviewCheckKind) => kind === 'change' ? t('変える動作') : t('残す動作');
const outcomeLabel = (state: ReviewCheckOutcome) => ({ expected: t('期待どおり'), different: t('期待と異なる'), blocked: t('確認できなかった') })[state];
const originLabel = (origin: ReviewCheckItem['origin']) => ({ manual: t('手入力'), body: t('PR 本文'), ai: t('AI の候補から採用') })[origin];
const emptyDrafts = (): Drafts => ({ edits: {}, outcomes: {} });
// 左の別画面へ行って戻っても消えないもの（削除の取り消しと、閉じた「前の手順」）。下書きは再起動後も残す localStorage
const deletedMemory = new Map<string, Array<{ item: ReviewCheckItem; draft?: Draft }>>();
const dismissedPrevious = new Set<string>();

export function ReviewChecklist({ project, url, environment, browserState, onEnvironment, onHighlights, onGuide, visible = true, onVerify }: {
  visible?: boolean; onGuide: () => void; project: string; url: string; environment?: ReviewEnvironment; browserState: BrowserState | null;
  onEnvironment: () => void; onHighlights: () => void; onVerify: () => void;
}) {
  const [list, setList] = useState<Checklist | null>(null);
  const [loadError, setLoadError] = useState('');
  const [openError, setOpenError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [items, setItems] = useState<ReviewCheckItem[]>([]);
  const [candidates, setCandidates] = useState<ReviewCheckCandidate[] | null>(null);
  const [drafts, setDrafts] = useState<Drafts>(emptyDrafts);
  const [hasStoredDraft, setHasStoredDraft] = useState(false);
  const [deleted, setDeleted] = useState<Array<{ item: ReviewCheckItem; draft?: Draft }>>([]);
  const [saveError, setSaveError] = useState('');
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState('');
  const [previousHidden, setPreviousHidden] = useState(false);
  const loaded = useRef(false);
  const draftKey = list ? `echo.review.draft:${JSON.stringify([project, list.pr.url, list.key.head, list.key.account])}` : '';
  // PR 用のタブは左の一覧で選んだときに開く（ここでは開き直さない。人が確かめている途中のページを動かさない）
  useEffect(() => {
    let alive = true;
    loaded.current = false; setList(null); setLoadError('');
    void window.echo.reviewChecklist(url, environment).then(value => {
      if (!alive) return;
      const key = `echo.review.draft:${JSON.stringify([project, value.pr.url, value.key.head, value.key.account])}`;
      let stored = emptyDrafts();
      try { stored = { ...stored, ...JSON.parse(localStorage.getItem(key) ?? '{}') as Drafts }; } catch { /* 壊れた下書きは捨てる */ }
      setList(value); setItems(value.items); setCandidates(value.candidates); setDrafts(stored);
      setHasStoredDraft(Object.keys(stored.edits).length + Object.keys(stored.outcomes).length > 0);
      setDeleted(deletedMemory.get(key) ?? []); setPreviousHidden(dismissedPrevious.has(key)); loaded.current = true;
    }).catch(e => { if (alive) setLoadError(ipcErrorMessage(e)); });
    return () => { alive = false; };
  }, [url, environment, attempt, browserState?.account, project]);
  useEffect(() => {
    if (!loaded.current || !draftKey) return;
    if (Object.keys(drafts.edits).length + Object.keys(drafts.outcomes).length) localStorage.setItem(draftKey, JSON.stringify(drafts));
    else { localStorage.removeItem(draftKey); setHasStoredDraft(false); }
  }, [drafts, draftKey]);
  useEffect(() => { if (draftKey) deletedMemory.set(draftKey, deleted); }, [deleted, draftKey]);

  const persist = async (next: ReviewCheckItem[], change: { candidates?: ReviewCheckCandidate[] | null } = {}, after?: () => void) => {
    if (!list) return;
    setSaving(true); setSaveError(''); setRetry(null);
    try {
      const saved = await window.echo.reviewChecklistSave(list.pr.url, list.key, { items: next, ...change });
      setItems(saved); if (change.candidates !== undefined) setCandidates(change.candidates); after?.();
    } catch (e) { setSaveError(ipcErrorMessage(e)); setRetry(() => () => void persist(next, change, after)); }
    finally { setSaving(false); }
  };
  const edit = (id: string, patch: Partial<Draft> | null) => setDrafts(d => {
    const edits = { ...d.edits };
    if (patch === null) delete edits[id]; else edits[id] = { ...(edits[id] ?? { kind: 'change', action: '', expected: '', screen: '', origin: 'manual' }), ...patch };
    return { ...d, edits };
  });
  const outcome = (id: string, patch: Partial<Outcome> | null) => setDrafts(d => {
    const outcomes = { ...d.outcomes };
    if (patch === null) delete outcomes[id]; else outcomes[id] = { ...(outcomes[id] ?? { state: 'expected', note: '' }), ...patch };
    return { ...d, outcomes };
  });
  const saveDraft = (id: string) => {
    const draft = drafts.edits[id];
    if (!draft?.action.trim()) { setSaveError(t('確認する操作を入力してください')); return; }
    const old = items.find(x => x.id === id);
    const item: ReviewCheckItem = { id: old?.id ?? crypto.randomUUID(), kind: draft.kind, action: draft.action, expected: draft.expected, screen: draft.screen, origin: old?.origin ?? draft.origin, ...(old?.basis ?? draft.basis ? { basis: old?.basis ?? draft.basis } : {}), at: new Date().toISOString() };
    void persist(old ? items.map(x => x.id === id ? item : x) : [...items, item], {}, () => edit(id, null));
  };
  const remove = (item: ReviewCheckItem) => {
    const draft = drafts.edits[item.id];
    void persist(items.filter(x => x.id !== item.id), {}, () => { setDeleted(d => [...d, { item, draft }]); edit(item.id, null); });
  };
  const restore = (entry: { item: ReviewCheckItem; draft?: Draft }) => void persist([...items, entry.item], {}, () => {
    setDeleted(d => d.filter(x => x.item.id !== entry.item.id)); if (entry.draft) edit(entry.item.id, entry.draft);
  });
  const addStep = (step: string) => {
    const item: ReviewCheckItem = { id: crypto.randomUUID(), kind: 'change', action: step, expected: '', screen: '', origin: 'body', basis: step, at: new Date().toISOString() };
    void persist([...items, item], {}, () => edit(item.id, { ...item }));
  };
  const adopt = (c: ReviewCheckCandidate) => {
    const item: ReviewCheckItem = { id: crypto.randomUUID(), kind: c.kind, action: c.action, expected: c.expected, screen: c.screen, origin: 'ai', basis: [c.basis, c.file, c.quote].filter(Boolean).join('\n'), at: new Date().toISOString() };
    void persist([...items, item], { candidates: (candidates ?? []).filter(x => x.id !== c.id) });
  };
  const suggest = async () => {
    if (!list) return;
    setSuggesting(true); setSuggestError('');
    try { setCandidates(await window.echo.reviewChecklistSuggest(list.pr.url, list.key, items, environment)); }
    catch (e) { setSuggestError(ipcErrorMessage(e)); }
    finally { setSuggesting(false); }
  };
  const record = async (id: string) => {
    if (!list) return;
    const draft = drafts.outcomes[id] ?? { state: 'expected' as const, note: '' };
    setSaving(true); setSaveError(''); setRetry(null);
    try {
      const result = await window.echo.reviewChecklistResult(list.pr.url, list.key, list.environment, id, draft.state, draft.note);
      setList(l => l && { ...l, results: [...l.results, result] }); outcome(id, null);
    } catch (e) { setSaveError(ipcErrorMessage(e)); setRetry(() => () => void record(id)); }
    finally { setSaving(false); }
  };

  const currentUrl = (() => { try { return browserState?.url ? new URL(browserState.url) : null; } catch { return null; } })();
  const login = Boolean(browserState?.autoLogin || browserState?.passkey || /\/(login|signin|sign-in)(\/|$)/i.test(currentUrl?.pathname ?? ''));
  const outside = Boolean(environment && currentUrl && currentUrl.origin !== new URL(environment.url).origin);
  const empty = list && !list.steps.length && !items.length && !candidates?.length && !(list.previous && !previousHidden) && !drafts.edits.new;
  const editor = (id: string, draft: Draft) => <form className="review-check-edit" onSubmit={e => { e.preventDefault(); saveDraft(id); }}>
    <label>{t('種類')}<select aria-label={t('種類')} value={draft.kind} onChange={e => edit(id, { kind: e.target.value as ReviewCheckKind })}><option value="change">{t('変える動作')}</option><option value="keep">{t('残す動作')}</option></select></label>
    <label>{t('確認する操作')}<textarea aria-label={t('確認する操作')} required value={draft.action} onChange={e => edit(id, { action: e.target.value })} /></label>
    <label>{t('期待する結果')}<textarea aria-label={t('期待する結果')} value={draft.expected} onChange={e => edit(id, { expected: e.target.value })} /></label>
    <label>{t('画面')}<input aria-label={t('画面')} value={draft.screen} placeholder={t('画面不明')} onChange={e => edit(id, { screen: e.target.value })} /></label>
    <div className="review-actions"><button type="submit" className="primary" disabled={saving}>{t('項目を保存')}</button><button type="button" onClick={() => edit(id, null)}>{t('編集をやめる')}</button>{items.some(x => x.id === id) && <button type="button" disabled={saving} onClick={() => remove(items.find(x => x.id === id)!)}>{t('削除')}</button>}</div>
  </form>;
  const row = (item: ReviewCheckItem) => {
    const draft = drafts.edits[item.id], last = list?.results.filter(r => r.item === item.id).at(-1), pending = drafts.outcomes[item.id];
    return <article key={item.id} className="review-check-item">
      {draft ? editor(item.id, draft) : <>
        <strong>{item.action}</strong>
        {item.expected ? <p>{item.expected}</p> : <span className="review-badge">{t('期待結果が未記入')}</span>}
        <span className="review-badge">{item.screen || t('画面不明')} · {originLabel(item.origin)}</span>
        {item.basis && <details><summary>{t('根拠')}</summary><pre>{item.basis}</pre></details>}
        <div className="review-actions"><button type="button" onClick={() => edit(item.id, { kind: item.kind, action: item.action, expected: item.expected, screen: item.screen, origin: item.origin, basis: item.basis })}>{t('編集')}</button><button type="button" disabled={saving} onClick={() => remove(item)}>{t('削除')}</button></div>
      </>}
      {last && <p className={`review-check-result is-${last.state}`} role="status"><strong>{outcomeLabel(last.state)}</strong>{last.note && ` · ${last.note}`} · <time>{new Date(last.at).toLocaleString()}</time></p>}
      <form className="review-check-record" onSubmit={e => { e.preventDefault(); void record(item.id); }}>
        <label>{t('確認の結果')}<select aria-label={t('確認の結果')} value={pending?.state ?? 'expected'} onChange={e => outcome(item.id, { state: e.target.value as ReviewCheckOutcome })}>{(['expected', 'different', 'blocked'] as const).map(s => <option key={s} value={s}>{outcomeLabel(s)}</option>)}</select></label>
        <label>{t('メモ')}<textarea aria-label={t('メモ')} value={pending?.note ?? ''} onChange={e => outcome(item.id, { note: e.target.value })} /></label>
        <button type="submit" disabled={saving}>{t('結果を記録')}</button>
      </form>
    </article>;
  };
  return <section className="review-workspace review-checklist review-docked" aria-label={t('確認項目')} hidden={!visible}>
    <header className="review-header">
      <strong className="review-title">{list ? `${reviewLabel(list.pr)} · ${list.pr.title}` : t('確認項目')}</strong>
      <button type="button" disabled={!list} onClick={onVerify}>{t('AI に動作確認を任せる')}</button>
    </header>
    {environment && <div className="review-notice review-environment-status"><span>{environment.kind === 'local' ? t('ローカル') : t('サーバー')} · {environment.url}</span><span>{environment.claimedSha && list && environment.claimedSha !== list.pr.head ? t('対象の版と不一致・参考結果') : t('配置された版は未確認・参考結果')}</span><button type="button" onClick={onEnvironment}>{t('実行先を変更')}</button></div>}
    <div className="review-body">
      <div className="review-change-notes">
        <button type="button" onClick={onGuide}>{t('確認手順（CLI連携）')}</button>
        <button type="button" onClick={onHighlights}>{t('変更箇所を強調')}</button>
        {openError && <div role="alert"><p>{openError}</p><button type="button" onClick={() => { setOpenError(''); void window.echo.reviewChecklistOpen(url, environment).catch(e => setOpenError(ipcErrorMessage(e))); }}>{t('実行先を開き直す')}</button></div>}
        {(login || outside) && <p role="status">{login ? t('ログイン待ち') : t('選択した実行先の画面待ち')}</p>}
        {loadError && <div role="alert"><p>{loadError}</p><button type="button" onClick={() => setAttempt(n => n + 1)}>{t('再取得')}</button></div>}
        {!list && !loadError && <p role="status">{t('変更内容を取得中')}</p>}
        {saveError && <div className="review-check-error" role="alert"><p>{saveError}</p>{retry && <button type="button" disabled={saving} onClick={retry}>{t('もう一度保存')}</button>}</div>}
        {hasStoredDraft && <p className="review-draft-status" role="status"><span>{t('下書きあり')}</span><button type="button" onClick={() => { setDrafts(emptyDrafts()); setHasStoredDraft(false); }}>{t('下書きを破棄')}</button></p>}
        {list?.previous && !items.length && !previousHidden && <div className="review-notice" role="status">
          <p>{t('前の手順 {n} 件', { n: list.previous.items.length })} · {list.previous.differs.map(k => ({ head: t('版が違う'), body: t('本文が違う'), account: t('アカウントが違う') })[k]).join(' · ')}</p>
          <div className="review-actions"><button type="button" disabled={saving} onClick={() => void persist(list.previous!.items.map(x => ({ ...x, at: new Date().toISOString() })))}>{t('この手順を使う')}</button><button type="button" onClick={() => { dismissedPrevious.add(draftKey); setPreviousHidden(true); }}>{t('使わない')}</button></div>
        </div>}
        {empty && <div className="review-check-empty"><p>{t('確認項目はまだありません')}</p><div className="review-actions"><button type="button" className="primary" onClick={() => edit('new', {})}>{t('項目を追加')}</button><button type="button" disabled={suggesting} onClick={() => void suggest()}>{t('AI で候補を整理')}</button></div></div>}
        {list && list.steps.length > 0 && <details className="review-check-steps" open={!items.length}><summary>{t('PR 本文の確認手順 {n} 件', { n: list.steps.length })}</summary>
          {list.steps.map(step => <div key={step}><p>{step}</p><button type="button" disabled={saving || items.some(x => x.basis === step)} onClick={() => addStep(step)}>{items.some(x => x.basis === step) ? t('追加済み') : t('項目に足す')}</button></div>)}
        </details>}
        {list && !empty && <>
          {(['change', 'keep'] as const).map(kind => items.some(x => x.kind === kind) && <section key={kind} className="review-check-group"><h3>{kindLabel(kind)}</h3>{items.filter(x => x.kind === kind).map(row)}</section>)}
          {drafts.edits.new ? <article className="review-check-item">{editor('new', drafts.edits.new)}</article> : <button type="button" onClick={() => edit('new', {})}>{t('項目を追加')}</button>}
          <section className="review-check-candidates" aria-label={t('AI の候補')}>
            <div className="review-source-heading"><h3>{t('AI の候補')}{candidates ? ` · ${candidates.length}` : ''}</h3><button type="button" disabled={suggesting} onClick={() => void suggest()}>{candidates ? t('候補を作り直す') : t('AI で候補を整理')}</button></div>
            {suggesting && <p role="status">{t('候補を整理中')}</p>}
            {candidates?.length === 0 && <p>{t('候補はありませんでした')}</p>}
            {candidates?.map(c => <article key={c.id} className="review-check-candidate">
              <span className="review-candidate-badge">{t('AI の候補')} · {kindLabel(c.kind)}</span>
              <strong>{c.action}</strong>{c.expected && <p>{c.expected}</p>}
              <span className="review-badge">{c.screen || t('画面不明')}{!c.ui && ` · ${t('画面のない確認')}`}</span>
              <details><summary>{t('根拠')}{!c.grounded && ` · ${t('引用を差分・本文で確かめられない')}`}</summary>{c.basis && <p>{c.basis}</p>}<code>{c.file || t('PR 本文')}</code>{c.quote && <pre>{c.quote}</pre>}</details>
              <div className="review-actions"><button type="button" disabled={saving} onClick={() => adopt(c)}>{t('確認項目にする')}</button><button type="button" disabled={saving} onClick={() => void persist(items, { candidates: candidates.filter(x => x.id !== c.id) })}>{t('外す')}</button></div>
            </article>)}
          </section>
        </>}
        {suggestError && <div role="alert"><p>{suggestError}</p><button type="button" disabled={suggesting} onClick={() => void suggest()}>{t('再取得')}</button></div>}
        {deleted.length > 0 && <details className="review-check-deleted" open><summary>{t('削除した項目 {n} 件', { n: deleted.length })}</summary>
          {deleted.map(entry => <div key={entry.item.id}><p>{entry.item.action}</p><button type="button" disabled={saving} onClick={() => restore(entry)}>{t('元に戻す')}</button></div>)}
        </details>}
        {list && <footer><span className="review-badge">{t('変更の版')} {list.pr.head.slice(0, 7)}</span><button type="button" onClick={() => setAttempt(n => n + 1)}>{t('PR の更新を確認')}</button></footer>}
      </div>
    </div>
  </section>;
}
