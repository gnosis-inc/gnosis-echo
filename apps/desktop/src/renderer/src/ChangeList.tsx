import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChangeState, ReviewChangeView } from '../../main/review/changes';
import type { ReviewCandidate } from '../../main/review/types';
import { ipcErrorMessage } from './lib/attachments';
import { ago, filterRows, freshChanges, isBundle, listRows, splitTitle, type MergeFilter } from './lib/change-list';
import { t } from './lib/i18n';

/** 確認が終わって、まだ開いていない変更の id（行を開いて戻っても残るように、画面の外に持つ） */
const freshIds = new Set<string>();
const FRESH_SHOWN = 5;

/**
 * 「変更」の画面（開発中の自動起動 #758）。左の項目「変更」を押すと本文に出る画面（設定・比較範囲・一覧）。GitHub / GitLab の最近の PR / MR（開いているもの・マージされたもの）と、
 * まだ push していない手元のコミット・人が足した変更を新しい順に並べ、AI の確認の状態と行の数を出す。PR / MR の行は押したときに変更の行になる。
 * 並べ方は GitHub の PR 一覧に合わせる: 枠の中の 1 行 1 変更、左に状態の印、題は 1 行、番号・sha・ブランチ・いつ・状態の文は 2 行目に小さく、右に数とボタン。
 * 「止めて自分で触る」で AI を止めてそのタブを人が引き取る。別のブランチ（worktree）で作った変更は、人が押してからそのブランチへ移る。
 * 一覧は main の知らせ（change:changed）で読み直す。見出しの「自動で確かめる」は、AI の確認が自動で始まる設定（取り込み・コミット）のどれかが入ならオンと出し、押すとその設定を開く。
 * 定期実行はテストを流すだけで変更の行を作らないので見ない（コミットで流れると読み違えないように）
 */
export function ChangeList({ selected, range, approvals, onSelect: select, onAdd, onOpened, onError, onTriggers }: {
  /** 比較範囲の行（RangeRow）。一覧の先頭に置く */
  range?: ReactNode;
  /** CI の手動承認の承認待ち（ApprovalBox）。一覧の上に置く */
  approvals?: ReactNode;
  /** ＋ 変更を足す（PR / MR・比較範囲を選ぶ画面へ） */
  onAdd: () => void;
  /** 本文に開いている変更 */
  selected: string | null;
  /** 行を押した: 本文にその変更を開く（変更を開く画面） */
  onSelect: (id: string) => void;
  /** AI のタブへ移った（止めて自分で触る） */
  onOpened: () => void;
  /** null は、出ている知らせを消す */
  onError: (message: string | null) => void;
  /** 設定の「自動で確かめる」を開く */
  onTriggers: () => void;
}) {
  const [changes, setChanges] = useState<ReviewChangeView[]>([]);
  /** 左上のアイコンに件数で出ていた変更。絞り込みに関係なく一覧の上に出す */
  const [fresh, setFresh] = useState<ReviewChangeView[]>([]);
  const [freshAll, setFreshAll] = useState(false);
  const onSelect = (id: string) => { freshIds.delete(id); select(id); };
  /** AI の確認が自動で始まる設定か */
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  /** 最近の PR / MR（GitHub の PR 一覧と同じもの）。読めなければ理由 */
  const [remote, setRemote] = useState<{ items: ReviewCandidate[]; error?: string; loading: boolean }>({ items: [], loading: true });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 探す言葉・マージ前/済み・状態の絞り込み（マージ前/済みは次に開いたときも同じ） */
  const [limit, setLimit] = useState(100);
  const [query, setQuery] = useState('');
  const [merge, setMergeState] = useState<MergeFilter>(() => readMerge());
  const setMerge = (m: MergeFilter) => { setMergeState(m); try { localStorage.setItem(MERGE_KEY, m); } catch { /* 保存できなくても絞り込みは効く */ } };
  const [groups, setGroups] = useState<ReadonlySet<string>>(new Set());
  /** 前の版（新しい版に置き換わった変更）。数だけ先に出し、開いたときに 20 件ずつ読む */
  const [oldTotal, setOldTotal] = useState(0);
  const [oldLimit, setOldLimit] = useState(0);
  const [old, setOld] = useState<ReviewChangeView[]>([]);
  /** 読んだ分と、そのときの全体の数（「さらに読み込む」では続きだけ読む。数が変わったら並びがずれるので読み直す） */
  const oldRead = useRef<{ total: number; rows: ReviewChangeView[] }>({ total: 0, rows: [] });
  useEffect(() => {
    let alive = true;
    const load = () => void window.echo.changeList().then((v) => { if (alive) { setChanges(v.changes); setFresh(freshChanges(v.changes, freshIds)); setAuto(v.auto); setOldTotal(v.old ?? 0); } }).catch(() => undefined);
    load();
    const failed = (error: string) => { if (alive) setRemote((prev) => ({ ...prev, error, loading: false })); };
    void window.echo.changeRemote((items) => {
      if (alive) setRemote({ items, loading: true });
    }).then((v) => {
      if (v?.error) failed(v.error);
      else if (alive) setRemote({ items: v?.items ?? [], loading: false });
    }).catch((e) => failed(ipcErrorMessage(e)));
    // まだ push していない手元のコミットを行にして拾う（一覧が空のままにならない）。拾えたら main の知らせで読み直される
    void window.echo.changePick().then((n) => { if (alive && n > 0) load(); }).catch(() => undefined);
    const off = window.echo.onChangeChanged(() => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(load, 250);
    });
    return () => { alive = false; off(); if (timer.current) clearTimeout(timer.current); };
  }, []);
  useEffect(() => {
    if (!oldLimit) { oldRead.current = { total: 0, rows: [] }; setOld([]); return; }
    let alive = true;
    const load = async () => {
      let rows = oldRead.current.total === oldTotal ? oldRead.current.rows : [];
      while (rows.length < oldLimit) {
        const page = (await window.echo.changeOld(20, rows.length)).changes;
        if (!alive) return;
        rows = [...rows, ...page];
        oldRead.current = { total: oldTotal, rows };
        setOld(rows);
        if (page.length < 20) break;
      }
    };
    void load().catch((e) => { if (alive) onError(ipcErrorMessage(e)); });
    return () => { alive = false; };
  }, [oldLimit, oldTotal]);
  const act = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id);
    try { await work(); } catch (e) { onError(ipcErrorMessage(e)); } finally { setBusy(null); }
  };
  const all = listRows(changes, remote.items);
  const stateOf = (row: (typeof all)[number]): ChangeState => row.change?.state ?? 'idle';
  const groupOf = (row: (typeof all)[number]): string => STATE_GROUPS.find((g) => g.states.includes(stateOf(row)))!.key;
  // 状態の数は、言葉とマージ前/済みで絞った行のもの（押すとその状態だけにする）
  const matched = filterRows(all, { query, merge });
  const rows = groups.size ? matched.filter((r) => groups.has(groupOf(r))) : matched;
  const counts = STATE_GROUPS.map((g) => ({ ...g, n: matched.filter((r) => g.states.includes(stateOf(r))).length })).filter((g) => g.n > 0 || groups.has(g.key));
  const toggleGroup = (key: string) => setGroups((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const filtered = query.trim() !== '' || groups.size > 0;
  /** まとめて見るために選んだ行（key）。絞り込みを替えても残す */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const pick = (key: string) => setPicked((prev) => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });
  // 古い順に渡す（同じファイルの差分を、変わった順につなぐ）。一覧から消えた行は数えない
  const chosen = all.filter((r) => picked.has(r.key)).reverse();
  // 前に失敗した知らせは、やり直すときに消す（開けた後も残ると、また失敗したように見える）
  const bundle = () => act('bundle', async () => { onError(null); const id = await window.echo.changeBundle(chosen.map((r) => r.key)); setPicked(new Set()); onSelect(id); });
  /** まだ行にしていない PR / MR を変更の行にする（AI は流さない）。作った行の id */
  const addPr = (url: string) => window.echo.changeAdd(url);
  const rowView = (row: (typeof all)[number]) => {
    const c = row.change, pr = row.pr;
    const state = stateOf(row);
    const live = state === 'running' || state === 'planning' || state === 'queued';
    const split = splitTitle(c?.title ?? pr!.title);
    // PR / MR の行は label が番号（#12・!12）
    const number = pr ? `${pr.url.includes('/-/merge_requests/') ? '!' : '#'}${pr.number}` : split.number ?? (c && /^[#!]\d+$/.test(c.label) ? c.label : null);
    const bundled = isBundle(c?.url);
    const sha = c && !pr && !bundled ? c.head.slice(0, 7) : null;
    const screens = c?.summary ? c.summary.ai + c.summary.human : 0;
    const needsReview = !live && c?.summary?.needsReview || 0;
    const current = c ? c.current : true;
    const id = c?.id ?? row.key;
    return (
      <li key={row.key} className={`chs-row ${state} ${current ? '' : 'elsewhere'} ${c && selected === c.id ? 'on' : ''}`}>
        {!c?.superseded && <input type="checkbox" className="chs-check" aria-label={t('{title} を選ぶ', { title: split.title })} checked={picked.has(row.key)} disabled={!current} onChange={() => pick(row.key)} />}
        <span className={needsReview ? "chs-icon attention" : "chs-icon"} title={stateLabel(state)}><StateIcon state={state} /></span>
        <div className="chs-body">
          <button type="button" className="chs-rowtitle" title={c?.title ?? pr!.title} disabled={busy === id} aria-current={c && selected === c.id ? 'page' : undefined} onClick={() => c ? onSelect(c.id) : void act(id, async () => onSelect(await addPr(pr!.url)))}>{split.title}</button>
          <div className="chs-meta">
            {number && <span>{number}</span>}
            {pr && <span className={`chs-pr ${pr.draft && pr.state === 'open' ? 'draft' : pr.state}`}>{pr.state === 'merged' ? t('マージ済み → {branch}', { branch: pr.target }) : pr.draft ? t('下書き → {branch}', { branch: pr.target }) : t('オープン → {branch}', { branch: pr.target })}</span>}
            {bundled && <span title={c!.members?.map((m) => `${m.label} ${m.title}`).join('\n')}>{t('{n} 件の変更', { n: c!.members?.length ?? 0 })}</span>}
            {sha && <code>{sha}</code>}
            {c?.batch && <span title={c.batch.join(', ')}>{t('{n} 件まとめて確認', { n: c.batch.length })}</span>}
            {c?.branch && !pr && <span className="chs-branch">{c.branch}</span>}
            {pr?.author && <span>{pr.author}</span>}
            <span>{ago(row.at)}</span>
            {c && state !== 'idle' && <span className={`chs-msg ${state}`} title={c.message}>{c.message}</span>}
          </div>
        </div>
        <div className="chs-side">
          {screens > 0 && <span className="chs-stat" title={t('変わった画面')}>{t('画面 {n}', { n: screens })}</span>}
          {needsReview > 0 && <span className="chs-stat ng">{t('要確認 {n} 画面', { n: needsReview })}</span>}
          {c?.summary && c.summary.tests > 0 && <span className={`chs-stat ${c.summary.testsPassed < c.summary.tests ? 'ng' : 'ok'}`}>{t('テスト {passed}/{total}', { passed: c.summary.testsPassed, total: c.summary.tests })}</span>}
          {c && !c.current && <span className="chs-stat">{t('別のブランチ')}</span>}
          {c?.current && state === 'queued' && <button type="button" disabled={busy === id} onClick={() => void act(id, () => window.echo.changeStop(c.id))}>{t('順番待ちをやめる')}</button>}
          {c?.current && live && state !== 'queued' && <button type="button" disabled={busy === id} onClick={() => void act(id, async () => { await window.echo.changeIntervene(c.id); onOpened(); })}>{t('止めて自分で触る')}</button>}
          {current && !live && state !== 'done' && !c?.superseded && <button type="button" disabled={busy === id} onClick={() => void act(id, async () => { const result = await window.echo.changeFlow(c ? c.id : await addPr(pr!.url)); onSelect(result.change.id); })}>{busy === id ? t('確認を準備中…') : t('AI で確かめる')}</button>}
          {c && state !== 'idle' && state !== 'skipped' && <button type="button" onClick={() => onSelect(c.id)}>{live ? t('進み具合を見る') : state === 'failed' ? t('開始できなかった理由を見る') : t('変更の確認結果を見る')}</button>}
          {c && !live && (
            <button type="button" className="chs-remove" aria-label={t('変更を消す')} title={t('変更を消す')} disabled={busy === id} onClick={() => void act(id, () => window.echo.changeRemove(c.id))}>
              <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
            </button>
          )}
        </div>
      </li>
    );
  };
  return (
    <section className="chs-root" aria-label={t('変更')}>
      <header className="chs-head">
        <h1 className="chs-title">{t('変更')}</h1>
        <span className="chs-spacer" />
        <button type="button" className={auto ? 'on' : ''} onClick={onTriggers}>{auto ? t('自動で確かめる: オン') : t('自動で確かめる')}</button>
        <button type="button" data-nav="review" onClick={onAdd}>{t('変更を足す')}</button>
        <button type="button" className="chs-primary" disabled={busy !== null} onClick={() => void act('now', async () => { onSelect((await window.echo.changeStart()).change.id); })}>{busy === 'now' ? t('確認を準備中…') : t('いまのコミットを確かめる')}</button>
      </header>
      {approvals}
      {fresh.length > 0 && (
        <div className="chs-box chs-notice" role="group" aria-label={t('確認が終わった変更')}>
          <div className="chs-boxhead">
            <span>{t('確認が終わった変更')}</span><span className="chs-notice-count">{fresh.length}</span>
            <span className="chs-spacer" />
            <button type="button" className="chs-clear" onClick={() => { for (const c of fresh) freshIds.delete(c.id); setFresh([]); }}>{t('すべて見た')}</button>
          </div>
          <ul className="chs-list">{listRows(freshAll ? fresh : fresh.slice(0, FRESH_SHOWN), remote.items.filter((p) => fresh.some((c) => c.url === p.url))).filter((r) => r.change).map(rowView)}</ul>
          {!freshAll && fresh.length > FRESH_SHOWN && <div className="chs-pages chs-old"><button type="button" onClick={() => setFreshAll(true)}>{t('ほか {n} 件', { n: fresh.length - FRESH_SHOWN })}</button></div>}
        </div>
      )}
      {range}
      <div className="chs-box">
        <div className="chs-find">
          <input type="search" className="chs-search" aria-label={t('変更を探す')} placeholder={t('題・番号・sha・ブランチ・作った人')} value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="chs-merge" role="group" aria-label={t('マージ')}>
            {MERGE_FILTERS.map((m) => (
              <button key={m.key} type="button" aria-pressed={merge === m.key} className={merge === m.key ? 'on' : ''} onClick={() => setMerge(m.key)}>
                {m.label()} {filterRows(all, { query, merge: m.key }).length}
              </button>
            ))}
          </div>
        </div>
        <div className="chs-boxhead">
          {remote.loading && <span role="status">PR / MR {t('読んでいます…')} {remote.items.length}</span>}
          {remote.error && <span className="chs-remote-error" role="status">{t('PR / MR を読めませんでした: {reason}', { reason: remote.error })}</span>}
          {all.length === 0 ? !remote.loading && !remote.error && <span>{t('変更がありません')}</span>
            : matched.length === 0 ? !remote.loading && <span>{t('条件に合う変更がありません')}</span>
            : counts.map((g) => (
              <button key={g.key} type="button" aria-pressed={groups.has(g.key)} className={`chs-count ${g.key} ${groups.has(g.key) ? 'on' : ''}`} onClick={() => toggleGroup(g.key)}><StateIcon state={g.states[0]!} />{g.label()} {g.n}</button>
            ))}
          {filtered && <><span className="chs-spacer" /><button type="button" className="chs-clear" onClick={() => { setQuery(''); setGroups(new Set()); }}>{t('絞り込みを外す')}</button></>}
        </div>
        {chosen.length > 0 && (
          <div className="chs-pick" role="group" aria-label={t('選んだ変更')}>
            <span aria-live="polite">{t('{n} 件を選択中', { n: chosen.length })}</span>
            <span className="chs-spacer" />
            <button type="button" className="chs-clear" onClick={() => setPicked(new Set())}>{t('選択を外す')}</button>
            <button type="button" className="chs-primary" disabled={chosen.length < 2 || busy !== null} onClick={() => void bundle()}>{busy === 'bundle' ? t('まとめています…') : t('まとめて見る')}</button>
          </div>
        )}
        {rows.length > 100 && (
          <div className="chs-pages">
            <span aria-live="polite">{t('変更 {shown} / {total} 件を表示', { shown: Math.min(limit, rows.length), total: rows.length })}</span>
            {rows.length > limit && <button type="button" onClick={() => setLimit(limit + 100)}>{t('さらに読み込む')}</button>}
          </div>
        )}
        {rows.length > 0 && (
          <ul className="chs-list">
            {rows.slice(0, limit).map(rowView)}
          </ul>
        )}
        {oldTotal > 0 && (
          <div className="chs-pages chs-old">
            <button type="button" aria-expanded={oldLimit > 0} onClick={() => setOldLimit(oldLimit ? 0 : 20)}>{t('前の版 {n}', { n: oldTotal })}</button>
            {oldLimit > 0 && oldTotal > oldLimit && <button type="button" onClick={() => setOldLimit(oldLimit + 20)}>{t('さらに読み込む')}</button>}
          </div>
        )}
        {old.length > 0 && <ul className="chs-list" aria-label={t('前の版')}>{old.map((c) => rowView({ key: c.id, at: c.at, change: c }))}</ul>}
      </div>
    </section>
  );
}

const MERGE_KEY = 'gnosis-echo.changes.merge';
const MERGE_FILTERS: Array<{ key: MergeFilter; label: () => string }> = [
  { key: 'open', label: () => t('マージ前') },
  { key: 'merged', label: () => t('マージ済み') },
  { key: 'all', label: () => t('すべて') },
];
function readMerge(): MergeFilter {
  try {
    const v = localStorage.getItem(MERGE_KEY);
    return v === 'merged' || v === 'all' ? v : 'open';
  } catch { return 'open'; }
}

/** 見出しの数（GitHub の Open / Closed）。左の印と同じ並び */
const STATE_GROUPS: Array<{ key: string; states: ChangeState[]; label: () => string }> = [
  { key: 'live', states: ['planning', 'running'], label: () => t('確認中') },
  { key: 'queued', states: ['queued'], label: () => t('順番待ち') },
  { key: 'waiting', states: ['waiting'], label: () => t('人の対応待ち') },
  { key: 'failed', states: ['failed'], label: () => t('始められませんでした') },
  { key: 'stopped', states: ['stopped'], label: () => t('止めました') },
  { key: 'skipped', states: ['skipped'], label: () => t('確認していません') },
  { key: 'idle', states: ['idle'], label: () => t('未確認') },
  { key: 'done', states: ['done'], label: () => t('確認済み') },
];
export const stateLabel = (state: ChangeState) => STATE_GROUPS.find((g) => g.states.includes(state))!.label();

/** 行の左の印（GitHub の PR の印にあたる）。色は CSS（.chs-icon の state） */
export function StateIcon({ state }: { state: ChangeState }) {
  return (
    <svg className={`chs-state ${state}`} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      {state === 'done' ? <><circle cx="8" cy="8" r="6.5" /><path d="M5 8.2 L7.2 10.3 L11 6" /></>
        : state === 'failed' ? <><circle cx="8" cy="8" r="6.5" /><path d="M5.6 5.6 L10.4 10.4 M10.4 5.6 L5.6 10.4" /></>
        : state === 'waiting' ? <><circle cx="8" cy="8" r="6.5" /><path d="M8 4.5 V8.8 M8 11 V11.3" /></>
        : state === 'stopped' ? <><circle cx="8" cy="8" r="6.5" /><path d="M6.3 5.5 V10.5 M9.7 5.5 V10.5" /></>
        : state === 'queued' ? <><circle cx="8" cy="8" r="6.5" /><path d="M8 4.5 V8 L10.5 9.5" /></>
        : state === 'idle' || state === 'skipped' ? <circle cx="8" cy="8" r="6.5" />
        : <><circle cx="8" cy="8" r="6.5" /><circle cx="8" cy="8" r="2.5" className="fill" /></>}
    </svg>
  );
}
