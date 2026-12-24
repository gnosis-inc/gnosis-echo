import { resultScreen } from './lib/storyboard-screen';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import type { BranchTest, CaseResult, PlanUnit, StepRecord, TestPlan } from '@gnosis-echo/core';
import { Storyboard } from './Storyboard';
import type { TestSummary } from '../../main/index';
import { RUN_STATE_LABEL, RUN_STATE_MARK, worstState } from './lib/run-state.js';
import type { RowState } from './lib/run-state.js';
import { deviceLabel, runItemKey, type Device } from '@gnosis-echo/core/device';
import { TagChips, TagEditor, TagFilter, TagRunLabel } from './TestTags';
import { RunStatsBar } from './RunStatsBar';
import { TaskReport } from './TaskReport';
import { TaskCreateForm } from './TaskCreateForm';
import { TASK_RESULT_LABEL } from './lib/task-view';
import type { RunStats } from '@gnosis-echo/core';
import { ROW_TAGS, filterByTags, tagCandidates, toggleTag } from './lib/test-tags';
import { t, tc } from './lib/i18n';
import './tests-panel.css';

/**
 * テストの画面（主画面の既定）。テスト = 操作と確認を、順序と前後関係のある DAG でつないだもの（tests/<id>.yaml）。
 * 行形式の一覧（検索・状態の丸印・実行/結果）。行を押すとその下に詳細が開く:
 * 確かめる機能ごとの最後の結果、直すところ、アカウントごとの横の帯に節を実行順に置いた図（前後関係を線でつなぐ。
 * 確認は形を変えて描き、最後の実行の結果で節に色を付ける）、節を選ぶと手と後始末を操作と同じスクショ付きの紙芝居で
 * （最後の実行のコマ。押した場所・確かめた場所の印も同じ）、作る値・確認の原因と対・止まった理由。
 * 行にはタグ（グループ）の札（数個まで＋「+N」）。上の欄でタグの絞り込み（AND）、絞っているときはそのタグで実行。
 * 付け外しは詳細の先頭でその場で（TestTags.tsx）。
 * 一覧の下には、ほかのブランチで足されたテストを薄く出す（#1468。走らせない。echo は追うブランチ 1 本で動く）。
 * 設計: Notion「設計書 / テストを「操作の地図を辿るルート」にする設計」「テストの実行の拡張」。
 */

type PlanView = { plan: TestPlan | null; problems: string[]; accounts: Record<string, string>; last: { runId: string; result: CaseResult } | null };
type UnitResult = NonNullable<CaseResult['units']>[number];

const FEATURE_LABEL = { confirmed: t('確かめた'), failed: t('落ちた'), unverified: t('確かめられなかった') };
const UNIT_LABEL = { passed: t('通った'), failed: t('落ちた'), notRun: t('やっていない') };

const W = 156;
const H = 82;
const GAP_X = 26;
const LANE_H = 116;
const LABEL_W = 104;
const PAD = 14;

/** 最後の実行の値（作ったものの名前）を手の文に入れて見せる。無ければ {{名前}} のまま */
function fill(text: string, values?: Record<string, string>): string {
  if (!values) return text;
  return text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (all, name: string) => values[name] ?? all);
}

/** 検索語（空白区切り、すべて含む）に当たるか。名前・確かめたいこと・機能・アカウントを見る */
function matches(test: TestSummary, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [test.title, test.purpose, ...test.features, ...test.accounts].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** ほかのブランチのテストの検索。名前・確かめたいこと・ブランチの名前を見る */
function matchesOther(test: BranchTest, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = [test.title, test.purpose, ...test.branches].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function TestsPanel(p: {
  busy: boolean;
  /** 開いた状態で選ぶテスト（会話の「テストを見る」から） */
  initial?: string | null;
  /** 実行の 1 件（テスト × 端末。キーは runItemKey）のいまの状態（実行中・対応待ち・順番待ち・成功・失敗・中止・未実行） */
  stateOf: (key: string) => RowState;
  /** 検索欄（⌘F で App が focus する） */
  searchRef?: Ref<HTMLInputElement>;
  /** 検索欄に添える ⌘F の表記 */
  findShortcut: string;
  onRun: (testId: string) => void;
  /** 絞っているタグのテスト（直すところの無いもの）を走らせる */
  onRunTags: (tags: string[]) => void;
  /** タグを付け外した（右の一覧なども読み直す） */
  onChanged?: () => void;
  /** 最後の実行の結果（録画・紙芝居）を開く。key は実行の 1 件の名前（テスト × 端末） */
  onResult: (runId: string, key: string) => void;
  /** 紙芝居のコマから、download で受け取ったファイルを開く */
  onOpenFile: (runId: string, testId: string, rel: string) => void;
  /** 最後に落ちた節が始まった画面を、その節のアカウントのタブで開く */
  onOpenFailed?: (at: NonNullable<TestSummary['failedAt']>) => void;
  onError: (m: string) => void;
  /** 「＋ テストを作成」（App が作る） */
  createButton?: ReactNode;
  /** 「タスクで作る」の入力を出しているか（ボタンの「タスクで作る」で App が立てる）と、閉じる */
  taskForm?: boolean;
  onTaskFormClose?: () => void;
}) {
  const [tests, setTests] = useState<TestSummary[] | null>(null);
  const [open, setOpen] = useState<string | null>(p.initial ?? null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [view, setView] = useState<PlanView | null>(null);
  const [unit, setUnit] = useState<string | null>(null);

  const [stats, setStats] = useState<RunStats | null>(null);
  const [others, setOthers] = useState<BranchTest[]>([]);
  /** 「タスクで作る」で作ったばかりのテスト。一覧に出たら、その行まで動かす（ファイル名順なので画面の外にあることがある） */
  const justCreated = useRef<string | null>(null);
  useEffect(() => {
    const id = justCreated.current;
    if (!id || !tests?.some((x) => x.id === id)) return;
    justCreated.current = null;
    requestAnimationFrame(() => document.querySelector(`[data-test-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' }));
  }, [tests]);

  const loadOthers = () => void window.echo.testsOtherBranches().then((x) => setOthers(Array.isArray(x) ? x : []), () => setOthers([]));
  const loadList = async () => {
    // 成功率は数えられなくても一覧は出す（記録 DB が読めないときは行ごと隠す）
    void window.echo.runStats().then(setStats, () => setStats(null));
    // ほかのブランチのテストは git を枝ごとに呼ぶので、一覧を待たせずに後から足す
    loadOthers();
    try {
      setTests(await window.echo.testsList());
    } catch (e) {
      p.onError(e instanceof Error ? e.message : String(e));
      setTests([]);
    }
  };
  useEffect(() => {
    void loadList();
  }, []);
  // 取得・自動の追いつきが済んだら読み直す（追いついて入ったテストは一覧に出て、薄い行から消える）
  useEffect(() => window.echo.onGitRemote(() => void loadList()), []);
  // 会話の「テストを見る」など、開いたまま別のテストを指されたら開き直す（作ったばかりなら一覧にも足す）
  useEffect(() => {
    if (!p.initial) return;
    setOpen(p.initial);
    void loadList();
  }, [p.initial]);
  useEffect(() => {
    setUnit(null);
    setView(null);
    // ほかのブランチのテスト（branch:<id>）は手元に無いので計画を読まない
    if (!open || open.startsWith('branch:')) return;
    void window.echo
      .testPlan(open)
      .then(setView)
      .catch((e: unknown) => p.onError(e instanceof Error ? e.message : String(e)));
  }, [open]);
  // 実行が終わったら結果を読み直す
  useEffect(
    () =>
      window.echo.onRunEvent((raw) => {
        const e = raw as { type: string };
        if (e.type !== 'queue:end') return;
        void loadList();
        if (open) void window.echo.testPlan(open).then(setView);
      }),
    [open],
  );

  const rows = useMemo(() => filterByTags((tests ?? []).filter((x) => matches(x, query)), picked), [tests, query, picked]);
  const candidates = useMemo(() => tagCandidates(tests ?? []), [tests]);
  /** ほかのブランチのテスト（今の一覧にあるものは除く）。タグで絞っているときは出さない（タグを持たない） */
  const otherRows = useMemo(() => {
    if (!tests || picked.length > 0) return [];
    const here = new Set(tests.map((x) => x.id));
    return others.filter((x) => !here.has(x.id) && matchesOther(x, query));
  }, [tests, others, query, picked]);
  /** 絞っているタグで走らせられる本数（文字の検索は実行の範囲を変えない） */
  const tagRunnable = useMemo(() => filterByTags((tests ?? []).filter((x) => x.problems.length === 0), picked).length, [tests, picked]);
  const tagRunText = t('▶ {tags} {n} 本', { tags: picked.join(' '), n: tagRunnable });
  /** 実行の件数（テスト × 端末）。テストの本数と並べて出すので、同じく全部のテストで数える */
  const runItems = useMemo(() => (tests ?? []).reduce((n, x) => n + x.items.length, 0), [tests]);
  const setDevices = async (id: string, devices: Device[]) => {
    await window.echo.testsSetDevices(id, devices);
    await loadList();
    // 開いている詳細の結果も、選び直した後の先頭の端末の分に読み直す（一覧と食い違わないように）
    if (open === id) setView(await window.echo.testPlan(id));
    p.onChanged?.();
  };
  const setTags = async (id: string, tags: string[]) => {
    const saved = await window.echo.testsSetTags(id, tags);
    setTests((prev) => (prev ?? []).map((x) => (x.id === id ? { ...x, tags: saved } : x)));
    // タグを直したら、そのタグについての警告も最新の計画から読み直す。
    await loadList();
    p.onChanged?.();
  };

  return (
    <section className="graph">
      <div className="graph-head">
        <h2>{t('テスト')}</h2>
        <div className="graph-btns">
          {p.createButton}
        </div>
      </div>
      <div className="lv tests-list">
        <RunStatsBar stats={stats} />
        <div className="lv-toolbar">
          <input
            ref={p.searchRef}
            className="lv-search"
            placeholder={t('テストを探す {key}', { key: p.findShortcut })}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span className="lv-count">
            {tests === null
              ? t('読んでいます…')
              : query || picked.length > 0
                ? t('{n} 本が該当', { n: rows.length })
                : t('{n} 本のテスト', { n: tests.length })}
            {/* 端末で増えた分があれば、流す前に実行の件数（テスト × 端末）を見せる（#981） */}
            {tests && !query && picked.length === 0 && runItems !== tests.length && <> · {t('実行 {n} 件', { n: runItems })}</>}
          </span>
          {picked.length > 0 && (
            <button
              className="primary lv-run-tag"
              title={tagRunText}
              aria-label={tagRunText}
              disabled={p.busy || tagRunnable === 0}
              onClick={() => p.onRunTags(picked)}
            >
              <TagRunLabel tags={picked} n={tagRunnable} />
            </button>
          )}
        </div>
        {p.taskForm && (
          <TaskCreateForm
            onClose={() => p.onTaskFormClose?.()}
            onCreated={(id) => {
              p.onTaskFormClose?.();
              setQuery('');
              setPicked([]);
              justCreated.current = id;
              setOpen(id);
              void loadList();
              p.onChanged?.();
            }}
          />
        )}
        <TagFilter candidates={candidates} picked={picked} onChange={setPicked} />
        {tests && rows.length === 0 && otherRows.length === 0 && (
          <div className="nosteps">
            {query || picked.length > 0 ? t('該当するテストがありません') : t('テストはまだありません')}
          </div>
        )}
        {rows.map((test) => {
          // 端末ごとに走るテストは、いちばん手の掛かる端末の状態を行の状態にする（端末ごとの状態は題名の下の札）
          const items = test.items.map((x) => ({ ...x, st: p.stateOf(x.key) }));
          const st = worstState(items.map((x) => x.st));
          const perDevice = items.length > 1 || (items[0]?.device !== undefined && items[0].device !== 'pc');
          const isOpen = test.id === open;
          const broken = test.problems.length > 0;
          return (
            <Fragment key={test.id}>
              <div
                data-test-id={test.id}
                className={`lv-row st-${st.state} ${isOpen ? 'sel' : ''} ${st.unread ? 'unread' : ''}`}
                onClick={() => setOpen(isOpen ? null : test.id)}
              >
                <span className={`lv-mark ${st.state}`} title={RUN_STATE_LABEL[st.state]}>
                  {RUN_STATE_MARK[st.state]}
                </span>
                <span className="tp-main">
                  <span className="lv-title">{test.title}</span>
                  <TagChips tags={test.tags} limit={ROW_TAGS} picked={picked} onPick={(tag) => setPicked((prev) => toggleTag(prev, tag))} />
                  {test.tasks?.slower && <span className="tp-task-mark slower">{t('前より詰まった')}</span>}
                  {!!test.tasks?.notJudged && <span className="tp-task-mark">{t('判断できなかった')}</span>}
                  {perDevice && (
                    <span className="tp-devs">
                      {items.map((x) => (
                        <button
                          key={x.key}
                          className={`tp-dev ${x.st.state}`}
                          disabled={!x.last}
                          title={x.st.text}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (x.last) p.onResult(x.last.runId, x.key);
                          }}
                        >
                          <span className={`lv-mark ${x.st.state}`}>{RUN_STATE_MARK[x.st.state]}</span>
                          {x.device ? deviceLabel(x.device) : 'PC'}
                        </button>
                      ))}
                    </span>
                  )}
                </span>
                {broken && (
                  <span className="tp-fix" title={test.problems.join('\n')}>
                    {t('直すところ {n}', { n: test.problems.length })}
                  </span>
                )}
                <span className={`lv-when ${st.state}`}>{st.text}</span>
                <span className="lv-acts">
                  <button
                    className="link"
                    disabled={p.busy || broken}
                    title={broken ? t('直すところがあるので走らせられません') : t('このテストを走らせる')}
                    onClick={(e) => {
                      e.stopPropagation();
                      p.onRun(test.id);
                    }}
                  >
                    {t('実行')}
                  </button>
                  {test.last && (
                    <button
                      className="link"
                      onClick={(e) => {
                        e.stopPropagation();
                        p.onResult(test.last!.runId, test.items[0]?.key ?? test.id);
                      }}
                    >
                      {t('結果')}
                    </button>
                  )}
                  {test.failedAt && p.onOpenFailed && (
                    <button
                      className="link"
                      title={t('「{screen}」を開く', { screen: test.failedAt.title })}
                      onClick={(e) => {
                        e.stopPropagation();
                        p.onOpenFailed!(test.failedAt!);
                      }}
                    >
                      {t('落ちた画面')}
                    </button>
                  )}
                </span>
              </div>
              {isOpen && (
                <div className="lv-detail tp-detail-wrap">
                  <TagEditor tags={test.tags} candidates={candidates} busy={p.busy} onChange={(tags) => setTags(test.id, tags)} />
                  {test.devices && test.devices.options.length > 1 && (
                    <DeviceEditor {...test.devices} onChange={(devices) => setDevices(test.id, devices)} onError={p.onError} />
                  )}
                  {view ? <TestView summary={test} view={view} unit={unit} setUnit={setUnit} onOpenFile={p.onOpenFile} /> : <p className="tp-meta">{t('読んでいます…')}</p>}
                </div>
              )}
            </Fragment>
          );
        })}
        {otherRows.length > 0 && <div className="tp-other-head">{t('ほかのブランチ {n} 本', { n: otherRows.length })}</div>}
        {otherRows.map((x) => {
          const key = `branch:${x.id}`;
          const isOpen = open === key;
          return (
            <Fragment key={key}>
              <div className={`lv-row tp-other ${isOpen ? 'sel' : ''}`} data-other-test-id={x.id} onClick={() => setOpen(isOpen ? null : key)}>
                <span className="lv-mark" />
                <span className="tp-main">
                  <span className="lv-title">{x.title}</span>
                  {x.branches.map((b) => (
                    <code key={b} className="tp-branch">
                      {b}
                    </code>
                  ))}
                </span>
              </div>
              {isOpen && (
                <div className="lv-detail tp-other-detail">
                  {x.purpose && <p className="tp-meta">{x.purpose}</p>}
                  <p className="tp-meta">
                    {x.id}.yaml · {x.branches.join(', ')}
                  </p>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}

/**
 * 流す端末のその場の付け外し（#981）。選べるのはテスト先の端末（設定の「端末」）。何も書いていないテストは主の端末だけで流れ、
 * テスト先に端末を足しても増えない。最後の 1 つは外せない
 */
function DeviceEditor(p: { options: Device[]; main: Device; picked?: Device[]; onChange: (devices: Device[]) => Promise<void>; onError: (m: string) => void }) {
  const [saving, setSaving] = useState(false);
  const on = p.picked ?? [p.main];
  return (
    <div className="tag-editor">
      <span className="tag-editor-label">{t('流す端末')}</span>
      {p.options.map((d) => {
        const checked = on.includes(d);
        return (
          <label key={d} className="set-check">
            <input
              type="checkbox"
              checked={checked}
              disabled={saving || (checked && on.length === 1)}
              onChange={() => {
                const next = p.options.filter((x) => (x === d ? !checked : on.includes(x)));
                setSaving(true);
                void p
                  .onChange(next)
                  .catch((e: unknown) => p.onError(e instanceof Error ? e.message : String(e)))
                  .finally(() => setSaving(false));
              }}
            />
            {deviceLabel(d)}
          </label>
        );
      })}
    </div>
  );
}

function TestView({
  summary,
  view,
  unit,
  setUnit,
  onOpenFile,
}: {
  summary: TestSummary;
  view: PlanView;
  unit: string | null;
  setUnit: (k: string | null) => void;
  onOpenFile: (runId: string, testId: string, rel: string) => void;
}) {
  const plan = view.plan;
  const results = new Map<string, UnitResult>((view.last?.result.units ?? []).map((u) => [u.key, u]));
  const lanes = useMemo(() => [...new Set(plan?.units.map((u) => u.account) ?? [])], [plan]);
  const pos = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>();
    plan?.units.forEach((u, i) => m.set(u.key, { x: PAD + i * (W + GAP_X), y: lanes.indexOf(u.account) * LANE_H + (LANE_H - H) / 2 }));
    return m;
  }, [plan, lanes]);
  const width = PAD * 2 + (plan?.units.length ?? 0) * (W + GAP_X);
  const height = Math.max(1, lanes.length) * LANE_H;
  const selUnit = plan?.units.find((u) => u.key === unit) ?? null;
  const features = view.last?.result.features;

  // 縦にスクロールしたときは図を横に動かさず、外側の一覧を動かす（横が主の動きのときだけ図を動かす）
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      let p = el.parentElement;
      while (p && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement;
      (p ?? document.scrollingElement)?.scrollBy({ top: e.deltaY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [plan]);

  return (
    <>
      {summary.purpose && <p className="tp-purpose">{summary.purpose}</p>}
      <div className="tp-results">
        {summary.features.map((f) => {
          const st = features?.find((x) => x.feature === f)?.status;
          return (
            <div key={f} className={`tp-fres ${st ?? 'none'}`}>
              <b>{f}</b>
              <span>{st ? FEATURE_LABEL[st] : t('まだ走らせていません')}</span>
            </div>
          );
        })}
      </div>
      {view.problems.length > 0 && (
        <div className="tp-problems">
          <b>{t('直すところ（直すまで走らせられません）')}</b>
          <ul>
            {view.problems.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {summary.warnings.length > 0 && (
        <div className="tp-problems warn">
          <b>{t('注意（走らせられます）')}</b>
          <ul>
            {summary.warnings.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {plan && (
        <div className="tp-graph">
          {/* アカウントの名前は横にスクロールしても見えるよう、図の外に置く */}
          <div className="tp-lanes" style={{ width: LABEL_W, height }}>
            {lanes.map((a, i) => (
              <span key={a} className="tp-lane-label" style={{ top: i * LANE_H, height: LANE_H }}>
                {view.accounts[a] ?? a}
              </span>
            ))}
          </div>
          <div className="tp-scroll" ref={scrollRef}>
            <div className="tp-canvas" style={{ width, height }}>
              {lanes.map((a, i) => (
                <div key={a} className="tp-lane" style={{ top: i * LANE_H, height: LANE_H }} />
              ))}
              <svg className="tp-edges" width={width} height={height}>
                <defs>
                  <marker id="tp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0 0L10 5L0 10z" className="tp-arrowhead" />
                  </marker>
                </defs>
                {plan.units.flatMap((u) =>
                  u.after.map((a) => {
                    const from = pos.get(a);
                    const to = pos.get(u.key);
                    if (!from || !to) return null;
                    const x1 = from.x + W;
                    const y1 = from.y + H / 2;
                    const x2 = to.x;
                    const y2 = to.y + H / 2;
                    const mx = (x1 + x2) / 2;
                    const on = unit === u.key || unit === a;
                    return <path key={`${a}->${u.key}`} className={`tp-edge ${on ? 'on' : ''}`} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} markerEnd="url(#tp-arrow)" />;
                  }),
                )}
                {/* 確認から原因の操作へ（点線） */}
                {plan.units
                  .filter((u) => u.check?.causedBy && pos.get(u.check.causedBy))
                  .map((u) => {
                    const from = pos.get(u.check!.causedBy!)!;
                    const to = pos.get(u.key)!;
                    return (
                      <path
                        key={`cause-${u.key}`}
                        className="tp-cause"
                        d={`M${from.x + W / 2},${from.y + H} C${from.x + W / 2},${from.y + H + 30} ${to.x + W / 2},${to.y + H + 30} ${to.x + W / 2},${to.y + H}`}
                      />
                    );
                  })}
              </svg>
              {plan.units.map((u) => {
                const at = pos.get(u.key)!;
                const r = results.get(u.key);
                return (
                  <button
                    key={u.key}
                    className={`tp-node ${u.kind} ${r?.status ?? 'none'} ${unit === u.key ? 'sel' : ''}`}
                    style={{ left: at.x, top: at.y, width: W, height: H }}
                    onClick={() => setUnit(unit === u.key ? null : u.key)}
                    title={r ? (r.task ? TASK_RESULT_LABEL()[r.task.result] : UNIT_LABEL[r.status]) : t('まだ走らせていません')}
                  >
                    <span className="tp-node-kind">{u.kind === 'check' ? (u.check?.negative ? t('確認・無い') : t('確認・有る')) : u.kind === 'task' ? t('タスク') : t('操作')}</span>
                    <span className="tp-node-title">
                      {fill(u.kind === 'check' ? u.steps.find((s) => s.step.action.startsWith('expect'))?.step.describe ?? u.title : u.title, view.last?.result.values)}
                    </span>
                    <span className="tp-node-sub">{u.kind === 'check'
                        ? u.check?.confirms
                        : u.kind === 'task'
                          ? (r?.task ? t('{n} 手 · {result}', { n: r.task.actions, result: TASK_RESULT_LABEL()[r.task.result] }) : u.task?.persona)
                          : Object.keys(u.makes).length
                          ? t('{n} 手・作る: {names}', { n: u.steps.length, names: Object.keys(u.makes).join(', ') })
                          : t('{n} 手', { n: u.steps.length })}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {selUnit && (
        <UnitDetail
          u={selUnit}
          fresh={plan?.units.find((x) => x.account === selUnit.account)?.key === selUnit.key}
          r={results.get(selUnit.key)}
          accounts={view.accounts}
          values={view.last?.result.values}
          last={view.last ? { runId: view.last.runId, testId: runItemKey(summary.id, view.last.result.device), device: view.last.result.device, steps: view.last.result.steps } : null}
          onOpenFile={onOpenFile}
        />
      )}
    </>
  );
}

/**
 * 節の詳細。手と後始末は操作の詳細と同じ紙芝居（Storyboard）で、最後の実行のコマ（スクショ・押した場所・成否）を重ねる。
 * 実行結果の手の記録は テスト全体の通し番号 なので、この節の分だけ抜いて 0 から振り直す（後始末は手の数の後ろに続ける）。
 */
function UnitDetail({
  u,
  fresh,
  r,
  accounts,
  values,
  last,
  onOpenFile,
}: {
  u: PlanUnit;
  /** このアカウントで最初の節（ブラウザを新しく開く）。それ以外は前の節のブラウザの続き */
  fresh: boolean;
  r?: UnitResult;
  accounts: Record<string, string>;
  values?: Record<string, string>;
  /** 最後の実行（主の端末の分）。testId は結果の置き場の鍵（テスト@端末）、device は実行全体の端末（節の r.device を優先） */
  last: { runId: string; testId: string; device?: Device; steps: StepRecord[] } | null;
  onOpenFile: (runId: string, testId: string, rel: string) => void;
}) {
  const recs = useMemo(() => {
    const mine = (last?.steps ?? []).filter((x) => x.sourceNode === u.key).sort((a, b) => a.index - b.index);
    const main = mine.filter((x) => !x.phase);
    const fin = mine.filter((x) => x.phase);
    if (u.kind === 'task') {
      // タスクの節の枠は AI の手だけ。人が挟んだ手は、次の AI の手の前の位置に付ける（注記用で、枠・番号には数えない）
      let n = 0;
      const numbered = main.map((x) => (x.by === 'human' ? { ...x, index: n } : { ...x, index: n++ }));
      return [...numbered, ...fin.map((x, j) => ({ ...x, index: n + j }))];
    }
    return [...main.map((x, i) => ({ ...x, index: i })), ...fin.map((x, j) => ({ ...x, index: u.steps.length + j }))];
  }, [last, u]);
  const [shots, setShots] = useState<Record<number, string>>({});
  useEffect(() => {
    setShots({});
    if (!last) return;
    let cancelled = false;
    void (async () => {
      const out: Record<number, string> = {};
      for (const rec of recs) {
        // タスクの節では、人が挟んだ手の画像を AI の手の枠に出さない（同じ位置の番号を持つため）
        if (!rec.screenshot || (u.kind === 'task' && rec.by === 'human')) continue;
        const url = await window.echo.loadScreenshot(last.runId, last.testId, rec.screenshot);
        if (cancelled) return;
        if (url) out[rec.index] = url;
      }
      setShots(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [last?.runId, last?.testId, u.key]);
  const aiHands = u.kind === 'task' ? recs.filter((x) => !x.phase && x.by !== 'human').map((x) => ({ step: { action: x.action, describe: x.describe } as PlanUnit['steps'][number]['step'], sourceNode: u.key, sourceTitle: u.title })) : null;
  const toSb = (s: PlanUnit['steps'][number]) => ({ step: { action: s.step.action, describe: fill(s.step.describe, values) }, sourceNode: u.key, sourceTitle: u.title });

  return (
    <div className="tp-detail">
      <div className="tp-detail-head">
        <b>{u.title}</b>
        <span className="tp-meta">
          {u.source.op
            ? t('{account} として・操作 {op}', { account: accounts[u.account] ?? u.account, op: u.source.op })
            : t('{account} として', { account: accounts[u.account] ?? u.account })}
        </span>
        {r && !r.task && <span className={`tp-badge ${r.status}`}>{UNIT_LABEL[r.status]}</span>}
      </div>
      {u.kind === 'task' && u.task && (
        <>
          <p className="tp-meta">{t('目的: {goal}', { goal: fill(u.task.goal, values) })}</p>
          <p className="tp-meta">{`${t('役柄')}: ${fill(u.task.persona, values)}${u.task.start ? ` · ${t('始める画面')}: ${fill(u.task.start, values)}` : ''} · ${t('上限')}: ${u.task.limits.minutes}${t('分')} ${u.task.limits.actions}${t('手')} ${u.task.limits.tokens.toLocaleString()}${t('トークン')}`}</p>
        </>
      )}
      {r?.task && <TaskReport task={r.task} />}
      {r?.error && <pre className="tp-error">{r.error}</pre>}
      {recs.filter((x) => x.extended).map((x) => (
        <p key={x.index} className="tp-extended">
          {t('「{describe}」で {m} 分延長（{reason}）', { describe: x.describe, m: Math.round(x.extended!.ms / 60_000), reason: x.extended!.reason })}
        </p>
      ))}
      {recs.filter((x) => x.reopened).map((x) => (
        <p key={`r${x.index}`} className="tp-extended">
          {t('「{describe}」で画面「{title}」が出なかったので、{path} を開き直して通した（開いた先: {from}）', { describe: x.describe, title: x.reopened!.title, path: x.reopened!.path, from: x.reopened!.from })}
        </p>
      ))}
      {recs.filter((x) => x.observed?.points?.length).map((x) => (
        <ul key={`o${x.index}`} className="tp-observed">
          {x.observed!.points!.map((p, i) => (
            <li key={i} className={p.ok ? 'ok' : 'ng'}>{`${p.ok ? '✓' : '✗'} ${p.point} — ${p.reason}`}</li>
          ))}
          {x.observed!.unusual && <li className="ng">{t('✗ いつもと違う — {reason}', { reason: x.observed!.unusual })}</li>}
          <li>{x.observed!.compared?.length ? t('前の {n} 回と比べた', { n: x.observed!.compared.length }) : t('比べる過去なし')}{x.observed!.by ? ` · ${x.observed!.by}` : ''}</li>
        </ul>
      ))}
      {u.check && (
        <p className="tp-check-meta">
          {t('確かめる機能: {feature}', { feature: u.check.confirms })}
          {u.check.causedBy ? t('／原因の操作: {op}', { op: u.check.causedBy }) : ''}
          {u.check.pairOf ? t('／対になる確認: {check}', { check: u.check.pairOf }) : ''}
          {u.check.waiver ? t('／効き目を確かめない理由: {reason}', { reason: u.check.waiver }) : ''}
        </p>
      )}
      <Storyboard
        detailId={u.key}
        steps={aiHands ?? u.steps.map(toSb)}
        finallySteps={u.cleanup.map(toSb)}
        isTest
        accountLabelText=""
        accountSaved
        shots={shots}
        recs={recs}
        envText={
          fresh
            ? t('「{account}」のブラウザで、新しく開いて最初から', { account: accounts[u.account] ?? u.account })
            : t('「{account}」のブラウザで、前の節の続きから', { account: accounts[u.account] ?? u.account })
        }
        onOpenFile={last ? (rel) => onOpenFile(last.runId, last.testId, rel) : undefined}
        screen={last ? resultScreen({ device: last.device, units: r ? [r] : [] }, u.key) : undefined}
      />
      {Object.keys(u.makes).length > 0 && (
        <p className="tp-meta">
          {t('作る値: {values}', { values: Object.entries(u.makes).map(([k, v]) => `${k} = ${values?.[k] ?? v}`).join(t('、')) })}
        </p>
      )}
    </div>
  );
}
