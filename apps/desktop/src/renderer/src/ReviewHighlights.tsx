import { useEffect, useRef, useState } from 'react';
import type { ReviewEnvironment, ReviewPreview, ReviewHighlightResult, ReviewImpactPlan, ReviewInputConfirmation } from '../../main/review/types';
import type { BrowserState } from '../../main/browser/browser-host';
import { ReviewRelatedRows } from './ReviewRelatedRows';
import { ipcErrorMessage } from './lib/attachments';
import { reviewLabel } from '../../main/review/state';
import { t } from './lib/i18n';

export function ReviewHighlights({ url, environment, browserState, onBack, onVerify, onEnvironment }: {
  url: string; environment?: ReviewEnvironment; browserState: BrowserState | null;
  onBack: () => void; onVerify: (inputCheck?: ReviewInputConfirmation) => void; onEnvironment: () => void;
}) {
  const [preview, setPreview] = useState<ReviewPreview | null>(null);
  const [plan, setPlan] = useState<ReviewImpactPlan | null>(null);
  const [active, setActive] = useState('');
  const [opened, setOpened] = useState(false);
  const [finding, setFinding] = useState(true);
  const [navigating, setNavigating] = useState(false);
  const [routeError, setRouteError] = useState('');
  const [result, setResult] = useState<ReviewHighlightResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [routeAttempt, setRouteAttempt] = useState(0);
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const [show, setShow] = useState(true);
  const [inputSetup, setInputSetup] = useState(false);
  const [inputReady, setInputReady] = useState(false);
  const [autoPaused, setAutoPaused] = useState(false);
  const refreshBudget = useRef({ start: 0, last: 0, count: 0 });
  const resetRefresh = () => { refreshBudget.current = { start: 0, last: 0, count: 0 }; setAutoPaused(false); };
  const refresh = () => { resetRefresh(); setAttempt(n => n + 1); };
  const account = browserState?.account || 'default';
  const tab = browserState?.tabs.find(tab => tab.active)?.id;
  let origin = '';
  try { const page = new URL(browserState?.url || ''); if (['http:', 'https:'].includes(page.protocol)) origin = page.origin; } catch { /* not on a web page */ }
  useEffect(() => { setInputReady(false); }, [origin, account, tab, preview?.id]);
  const target = plan?.pages.find(p => p.id === active);
  const currentUrl = browserState?.url ? new URL(browserState.url) : null;
  const login = Boolean(environment && (browserState?.autoLogin || browserState?.passkey || /\/(login|signin|sign-in)(\/|$)/i.test(currentUrl?.pathname ?? '')));
  const outside = Boolean(environment && currentUrl && currentUrl.origin !== new URL(environment.url).origin);
  useEffect(resetRefresh, [preview, tab, browserState?.url]);
  useEffect(() => {
    let alive = true;
    setPreview(null); setPlan(null); setActive(''); setOpened(false); setSourceError(''); setRouteError(''); setResult(null); setFinding(true);
    void window.echo.reviewPreview(url, environment).then(value => { if (alive) setPreview(value); })
      .catch(e => { if (alive) { setSourceError(ipcErrorMessage(e)); setFinding(false); } });
    return () => { alive = false; void window.echo.reviewPreviewClear(); };
  }, [url, environment, sourceAttempt, account]);
  useEffect(() => {
    if (!preview) return;
    let alive = true;
    setFinding(true); setPlan(null); setRouteError(''); setOpened(false);
    void window.echo.reviewImpactPages(preview.id).then(value => {
      if (alive) { setPlan(value); setRouteError(value.navigationError ?? ''); setOpened(value.opened); setActive(value.opened ? value.pages[0].id : ''); }
    }).catch(e => { if (alive) setRouteError(ipcErrorMessage(e)); }).finally(() => { if (alive) setFinding(false); });
    return () => { alive = false; };
  }, [preview, routeAttempt]);
  useEffect(() => {
    let alive = true;
    setResult(null); setError('');
    if (!preview || !opened || !show || browserState?.loading || login || outside) { setLoading(opened && show && Boolean(browserState?.loading)); return; }
    setLoading(true);
    const timer = setTimeout(() => {
      void window.echo.reviewHighlights(preview.id).then(value => { if (alive) setResult(value); })
        .catch(e => { if (alive) setError(ipcErrorMessage(e)); })
        .finally(() => { if (alive) setLoading(false); });
    }, 250);
    return () => { alive = false; clearTimeout(timer); void window.echo.reviewHighlightsHide(preview.id); };
  }, [preview, opened, show, tab, browserState?.url, browserState?.loading, browserState?.account, login, outside, attempt]);
  useEffect(() => {
    if (!preview || !opened || !show || loading || navigating || browserState?.loading || login || outside) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const state = await window.echo.reviewHighlightsState(preview.id);
        if (!alive) return;
        if (state.changed || result?.stale) {
          setResult({ highlights: [], stale: true }); setError('');
          const now = Date.now(), budget = refreshBudget.current;
          if (now - budget.start >= 60_000) { budget.start = now; budget.count = 0; }
          if (budget.count >= 3) setAutoPaused(true);
          else if (!autoPaused && state.settled && now - budget.last >= 5000) {
            budget.count++; budget.last = now; setAttempt(n => n + 1); return;
          }
        } else setResult(current => current && ({ ...current, highlights: current.highlights.map(h => ({ ...h, located: state.located.includes(h.element) })) }));
      } catch { /* Selection changes are handled by the preview effect. */ }
      if (alive) timer = setTimeout(poll, 1000);
    };
    timer = setTimeout(poll, 1000);
    return () => { alive = false; clearTimeout(timer); };
  }, [preview, opened, show, loading, navigating, tab, browserState?.url, browserState?.loading, login, outside, result?.stale, autoPaused, attempt]);
  const navigate = async (id: string) => {
    if (!preview) return;
    setResult(null); setRouteError(''); setNavigating(true);
    try { await window.echo.reviewPreviewNavigate(preview.id, id); setActive(id); setOpened(true); refresh(); }
    catch (e) { setRouteError(ipcErrorMessage(e)); }
    finally { setNavigating(false); }
  };
  return <section className="review-workspace review-changes review-docked" aria-label={t('変更箇所')}>
    <header className="review-header">
      <button type="button" onClick={onBack}>‹ {t('確認項目')}</button>
      <strong className="review-title">{preview ? `${reviewLabel(preview.pr)} · ${preview.pr.title}` : t('変更箇所')}</strong>
      <span className="review-badge">{t('反映未確認')}</span>
      <button type="button" disabled={!preview} onClick={() => onVerify()}>{t('AI に動作確認を任せる')}</button>
      {!environment && <button type="button" disabled={!preview || !opened} aria-pressed={inputSetup} onClick={() => { setInputSetup(!inputSetup); setInputReady(false); }}>{t('異常値で確認')}</button>}
    </header>
    {environment && <div className="review-notice review-environment-status"><span>{environment.kind === 'local' ? t('ローカル') : t('サーバー')} · {environment.url}</span><span>{environment.claimedSha && preview && environment.claimedSha !== preview.pr.head ? t('対象の版と不一致・参考結果') : t('配置された版は未確認・参考結果')}</span><button type="button" onClick={onEnvironment}>{t('実行先を変更')}</button></div>}
    <div className="review-body">
      <div className="review-change-notes">
        {!opened && <p className="review-badge" role="status">{finding ? t('変更に関係する画面を探しています') : t('変更のある画面を選んでください')}</p>}
        {!environment && inputSetup && <form className="review-input-start" onSubmit={(e) => { e.preventDefault(); if (inputReady && origin) onVerify({ origin, account, confirmed: true }); }}>
          <h3>{t('変更された入力欄の確認')}</h3><code>{origin} · {account}</code>
          <details><summary>{t('確認の範囲')}</summary><p>{t('空の入力欄の反応を確認します。保存・送信後の動作は対象外です。')}</p></details>
          <label><input type="checkbox" checked={inputReady} onChange={(e) => setInputReady(e.target.checked)} />{t('入力で保存・送信が起きても、実データ・実送信先に影響しない環境を使っている')}</label>
          <button type="submit" disabled={!inputReady || !origin || navigating}>{t('異常値の確認を開始')}</button>
        </form>}
        <h3>{t('変更のある画面')}</h3>
        {sourceError && <div role="alert"><p>{sourceError}</p><button type="button" onClick={() => setSourceAttempt(n => n + 1)}>{t('再取得')}</button></div>}
        {routeError && <div role="alert"><p>{routeError}</p>{!plan && <button type="button" onClick={() => setRouteAttempt(n => n + 1)}>{t('再取得')}</button>}</div>}
        {finding && <p role="status">{preview ? t('遷移図・閲覧履歴から対象ページを特定中') : t('変更内容を取得中')}</p>}
        {plan && plan.pages.length === 0 && <div><p>{t('遷移図と閲覧履歴から影響する画面を特定できませんでした')}</p><button type="button" onClick={() => setSourceAttempt(n => n + 1)}>{t('再取得')}</button></div>}
        {target?.route && <details key={target.id} open><summary>{t('この画面への行き方')}</summary><p>{target.route}</p></details>}
        {plan && plan.pages.length > 0 && <nav className="review-impact-pages" aria-label={t('変更のある画面')}>{plan.pages.map(p => <button type="button" key={p.id} disabled={navigating} aria-current={active === p.id ? 'page' : undefined} onClick={() => void navigate(p.id)}><strong>{p.name}</strong><span>{p.reason}</span></button>)}</nav>}
        {preview && !finding && <ReviewRelatedRows reference={{ preview: preview.id }} refreshKey={plan} onScreen={(id) => { if (plan?.pages.some(p => p.id === id)) void navigate(id); }} />}
        {opened && (login || outside) && <p role="status">{login ? t('ログイン待ち') : t('選択した実行先の画面待ち')}</p>}
        {opened && <div className="review-source-heading"><h3>{t('この画面の変更点')}</h3><button type="button" aria-pressed={show} onClick={() => setShow(!show)}>{show ? t('強調を隠す') : t('強調を表示')}</button></div>}
        {opened && <button type="button" disabled={loading || !show || login || outside} onClick={refresh}>{t('今の画面で更新')}</button>}
        {error && <div role="alert"><p>{error}</p><button type="button" onClick={refresh}>{t('再取得')}</button></div>}
        {loading && <p className="review-badge" role="status">{t('変更箇所を特定中')}</p>}
        {!loading && result?.stale && <p role="status">{autoPaused ? t('自動更新を一時停止中') : t('画面の変化を待っています')}</p>}
        {result?.highlights.map(h => <article key={h.element}>
          <h3><span className="review-change-number">{h.number}</span>{h.title}</h3><p>{h.detail}</p>
          {!h.located && <span className="review-badge">{t('画面上の要素が変わりました')}</span>}
          <details><summary>{t('変更の根拠')}</summary><code>{h.file}</code><pre>{h.quote}</pre></details>
        </article>)}
        {result && !result.stale && result.highlights.length === 0 && <p>{t('この画面では影響箇所を特定できませんでした')}</p>}
        {preview && <footer><span className="review-badge">{t('変更の版')} {preview.pr.head.slice(0, 7)}</span><button type="button" onClick={() => setSourceAttempt(n => n + 1)}>{t('PR の更新を確認')}</button></footer>}
      </div>
    </div>
  </section>;
}
