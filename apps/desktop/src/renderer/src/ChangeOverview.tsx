import { useEffect, useRef, useState } from 'react';
import type { ReviewChangeView } from '../../main/review/changes';
import type { ReviewRun, ReviewTarget } from '../../main/review/types';
import { ipcErrorMessage } from './lib/attachments';
import { t } from './lib/i18n';
import { pendingReason, screenOutcome, type ChangeNote, changeNotes, elapsedText, groupFiles, changeTestCounts, codeReviewNotes, effectText, humanVerdict, impactSource, impactView, securityView, useCaseName, summaryLines, noScreenFiles, reviewNotesByScreen, sideImage, regressionItems, type CodeReviewSummary } from './lib/change-overview';
import { ChangeReport } from './ChangeReport';
import { ChangeCode } from './ChangeCode';
import { ChangeFocus } from './ChangeFocus';
import { SeenCheck } from './SeenCheck';
import { ScreenChecks } from './ScreenChecks';
import './change-overview.css';

/**
 * 変更を開いた本文（変更中心の画面 ①）。何が変わったか・変わった画面（前と後の写真と echo の付箋）・echo が流したテストを、
 * 眺めるだけで分かる形で出す。人が押すのは「見に行く」と「見た」だけ。中身は AI の確認（_local/reviews/）から読む
 */
export function ChangeOverview({ changeId, onOpenChange, onLook, onTests, onGone, onError }: {
  changeId: string;
  /** まとめた変更の中の 1 件を開く */
  onOpenChange: (id: string) => void;
  /** 開いていた変更が消えた（一覧の × など） */
  onGone: () => void;
  /** ブラウザへ移る（見に行く・AI のタブを見る） */
  onLook: () => void;
  onTests: () => void;
  onError: (message: string) => void;
}) {
  const [starting, setStarting] = useState(false);
  const screens = useRef<HTMLDivElement>(null);
  const [change, setChange] = useState<ReviewChangeView | null | undefined>(undefined);
  const gone = useRef(onGone);
  gone.current = onGone;
  const [run, setRun] = useState<ReviewRun | null>(null);
  /** 前の写真が無い画面に当てた過去の写真（操作の履歴から） */
  /** コードレビューの結果（gnosis-echo code-review が手元に残したもの）。sameHead が false なら前の版の結果 */
  const [codeReview, setCodeReview] = useState<{ record: CodeReviewSummary; sameHead: boolean } | null>(null);
  /** AI が画面で確かめた結果（npm run review -- screen が共有の ref に残したもの・紙芝居つき #1271） */
  const [screenCheck, setScreenCheck] = useState<Awaited<ReturnType<typeof window.echo.changeScreenCheck>>>(null);
  const [allReviewNotes, setAllReviewNotes] = useState(false);
  /** コードの付箋から開く場所 */
  const [focus, setFocus] = useState<{ file: string; line: number | null; n: number } | null>(null);
  /** 変わったファイル（AI を待たずに出す）。読めなければ null のまま */
  const [changed, setChanged] = useState<{ files: Array<{ path: string; status: string; previous?: string; patch?: string }>; body: string } | null>(null);
  const [allFiles, setAllFiles] = useState(false);
  /** 使う人から見た要約。null = 無い・作れない、undefined = 作っている最中 */
  const [summaryText, setSummaryText] = useState<string | null | undefined>(undefined);
  /** コードレビューの記録が無い変更の、アプリの AI の影響とセキュリティの見立て（版ごとに 1 回） */
  const [assessment, setAssessment] = useState<Awaited<ReturnType<typeof window.echo.changeAssessment>>>(null);
  /** 概要（画面・付箋・テスト）か コード（差分） */
  const [tab, setTab] = useState<'overview' | 'code'>('overview');
  /** AI が確認項目を作っている間の経過を 1 秒ごとに */
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  /** 読めなかった（一覧・AI の確認）。結果が無いのとは分けて出し、読み直せるようにする */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  /** 付箋を全部出している画面 */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  /** 写真を大きく見ている画面（カードの写真を押す） */
  const [compare, setCompare] = useState<string | null>(null);
  /** デグレを書き出す下書きを開いている */
  const [reporting, setReporting] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        // 前の版（一覧の畳みから開いた）は changeList に無い
        const found = (await window.echo.changeList()).changes.find((c) => c.id === changeId) ?? await window.echo.changeGet(changeId) ?? null;
        if (!alive) return;
        if (!found) { setChange(null); gone.current(); return; }
        const read = found.run ? await window.echo.reviewRead(found.run) : null;
        if (!alive) return;
        setChange(found);
        setRun(read);
        // コードレビューの結果は無くても困らない（まだ回していない・別の PC で回した）
        const review = await window.echo.changeCodeReview(found.id).catch(() => null);
        if (alive) setCodeReview(review);
        const checked = await window.echo.changeScreenCheck(found.id).catch(() => null);
        // 読み直しても同じなら置き換えない（開いた紙芝居を閉じない）
        if (alive) setScreenCheck((prev) => (JSON.stringify(prev) === JSON.stringify(checked) ? prev : checked));
        setLoadError(null);
      } catch (e) {
        if (alive) setLoadError(ipcErrorMessage(e));
      }
    };
    void load();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const later = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 250);
    };
    // 変更の一覧が変わったとき と、確認の結果が保存されたとき（review:result などは flowChanged だけを知らせる）
    const off = window.echo.onChangeChanged(later);
    const offReview = window.echo.onReviewFlowChanged(later);
    return () => { alive = false; off(); offReview(); if (timer) clearTimeout(timer); };
  }, [changeId, reload]);
  // 変わったファイルは版ごとに 1 回（開いた瞬間に出す。AI を待たない）
  const head = change?.head;
  useEffect(() => {
    if (!head) return;
    let alive = true;
    void window.echo.changeFiles(changeId).then((v) => { if (alive) setChanged(v); }).catch(() => undefined);
    return () => { alive = false; };
  }, [changeId, head]);
  // 要約も版ごとに 1 回。AI の確認を待たない（小さい入力で別に作る）
  useEffect(() => {
    if (!head) return;
    let alive = true;
    setSummaryText(undefined);
    void window.echo.changeSummary(changeId).then((v) => { if (alive) setSummaryText(v); }).catch(() => { if (alive) setSummaryText(null); });
    return () => { alive = false; };
  }, [changeId, head]);
  // 影響とセキュリティの見立ても版ごとに 1 回（その版のコードレビューの記録があれば main が作らず null を返す）
  useEffect(() => {
    if (!head) return;
    let alive = true;
    setAssessment(null);
    void window.echo.changeAssessment(changeId).then((v) => { if (alive) setAssessment(v); }).catch(() => undefined);
    return () => { alive = false; };
  }, [changeId, head]);
  const since = change?.planningSince;
  useEffect(() => {
    if (!since) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { onError(ipcErrorMessage(e)); } finally { setBusy(false); }
  };
  const failed = loadError && (
    <div className="co-load-error" role="alert">
      <span>{t('読み込めませんでした: {message}', { message: loadError })}</span>
      <button type="button" onClick={() => setReload((n) => n + 1)}>{t('読み直す')}</button>
    </div>
  );
  // 開いた直後にも読み込み中と分かるようにする
  if (change === undefined) return <div className="co-root">{failed || <span role="status">{t('読んでいます')}</span>}</div>;
  if (!change) return <div className="co-root co-empty">{t('変更が見つかりません')}</div>;
  const queued = change.state === 'queued';
  const live = change.state === 'running' || change.state === 'planning' || queued;
  const planned = run?.automation?.planned;
  const seen = new Set(change.seen ?? []);
  const summary = summaryLines(summaryText ?? null, codeReview?.record ?? null);
  const reviewNotes = codeReview ? codeReviewNotes(codeReview.record, allReviewNotes ? Infinity : 5, run) : null;
  // 影響の「この変更で変わること」は、要約が AI の文のときだけ出す（無ければ「何が変わったか」がもうこの一覧。summaryLines）
  const source = impactSource(codeReview, assessment);
  const impact = source ? impactView(source.record) : null;
  const security = source ? securityView(source.record) : null;
  const reviewByScreen = reviewNotesByScreen(codeReview?.record ?? null, run, 2, expanded);
  const openCode = (where: { file: string; line: number | null }) => { setFocus({ ...where, n: (focus?.n ?? 0) + 1 }); setTab('code'); };
  const noteView = (note: ChangeNote, i: number) => note.where
    ? <button key={i} type="button" className={`co-note co-note-link ${note.kind}`} title={t('コードの場所を開く')} onClick={() => openCode(note.where!)}><b>{note.label}</b> {note.text}</button>
    : <div key={i} className={`co-note ${note.kind}`}><b>{note.label}</b> {note.text}</div>;
  const files = noScreenFiles(run);
  const comparing = compare ? run?.targets.find((x) => x.id === compare) ?? null : null;
  const tests = changeTestCounts(run);
  const { counts, attention } = screenOutcome(run?.targets ?? []);
  const focusScreen = attention ?? run?.targets[0];
  const regressions = regressionItems(run).length;
  const firstResult = attention?.results.at(-1);
  const firstIssue = firstResult?.state === 'different' ? t('想定と異なる') : firstResult?.state === 'judgement' ? t('判定保留') : firstResult ? t('確認できず') : t('未確認');
  const showScreens = () => {
    setTab('overview');
    requestAnimationFrame(() => {
      const section = screens.current;
      const card = Array.from(section?.querySelectorAll<HTMLElement>('[data-target]') ?? []).find((x) => x.dataset.target === focusScreen?.id);
      card?.focus({ preventScroll: true });
      (card ?? section)?.scrollIntoView({ block: 'start' });
    });
  };
  const look = (target: ReviewTarget) => act(async () => {
    // 別のブランチ（worktree）の変更は echo が切り替えないので見に行けない（PR を出して「PR の確認」で確かめる）
    if (!change.current) return;
    // AI が流している間はそのタブを見せるだけ。終わった確認は、確認したアカウントのその変更のタブだけを対象の画面へ移す（main が決める）
    // ログインが切れていたときは、開いたタブ（ログイン画面）を見せたうえで理由を出す
    const note = await window.echo.changeLook(change.id, target.id);
    onLook();
    if (note) onError(note);
  });
  return (
    <div className="co-root">
      <header className="co-head">
        <h1 className="co-title">{change.title}</h1>
        <span className="co-sub">{[change.branch, change.members ? t('{n} 件の変更', { n: change.members.length }) : change.label, /^[#!]/.test(change.label) && change.url.startsWith('echo-change:') ? change.head.slice(0, 7) : '', run ? t('ファイル {n}', { n: run.pr.files.length }) : ''].filter(Boolean).join(' · ')}</span>
        <span className="co-spacer" />
        {!change.current ? (
          <span className="co-state" role="status">{t('別のブランチ')}</span>
        ) : (
          <>
            {/* 動いている AI を止めずに見る。止めて引き取るのは「止めて自分で触る」 */}
            {((live && !queued) || change.run) && <button type="button" className={live && !queued ? 'co-primary' : undefined} disabled={busy} onClick={() => void act(async () => { await window.echo.changeOpen(change.id); onLook(); })}>{t('AI のタブを見る')}</button>}
            {queued && <button type="button" disabled={busy} onClick={() => void act(async () => { await window.echo.changeStop(change.id); setReload((n) => n + 1); })}>{t('順番待ちをやめる')}</button>}
            {live && !queued && <button type="button" disabled={busy} onClick={() => void act(async () => { await window.echo.changeIntervene(change.id); onLook(); })}>{t('止めて自分で触る')}</button>}
            {!live && change.state !== 'done' && !change.superseded && <button type="button" className="co-primary" disabled={busy} onClick={() => void act(async () => {
              setStarting(true);
              try { await window.echo.changeFlow(change.id); setReload((n) => n + 1); } finally { setStarting(false); }
            })}>{starting ? t('確認を準備中…') : t('AI で確かめる')}</button>}
          </>
        )}
      </header>
      {failed}
      {change.members && (
        <section className="co-card co-bundle" aria-label={t('まとめた変更')}>
          <h2 className="co-h">{t('まとめた変更')}</h2>
          <ul className="co-members">
            {change.members.map((m) => <li key={m.url}><span className="co-sub">{m.label}</span> <button type="button" disabled={busy} onClick={() => void act(async () => onOpenChange(await window.echo.changeAdd(m.url)))}>{m.title}</button></li>)}
          </ul>
        </section>
      )}
      {(change.batch || change.superseded) && (
        <div className="co-state">
          {change.batch && <div>{t('まとめて確認: {labels}', { labels: change.batch.join(', ') })}</div>}
          {change.superseded && change.state !== 'skipped' && <div>{t('前の版（いまは {sha}）', { sha: change.superseded.head.slice(0, 7) })}</div>}
        </div>
      )}
      {starting ? <div role="status">{t('確認を準備中…')}</div>
        : queued ? <div className="co-state planning" role="status"><b>{t('順番待ち')}</b> {change.message}</div>
        : change.state === 'planning' ? <div className="co-state planning" role="status">{change.planningSince ? t('AI が差分を読んで、確かめる画面を決めています（{elapsed}）', { elapsed: elapsedText(change.planningSince, now) }) : change.message}</div>
        : change.state === 'failed' ? <div className="co-note warn" role="alert"><b>{t('始められませんでした')}</b> {change.message}</div>
        : run ? (
          <section className="co-card co-outcome" aria-label={t('この変更の確認結果')}>
            <div role="status">
              <div className="co-screen-head">
                <h2 className="co-h">{live ? t('AI が確認中') : change.state === 'waiting' ? t('人の対応待ち') : change.state === 'stopped' ? t('止めました') : t('この変更の確認結果')}</h2>
                <span className="co-muted">{change.message}</span>
              </div>
              <div className="co-tests">
                {!run.targets.length && !live && <span>{t('確認した画面はありません')}</span>}
                {counts.expected > 0 && <span className="ok">{t('想定どおり {n} 画面', { n: counts.expected })}</span>}
                {counts.different > 0 && <b className="ng">{t('想定と異なる {n} 画面', { n: counts.different })}</b>}
                {counts.blocked > 0 && <span>{t('確認できず {n} 画面', { n: counts.blocked })}</span>}
                {counts.judgement > 0 && <span>{t('版を確認できず判定保留 {n} 画面', { n: counts.judgement })}</span>}
                {counts.pending > 0 && <span>{t('未確認 {n} 画面', { n: counts.pending })}</span>}
                {counts.excluded > 0 && <span>{t('対象外 {n} 画面', { n: counts.excluded })}</span>}
              </div>
            </div>
            {attention && !live && <div className="co-note info"><b>{attention.name} · {firstIssue}</b> {firstResult ? firstResult.actual : t('まだ確かめていません')}</div>}
            {regressions > 0 && !live && !reporting && <button type="button" className="co-link" onClick={() => setReporting(true)}>{t('デグレを Issue・コメントに書き出す（{n} 画面）', { n: regressions })}</button>}
            {(focusScreen || files.length > 0) && <button type="button" className="co-link" onClick={showScreens}>{focusScreen ? t('「{name}」の確認内容を見る', { name: focusScreen.name }) : t('画面に結びつかなかったファイルを見る')}</button>}
          </section>
        ) : <div className="co-state" role="status">{change.message}</div>}
      {reporting && run && regressions > 0 && <ChangeReport change={change} run={run} onClose={() => setReporting(false)} />}
      {/* 大きな変更は分けて頼み、届いた回から画面を足す（#995）。まだ届いていない回があるうちは、画面が増えると出す */}
      {live && planned && planned.done < planned.total && change.message !== t('確かめる画面を探しています（{done}/{total}）', planned) && <div className="co-state planning" role="status">{t('確かめる画面を探しています（{done}/{total}）', planned)}</div>}
      {!starting && !queued && change.state !== 'planning' && change.state !== 'failed' && tests.total > 0 && (
        <section className="co-card co-tests" aria-label={t('この変更で実行したテスト')}>
          <b>{t('この変更で実行したテスト')}</b>
          {tests.passed > 0 && <span className="ok">{t('成功 {n}', { n: tests.passed })}</span>}
          {tests.failed.length > 0 && <span className="ng">{t('失敗 {n}', { n: tests.failed.length })} · {tests.failed.slice(0, 2).join(' / ')}</span>}
          {tests.other > 0 && <span className="muted">{t('未完了 {n}', { n: tests.other })}</span>}
          <span className="co-spacer" />
          <button type="button" className="co-link" onClick={onTests}>{t('テストの一覧へ')}</button>
        </section>
      )}
      <div className="co-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>{t('概要')}</button>
        <button type="button" role="tab" aria-selected={tab === 'code'} data-tab="code" onClick={() => setTab('code')}>{changed ? t('コード {n}', { n: changed.files.length }) : t('コード')}</button>
      </div>
      {tab === 'code' ? (
        changed ? <ChangeCode files={changed.files} run={run} busy={busy} onLook={(target) => void look(target)} focus={focus} /> : <div className="co-empty">{t('差分を読んでいます')}</div>
      ) : (<>
      {(summary.length > 0 || summaryText === undefined) && (
        <section className="co-card co-summary" aria-label={t('何が変わったか')} aria-busy={summaryText === undefined}>
          <h2>{t('何が変わったか')}</h2>
          {summary.length > 0 ? summary.map((line) => <p key={line}>{line}</p>) : <p className="co-muted" role="status">{t('読んでいます')}</p>}
        </section>
      )}
      {impact && (impact.rows.length > 0 || (summaryText && impact.changes.length > 0)) && (
        <section className="co-card co-impact" aria-label={t('影響')}>
          <div className="co-screen-head"><span className="co-screen-name">{t('影響')}</span>{source && <span className={`co-risk r${source.record.risk}`}>{t('リスク {n}', { n: source.record.risk })}</span>}{source?.assessed && <span className="co-tag">{t('AI の見立て')}</span>}</div>
          {summaryText && impact.changes.length > 0 && (
            <><h3>{t('この変更で変わること')}</h3><ul className="co-changes">{impact.changes.map((c) => <li key={c}>{c}</li>)}</ul></>
          )}
          {impact.rows.length > 0 && <h3>{t('ユースケースへの影響')}</h3>}
          {/* 行に合わせると一言の理由、押すとリスクの理由・担当の判断が開く */}
          {impact.rows.map((row) => (
            <details key={row.useCase} className={`co-impact-row ${row.effect ?? ''}`} title={row.brief || undefined}>
              <summary>
                {row.level !== undefined && <span className={`co-risk r${row.level}`}>{t('リスク {n}', { n: row.level })}</span>}
                <b>{useCaseName(row.useCase)}</b>
                <span>{row.effect ? effectText(row.useCase, row.effect) : row.brief}</span>
              </summary>
              <ul className="co-reasons">{(row.reasons.length ? row.reasons : [row.brief]).map((r) => <li key={r}>{r}</li>)}</ul>
            </details>
          ))}
          {impact.quiet.length > 0 && <p className="co-muted">{t('影響なし: {list}', { list: impact.quiet.map(useCaseName).join(t('・')) })}</p>}
        </section>
      )}
      {security && security.state !== 'unknown' && (
        <section className="co-card co-security" aria-label={t('セキュリティ')}>
          <div className="co-screen-head">
            <span className="co-screen-name">{t('セキュリティ')}</span>
            {security.effect && <span className={`co-tag ${security.effect}`}>{effectText('security', security.effect)}</span>}
          </div>
          {security.state === 'failed' ? <div className="co-note warn">{t('セキュリティの担当が見られませんでした。回し直してください')}</div>
            : security.state === 'skipped' ? <div className="co-note info">{t('セキュリティの担当は呼ばれていません（リスク 0）')}</div>
            : <>
              {security.brief && (
                <details className="co-impact-row" title={security.brief}>
                  <summary><span>{security.brief}</span></summary>
                  {security.reasons.length > 0 && <ul className="co-reasons">{security.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
                </details>
              )}
              {security.findings.length === 0 ? <div className="co-note info">{t('セキュリティの指摘なし')}</div> : security.findings.map((f, i) => (
                <details key={i} className={`co-finding ${f.kind}`}>
                  <summary><b>{f.label}</b> {f.text}</summary>
                  {f.why && <ul className="co-reasons"><li>{f.why}</li></ul>}
                  {f.where && <button type="button" className="co-link" onClick={() => openCode(f.where!)}>{t('コードの場所を開く')}</button>}
                </details>
              ))}
            </>}
        </section>
      )}
      {codeReview && reviewNotes && (
        <section className="co-card co-code" aria-label={t('コードを読んで')}>
          <div className="co-screen-head">
            <span className="co-screen-name">{t('コードを読んで')}</span>
            <span className={`co-risk r${codeReview.record.risk}`}>{t('リスク {n}', { n: codeReview.record.risk })}</span>
            {!codeReview.sameHead && <span className="co-tag">{t('前の版')}</span>}
            {codeReview.record.source === 'shared' && <span className="co-tag">{t('別の PC の結果')}</span>}
            {!codeReview.record.complete && <span className="co-tag">{t('見られなかった担当あり')}</span>}
          </div>
          {reviewNotes.notes.length === 0 ? <div className="co-note info">{Object.keys(reviewByScreen).length > 0 ? t('画面に付けました') : t('気になる点なし')}</div> : reviewNotes.notes.map(noteView)}
          {reviewNotes.more > 0 && <button type="button" className="co-link co-more" onClick={() => setAllReviewNotes(true)}>{t('ほか {n} 件を出す', { n: reviewNotes.more })}</button>}
        </section>
      )}
      {screenCheck && <ScreenChecks changeId={change.id} check={screenCheck} />}
      {run && (run.targets.length > 0 || files.length > 0) && (
        <>
          <h2 className="co-h">{t('変わった画面 {n}', { n: run.targets.length })}</h2>
          <div className="co-screens" ref={screens}>
            {run.targets.map((target) => {
              const last = target.results.at(-1);
              const pending = pendingReason(run, target);
              const after = sideImage(target, 'after');
              const { notes, more } = changeNotes(target, expanded.has(target.id) ? Infinity : 3);
              const isSeen = seen.has(target.id);
              const verdict = humanVerdict(target);
              return (
                <article key={target.id} className={`co-card co-screen ${isSeen ? 'seen' : ''}`} tabIndex={-1} data-target={target.id}>
                  <div className="co-screen-head"><span className="co-screen-name">{target.name}</span>{[...notes, ...(reviewByScreen[target.id]?.notes ?? [])].some((n) => n.kind === 'warn') && <span className="co-flag">{t('気になる')}</span>}</div>
                  {/* 新しい画面 1 枚だけ（前の画面とは見比べない） */}
                  <div className="co-shots">
                    {after ? <figure><button type="button" className="co-zoom" aria-label={t('{name} を大きく見る', { name: target.name })} onClick={() => setCompare(target.id)}><img src={after.image} alt={t('変更後の画面')} /></button><figcaption>{new Date(after.at).toLocaleDateString()}</figcaption></figure>
                      : <figure><div className="co-noshot">{live ? t('echo が撮っています') : t('まだ撮っていません')}</div></figure>}
                  </div>
                  {last?.method === 'ai' && (last.state === 'expected' || (last.state === 'judgement' && last.observed === 'expected')) && <div className="co-note info"><b>{last.state === 'expected' ? t('想定どおり') : t('想定どおりに見えましたが、版を確認できません')}</b> {last.actual}</div>}
                  {pending && <div className="co-note info">{pending}</div>}
                  {notes.map(noteView)}
                  {(reviewByScreen[target.id]?.notes ?? []).map(noteView)}
                  {(reviewByScreen[target.id]?.more ?? 0) > 0 && <button type="button" className="co-link co-more" onClick={() => setExpanded((x) => new Set([...x, target.id]))}>{t('ほか {n} 件を出す', { n: reviewByScreen[target.id]!.more })}</button>}
                  {more > 0 && <button type="button" className="co-link co-more" onClick={() => setExpanded((s) => new Set([...s, target.id]))}>{t('ほか {n} 件を出す', { n: more })}</button>}
                  {verdict && <div className={`co-note ${verdict.state === 'different' ? 'warn' : 'info'}`}><b>{verdict.unknownVersion ? (verdict.state === 'expected' ? t('判断: 想定どおり（確かめた版は不明）') : t('判断: 問題あり（確かめた版は不明）')) : verdict.state === 'expected' ? t('判断: 想定どおり') : t('判断: 問題あり')}</b> {verdict.actual}</div>}
                  <div className="co-screen-actions">
                    <button type="button" disabled={busy} onClick={() => void look(target)}>{t('見に行く')}</button>
                    <SeenCheck seen={isSeen} busy={busy} onSeen={(next) => void act(() => window.echo.changeSeen(change.id, target.id, next))} />
                  </div>
                </article>
              );
            })}
            {files.length > 0 && (
              <article className="co-card co-screen co-noscreen">
                <div className="co-screen-head"><span className="co-screen-name">{t('画面の無い変更 {n}', { n: files.length })}</span></div>
                <ul>{files.slice(0, 4).map((f) => <li key={f.file}><code>{f.file}</code>{f.reason && <span> {f.reason}</span>}</li>)}</ul>
                {files.length > 4 && <span className="co-more">{t('ほか {n} 件', { n: files.length - 4 })}</span>}
              </article>
            )}
          </div>
        </>
      )}
      {changed && changed.files.length > 0 && (!run || run.targets.length === 0) && (
        <section className="co-card co-files" aria-label={t('変わったファイル')}>
          <div className="co-screen-head"><span className="co-screen-name">{t('変わったファイル {n}', { n: changed.files.length })}</span></div>
          {(() => {
            const groups = groupFiles(changed.files), shown = allFiles ? groups : groups.slice(0, 8);
            return <>
              <ul>{shown.map((g) => <li key={g.dir}><code>{g.dir || '/'}</code> <span>{g.names.join(', ')}</span></li>)}</ul>
              {groups.length > shown.length && <button type="button" className="co-link co-more" onClick={() => setAllFiles(true)}>{t('ほか {n} 件を出す', { n: groups.length - shown.length })}</button>}
            </>;
          })()}
        </section>
      )}

      </>)}
      {comparing && (
        <ChangeFocus target={comparing} seen={seen.has(comparing.id)} busy={busy} onClose={() => setCompare(null)}
          onSeen={(next) => void act(() => window.echo.changeSeen(change.id, comparing.id, next))} />
      )}
    </div>
  );
}
