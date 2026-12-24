import { useEffect, useRef, useState, type ComponentProps } from 'react';
import type { ReviewCheck, ReviewGuidePreview } from '../../main/review/types';
import { ReviewHighlights } from './ReviewHighlights';
import { ipcErrorMessage } from './lib/attachments';
import { reviewLabel } from '../../main/review/state';
import { currentLang, t } from './lib/i18n';

// 確認項目の追加・編集の書きかけ（テスト先・確認手順の保存先・実行先ごと、アプリの起動中だけ。確認項目の下書きと同じ区別）。別のタブへ移ってこの欄を閉じても、戻ったら続きから
type FormDraft = { editing?: string; values: Record<string, string> };
const formDrafts = new Map<string, FormDraft>();

export function ReviewChanges(props: ComponentProps<typeof ReviewHighlights> & { visible?: boolean; project: string }) {
  const [highlights, setHighlights] = useState(false);
  return <><ReviewChecklist {...props} visible={props.visible !== false && !highlights} onHighlights={() => setHighlights(true)} />{props.visible !== false && highlights && <ReviewHighlights {...props} onBack={() => setHighlights(false)} />}</>;
}
function ReviewChecklist({ project, url, environment, browserState, onBack, onVerify, onEnvironment, onHighlights, visible }: ComponentProps<typeof ReviewHighlights> & { onHighlights: () => void; visible: boolean; project: string }) {
  const [preview, setPreview] = useState<ReviewGuidePreview | null>(null);
  const [opened, setOpened] = useState(false), [loading, setLoading] = useState(false), [attempt, setAttempt] = useState(0);
  const [sourceError, setSourceError] = useState(''), [error, setError] = useState(''), [navigationError, setNavigationError] = useState('');
  const [destination, setDestination] = useState('');
  const [editing, setEditing] = useState<string | undefined>();
  const editor = useRef<HTMLDetailsElement>(null);
  // 保存できたらフォームを作り直す（書きかけを初期値にしているので reset では空にならない）
  const [formRev, setFormRev] = useState(0);
  const active = useRef('');
  const account = browserState?.account || 'default';
  // 保存先の確認手順（main の reviewGuideKey: PR・版・共通祖先・本文・変更ファイル・アカウント・言語）と同じ範囲に、テスト先と実行先を足す
  const keyOf = (pr: ReviewGuidePreview['pr']) => JSON.stringify([project, pr.url, pr.head, pr.ancestor, pr.body ?? '', pr.files, environment?.url ?? '', account, currentLang()]);
  const draftKey = preview ? keyOf(preview.pr) : '';
  const saved = draftKey ? formDrafts.get(draftKey) : undefined;
  useEffect(() => {
    let alive = true;
    active.current = ''; setPreview(null); setOpened(false); setLoading(false); setSourceError(''); setError(''); setNavigationError(''); setDestination(''); setEditing(undefined);
    void window.echo.reviewGuideStart(url, environment).then(async value => {
      if (!alive) return;
      active.current = value.id; setPreview(value);
      const kept = formDrafts.get(keyOf(value.pr));
      if (kept?.editing && value.guide.checks.some(c => c.id === kept.editing)) setEditing(kept.editing);
      // 書きかけがあれば、入力欄を開いた状態で戻す（描いた後に開く。open を React に持たせると保存のたびに閉じる）
      if (kept) setTimeout(() => { if (alive && editor.current) editor.current.open = true; }, 0);
      try { await window.echo.reviewGuideOpen(value.id); if (alive) setOpened(true); }
      catch (e) { if (alive) setNavigationError(ipcErrorMessage(e)); }
    }).catch(e => { if (alive) setSourceError(ipcErrorMessage(e)); });
    return () => { alive = false; active.current = ''; void window.echo.reviewGuideClear(); };
  }, [url, environment, account, attempt]);
  // Another writer (the CLI) saved checks for this PR, account and language. Show them; the form keeps its draft.
  useEffect(() => window.echo.onReviewGuideChanged(value => { if (value.id === active.current) setPreview(value); }), []);
  const navigate = async (pageId = '') => {
    if (!preview) return;
    const id = preview.id;
    setNavigationError('');
    try { await window.echo.reviewGuideOpen(id, pageId); if (active.current === id) setOpened(true); }
    catch (e) { if (active.current === id) setNavigationError(ipcErrorMessage(e)); }
  };
  const update = async (work: (id: string) => Promise<ReviewGuidePreview>) => {
    if (!preview) return;
    const id = preview.id;
    setLoading(true); setError('');
    try { const next = await work(id); if (active.current === id) setPreview(next); }
    catch (e) { if (active.current === id) setError(ipcErrorMessage(e)); }
    finally { if (active.current === id) setLoading(false); }
  };
  const page = preview?.pages.find(p => p.id === destination);
  const stored = editing === undefined ? undefined : preview?.guide.checks.find(c => c.id === editing);
  const kept = saved && saved.editing === editing ? saved.values : undefined;
  const draft = kept ? { ...stored, ...kept } as typeof stored : stored;
  const login = opened && (browserState?.autoLogin || browserState?.passkey || /\/(login|signin|sign-in)(\/|$)/i.test(browserState?.url ? new URL(browserState.url).pathname : ''));
  return <section className="review-workspace review-changes review-guide review-docked" aria-label={t('確認手順（CLI連携）')} hidden={!visible}>
    <header className="review-header"><button type="button" onClick={onBack}>‹ {t('結果を記録する確認項目')}</button><strong className="review-title">{preview ? `${reviewLabel(preview.pr)} · ${preview.pr.title}` : t('変更内容を取得中')}</strong><span className="review-badge">{t('反映未確認')}</span><button type="button" disabled={!preview} onClick={() => onVerify()}>{t('AI に動作確認を任せる')}</button></header>
    <div className="review-notice review-environment-status"><span>{environment?.url ?? t('プロジェクトの実行先')}</span><span>{environment?.claimedSha && preview && environment.claimedSha !== preview.pr.head ? t('対象の版と不一致・参考結果') : t('配置された版は未確認・参考結果')}</span><button type="button" onClick={onEnvironment}>{t('実行先を変更')}</button></div>
    <div className="review-body">
      <div className="review-change-notes">
        {!opened && !navigationError && !sourceError && <p className="review-badge" role="status">{t('実行先を開いています')}</p>}
        {sourceError && <div role="alert"><p>{sourceError}</p><button onClick={() => setAttempt(n => n + 1)}>{t('再取得')}</button></div>}
        {preview && <>
          <div className="review-source-heading"><h3>{t('確認手順（CLI連携）')}</h3><span className="review-badge">{t('未確認')}</span></div>
          <p>{t('ここで保存する手順は、結果を記録する確認項目とは別です')}</p>
          {preview.notice && <p role="status">{preview.notice}</p>}
          {preview.unsaved && <button disabled={loading} onClick={() => void update(id => window.echo.reviewGuideRetrySave(id))}>{t('保存を再試行')}</button>}
          {!preview.guide.checks.length && <p role="status">{t('確認項目はまだありません')}</p>}
          {preview.instructions && <article><h3>{t('作成者の確認手順')}</h3><p>{preview.instructions}</p></article>}
          <details className="review-pr-description" open={!preview.guide.checks.length && !preview.instructions}><summary>{t('PR / MR の説明・確認手順')}</summary><p>{preview.pr.body || t('PR / MR に説明がありません')}</p></details>
          {preview.guide.checks.map((check, i) => {
            const target = preview.pages.find(p => p.id === check.pageId);
            return <article key={check.id} className="review-check">
              <span className="review-badge">{check.kind === 'change' ? t('変わる動作') : t('維持する動作')} · {check.source === 'ai' ? t('AI の確認候補・未確認') : t('手入力の確認項目・未確認')}</span>
              <h3>{i + 1}. {check.title}</h3>
              {check.prerequisites && <label>{t('前提条件')}<p>{check.prerequisites}</p></label>}
              <label>{t('行う操作')}<p>{check.steps}</p></label><label>{t('期待する結果')}<p>{check.expected}</p></label>
              {target ? <><button onClick={() => { setDestination(target.id); void navigate(target.id); }}>{t('対象画面を開く')}</button>{target.route && <p>{target.route}</p>}</> : <span className="review-badge">{t('画面への行き方は未登録です')}</span>}
              {check.source === 'ai' && <details><summary>{t('確認候補の根拠')}</summary><code>{check.file}</code><pre>{check.quote}</pre></details>}
              <div className="review-actions"><button disabled={loading} onClick={() => { setEditing(check.id); if (editor.current) { editor.current.open = true; editor.current.scrollIntoView({ block: 'nearest' }); } }}>{t('項目を編集')}</button><button disabled={loading} onClick={() => void update(async id => { const value = await window.echo.reviewGuideSaveCheck(id, null, check.id); if (active.current === id && editing === check.id) setEditing(undefined); return value; })}>{t('項目を削除')}</button></div>
            </article>;
          })}
          {preview.guide.unknowns && <article><h3>{t('まだ分からないこと')}</h3><p>{preview.guide.unknowns}</p></article>}
          {error && <p role="alert">{error}</p>}
          <button disabled={loading || editing !== undefined} onClick={() => void update(id => window.echo.reviewGuidePrepare(id))}>{loading ? t('確認候補を整理中') : t('AI で確認候補を整理')}</button>
          <details ref={editor} className="review-add-check"><summary>{editing === undefined ? t('確認項目を追加') : t('項目を編集')}</summary><form key={`${preview.id}-${editing}-${formRev}`} onInput={e => formDrafts.set(draftKey, { editing, values: Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)])) })} onSubmit={e => {
            e.preventDefault(); const form = e.currentTarget, fields = new FormData(form);
            const check = Object.fromEntries(fields) as unknown as ReviewCheck;
            void update(async id => { const value = await window.echo.reviewGuideSaveCheck(id, check, editing); formDrafts.delete(draftKey); if (active.current === id) { setEditing(undefined); setFormRev(n => n + 1); } return value; });
          }}>
            <label>{t('確認の種類')}<select name="kind" defaultValue={draft?.kind}><option value="change">{t('変わる動作')}</option><option value="preserve">{t('維持する動作')}</option></select></label>
            <label>{t('確認項目名')}<input name="title" required maxLength={200} defaultValue={draft?.title} /></label>
            <label>{t('前提条件')}<textarea name="prerequisites" maxLength={4000} defaultValue={draft?.prerequisites} /></label>
            <label>{t('行う操作')}<textarea name="steps" required maxLength={4000} defaultValue={draft?.steps} /></label>
            <label>{t('期待する結果')}<textarea name="expected" required maxLength={4000} defaultValue={draft?.expected} /></label>
            <label>{t('対象画面')}<select name="pageId" defaultValue={draft?.pageId}><option value="">{t('画面への行き方は未登録です')}</option>{preview.pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <button disabled={loading || (editing === undefined && preview.guide.checks.length >= 50)}>{t('確認項目を保存')}</button>
            {editing !== undefined && <button type="button" onClick={() => { formDrafts.delete(draftKey); setEditing(undefined); }}>{t('キャンセル')}</button>}
          </form></details>
          <details><summary>{t('画面を選んで開く')}</summary><select aria-label={t('移動先の画面')} value={destination} onChange={e => setDestination(e.target.value)}><option value="">{t('プロジェクトの実行先')}</option>{preview.pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button onClick={() => void navigate(destination)}>{t('対象画面を開く')}</button>{page?.route && <p>{page.route}</p>}</details>
          {navigationError && <div role="alert"><p>{navigationError}</p><button onClick={() => void navigate(destination)}>{t('再取得')}</button></div>}
          {login && <p role="status">{t('ログイン待ち')}</p>}
          <details><summary>{t('変更されたファイル')}</summary>{preview.pr.files.map(f => <details key={f.path}><summary>{f.path}</summary><pre>{f.patch || t('差分の本文は取得できませんでした')}</pre></details>)}</details>
          <button onClick={onHighlights}>{t('画面上の変更箇所を探す')}</button>
          <footer><span className="review-badge">{t('変更の版')} {preview.pr.head.slice(0, 7)}</span><button onClick={() => setAttempt(n => n + 1)}>{t('PR の更新を確認')}</button></footer>
        </>}
      </div>
    </div>
  </section>;
}
