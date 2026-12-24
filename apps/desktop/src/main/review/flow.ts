/**
 * 左の欄の「変更の流れ」とリリース候補。
 *
 * リリース候補 ＝ 保存した比較範囲（前回の版 → 今回の版、range.ts）。選んだ候補は _local/reviews/release-candidate.json に
 * 範囲の id だけを置く（結果は写さず、読むたびに計算する）。変更ごとの影響画面と確かめの状態は、この PC に保存した
 * その PR の確認（ReviewRun）から取る。テストの行は readCheckRows だけが作る（tests/。listChecks が守りを通して読む）。
 * 判定（済・未…）は持たない（2026-11-09 検証表をやめた）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Project, computeReleaseCandidate, listChecks, loadModel, screensOfItem, testRouteScreens } from '@gnosis-echo/core';
import type { ReleaseCandidateResult, ReleaseChange, ReleaseFlow, ReleaseFlowChange, ReleaseFlowSelected, ReleaseFlowState, ReleaseRow } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import { parseReviewPr } from './github.ts';
import { listReviewRanges, listReviews, readReview, readReviewJsonFile, readReviewRange, reviewsDir, writeReviewFile } from './store.ts';
import type { ReviewRange, ReviewRangeChange, ReviewRun } from './types.ts';

const SELECTION = 'release-candidate.json';
const idPattern = /^[a-f0-9-]{36}$/;

/**
 * 選んだリリース候補（比較範囲の id）。無ければ null。壊れていれば無いものとして扱う。
 * プロジェクトを開くたびに読むので、通常ファイル以外（名前付きパイプなど）は開くときに待たずに断り、上限も小さく
 */
export function readReleaseSelection(root: string): string | null {
  try {
    const parsed = readReviewJsonFile(path.join(reviewsDir(root), SELECTION), 4096) as { version?: unknown; range?: unknown } | null;
    return parsed && parsed.version === 1 && typeof parsed.range === 'string' && idPattern.test(parsed.range) ? parsed.range : null;
  } catch { return null; }
}

/** リリース候補を選ぶ（null で外す）。書き手はここだけ: 画面も CLI もこの関数を通す */
export function selectReleaseCandidate(root: string, id: string | null): void {
  if (id === null) {
    const file = path.join(reviewsDir(root), SELECTION);
    if (fs.existsSync(file) && !fs.lstatSync(file).isSymbolicLink()) fs.rmSync(file);
    return;
  }
  if (!idPattern.test(id)) throw new Error(t('比較範囲が見つかりません'));
  readReviewRange(root, id); // 無ければここで投げる
  writeReviewFile(root, SELECTION, { version: 1, range: id, at: new Date().toISOString() });
}

/**
 * テストの行（tests/ の守りを通した listChecks。読めないテストは行にならない）。
 * screens は通る画面（人が確定した screens ＋ 節のあるテストの route。段 4 の screensOfItem）、isNew = タグ new。
 * テストが 1 本も無ければ null（0 件と区別する: 0 件は「要確認なし」に見えるが、null は「まだ無い」）
 */
export function readCheckRows(root: string): ReleaseRow[] | null {
  const project = new Project(root);
  let routes: Map<string, string[]> = new Map();
  try { routes = testRouteScreens(project, loadModel(project).model); } catch { /* 遷移図が無ければ人が確定した画面だけ */ }
  const rows = listChecks(project).flatMap((e): ReleaseRow[] => (e.ok ? [{ id: e.item.id, screens: screensOfItem(e.item, routes).map((s) => s.id), ...(e.item.newFeature ? { isNew: true } : {}) }] : []));
  return rows.length > 0 ? rows : null;
}

const prKey = (url: string): string | null => { try { return parseReviewPr(url).url; } catch { return null; } };

/**
 * この PC に保存した PR 確認のうち、その PR の、この変更の版を確かめたもの（一番新しいもの）。
 * 版の対応 = 確認した PR の先端（head）が、この変更そのものか、マージの親（2 つ目が PR の先端）に入っている。
 * 対応を確かめられないもの（squash で先端が消えた・別の版だけ確かめた・前の形式の保存で親が無い）と、版が進んだもの（superseded）は使わない
 */
export function matchesChangeVersion(change: Pick<ReviewRangeChange, 'sha' | 'parents'>, head: string): boolean {
  return head === change.sha || (change.parents ?? []).slice(1).includes(head);
}
function reviewOf(root: string, change: ReviewRangeChange, runs: ReturnType<typeof listReviews>): ReviewRun | null {
  if (!change.pr) return null;
  const key = prKey(change.pr.url);
  if (!key) return null;
  for (const summary of runs) {
    if (prKey(summary.pr.url) !== key || !matchesChangeVersion(change, summary.pr.head)) continue;
    try {
      const run = readReview(root, summary.id);
      if (!run.superseded) return run;
    } catch { /* 壊れた保存は飛ばす */ }
  }
  return null;
}

type Described = Pick<ReleaseFlowChange, 'screens' | 'unmapped' | 'unmappedFiles' | 'state' | 'targets' | 'tests' | 'review'>;
const NONE: Described = { screens: [], unmapped: 0, unmappedFiles: 0, state: 'unverified', targets: { total: 0, confirmed: 0, attention: 0, blocked: 0 }, tests: { total: 0, failed: 0, blocked: 0, pending: 0 } };

/**
 * 確認対象ごとの最後の結果・流したテスト・自動確認の状態から、変更の状態と数を出す。
 * 済は「対象がすべて期待どおりか見送り、テストも全部通り、確認対象にならなかった変更ファイルも画面に結びつかない対象も無い」ときだけ
 */
export function describeReview(run: ReviewRun | null): Described {
  if (!run) return NONE;
  const screens = new Set<string>();
  let unmapped = 0, confirmed = 0, attention = 0, blocked = 0, open = 0;
  const methods = new Set<'manual' | 'ai'>();
  for (const target of run.targets) {
    if (target.screenId) screens.add(target.screenId); else unmapped++;
    const last = target.results[target.results.length - 1];
    if (!last) { open++; continue; }
    methods.add(last.method);
    if (last.state === 'expected' || last.state === 'excluded') confirmed++;
    else if (last.state === 'different') attention++;
    else if (last.state === 'blocked') blocked++;
    else open++; // judgement = 人の判断待ち
  }
  const list = run.automation?.tests ?? [];
  const tests = { total: list.length, failed: list.filter((x) => x.state === 'failed').length, blocked: list.filter((x) => x.state === 'blocked').length, pending: list.filter((x) => x.state === 'pending').length };
  const status = run.automation?.status;
  const unmappedFiles = run.unmapped.length;
  const state: ReleaseFlowState =
    status === 'running' ? 'checking'
    : attention || tests.failed ? 'attention'
    : status === 'waiting' || blocked || tests.blocked ? 'blocked' // 人の対応待ち・確かめられなかった・止まったテスト
    : open || tests.pending || (status === 'stopped' && !run.ended) || run.targets.length === 0 ? 'open'
    : unmapped || unmappedFiles ? 'partial'
    : 'done';
  const by = methods.size === 2 ? 'mixed' : methods.has('ai') ? 'ai' : 'human';
  return { screens: [...screens], unmapped, unmappedFiles, state, targets: { total: run.targets.length, confirmed, attention, blocked }, tests, review: { id: run.id, at: run.at, by } };
}

/** 選んだ比較範囲を「変更の流れ」の形にし、テストから要確認を計算する */
export function describeReleaseCandidate(root: string, range: ReviewRange): { selected: ReleaseFlowSelected; result: ReleaseCandidateResult } {
  const runs = listReviews(root);
  const described = range.changes.map((change) => ({ change, ...describeReview(reviewOf(root, change, runs)) }));
  const rows = readCheckRows(root);
  const changes: ReleaseChange[] = described.map((d) => ({ id: d.change.sha, screens: d.screens }));
  const result = computeReleaseCandidate(changes, rows ?? []);
  const names = new Map<string, string>();
  try { for (const s of loadModel(new Project(root)).model.screens) names.set(s.id, s.title); } catch { /* 遷移図が無ければ id のまま */ }
  const named = (ids: string[]) => ids.map((id) => ({ id, name: names.get(id) ?? id }));
  const reverted = new Set(range.changes.flatMap((c) => c.revertedBy ? [c.sha, c.revertedBy] : []));
  const selected: ReleaseFlowSelected = {
    id: range.id, at: range.at,
    from: { input: range.from.input, sha: range.from.sha }, to: { input: range.to.input, sha: range.to.sha },
    ...(range.superseded ? { superseded: range.superseded } : {}),
    changes: described.map((d, i) => ({
      id: d.change.sha, at: d.change.at, subject: d.change.subject,
      ...(d.change.pr ? { pr: { provider: d.change.pr.provider, number: d.change.pr.number } } : {}),
      cancelled: reverted.has(d.change.sha),
      screens: d.screens, unmapped: d.unmapped, unmappedFiles: d.unmappedFiles, state: d.state, targets: d.targets, tests: d.tests,
      rows: rows ? result.changes[i] : null,
      ...(d.review ? { review: d.review } : {}),
    })),
    rows: rows ? result.summary : null,
    changedScreens: named(result.changedScreens),
    screensWithoutRows: named(result.screensWithoutRows),
  };
  return { selected, result };
}

export function readReleaseFlow(root: string): ReleaseFlow {
  const candidates = listReviewRanges(root).map((s) => ({ id: s.id, at: s.at, from: s.from.input, to: s.to.input, changes: s.changes, superseded: Boolean(s.superseded) }));
  const id = readReleaseSelection(root);
  if (!id || !candidates.some((c) => c.id === id)) return { candidates, selected: null };
  // 選んだ候補の本体が壊れていても、候補の一覧は出す（選び直せる）
  try {
    return { candidates, selected: describeReleaseCandidate(root, readReviewRange(root, id)).selected };
  } catch {
    return { candidates, selected: null };
  }
}
