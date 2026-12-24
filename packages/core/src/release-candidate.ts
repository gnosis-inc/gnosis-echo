/**
 * リリース候補（前回の版 → 今回の版に入った変更の束）から、どのテストが要確認かを計算する。
 *
 *   要確認 ＝ 変わった画面を通るテスト ＋ 新機能のタグのテスト ＋ 人が足したテスト（＋ 通る画面が付いていないテスト）
 *   残り   ＝ 変わっていない画面だけを通るテスト（変更なし）
 *
 * 判定（済・未・修正…）は持たない（2026-11-09 検証表をやめた。表は各自のエクセルで管理し、echo はその中のテストだけ）。
 * 入力は構造だけで受ける。ここは純粋関数で、ファイルも日時も読まない。
 */

/** テスト 1 つ。screens は通る画面（遷移図の画面 id） */
export type ReleaseRow = { id: string; screens: readonly string[]; isNew?: boolean; added?: boolean };

/** リリース候補に入った変更 1 つ（PR・コミット）。screens は影響する画面（変わった画面）の id */
export type ReleaseChange = { id: string; screens: readonly string[] };

/**
 * 今回の値。required = 要確認、unchanged = 変更なし。
 * reason は根拠: changed-screen（変わった画面を通る）・new（新機能）・added（人が足した）・unmapped（通る画面が付いていない）・
 * unchanged（変わっていない画面だけを通る）
 */
export type ReleaseRowState = 'required' | 'unchanged';
export type ReleaseRowReason = 'changed-screen' | 'new' | 'added' | 'unmapped' | 'unchanged';
export type ReleaseRowResult = {
  row: string;
  state: ReleaseRowState;
  reason: ReleaseRowReason;
  /** このテストに関係する変更（通る画面が影響画面に入っている変更） */
  changes: string[];
  /** テストが通る画面のうち、変わった画面 */
  changedScreens: string[];
};

/** 変更ごとの関係するテストの数 */
export type ReleaseChangeCount = { change: string; related: number };

export type ReleaseCandidateResult = {
  rows: ReleaseRowResult[];
  changes: ReleaseChangeCount[];
  /** 変わった画面（変更の影響画面の和） */
  changedScreens: string[];
  /** 通るテストが無い変わった画面。テストを足すか、今回は見ないかを人に聞く */
  screensWithoutRows: string[];
  summary: { rows: number; required: number; unchanged: number; isNew: number };
};

export function computeReleaseCandidate(changes: readonly ReleaseChange[], rows: readonly ReleaseRow[]): ReleaseCandidateResult {
  const changedScreens = new Set<string>();
  for (const c of changes) for (const s of c.screens) changedScreens.add(s);
  const counts = new Map(changes.map((c) => [c.id, { change: c.id, related: 0 }]));
  const screensWithRows = new Set<string>();

  const results: ReleaseRowResult[] = rows.map((row) => {
    const related = changes.filter((c) => c.screens.some((s) => row.screens.includes(s))).map((c) => c.id);
    const rowChanged = row.screens.filter((s) => changedScreens.has(s));
    for (const s of rowChanged) screensWithRows.add(s);
    for (const id of related) counts.get(id)!.related++;
    const base = { row: row.id, changes: related, changedScreens: rowChanged } as const;
    const rule: ReleaseRowReason | null = related.length ? 'changed-screen' : row.isNew ? 'new' : row.added ? 'added' : null;
    if (rule) return { ...base, state: 'required', reason: rule };
    if (row.screens.length === 0) return { ...base, state: 'required', reason: 'unmapped' };
    return { ...base, state: 'unchanged', reason: 'unchanged' };
  });

  const summary = {
    rows: results.length,
    required: results.filter((r) => r.state === 'required').length,
    unchanged: results.filter((r) => r.state === 'unchanged').length,
    isNew: rows.filter((r) => r.isNew).length,
  };
  return {
    rows: results,
    changes: changes.map((c) => counts.get(c.id)!),
    changedScreens: [...changedScreens],
    screensWithoutRows: [...changedScreens].filter((s) => !screensWithRows.has(s)),
    summary,
  };
}

// ---- 左の欄の「変更の流れ」（main が組み立て、画面と CLI が読む形） ----

/**
 * 変更ごとの確かめの状態（この PC に保存した PR 確認から）。
 * checking = AI が確認中 / attention = 期待と違う結果か失敗したテストがある / blocked = 確かめられなかった対象・人の対応待ち・止まったテストがある /
 * partial = 閉じた対象はすべて期待どおりだが、確認対象にならなかった変更ファイルや画面に結びつかない対象が残る（済にしない）/
 * done = 対象がすべて期待どおりか見送りで、漏れが無い / open = 結果のまだ無い対象・終わっていないテストがある /
 * unverified = この変更の版に対応する PR 確認が無い（PR の無いコミット・別の版しか確かめていないものも）
 */
export type ReleaseFlowState = 'checking' | 'attention' | 'blocked' | 'partial' | 'done' | 'open' | 'unverified';

export type ReleaseFlowChange = {
  /** 変更の id（コミットの SHA） */
  id: string;
  at: string;
  subject: string;
  pr?: { provider: 'github' | 'gitlab'; number: number };
  /** 取り消された・取り消しの変更（表では薄く） */
  cancelled: boolean;
  /** 影響する画面（PR 確認の対象のうち遷移図の画面に結びついたもの）、画面に結びつかない対象の数、確認対象にならなかった変更ファイルの数 */
  screens: string[];
  unmapped: number;
  unmappedFiles: number;
  state: ReleaseFlowState;
  /** PR 確認の対象の数と、そのうち期待どおり・見送りで閉じた数、期待と違った数、確かめられなかった数 */
  targets: { total: number; confirmed: number; attention: number; blocked: number };
  /** PR 確認が流した既存のテスト: 数と、失敗・止まった（blocked）・終わっていない数 */
  tests: { total: number; failed: number; blocked: number; pending: number };
  /** 関係するテストの数。テストがまだ無ければ null */
  rows: ReleaseChangeCount | null;
  /** 使った PR 確認（一番新しい、版の進んでいないもの） */
  review?: { id: string; at: string; by: 'human' | 'ai' | 'mixed' };
};

export type ReleaseFlowCandidate = { id: string; at: string; from: string; to: string; changes: number; superseded: boolean };

export type ReleaseFlowSelected = {
  id: string;
  at: string;
  from: { input: string; sha: string };
  to: { input: string; sha: string };
  superseded?: { sha: string; at: string };
  /** 新しい順 */
  changes: ReleaseFlowChange[];
  /** テストの集計。テストがまだ無ければ null（0 件とは区別する） */
  rows: ReleaseCandidateResult['summary'] | null;
  changedScreens: Array<{ id: string; name: string }>;
  /** 通るテストが無い変わった画面（テストが無ければ変わった画面すべて） */
  screensWithoutRows: Array<{ id: string; name: string }>;
};

/** 左の欄の上段。candidates は選べる比較範囲（新しい順）。selected は選んだリリース候補（無ければ null） */
export type ReleaseFlow = { candidates: ReleaseFlowCandidate[]; selected: ReleaseFlowSelected | null };
