import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewAutoOptions, ReviewInputConfirmation, ReviewEnvironment, ReviewHypothesis, ReviewPr, ReviewResult, ReviewRun, ReviewScreen, ReviewSettings, ReviewSummary } from '../../main/review/types';
import { REVIEW_INPUT_VALUES } from '../../main/review/input-values';
import type { BrowserState, ReviewTabMark } from '../../main/browser/browser-host';
import { reviewLabel, reviewTargetPending, unresolvedReview, unresolvedReviewCount } from '../../main/review/state';
import { OriginCheck } from './OriginCheck';
import { ReviewEnvironmentSetup } from './ReviewEnvironmentSetup';
import { ReviewSourcePicker } from './ReviewSourcePicker';
import { ReviewRangePicker } from './ReviewRangePicker';
import { ReviewInputEvidence } from './ReviewInputEvidence';
import { ReviewChanges } from './ReviewChanges';
import { ReviewHighlights } from './ReviewHighlights';
import { ReviewChecklist } from './ReviewChecklist';
import { ReviewRelatedRows } from './ReviewRelatedRows';
import { ipcErrorMessage } from './lib/attachments';
import { t } from './lib/i18n';
import './review-workspace.css';

const resultLabel = (s?: ReviewResult['state']) => ({ expected: t('期待どおり'), different: t('期待と異なる'), blocked: t('確認できなかった'), judgement: t('判断待ち'), excluded: t('対象外') })[s ?? 'judgement'];
const testLabel = (state: string) => state === 'passed' ? t('成功') : state === 'failed' ? t('失敗') : state === 'blocked' ? t('確認できなかった') : t('未実行');
const newScreen = (): ReviewScreen => ({ id: crypto.randomUUID(), name: '', path: '/', sources: [], steps: '', expected: '' });
type View = 'live' | 'after';
type TargetState = ReviewResult['state'] | 'pending';
// 右の欄の数の並び（良い → 悪い → 未着手）
const TARGET_STATES: TargetState[] = ['expected', 'different', 'judgement', 'blocked', 'excluded', 'pending'];
// 実行先ごとに入れた URL（左の入口と、PR 用のタブの「実行先を変更」で共有する。アプリの起動中だけ）
let savedEnvironmentUrls: Partial<Record<ReviewEnvironment['kind'], string>> = {};
type Panel = 'checks' | 'tests' | 'details';
const panelLabel = (panel: Panel) => ({ checks: t('確認結果'), tests: t('既存機能の検証'), details: t('レビュー情報') })[panel];
function PanelIcon({ panel }: { panel: Panel }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {panel === 'checks' ? <><path d="M9 5h10M9 12h10M9 19h10M4 5l1 1 2-2M4 12l1 1 2-2M4 19l1 1 2-2" /></> : panel === 'tests' ? <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></> : <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h6M9 12h6M9 16h4" /></>}
  </svg>;
}

function Hypothesis({ note, disabled, onEvidence, onSave }: { note: ReviewHypothesis; disabled: boolean; onEvidence: (ids: string[]) => void; onSave: (state: string, reason: string, approved: boolean) => void }) {
  const [approved, setApproved] = useState(false);
  const [reason, setReason] = useState('');
  const [state, setState] = useState('inconclusive');
  return <details className="review-hypothesis"><summary>{t('問題の仮説')} · {note.title}</summary>
    <span className="review-badge">{t('影響')}: {note.impact === 'high' ? t('大') : note.impact === 'medium' ? t('中') : t('小')}</span>
    <div className="review-badge">{t('引用の存在を確認・内容は未検証')}</div>
    <div className="review-source">{note.file}</div><pre>{note.quote}</pre><p>{note.check}</p><p>{t('期待結果の案')}: {note.expected}</p>
    {note.verdict ? <article><strong>{note.verdict.state === 'reproduced' ? t('再現した') : note.verdict.state === 'not-reproduced' ? t('この条件では再現しなかった') : t('判断できなかった')}</strong><p>{note.verdict.reason}</p><button type="button" onClick={() => onEvidence(note.verdict!.evidence)}>{t('この判断の証拠を見る')}</button></article> : <span className="review-badge">{t('期待結果の確認待ち')}</span>}
    <form onSubmit={(e) => { e.preventDefault(); onSave(state, reason, approved); }}>
      <label className="review-check"><input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} />{t('引用と期待結果を確認した')}</label>
      <label>{t('仮説の確認結果')}<select aria-label={t('仮説の確認結果')} value={state} onChange={(e) => setState(e.target.value)}><option value="inconclusive">{t('判断できなかった')}</option><option value="reproduced">{t('再現した')}</option><option value="not-reproduced">{t('この条件では再現しなかった')}</option></select></label>
      <label>{t('判断の理由')}<textarea required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button type="submit" disabled={disabled || !approved}>{t('仮説の判断を保存')}</button>
    </form>
  </details>;
}

/**
 * 左の「変更」の「＋ 変更を足す」: PR / MR を選ぶ入口（一覧・マージ先ブランチ・URL で指定・比較範囲・履歴・手動の条件）。
 * 選ぶと変更として足して AI の確認を流し、本文はその変更を開いた画面になる（onChange）。
 * 「実行先を選んで確かめる」にすると前の PR の確認（実行先を選び、PR 用のタブの右の欄「PR」で確かめる #732）
 */
export function ReviewWorkspace({ projectName, browserState, onOpened, onChange, range = false, rangeId }: {
  projectName: string;
  browserState: BrowserState | null;
  onOpened: () => void;
  /** 変更として足した（その変更を開く） */
  onChange: (id: string) => void;
  /** 左の欄の「変更の流れ」から来た: 比較範囲（リリース候補を読む所）を最初から出す。rangeId があればその保存した範囲をすぐ出す */
  range?: boolean;
  rangeId?: string;
}) {
  const [settings, setSettings] = useState<ReviewSettings | null>(null);
  const [runs, setRuns] = useState<ReviewSummary[]>([]);
  const [manual, setManual] = useState(false);
  const [rangeMode, setRangeMode] = useState(range);
  useEffect(() => { if (range) setRangeMode(true); }, [range]);
  const [environmentSetup, setEnvironmentSetup] = useState(false);
  /** 実行先を選んで確かめる（前の PR の確認）。既定は変更として足し、テスト先で AI が確かめる */
  const [pickEnvironment, setPickEnvironment] = useState(false);
  const addChange = (input: string) => act(async () => { const r = await window.echo.changeStart(input); onChange(r.change.id); });
  const [url, setUrl] = useState('');
  const [draftPr, setDraftPr] = useState<ReviewPr | null>(null);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void Promise.all([window.echo.reviewSettings(), window.echo.reviewList()]).then(([config, history]) => {
      if (alive) { setSettings(config); setRuns(history); }
    }).catch((e) => alive && setError(ipcErrorMessage(e)));
    return () => { alive = false; };
  }, []);
  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(ipcErrorMessage(e)); } finally { setBusy(false); }
  };
  // PR 用のタブを開く（同じ PR・実行先・アカウントのタブがあればそこへ移る）。開いたらブラウザへ
  const openTab = async (input: string, environment?: ReviewEnvironment, run?: string) => {
    await window.echo.reviewChecklistOpen(input, environment, run);
    setEnvironmentSetup(false);
    onOpened();
  };
  const start = async () => {
    if (!settings) return;
    for (const env of [settings.after].filter(Boolean)) {
      if (!(await window.echo.originConfirmed(env))) {
        if (!permissions[env]) throw new Error(t('環境を検証する権限を確認してください'));
        await window.echo.confirmOrigin(env);
      }
    }
    const next = await window.echo.reviewStart(url, settings);
    setRuns(await window.echo.reviewList());
    setManual(false);
    await openTab(next.pr.url, undefined, next.id);
  };
  const changeScreen = (index: number, patch: Partial<ReviewScreen>) => setSettings((s) => s && ({ ...s, screens: s.screens.map((x, i) => i === index ? { ...x, ...patch } : x) }));
  const field = (key: keyof Omit<ReviewSettings, 'screens'>, label: string, placeholder?: string) => <label>{label}<input value={settings?.[key] ?? ''} placeholder={placeholder} onChange={(e) => setSettings((s) => s && ({ ...s, [key]: e.target.value }))} /></label>;
  return <section className="review-workspace" aria-label={t('変更を足す')}>
    <header className="review-header">
      <h2>{t('変更を足す')}</h2>
      <label className="review-pick-env"><input type="checkbox" checked={pickEnvironment} disabled={busy} onChange={(e) => setPickEnvironment(e.target.checked)} />{t('実行先を選んで確かめる')}</label>
      {runs.length > 0 && <select className="review-history" aria-label={t('レビュー履歴')} value="" disabled={busy} onChange={(e) => { const run = runs.find((r) => r.id === e.target.value); if (run) void act(() => openTab(run.pr.url, run.environment, run.id)); }}><option value="" disabled>{t('レビュー履歴')}</option>{runs.map((r) => <option key={r.id} value={r.id}>{reviewLabel(r.pr)} · {r.pr.head.slice(0, 7)}{r.environment ? ` · ${r.environment.kind === 'local' ? t('ローカル') : t('サーバー')} · ${new URL(r.environment.url).host} · ${new Date(r.at).toLocaleString()}` : ''}{r.mode === 'inputs' ? ` · ${t('異常値で確認')}` : ''}{r.ended ? ` · ${t('終了')}` : ''}</option>)}</select>}
      <span className="review-title" title={projectName}>{projectName}</span>
    </header>
    {error && <div className="review-error" role="alert">{error}</div>}
    {busy && <div className="review-notice" role="status">{t('準備中')}</div>}
    {environmentSetup ? <ReviewEnvironmentSetup key={url} url={url} defaultUrl={settings?.after ?? ''} account={browserState?.account || 'default'} savedUrls={savedEnvironmentUrls} onUrlsChange={(urls) => { savedEnvironmentUrls = urls; }} disabled={busy} onStart={(environment) => act(() => openTab(url, environment))} onBack={() => setEnvironmentSetup(false)} />
      : !manual ? <><div hidden={rangeMode} style={{ display: 'contents' }}><ReviewSourcePicker asChange={!pickEnvironment} disabled={busy} initialUrl={url} onStart={(input, state) => { setUrl(input); if (!pickEnvironment) void addChange(input); else if (state === 'merged') void act(() => openTab(input)); else setEnvironmentSetup(true); }} onManual={() => setManual(true)} onRange={() => setRangeMode(true)} /></div>{rangeMode && <ReviewRangePicker disabled={busy} onBack={() => setRangeMode(false)} initialRangeId={rangeId} />}</>
      : <form className="review-setup" onSubmit={(e) => { e.preventDefault(); void act(start); }}>
      <h3>{t('PR と環境')}</h3>
      <label>{t('PR の URL')}<input type="url" required value={url} placeholder="https://github.com/owner/repo/pull/123" onChange={(e) => setUrl(e.target.value)} /></label>
      <button type="button" disabled={busy || !url} onClick={() => void act(async () => { setDraftPr(await window.echo.reviewInspect(url)); })}>{t('PR の情報を取得')}</button>
      {draftPr && <div className="review-draft"><strong>{draftPr.title}</strong><label>{t('共通祖先')}<input readOnly value={draftPr.ancestor} onFocus={(e) => e.target.select()} /></label><label>{t('変更後の版')}<input readOnly value={draftPr.head} onFocus={(e) => e.target.select()} /></label></div>}
      <div className="review-form-grid">{field('after', t('変更後の環境'), 'http://localhost:3001')}{field('afterSha', t('変更後の版'), t('PR の SHA・不明なら空欄'))}{field('role', t('確認する役割'))}{field('data', t('開始データ'))}</div>
      {settings && [settings.after].filter(Boolean).map((env, i) => <OriginCheck key={`${i}:${env}`} url={env} checked={Boolean(permissions[env])} onChange={(v) => setPermissions((p) => ({ ...p, [env]: v }))} />)}
      <h3>{t('画面の対応')}</h3>
      {settings?.screens.map((screen, i) => <fieldset key={screen.id}>
        <legend>{screen.name || t('画面 {n}', { n: i + 1 })}</legend>
        <div className="review-form-grid">
          <label>{t('画面名')}<input required value={screen.name} onChange={(e) => changeScreen(i, { name: e.target.value })} /></label>
          <label>{t('画面のパス')}<input required value={screen.path} placeholder="/settings" onChange={(e) => changeScreen(i, { path: e.target.value })} /></label>
        </div>
        <label>{t('関連ファイル・フォルダ')}<textarea required value={screen.sources.join('\n')} placeholder={'src/pages/settings.tsx\nsrc/shared/'} onChange={(e) => changeScreen(i, { sources: e.target.value.split('\n') })} /></label>
        <label>{t('確認する操作')}<textarea required value={screen.steps} onChange={(e) => changeScreen(i, { steps: e.target.value })} /></label>
        <label>{t('期待する結果')}<textarea required value={screen.expected} onChange={(e) => changeScreen(i, { expected: e.target.value })} /></label>
        <button type="button" onClick={() => setSettings((s) => s && ({ ...s, screens: s.screens.filter((_, n) => n !== i) }))}>{t('画面を外す')}</button>
      </fieldset>)}
      <div className="review-actions"><button type="button" disabled={!settings} onClick={() => setSettings((s) => s && ({ ...s, screens: [...s.screens, newScreen()] }))}>{t('画面を追加')}</button><button className="primary" disabled={busy || !settings} type="submit">{t('確認を開始')}</button><button type="button" onClick={() => setManual(false)}>{t('戻る')}</button></div>
    </form>}
  </section>;
}

/**
 * 右の欄の「PR」（PR 用のタブを開いている間だけ）。確認項目・確認手順・変更箇所の強調・AI の結果をここに出す。
 * ブラウザは本文にそのまま出ているので、ここは注記と記録だけ。タブの印に確認（run）が付いていればその結果、無ければ確認項目
 */
export function ReviewTabPanel({ project, mark, active, browserState: live }: { project: string; mark: ReviewTabMark; active: boolean; browserState: BrowserState | null }) {
  const url = mark.url;
  // タブの印はブラウザの状態が届くたびに新しい物になる。中身が同じなら同じ物を渡す（確認項目・強調を読み直させない）
  const environmentKey = JSON.stringify(mark.environment ?? null);
  const environment = useMemo(() => mark.environment as ReviewEnvironment | undefined, [environmentKey]);
  // 裏に回っている間は、見えている別のタブ（別のセッション・アカウント）の状態で読み直さない
  const [browserState, setBrowserState] = useState(live);
  useEffect(() => { if (active) setBrowserState(live); }, [active, live]);
  const [run, setRun] = useState<ReviewRun | null>(null);
  const [panelView, setPanelView] = useState<'checks' | 'guide' | 'highlights'>('checks');
  const [guideVisited, setGuideVisited] = useState(false);
  const [environmentSetup, setEnvironmentSetup] = useState(false);
  const [reusePlan, setReusePlan] = useState<ReviewRun | undefined>();
  const [planFrom, setPlanFrom] = useState('');
  const [planning, setPlanning] = useState(false);
  /** 前の確認・会話・テストが終わるのを待っている */
  const [queued, setQueued] = useState(false);
  useEffect(() => {
    if (!planning) { setQueued(false); return; }
    let alive = true;
    const check = () => void window.echo.reviewAutoWaiting(url).then((v) => { if (alive) setQueued(v); }).catch(() => undefined);
    check();
    const timer = setInterval(check, 1000);
    return () => { alive = false; clearInterval(timer); };
  }, [planning, url]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 強調・確認手順はページを読む・動かすので、見えている PR 用のタブだけ。裏に回ったら確認項目に戻す（戻ってもページを動かさない）
  useEffect(() => { if (!active) { setPanelView('checks'); setGuideVisited(false); } }, [active]);
  // 同じ確認を別のタブ（手動の確認の変更前・変更後）で進めたかもしれない。戻ったら読み直す
  useEffect(() => {
    let alive = true;
    if (active && run && mark.run === run.id) void window.echo.reviewRead(run.id).then((next) => { if (alive) setRun(next); }).catch(() => undefined);
    return () => { alive = false; };
  }, [active]);
  useEffect(() => {
    let alive = true;
    if (!mark.run) { setRun(null); return; }
    if (run?.id === mark.run) return;
    void window.echo.reviewRead(mark.run).then((next) => { if (alive) setRun(next); }).catch((e) => alive && setError(ipcErrorMessage(e)));
    return () => { alive = false; };
  }, [mark.run]);
  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(ipcErrorMessage(e)); } finally { setBusy(false); }
  };
  const startAutomatic = async (input: string, options?: ReviewAutoOptions) => {
    setPlanning(true);
    let next: ReviewRun;
    try { next = await window.echo.reviewAutoStart(input, options); } finally { setPlanning(false); }
    setEnvironmentSetup(false); setReusePlan(undefined); setPlanFrom('');
    // 別の実行先で使ったときは、その実行先の PR 用のタブに結果が付く（このタブは確認項目のまま）
    if ((next.environment?.url ?? '') === (environment?.url ?? '')) setRun(next);
  };
  const verify = (input: string, inputCheck?: ReviewInputConfirmation) => { setPlanFrom(input); void act(() => startAutomatic(input, inputCheck ? { inputCheck } : environment ? { environment } : undefined)); };
  const changeEnvironment = () => { setReusePlan(undefined); setEnvironmentSetup(true); };
  const backToChecklist = () => void act(async () => { await window.echo.reviewTabRun(null); setRun(null); setPanelView('checks'); });
  const title = `${mark.label}`;
  // 始めている間・順番待ちの間。どの入口から始めても、待っていることとやめるボタンを出す
  const planningNotice = planning && <div className="review-notice" role="status">{queued ? t('順番待ち: ほかの AI の操作かテストが終わったら、自動で始めます') : t('差分・遷移図・探索の記録から確認項目を作成中')}<button type="button" onClick={() => void window.echo.reviewAutoStop(planFrom || url)}>{t('自動確認を停止')}</button></div>;
  if (environmentSetup) return <section className="review-workspace review-docked" aria-label={t('PR の確認')}>
    {error && <div className="review-error" role="alert">{error}</div>}
    {planningNotice}
    <ReviewEnvironmentSetup key={url + (reusePlan?.id ?? '')} url={url} defaultUrl={environment?.url ?? ''} account={browserState?.account || 'default'} previous={reusePlan} savedUrls={savedEnvironmentUrls} onUrlsChange={(urls) => { savedEnvironmentUrls = urls; }} initialEnvironment={reusePlan ? undefined : environment} disabled={busy}
      onStart={async (next) => { if (reusePlan) await act(() => startAutomatic(url, { environment: next, planId: reusePlan.id })); else await act(async () => { await window.echo.reviewChecklistOpen(url, next); setEnvironmentSetup(false); setPanelView('checks'); }); }}
      onBack={() => { setEnvironmentSetup(false); setReusePlan(undefined); }} />
  </section>;
  if (planFrom) return <section className="review-workspace review-docked" aria-label={t('PR の確認')}>
    <header className="review-header">
      <button type="button" disabled={planning} onClick={() => { setError(''); setPlanFrom(''); }}>‹ {t('結果を記録する確認項目')}</button>
      <span className="review-title" title={planFrom}>{title}</span>
    </header>
    {error && <div className="review-error" role="alert">{error}</div>}
    {planningNotice}
  </section>;
  if (run) return <ReviewRunPanel key={run.id} run={run} setRun={setRun} active={active} browserState={browserState} onBack={backToChecklist} onReuse={() => { setReusePlan(run); setEnvironmentSetup(true); }} />;
  return <>
    {error && <div className="review-error" role="alert">{error}</div>}
    <ReviewChecklist visible={panelView === 'checks'} onGuide={() => { setGuideVisited(true); setPanelView('guide'); }} key={url + (environment?.url ?? '')} project={project} url={url} environment={environment} browserState={browserState}
      onEnvironment={changeEnvironment} onHighlights={() => setPanelView('highlights')} onVerify={() => verify(url)} />
    {active && guideVisited && <ReviewChanges project={project} key={'guide:' + url + (environment?.url ?? '')} visible={panelView === 'guide'} url={url} environment={environment} browserState={browserState} onBack={() => setPanelView('checks')} onEnvironment={changeEnvironment} onVerify={(inputCheck) => verify(url, inputCheck)} />}
    {active && panelView === 'highlights' && <ReviewHighlights key={'highlights:' + url} url={url} environment={environment} browserState={browserState} onBack={() => setPanelView('checks')} onEnvironment={changeEnvironment} onVerify={(inputCheck) => verify(url, inputCheck)} />}
  </>;
}

// 確認ごとの「いま見ている対象・開いたか」。右の欄が裏に回って戻ったときに引き継ぐ
const runViews = new Map<string, { targetId: string; view: View; opened: boolean }>();

/** 右の欄の「PR」の結果（AI の確認・手動の確認）。ブラウザは本文に出ているので、ここは写し・判断・既存機能・情報 */
function ReviewRunPanel({ run, setRun, active, browserState, onBack, onReuse }: { run: ReviewRun; setRun: (run: ReviewRun | null) => void; active: boolean; browserState: BrowserState | null; onBack: () => void; onReuse: () => void }) {
  const [runs, setRuns] = useState<ReviewSummary[]>([]);
  const remembered = runViews.get(run.id);
  const [targetId, setTargetId] = useState(remembered?.targetId ?? run.targets[0]?.id ?? '');
  const [view, setView] = useState<View>(remembered?.view ?? (run.automation ? 'live' : 'after'));
  const [opened, setOpened] = useState(remembered?.opened ?? Boolean(run.automation));
  const opening = useRef(false);
  useEffect(() => { if (!opening.current) runViews.set(run.id, { targetId, view, opened }); }, [run.id, targetId, view, opened]);
  // 裏に回っていた欄に戻った: 別の欄で選んだ対象から続ける
  useEffect(() => {
    const next = active ? runViews.get(run.id) : undefined;
    if (!next) return;
    // 別の欄で対象を替えていたら、前の対象の証拠の絞り込みは外す（新しい対象の証拠が隠れないように）
    if (next.targetId !== targetId) { setTargetId(next.targetId); setEvidenceIds(null); }
    setView(next.view); setOpened(next.opened);
  }, [active]);
  // 対象を替えたら、手動の確認は開き直すまで撮影させない（前の対象の画面のまま撮らない）
  const selectTarget = (id: string, next: View = 'after') => { following.current = false; setTargetId(id); setEvidenceIds(null); setView(next); if (!run.automation) setOpened(false); };
  const [ready, setReady] = useState(false);
  const [actual, setActual] = useState('');
  const [result, setResult] = useState<ReviewResult['state']>('judgement');
  const [evidenceIds, setEvidenceIds] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [updated, setUpdated] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endReason, setEndReason] = useState('');
  const [panel, setPanel] = useState<Panel>('checks');
  const following = useRef(true);
  const showEvidence = (ids: string[]) => { following.current = false; setEvidenceIds(ids); setView('after'); };
  const target = run.targets.find((x) => x.id === targetId);
  const visibleEvidence = target?.evidence.filter((e) => evidenceIds === null || evidenceIds.includes(e.id)) ?? [];
  const after = [...visibleEvidence].reverse().find((x) => x.side === 'after');
  const stale = Boolean(run.superseded) || updated || runs.some((x) => x.pr.url === run.pr.url && x.at > run.at && x.pr.head !== run.pr.head);
  useEffect(() => { setReady(false); }, [browserState?.url, browserState?.loading]);
  useEffect(() => {
    let alive = true;
    void window.echo.reviewList().then((history) => alive && setRuns(history)).catch(() => undefined);
    return () => { alive = false; };
  }, [run.id]);
  useEffect(() => { setActual(''); setResult('judgement'); setReady(false); }, [targetId]);
  useEffect(() => {
    if (run.automation?.status !== 'running' && !run.queued) return;
    let alive = true;
    const refresh = async () => {
      try {
        const next = await window.echo.reviewRead(run.id);
        if (!alive) return;
        setRun(next);
        if (following.current && next.automation?.targetId) { setTargetId(next.automation.targetId); setOpened(true); setView('live'); }
      } catch (e) { if (alive) setError(ipcErrorMessage(e)); }
    };
    const timer = setInterval(() => void refresh(), 1000);
    void refresh();
    return () => { alive = false; clearInterval(timer); };
  }, [run.id, run.automation?.status, run.queued]);
  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (e) { setError(ipcErrorMessage(e)); } finally { setBusy(false); }
  };
  const open = async () => {
    if (!targetId) return;
    setOpened(false); setReady(false);
    // 別のタブへ移るとき、移った先の右の欄がこの対象から始められるよう先に覚える
    runViews.set(run.id, { targetId, view: 'live', opened: true });
    opening.current = true;
    try { await window.echo.reviewOpen(run.id, targetId); }
    catch (e) { runViews.set(run.id, { targetId, view, opened: false }); throw e; }
    finally { opening.current = false; }
    setView('live'); setOpened(true);
  };
  const running = run.automation?.status === 'running';
  const canResume = run.automation?.mode !== 'inputs' || run.targets.some(reviewTargetPending);
  const done = run.targets.filter((x) => ['expected', 'different'].includes(x.results.at(-1)?.observed ?? x.results.at(-1)?.state ?? '')).length;
  const unresolved = unresolvedReviewCount(run);
  const rest = unresolvedReview(run);
  // 「未解決 51 件」だけでは何が残っているか分からないので、内訳を並べる（#1683）
  const restText = [rest.screens && t('確認画面 {n}', { n: rest.screens }), rest.tests && t('既存テスト {n}', { n: rest.tests }), rest.files && t('未特定の変更 {n}', { n: rest.files })].filter(Boolean).join(' · ');
  const renderResults = () => target && (<details className="review-history-list" open={!run.automation && Boolean(target.results.length)}><summary>{t('判断の履歴')} · {target.results.length}</summary>{[...target.results].reverse().map((r, i) => <article key={i}><strong>{resultLabel(r.state)}</strong>{r.observed && (r.method === 'ai' || r.state === 'judgement') && <div>{r.method === 'ai' ? t('AI の観測') : t('人の判断（確かめた版は不明）')}: {resultLabel(r.observed)}</div>}{stale && <span className="review-badge">{t('前の版の結果')}</span>}<p>{r.actual}</p>{r.inputEvidence && <ReviewInputEvidence raw={r.inputEvidence} />}{r.actor?.name && <span>{r.actor.name}</span>}<time>{new Date(r.at).toLocaleString()}</time><div>{r.method === 'ai' ? t('AI による確認') : t('手動の判断')} · {t('証拠 {n} 件', { n: r.evidence.length })}</div><button type="button" onClick={() => showEvidence(r.evidence)}>{t('この判断の証拠を見る')}</button></article>)}</details>);

  // AI の確認は版が分からないので「判断待ち」で残し、AI が見た結果は observed に持つ。数・色・一覧は AI が見た結果で出す（詳しい判断は選んだ画面に）
  const stateOf = (x: ReviewRun['targets'][number]): TargetState => { const r = x.results.at(-1); return !r ? 'pending' : r.state === 'judgement' && r.observed ? r.observed : r.state; };
  const counts = run.targets.reduce<Partial<Record<TargetState, number>>>((m, x) => ({ ...m, [stateOf(x)]: (m[stateOf(x)] ?? 0) + 1 }), {});
  // 結果が付いた画面は確認中とみなさない（既存テストの実行中なども、最後の画面の名前が残る）
  const current = running ? run.targets.find((x) => x.id === run.automation?.targetId && !x.results.length)?.id : undefined;
  const currentName = run.targets.find((x) => x.id === current)?.name;
  const latest = target?.results.at(-1);
  const statusText = run.ended ? t('確認終了') : run.queued ? t('順番待ち: ほかの AI の操作かテストが終わったら、自動で始めます') : running && currentName ? t('AI が確認中: {name}', { name: currentName }) : run.automation?.message || t('今回の確認 {done} / {total} 件', { done, total: run.targets.length });
  const targetStateText = (x: ReviewRun['targets'][number]) => x.id === current ? t('確認中') : x.results.length ? resultLabel(stateOf(x) as ReviewResult['state']) : x.inputStartedAt ? t('試行開始済み・観測未完了') : t('未実行');
  const jumpUnresolved = () => {
    const pending = run.targets.find((x) => !['expected', 'excluded'].includes(x.results.at(-1)?.state ?? ''));
    if (pending) { if (pending.id !== targetId) selectTarget(pending.id); setPanel('checks'); }
    else setPanel(run.unmapped.length ? 'details' : 'tests');
  };

  return <section className="review-workspace review-docked review-run" aria-label={t('PR の確認')}>
    <header className="review-header">
      <button type="button" className="review-back" title={t('結果を記録する確認項目')} aria-label={t('結果を記録する確認項目')} onClick={onBack} disabled={busy || running}>‹</button>
      <span className="review-title" title={run.pr.title}>{run.pr.title}</span>
      {(stale || run.settings.afterSha) && <span className="review-badge review-revision" title={run.settings.afterSha}>{stale ? t('前の版の結果') : run.settings.afterSha.slice(0, 7)}</span>}
    </header>
    {error && <div className="review-error" role="alert">{error}</div>}
    <div className="review-summary" data-review-summary="">
      <div className="review-summary-line" role="status"><span className={`review-status-dot ${running ? 'running' : ''}`} /><strong title={run.automation?.message}>{statusText}</strong></div>
      {run.environment && <div className="review-environment-status"><span>{run.environment.kind === 'local' ? t('ローカル') : t('サーバー')} · {run.environment.url} · {run.automation?.account}</span><span>{run.environment.claimedSha && run.environment.claimedSha !== run.pr.head ? t('対象の版と不一致・参考結果') : t('配置された版は未確認・参考結果')}</span>{run.environment.claimedSha && <code>{t('配置した版の申告')}: {run.environment.claimedSha.slice(0, 7)}</code>}</div>}
      {run.automation && !run.ended && run.targets.length > 0 && <div className="review-progress">{t('確認した画面 {done} / {total}', { done: run.targets.filter((x) => x.results.length).length, total: run.targets.length })}</div>}
      <div className="review-counts">
        {TARGET_STATES.filter((s) => counts[s]).map((s) => <span key={s} className={`review-count is-${s}`}>{s === 'pending' ? t('未実行') : resultLabel(s)} {counts[s]}</span>)}
      </div>
      <div className="review-actions">
        {run.automation && !run.ended && (running || run.queued ? <button type="button" onClick={() => void act(async () => { await window.echo.reviewAutoStop(run.id); setRun(await window.echo.reviewRead(run.id)); })}>{run.queued ? t('順番待ちをやめる') : t('自動確認を停止')}</button> : <button type="button" className="primary" disabled={busy || stale || !canResume} onClick={() => void act(async () => { following.current = true; setRun(await window.echo.reviewAutoResume(run.id)); setView('live'); setOpened(true); })}>{t('AI に続きから確認させる')}</button>)}
        {unresolved > 0 && <button type="button" className="review-unresolved" onClick={jumpUnresolved}>{t('未解決 {n} 件', { n: unresolved })}</button>}
      </div>
      {!run.ended && restText && <div className="review-progress">{t('未解決')}: {restText}</div>}
    </div>
    {notice && <div className="review-notice" role="status">{notice}</div>}
    {busy && <div className="review-notice" role="status">{t('準備中')}</div>}
    {stale && <div className="review-notice">{t('前の版の結果')} <button type="button" onClick={onBack}>{t('新しい版で確認')}</button></div>}
    {ending ? <form className="review-setup" onSubmit={(e) => { e.preventDefault(); void act(async () => { setRun(await window.echo.reviewEnd(run.id, endReason)); setEnding(false); }); }}>
      <h3>{t('未解決 {n} 件', { n: unresolved })}</h3>
      <ul>{run.targets.filter((x) => !['expected', 'excluded'].includes(x.results.at(-1)?.state ?? '')).map((x) => <li key={x.id}>{x.name} · {x.results.length ? resultLabel(x.results.at(-1)?.state) : x.inputStartedAt ? t('試行開始済み・観測未完了') : t('未実行')}</li>)}{run.targets.flatMap((x) => (x.hypotheses ?? []).filter((n) => n.verdict?.state !== 'not-reproduced').map((n) => <li key={n.id}>{x.name} · {t('問題の仮説')}: {n.title} · {n.verdict?.state === 'reproduced' ? t('再現した') : n.verdict ? t('判断できなかった') : t('未実行')}</li>))}{run.unmapped.map((f) => <li key={f}>{t('未特定')}: {f}</li>)}{run.automation?.tests.filter((test) => test.state !== 'passed').map((test) => <li key={test.id}>{t('既存機能の検証')}: {test.title} · {test.detail || test.state}</li>)}</ul>
      <label>{t('終了する理由')}<textarea required value={endReason} onChange={(e) => setEndReason(e.target.value)} /></label>
      <div className="review-actions"><button type="submit" disabled={busy}>{t('確認を終了')}</button><button type="button" onClick={() => setEnding(false)}>{t('レビューに戻る')}</button></div>
    </form> : <div className="review-body">
      <nav className="review-panel-tabs" role="tablist" aria-label={t('レビュー情報')}>
        {(['checks', 'tests', 'details'] as const).map((id) => <button key={id} type="button" role="tab" aria-selected={panel === id} className={panel === id ? 'on' : ''} onClick={() => setPanel(id)}>
          <PanelIcon panel={id} />{panelLabel(id)}{id === 'checks' && ` ${run.targets.length}`}{id === 'tests' && run.automation?.tests.some((x) => x.state === 'failed' || x.state === 'blocked') && <i className="sb-dot ng side-tab-dot" />}
        </button>)}
      </nav>
      <div className="review-panel-content">
        <div className="review-inspector" hidden={panel !== 'checks'} onFocusCapture={(e) => { if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) following.current = false; }}>
          {!run.targets.length && !running && <div className="review-empty"><h3>{run.automation ? t('画面で確認する対象はありません') : t('確認対象が見つかりません')}</h3></div>}
          {run.targets.length > 0 && <ol className="review-target-list" aria-label={t('確認対象')}>
            {run.targets.map((x) => <li key={x.id}><button type="button" data-target={x.id} aria-current={targetId === x.id ? 'true' : undefined} disabled={busy} onClick={() => selectTarget(x.id)}>
              <i className={`review-dot is-${stateOf(x)}${x.id === current ? ' running' : ''}`} /><span className="review-target-row-name">{x.name}</span><span className="review-target-row-state">{targetStateText(x)}{stale && x.results.length > 0 && ` · ${t('前の版の結果')}`}</span>
            </button></li>)}
          </ol>}
          {target && <section className="review-target-detail" aria-label={target.name}>
            <h3 className="review-target-name">{target.name}</h3>
            <div className={`review-target-state is-${stateOf(target)}`}>{latest ? resultLabel(latest.state) : targetStateText(target)}{latest?.observed && latest.observed !== latest.state && <span> · {t('AI の観測')}: {resultLabel(latest.observed)}</span>}{latest && <span> · {latest.method === 'ai' ? t('AI による確認') : t('手動の判断')}</span>}</div>
            {latest?.actual && <p className="review-observed">{latest.actual}</p>}
            {latest?.inputEvidence && <ReviewInputEvidence raw={latest.inputEvidence} />}
            {after && <figure className="review-after"><div className="review-shot"><img src={after.image} alt={t('変更後の画面')} /></div><figcaption>{t('変更後')} · {after.sha ? <span title={after.sha}>{after.sha.slice(0, 7)}</span> : t('版不明')} · <span className="review-after-url">{after.url}</span> · <time>{new Date(after.at).toLocaleString()}</time></figcaption></figure>}
            <h4>{t('確認する操作')}</h4><p>{target.steps}</p>
            <h4>{t('期待する結果')}</h4><p>{target.expected}</p>
            <div className="review-actions">
              {evidenceIds && <button type="button" onClick={() => setEvidenceIds(null)}>{t('最新の証拠に戻る')}</button>}
              <button type="button" disabled={busy || running || Boolean(run.ended)} onClick={() => { following.current = false; void act(() => open()); }}>{t('ブラウザで開く')}</button>
              <button type="button" onClick={() => void act(async () => { await window.echo.reviewCopy(run.id, target.id); setNotice(t('修正に必要な情報をコピーしました')); })}>{t('修正用にコピー')}</button>
            </div>
            {!run.automation && opened && view === 'live' && <div className="review-capture"><label><input type="checkbox" checked={ready} onChange={(e) => setReady(e.target.checked)} />{t('役割・データ・表示の準備を確認した')}</label><button disabled={busy || !ready || Boolean(run.ended)} type="button" onClick={() => void act(async () => { const saved = await window.echo.reviewCapture(run.id, target.id, ready); setRun(saved); setEvidenceIds(null); setView('after'); setReady(false); })}>{t('証拠を撮影')}</button></div>}
            {target.inputProbe && <div className="review-input-result"><strong>{target.inputProbe.field}</strong><span>{target.results.at(-1)?.inputAttempted ? t('入力を試行済み') : target.inputStartedAt ? t('試行開始済み・観測未完了') : t('入力の試行は未確認')}</span><pre>{JSON.stringify(REVIEW_INPUT_VALUES[target.inputProbe.kind])}</pre><details><summary>{t('変更の根拠')}</summary><code>{target.inputProbe.file}</code><pre>{target.inputProbe.quote}</pre></details><details><summary>{t('再試行の手順')}</summary><p>{t('開始済みの入力は繰り返しません。検証用データを初期状態に戻し、「新しい確認」から開始してください。')}</p><button type="button" disabled={busy || running} onClick={onBack}>{t('新しい確認')}</button></details></div>}
            {!run.ended && <details open={!run.automation}><summary>{t('手動の判断')}</summary><form onSubmit={(e) => { e.preventDefault(); void act(async () => { setRun(await window.echo.reviewResult(run.id, target.id, { state: result, actual })); setNotice(t('判断を保存しました')); setActual(''); }); }}>
              <label>{t('実際の結果・理由')}<textarea required value={actual} onChange={(e) => setActual(e.target.value)} /></label>
              <label>{t('手動の判断')}<select aria-label={t('手動の判断')} value={result} onChange={(e) => setResult(e.target.value as ReviewResult['state'])}>{(['judgement', 'expected', 'different', 'blocked', 'excluded'] as const).map((s) => <option key={s} value={s}>{resultLabel(s)}</option>)}</select></label>
              <button type="submit" disabled={busy || running || stale}>{t('判断を保存')}</button>
            </form></details>}
            {renderResults()}
            <details className="review-more"><summary>{t('詳しく')}</summary>
              <h4>{t('推定した影響')}</h4>{target.reasons.map((r) => <div className="review-source" key={r}>{r}</div>)}
              {target.reason && <p>{target.reason}</p>}
              <details><summary>{t('確認条件')}</summary><p>{run.settings.role || t('役割は未指定')}</p><p>{run.settings.data || t('開始データは未指定')}</p></details>
              <h4>{t('問題の仮説')}</h4>
              {!run.ended && <button type="button" disabled={busy || running || stale || Boolean(target.hypotheses?.length)} onClick={() => void act(async () => { const next = await window.echo.reviewHypotheses(run.id, target.id); setRun(next); if (!next.targets.find((x) => x.id === target.id)?.hypotheses?.length) setNotice(t('根拠のある仮説はありませんでした')); })}>{t('AI で注意点を作る')}</button>}
              {target.hypotheses?.map((note) => <Hypothesis key={note.id} note={note} onEvidence={showEvidence} disabled={busy || stale || Boolean(run.ended)} onSave={(state, reason, approved) => void act(async () => { setRun(await window.echo.reviewHypothesisResult(run.id, target.id, note.id, state, reason, approved)); })} />)}
              <details><summary>{t('AI に渡す変更の抜粋')}</summary>{run.pr.files.filter((f) => target.reasons.includes(f.path)).map((f) => <div key={f.path}><div className="review-source">{f.path}</div><pre>{f.patch || t('変更内容は未取得')}</pre></div>)}</details>
              {after && <details><summary>{t('記録した操作')}</summary><ol>{after.history.map((step, i) => <li key={i}>{step.describe}</li>)}</ol></details>}
            </details>
          </section>}
          <ReviewRelatedRows collapsed reference={{ run: run.id }} refreshKey={`${run.id}:${run.automation?.status ?? ''}:${run.targets.map((x) => x.results.length).join(',')}:${run.automation?.tests.map((x) => x.state).join(',') ?? ''}`} onScreen={(id) => { const hit = run.targets.find((x) => x.screenId === id); if (hit) selectTarget(hit.id); }} />
        </div>
        <div hidden={panel !== 'tests'}>
          {run.automation && <div className="review-regression">{!run.automation.tests.length && <p>{t('関連する既存テストは見つかりませんでした')}</p>}{run.automation.tests.map((test) => <div key={test.id}><strong>{test.title}</strong> · {testLabel(test.state)}<span>{test.reason}</span>{test.detail && <p>{test.detail}</p>}{test.runId && <code>{test.runId}</code>}{Boolean(test.attempts?.length) && <details><summary>{t('実行の履歴')}</summary>{test.attempts!.map((attempt, index) => <article key={index}><span>{new Date(attempt.at).toLocaleString()} · {testLabel(attempt.state)}</span>{attempt.detail && <p>{attempt.detail}</p>}{attempt.runId && <code>{attempt.runId}</code>}</article>)}</details>}</div>)}</div>}
          {!run.automation && <p>{t('既存機能の検証: 未接続')}</p>}
        </div>
        <div className="review-info" hidden={panel !== 'details'}>
          {run.automation && run.automation.mode !== 'inputs' && <button type="button" disabled={busy || running || stale} onClick={onReuse}>{t('同じ確認項目を別の実行先で使う')}</button>}
          <div className="review-pr-info"><div><strong>{reviewLabel(run.pr)} {run.pr.title}</strong><div className="review-version"><span>{t('共通祖先')} <code title={run.pr.ancestor}>{run.pr.ancestor.slice(0, 7)}</code> → <code title={run.pr.head}>{run.pr.head.slice(0, 7)}</code></span><span>{t('取り込み先')} <code title={run.pr.base}>{run.pr.base.slice(0, 7)}</code></span><span>{run.targets.length && run.targets.every((x) => x.evidence.some((e) => e.side === 'after')) ? t('準備完了') : run.targets.some((x) => x.evidence.length) ? t('一部を確認できる') : t('準備に対応が必要')}</span></div></div><div className="review-actions"><button type="button" disabled={busy} onClick={() => void act(async () => { setUpdated(await window.echo.reviewLatest(run.id)); setRun(await window.echo.reviewRead(run.id)); setNotice(t('更新を確認しました')); })}>{t('PR の更新を確認')}</button>{!run.pr.change && <button type="button" onClick={() => void window.echo.reviewOpenPr(run.id)}>{t('PR を開く')}</button>}</div></div>
          <details open={Boolean(run.unmapped.length)}><summary>{t('未特定の変更 {n} 件', { n: run.unmapped.length })}</summary>{run.unmapped.map((f) => <div className="review-source" key={f}>{f}</div>)}</details>
          {run.automation && <><details><summary>{t('画面確認を省略 {n} 件', { n: run.automation.skipped.length })}</summary>{run.automation.skipped.map((s) => <div className="review-source" key={s.file}>{s.file}<p>{s.reason}</p></div>)}</details><details><summary>{t('AI の進み具合')}</summary>{run.automation.log.slice(-20).map((entry, i) => <p key={i}>{entry.text}</p>)}</details></>}
          <p>{t('今回の確認 {done} / {total} 件', { done, total: run.targets.length })}</p>
          {run.ended && <p>{t('確認終了')} · {t('未解決 {n} 件', { n: run.ended.unresolved })} · {run.ended.reason}</p>}
          <div className="review-actions"><button type="button" onClick={() => void act(async () => { await window.echo.reviewReveal(); })}>{t('保存先を開く')}</button>{!run.ended && <button type="button" disabled={running} onClick={() => { setEnding(true); setEndReason(''); }}>{t('確認を終了')}</button>}<button type="button" disabled={busy || running} onClick={() => void act(async () => { await window.echo.reviewTrash(run.id); await window.echo.reviewTabRun(null); setRun(null); })}>{t('レビューをゴミ箱へ')}</button></div>
        </div>
      </div>
    </div>}
  </section>;
}
