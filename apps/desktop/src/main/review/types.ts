import type { OrphanScreen, RelatedRow } from '@gnosis-echo/core';
export type ReviewRepository = { provider: 'github' | 'gitlab'; host: string; repo: string; url: string };
export type ReviewCandidate = { url: string; number: number; title: string; state: 'open' | 'merged' | 'closed'; draft: boolean; source: string; target: string; updatedAt: string; mergedAt?: string; author?: string };
export type ReviewCandidateFilter = { author?: string; text?: string };
export type ReviewCandidatePage = { repository: ReviewRepository; targetBranch: string; page: number; filter?: ReviewCandidateFilter; items: ReviewCandidate[]; hasMore: boolean };
export type ReviewEnvironment = { kind: 'local' | 'server'; url: string; claimedSha: string };
export type ReviewAutoOptions = { environment: ReviewEnvironment; planId?: string; inputCheck?: never } | { inputCheck: ReviewInputConfirmation; environment?: never; planId?: never };
export type ReviewPage = { id: string; name: string; path: string; route?: string };
export type ReviewPreview = { id: string; pr: ReviewPr; environment?: ReviewEnvironment };
export type ReviewCheck = { id: string; kind: 'change' | 'preserve'; title: string; steps: string; expected: string; prerequisites: string; pageId: string; source: 'ai' | 'manual'; file?: string; quote?: string };
export type ReviewGuide = { checks: ReviewCheck[]; unknowns: string };
/** What a person writes for a check (the CLI's add / edit). */
export type ReviewCheckInput = Pick<ReviewCheck, 'kind' | 'title' | 'steps' | 'expected' | 'prerequisites' | 'pageId'>;
export type ReviewGuideAction = { kind: 'add'; check: Partial<ReviewCheckInput> } | { kind: 'edit'; id: string; check: Partial<ReviewCheckInput> } | { kind: 'rm'; id: string };
/** The CLI's view. A check is a procedure, never a result: `result` stays unverified. */
export type ReviewGuideView = {
  pr: Pick<ReviewPr, 'url' | 'repo' | 'number' | 'title' | 'head' | 'ancestor' | 'merged' | 'state'>;
  account: string; lang: string; saved: boolean; unsaved: boolean; description: string; instructions: string;
  checks: Array<ReviewCheck & { page: ReviewPage | null; result: 'unverified' }>; unknowns: string;
  /** Page IDs that --page accepts: the visible tab's known pages for that account, otherwise the saved ones. */
  pages: ReviewPage[];
};
export type ReviewGuidePreview = ReviewPreview & { pages: ReviewPage[]; guide: ReviewGuide; instructions: string; unsaved?: boolean; notice?: string };
export type ReviewImpactPage = ReviewPage & { reason: string; file: string; quote: string };
export type ReviewImpactPlan = { pages: ReviewImpactPage[]; opened: boolean; navigationError?: string };
export type ReviewHighlight = { element: number; title: string; detail: string; file: string; quote: string; number?: number; located?: boolean };
export type ReviewHighlightResult = { highlights: ReviewHighlight[]; stale?: boolean };
export type ReviewHighlightState = { located: number[]; changed: boolean; settled: boolean };
export type ReviewInputKind = 'empty' | 'whitespace' | 'long' | 'format' | 'negative' | 'special';
export type ReviewInputProbe = { field: string; kind: ReviewInputKind; file: string; quote: string };
export type ReviewInputConfirmation = { origin: string; account: string; confirmed: true };
export type ReviewScreen = {
  id: string;
  name: string;
  path: string;
  sources: string[];
  steps: string;
  expected: string;
  reason?: string;
  screenId?: string;
  inputProbe?: ReviewInputProbe;
};
export type ReviewSettings = {
  after: string;
  afterSha: string;
  role: string;
  data: string;
  screens: ReviewScreen[];
};
export type ReviewPr = {
  url: string;
  repo: string;
  number: number;
  title: string;
  head: string;
  base: string;
  ancestor: string;
  merged?: boolean;
  state?: 'open' | 'merged' | 'closed';
  /** PR / MR の本文。AI に渡すときは伏せ字処理を通す */
  body?: string;
  /** コミット由来の変更（url が echo-change:<sha>）: そのコミットが乗っているブランチと、取り込んだ PR / MR の番号（#12・!12。分かるときだけ）。PR / MR には無い */
  change?: { branch: string; ref?: string };
  /** まとめた変更（url が echo-set:…）の中身 */
  members?: ReviewMember[];
  files: Array<{ path: string; previous?: string; status: string; patch?: string }>;
};
/** まとめた変更の中の 1 件（参照・短い名前・題） */
export type ReviewMember = { url: string; label: string; title: string };
/** タブの印を作るのに使う分だけ（題と番号は読んであるときだけ） */
export type ReviewMarkPr = Pick<ReviewPr, 'url'> & Partial<Pick<ReviewPr, 'title' | 'change'>>;
export type ReviewHypothesis = {
  id: string; title: string; impact: 'low' | 'medium' | 'high'; file: string; quote: string; check: string; expected: string;
  verdict?: { state: 'reproduced' | 'not-reproduced' | 'inconclusive'; reason: string; at: string; evidence: string[] };
};
export type ReviewEvidence = {
  id: string;
  /** before は前の版（前後の見比べがあった頃）の記録だけ。新しく撮るのは after だけ */
  side: 'before' | 'after';
  at: string;
  url: string;
  sha: string;
  versionSource: 'user' | 'unknown';
  image: string;
  width: number;
  height: number;
  conditions: string;
  history: Array<{ action: string; describe: string }>;
};
export type ReviewResult = {
  at: string;
  state: 'expected' | 'different' | 'blocked' | 'judgement' | 'excluded';
  actual: string;
  evidence: string[];
  method: 'manual' | 'ai';
  observed?: 'expected' | 'different' | 'blocked';
  inputAttempted?: boolean;
  inputEvidence?: string;
  versionSource: 'user' | 'unknown';
  actor?: { id: string; name: string };
};
export type ReviewTarget = ReviewScreen & {
  inputStartedAt?: string;
  reasons: string[];
  evidence: ReviewEvidence[];
  results: ReviewResult[];
  hypotheses?: ReviewHypothesis[];
};
export type ReviewTestAttempt = { at: string; state: 'pending' | 'passed' | 'failed' | 'blocked'; runId?: string; detail?: string };
export type ReviewTest = Omit<ReviewTestAttempt, 'at'> & { id: string; title: string; reason: string; attempts?: ReviewTestAttempt[] };
export type ReviewTestExecution = { runId: string; testIds: string[]; cases: Array<{ caseId: string; testId?: string }> };
export type ReviewRun = {
  id: string;
  at: string;
  environment?: ReviewEnvironment;
  planId?: string;
  pr: ReviewPr;
  settings: ReviewSettings;
  targets: ReviewTarget[];
  unmapped: string[];
  superseded?: { head: string; base: string; at: string };
  ended?: { at: string; reason: string; unresolved: number };
  automation?: {
    mode?: 'inputs';
    status: 'running' | 'waiting' | 'done' | 'stopped';
    message: string;
    targetId?: string;
    model: string;
    account: string;
    skipped: Array<{ file: string; reason: string }>;
    tests: ReviewTest[];
    testExecution?: ReviewTestExecution;
    log: Array<{ at: string; text: string }>;
    /** 大きな変更を分けて頼んだとき、届いた回の数と全部の回の数（#995）。届いていない回があれば、確かめる画面がまだ増える */
    planned?: { done: number; total: number };
  };
  /** ほかの AI・テストが終わるのを待っている（画面に渡すときだけ付ける。保存しない） */
  queued?: boolean;
};
export type ReviewSummary = Pick<ReviewRun, 'id' | 'at' | 'pr' | 'ended' | 'environment'> & { mode?: 'inputs' };
/** A version chosen for a release comparison. A branch is pinned to the commit it pointed at when the range was read. */
/** kind: date = 日付（YYYY-MM-DD）で指した、その時点のブランチの先端 */
export type ReviewRangeRef = { input: string; sha: string; kind: 'tag' | 'branch' | 'commit' | 'date' };
export type ReviewRangeFile = { path: string; previous?: string; status: string; patch?: string };
/** One first-parent commit of the range: a merged PR / MR, a squash commit, or a commit without any PR / MR. */
export type ReviewRangeChange = {
  sha: string;
  at: string;
  subject: string;
  merge: boolean;
  pr?: { provider: 'github' | 'gitlab'; number: number; url: string };
  /** 親のコミット。マージなら 2 つ目が PR の先端なので、保存した PR 確認の版（head）と突き合わせる。前の形式の保存には無い */
  parents?: string[];
  files: ReviewRangeFile[];
  empty: boolean;
  reverts?: string;
  revertedBy?: string;
};
export type ReviewRange = {
  id: string;
  at: string;
  repository?: ReviewRepository;
  from: ReviewRangeRef;
  to: ReviewRangeRef;
  ancestor: string;
  changes: ReviewRangeChange[];
  files: ReviewRangeFile[];
  superseded?: { sha: string; at: string };
};
export type ReviewRangeSummary = Pick<ReviewRange, 'id' | 'at' | 'from' | 'to' | 'superseded'> & { changes: number };
export type ReviewRangeRefs = { tags: string[]; branches: string[] };

/** 変える動作 / 残す動作。人が書いた手順・本文から取った手順・AI の候補を採用したもの */
export type ReviewCheckKind = 'change' | 'keep';
export type ReviewCheckItem = { id: string; kind: ReviewCheckKind; action: string; expected: string; screen: string; origin: 'manual' | 'body' | 'ai'; basis?: string; at: string };
export type ReviewCheckCandidate = { id: string; kind: ReviewCheckKind; action: string; expected: string; screen: string; ui: boolean; basis: string; file: string; quote: string; grounded: boolean };
/** 手順を再利用する条件。版・本文・アカウントが違えば「前の手順」として出し、使うかは人が決める。言語は AI の候補だけに効く */
export type ReviewChecklistKey = { head: string; body: string; account: string; lang: 'ja' | 'en' };
export type ReviewCheckOutcome = 'expected' | 'different' | 'blocked';
export type ReviewCheckResult = { item: string; head: string; environment: string; account: string; state: ReviewCheckOutcome; note: string; at: string };
export type ReviewChecklist = {
  pr: ReviewPr; key: ReviewChecklistKey; environment: string; steps: string[]; items: ReviewCheckItem[]; candidates: ReviewCheckCandidate[] | null;
  /** 条件が違う前の手順。使うと items に写す（結果は写さない） */
  previous?: { key: ReviewChecklistKey; items: ReviewCheckItem[]; differs: Array<'head' | 'body' | 'account'> };
  results: ReviewCheckResult[];
};

export type ReviewRelatedRow = RelatedRow & { decision?: 'added' | 'removed' };
/** 変更カードの右欄「関係する行」。確認先が未特定のファイルと、項目が無い変わった画面は人に聞く。外した・見ないとしたものは戻せるよう dismissed に残す */
export type ReviewRelated = {
  change: string; head: string; items: number;
  rows: ReviewRelatedRow[]; orphans: OrphanScreen[]; unmapped: string[];
  /** 未特定のファイルを結べる項目（番号順） */
  candidates: Array<{ id: string; number: string; content: string }>;
  dismissed: { rows: ReviewRelatedRow[]; orphans: OrphanScreen[]; files: string[] };
};
export type ReviewRelatedRef = { preview?: string; run?: string };
export type ReviewRelatedDecision =
  | { kind: 'row'; item: string; decision: 'added' | 'removed' | null }
  | { kind: 'unmapped'; file: string; item: string | null }
  | { kind: 'orphan'; screen: string; decision: 'skip' | null };
