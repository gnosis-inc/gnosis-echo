import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { ipcMain, nativeImage, shell, clipboard, type IpcMainInvokeEvent } from 'electron';
import { DEFAULT_ACCOUNT, gitCommentOnChange, gitCreateIssue, maskSecrets, type IssueImage, type Step } from '@gnosis-echo/core';
import { forgeNetFor } from '../git-net.ts';
import type { BrowserState } from '../browser/browser-host.ts';
import type { AiProvider } from '@gnosis-echo/ai';
import { AutomaticReview, type AutoDeps } from './automatic.ts';
import { mayChangeData, reviewActionProblem } from './action-policy.ts';
import { DataGate } from './data-gate.ts';
import type { ActionTarget } from '../browser/page-driver.ts';
import type { PageActResult } from '../browser/page-steps.ts';
import { commitsBetween, continuesCommit } from './commit-source.ts';
import type { ImpactContext } from './impact.ts';
import { ChangeHighlights } from './highlights.ts';
import { decideRelated, relatedRows, screensFromImpact, screensFromRun, type RelatedSource } from './related.ts';
import { ReviewGuides } from './guide.ts';
import type { HighlightPage } from '../browser/change-highlights.ts';
import { generateHypotheses } from './hypotheses.ts';
import { besideTabs } from './beside-tabs.ts';
import { boundTabProblem } from './tab-binding.ts';
import { REVIEW_LANES, ReviewTurns, TurnCancelled } from './turns.ts';
import { unresolvedReviewCount } from './state.ts';
import { fetchChangeSource, fetchReviewSource, listRecentChanges, listReviewCandidates } from './source.ts';
import { t } from '../i18n.ts';
import { listChanges } from './changes.ts';
import { changeUrl, isReviewChange, parseReviewPr, rangeChangeUrl, SET_SCHEME, setChangeUrl } from './github.ts';
import { summarizeChange } from './summary.ts';
import { assessChange } from './assess.ts';
import { ApprovalBoard } from './approval-board.ts';
import type { AiMeter } from './ai-meter.ts';
import type { Approval } from './approvals.ts';
import { ChangeFlow, type ChangeFlowDeps } from './change-flow.ts';
import { seeAway } from './away-watch.ts';
import type { ChangeAuto, ChangeAutoKind, ChangeTrigger } from './changes.ts';
import { readReviewChecklist, recordReviewCheck, saveReviewChecklist, suggestReviewChecks } from './checklist.ts';
import { pendingVerdicts, type PastShots, type PendingVerdict } from './phone-verdict.ts';
import { git, listRangeRefs, readReviewRange as readRangeFromGit } from './range.ts';
import { readReleaseFlow, selectReleaseCandidate } from './flow.ts';
import { onReviewSaved, listReviewRanges, readReviewRange, startReviewRange, listReviews, markReviewVersions, readReview, readReviewSettings, recordReviewResult, recordSeenVerdict, reviewFile, reviewsDir, saveReview, saveReviewBranch, startReview, validateReviewEnvironment } from './store.ts';
import type { ReviewCandidateFilter, ReviewAutoOptions, ReviewCheck, ReviewGuidePreview, ReviewCheckCandidate, ReviewCheckItem, ReviewCheckOutcome, ReviewChecklistKey, ReviewEnvironment, ReviewMarkPr, ReviewPr, ReviewResult, ReviewRun, ReviewSettings, ReviewTarget, ReviewRelatedDecision, ReviewRelatedRef } from './types.ts';

/** スマホ（#1440）から使う口。画面の IPC と同じ保存・同じ承認の道を通る */
export type PhoneReview = {
  verdicts: (root: string, past: PastShots) => PendingVerdict[];
  record: (root: string, p: PendingVerdict, verdict: 'expected' | 'different', note: string) => void;
  approvals: (root: string) => Promise<Approval[]>;
  approve: (root: string, id: number, allowDestroy: boolean) => Promise<unknown>;
};

type ReviewDeps = {
  /**
   * read / act はタブの id を指す（人が別のタブを見ていても、PR の確認のタブだけを読む・操作する #733）。
   * hold = 触る直前の本物の部品を見て、いま起こさない理由を返す（起こしてよければ null）。
   * busy = 確認のほかの AI・テストが動いている（確認が流したテストは含まない）。
   * chatting = 会話の AI が考えている（新しい確認は始めるのを待つ。動いている・始めかけた確認は止めない #1734）
   */
  automatic: Pick<AutoDeps, 'context' | 'busy' | 'tests' | 'testResults' | 'cancelTests'> & {
    chatting: () => boolean;
    endPage: (tabId?: string) => void;
    read: (tabId: string) => ReturnType<AutoDeps['read']>;
    act: (step: Parameters<AutoDeps['act']>[0], stopped: () => boolean, tabId: string, hold: (target: ActionTarget | null) => string | null) => Promise<PageActResult>;
  };
  authorized: (event: IpcMainInvokeEvent) => boolean;
  epoch: () => number;
  ai: () => AiProvider | null;
  lang: () => 'ja' | 'en';
  actor: () => NonNullable<ReviewResult['actor']>;
  root: () => string;
  baseUrl: () => string;
  /**
   * 対象画面を開く。返す状態の active のタブに縛る。tabId を指したら、そのタブがこの確認に使えれば（アカウント・環境が合えば）
   * 開き直さずに、見えていなくてもそのタブを active にした状態を返す
   */
  open: (run: ReviewRun, target: ReviewTarget, tabId?: string) => Promise<BrowserState>;
  /** PR 用のタブに、出す確認を付ける・外す（tab が無ければ見えているタブ） */
  tabRun: (run: ReviewRun | null, tab?: string) => void;
  state: () => BrowserState;
  /** そのタブの状態（見えていないタブでも。url・loading・account はそのタブのもの）。閉じていれば null */
  tabState: (tabId: string) => BrowserState | null;
  /** tabId を指せばそのタブ（見えていなくてもよい） */
  screenshot: (tabId?: string) => Promise<string | null>;
  /** The CLI changed the guide the screen shows. */
  guideChanged: (preview: ReviewGuidePreview) => void;
  /** 比較範囲が増えた・リリース候補を選び直した（左の欄の「変更の流れ」が読み直す） */
  flowChanged: () => void;
  preview: { interaction: () => number; open: (path?: string, environment?: ReviewEnvironment) => Promise<void>; openPr: (pr: ReviewMarkPr, environment?: ReviewEnvironment, run?: string) => Promise<void>; page: (environment?: ReviewEnvironment) => Promise<HighlightPage | null>; context: (environment?: ReviewEnvironment) => ImpactContext };
  /** 変更の流れ（#758）: AI のタブを開く・その変更のタブを見せる・一覧が変わったと画面に知らせる */
  changes: { openTab: (pr: ReviewPr, run?: string, account?: string) => Promise<string>; tabAccount: (auto: boolean) => string; lookTab: (run: ReviewRun, target: ReviewRun['targets'][number]) => Promise<string | void>; showTab: (url: string, run?: string) => boolean; activateTab: (id: string) => void; beginAutoTab: (id: string) => void; endAutoTab: (id: string) => void; /** 確認のタブと同じブラウザ（同じログイン）に、裏で 1 枚足す・片付ける（人が前に出していたら残す） */ openBeside: (tab: string, url: string) => string | null; endBeside: (id: string) => void; changed: () => void; auto: () => ChangeAuto; setAuto: (on: boolean, kind?: ChangeAutoKind) => void; quitting: () => boolean; absent: () => boolean; meter: AiMeter };
};
/** 持ち場がテスト先ごとに替えるもの */
type StationDeps = Pick<ReviewDeps, 'automatic' | 'epoch' | 'ai' | 'lang' | 'root' | 'baseUrl' | 'open' | 'tabRun' | 'state' | 'tabState' | 'screenshot' | 'changes'>;

export function registerReviewIpc(deps: ReviewDeps & {
  /** 開いていないテスト先を裏で確かめる分（#1750）。root は裏で確かめているテスト先 */
  background: StationDeps;
}): ((step: Step, state: BrowserState, tabId?: string) => void) & { busy: () => boolean; holdsTab: (tabId: string) => boolean; stop: () => void; guide: ReviewGuides['external']; changes: ChangeFlow; phone: PhoneReview; background: { opened: (root: string) => Promise<void>; idle: () => boolean; checks: (root: string) => ReturnType<ChangeFlow['checks']> }; idle: () => boolean } {
  const handle = (name: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => ipcMain.handle(name, (event, ...args) => {
    if (!deps.authorized(event)) throw new Error(t('この画面からレビューを操作できません'));
    // ブラウザを使うものは、AI の確認の間は断る。記録を書くだけのものは、AI がいま書いている確認だけを断る（確認が続く日でも、終わった分は人が見られる #1701）
    if (automatic.busy && ['review:open', 'review:start', 'review:capture'].includes(name)) throw new Error(t('別の AI 操作またはテストが実行中です'));
    if (['review:latest', 'review:result', 'review:hypotheses', 'review:hypothesisResult', 'review:end', 'review:trash'].includes(name) && owns(String(args[0]))) throw new Error(t('AI がこの確認を進めています。先に止めてください'));
    return listener(event, ...args);
  });
  /** at = AI がいま見ているタブ（ふだんは tab）・extra = この画面の確認のために AI が足したタブ */
  type Binding = { root: string; epoch: number; run: string; target: string; tab: string; at: string; extra: string[]; account: string; fresh?: number; history: Array<{ action: string; describe: string }> };
  /** 確認が使っているタブ。人の分と、並んで動く AI の確認ごとに 1 つずつ持つ（互いのタブを取り違えない #1701） */
  type Seat = { active: Binding | null; opening: boolean };
  const human: Seat = { active: null, opening: false };
  const targetOf = (run: ReviewRun, id: string) => {
    const target = run.targets.find((x) => x.id === id);
    if (!target) throw new Error(t('確認対象が見つかりません'));
    return target;
  };
  /** 画面に渡す確認。順番待ちなら印を付ける（始まるまで画面が読み直し続ける） */
  const shown = (run: ReviewRun): ReviewRun => turns.has(run.id) ? { ...run, queued: true } : run;
  const writable = (run: ReviewRun) => {
    if (run.ended) throw new Error(t('このレビューは終了しています。新しい確認を開始してください'));
  };
  const previewDeps = {
    ...deps.preview, ai: deps.ai, lang: deps.lang,
    scope: () => JSON.stringify([deps.root(), deps.epoch(), deps.baseUrl(), deps.state().account || DEFAULT_ACCOUNT, deps.lang()]),
    binding: () => { const s = deps.state(); return JSON.stringify([s.tabs.find(tab => tab.active)?.id, s.url, s.account, s.loading]); },
    fetch: (url: string, allowOpen: boolean) => fetchReviewSource(url, deps.root(), allowOpen),
  };
  const guides = new ReviewGuides({ ...previewDeps, root: deps.root, epoch: deps.epoch, changed: deps.guideChanged, account: () => deps.state().account || DEFAULT_ACCOUNT });
  handle('review:guideStart', (_e, url: string, environment?: ReviewEnvironment) => guides.start(url, environment));
  handle('review:guidePrepare', (_e, id: string) => guides.prepare(id));
  handle('review:guideSaveCheck', (_e, id: string, check: ReviewCheck | null, checkId?: string) => guides.saveCheck(id, check, checkId));
  handle('review:guideRetrySave', (_e, id: string) => guides.retrySave(id));
  handle('review:guideOpen', (_e, id: string, page?: string) => guides.open(id, page));
  handle('review:guideClear', () => guides.clear());
  const highlights = new ChangeHighlights(previewDeps);
  handle('review:preview', (_e, url: string, environment?: ReviewEnvironment) => highlights.begin(url, environment));
  handle('review:impactPages', (_e, id: string) => highlights.discover(id));
  handle('review:highlights', (_e, id: string) => highlights.inspect(id));
  handle('review:highlightsHide', (_e, id: string) => highlights.hide(id));
  handle('review:highlightsState', (_e, id: string) => highlights.state(id));
  handle('review:previewClear', () => highlights.clear());
  handle('review:previewNavigate', (_e, id: string, screen: string) => highlights.navigate(id, screen));
  // 変更カードの右欄「関係する行」。変更箇所の強調の影響する画面か、AI 確認の確認対象をテストに結ぶ
  const relatedSource = (ref: ReviewRelatedRef): RelatedSource => {
    const root = deps.root();
    if (ref?.run) { const run = readReview(root, ref.run); return { pr: run.pr, screens: screensFromRun(run), run }; }
    if (!ref?.preview) throw new Error(t('選択した PR または画面が変わりました'));
    const { pr, pages } = highlights.current(ref.preview);
    const latest = listReviews(root).filter((r) => r.pr.url === pr.url).sort((a, b) => Number(b.pr.head === pr.head) - Number(a.pr.head === pr.head) || b.at.localeCompare(a.at))[0];
    let run: ReviewRun | undefined;
    if (latest) { try { run = readReview(root, latest.id); } catch { /* 壊れた確認は一覧の方で知らせる */ } }
    return { pr, screens: screensFromImpact(pages), ...(run ? { run } : {}) };
  };
  handle('review:related', (_e, ref: ReviewRelatedRef) => relatedRows(deps.root(), relatedSource(ref)));
  handle('review:relatedDecide', (_e, ref: ReviewRelatedRef, decision: ReviewRelatedDecision) => decideRelated(deps.root(), relatedSource(ref), decision));
  handle('review:list', () => listReviews(deps.root()));
  handle('review:rangeRefs', () => listRangeRefs(deps.root()));
  handle('review:rangeList', () => listReviewRanges(deps.root()));
  handle('review:rangeRead', (_e, id: string) => readReviewRange(deps.root(), id));
  handle('review:rangeStart', async (_e, from: string, to: string) => {
    const root = deps.root();
    const range = startReviewRange(root, await readRangeFromGit(root, from, to));
    deps.flowChanged();
    return range;
  });
  // 左の欄の「変更の流れ」: リリース候補（保存した比較範囲）と、変更ごとの確かめの状態。選ぶ・外すの書き手は main のこの 1 か所
  handle('review:flow', () => readReleaseFlow(deps.root()));
  handle('review:flowSelect', (_e, id: string | null) => {
    selectReleaseCandidate(deps.root(), id === null ? null : String(id));
    deps.flowChanged();
    return readReleaseFlow(deps.root());
  });
  handle('review:rangeOpen', (_e, id: string, sha: string) => {
    const change = readReviewRange(deps.root(), id).changes.find((c) => c.sha === sha);
    if (!change?.pr) throw new Error(t('この変更に PR / MR はありません'));
    return shell.openExternal(parseReviewPr(change.pr.url).url);
  });

  // 確認項目: PR を選んだらまず本文と保存した手順を出し、実行先は AI を通さずに開く。AI は「候補を整理」を押したときだけ
  const checklistPrs = new Map<string, ReviewPr>();
  const account = () => deps.state().account || DEFAULT_ACCOUNT;
  const environmentOf = (environment?: ReviewEnvironment) => environment ? validateReviewEnvironment(environment).url : deps.baseUrl();
  handle('review:checklist', async (_e, url: string, environment?: ReviewEnvironment) => {
    const root = deps.root(), epoch = deps.epoch(), target = environmentOf(environment);
    const pr = await fetchReviewSource(url, root, true);
    if (!pr.merged && !environment && !isReviewChange(pr.url)) throw new Error(t('マージ済みの PR / MR を選んでください'));
    if (root !== deps.root() || epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました'));
    checklistPrs.delete(pr.url); checklistPrs.set(pr.url, pr);
    if (checklistPrs.size > 10) checklistPrs.delete(checklistPrs.keys().next().value!);
    return readReviewChecklist(root, pr, account(), deps.lang(), target);
  });
  handle('review:checklistOpen', (_e, url: string, environment?: ReviewEnvironment, run?: string) => {
    // 履歴から開くときは、保存した確認の PR・実行先で開く
    const saved = run ? readReview(deps.root(), run) : undefined;
    const prUrl = parseReviewPr(url).url;
    if (saved && saved.pr.url !== prUrl) throw new Error(t('確認対象が見つかりません'));
    return deps.preview.openPr(saved?.pr ?? checklistPrs.get(prUrl) ?? { url: prUrl }, saved ? saved.environment : environment ? validateReviewEnvironment(environment) : undefined, saved?.id);
  });
  handle('review:tabRun', (_e, id: string | null) => deps.tabRun(id ? readReview(deps.root(), id) : null));
  handle('review:checklistSave', (_e, url: string, key: ReviewChecklistKey, change: { items: ReviewCheckItem[]; candidates?: ReviewCheckCandidate[] | null }) =>
    saveReviewChecklist(deps.root(), parseReviewPr(url).url, key, change ?? { items: [] }));
  handle('review:checklistResult', (_e, url: string, key: ReviewChecklistKey, environment: string, item: string, state: ReviewCheckOutcome, note: string) =>
    recordReviewCheck(deps.root(), parseReviewPr(url).url, key, environment, item, state, note));
  handle('review:checklistSuggest', async (_e, url: string, key: ReviewChecklistKey, items: ReviewCheckItem[], environment?: ReviewEnvironment) => {
    const root = deps.root(), epoch = deps.epoch(), pr = checklistPrs.get(parseReviewPr(url).url);
    if (!pr || pr.head !== key?.head) throw new Error(t('PR が更新されました。開き直してください'));
    const ai = deps.ai();
    if (!ai) throw new Error(t('候補の整理には設定で AI を接続してください'));
    let pages: string[] = [];
    try { pages = deps.preview.context(environment ? validateReviewEnvironment(environment) : undefined).pages.map((p) => p.name); } catch { /* 遷移図が無くても候補は作れる */ }
    const candidates = await suggestReviewChecks(ai, pr, items, pages, deps.lang());
    if (root !== deps.root() || epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました'));
    saveReviewChecklist(root, pr.url, key, { candidates });
    return candidates;
  });
  let candidateRequest = 0;
  handle('review:candidates', async (_e, page = 1, state: 'open' | 'merged' = 'merged', targetBranch?: string | null, filter?: ReviewCandidateFilter) => {
    const root = deps.root(), epoch = deps.epoch(), request = ++candidateRequest;
    const candidates = await listReviewCandidates(root, page, state, targetBranch, filter);
    if (root !== deps.root() || epoch !== deps.epoch() || request !== candidateRequest) throw new Error(t('テスト先が変更されました'));
    if (page === 1) saveReviewBranch(root, candidates.repository.url, candidates.targetBranch);
    return candidates;
  });
  handle('review:openPr', (_e, id: string) => {
    const url = parseReviewPr(readReview(deps.root(), id).pr.url).url;
    if (isReviewChange(url)) throw new Error(t('この変更に PR / MR はありません'));
    return shell.openExternal(url);
  });
  handle('review:settings', () => readReviewSettings(deps.root(), deps.baseUrl()));
  handle('review:inspect', async (_e, url: string) => {
    const epoch = deps.epoch();
    const pr = await fetchReviewSource(url, deps.root(), true);
    if (epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました'));
    return pr;
  });
  handle('review:read', (_e, id: string) => {
    const root = deps.root(), run = readReview(root, id);
    if (run.automation?.status === 'running' && !owns(id)) {
      run.automation.status = 'stopped'; run.automation.message = t('自動確認が中断されました。続きから再開できます');
      saveReview(root, run);
    }
    return shown(run);
  });
  handle('review:start', async (_e, url: string, settings: ReviewSettings) => {
    const root = deps.root(), epoch = deps.epoch();
    const pr = await fetchReviewSource(url, deps.root());
    if (root !== deps.root() || epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました'));
    return startReview(root, pr, settings);
  });
  handle('review:latest', async (_e, id: string) => {
    const root = deps.root(), epoch = deps.epoch(), run = readReview(root, id);
    // 版を比べるだけなので、未マージの PR / MR（開発中の変更）も読む
    const latest = await fetchReviewSource(run.pr.url, root, true);
    if (root !== deps.root() || epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました'));
    markReviewVersions(root, latest);
    return latest.head !== run.pr.head || latest.base !== run.pr.base;
  });
  /**
   * AI の確認の持ち場（タブを開く・撮る・順番を待つ・変更の流れ）。いま開いているテスト先の分（front）と、開いていないテスト先を
   * 裏で確かめる分（back #1750）を、同じ部品で別々に持つ。違うのは、どのテスト先を見るか（deps）と、同時に動かす数・待つ相手（how）だけ
   */
  const station = (deps: StationDeps, how: { lanes: number; busy: () => boolean; owns: (id: string) => boolean; stop?: (key: string, reason?: string) => void; starting?: () => void; unread?: boolean }) => {
    const open = async (seat: Seat, id: string, targetId: string, tabId?: string) => {
      if (seat.opening) throw new Error(t('対象画面を準備中です'));
      const root = deps.root(), epoch = deps.epoch(), run = readReview(root, id);
      writable(run);
      seat.active = null;
      seat.opening = true;
      try {
        const state = await deps.open(run, targetOf(run, targetId), tabId);
        if (root !== deps.root() || epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました'));
        const tab = state.tabs.find((x) => x.active)?.id;
        if (!tab) throw new Error(t('対象画面を開けませんでした'));
        seat.active = { root, epoch, run: id, target: targetId, tab, at: tab, extra: [], account: state.account, fresh: state.tabs.find((x) => x.active)?.fresh, history: [] };
        return state;
      } finally { seat.opening = false; }
    };
    // auto = AI の確認が撮る。縛ったタブを id で撮る（人が別のタブを見ていてもよい）。人の撮影は見えているタブだけ
    const capture = async (seat: Seat, id: string, targetId: string, ready: boolean, auto = false) => {
      const root = deps.root(), epoch = deps.epoch(), binding = seat.active;
      const check = () => {
        const state = (auto && binding ? deps.tabState(binding.at) : null) ?? deps.state();
        if (epoch !== deps.epoch() || root !== deps.root() || seat.active !== binding || !binding || binding.epoch !== epoch || binding.root !== root || binding.run !== id || binding.target !== targetId || !state.tabs.some((x) => (auto || x.active) && x.id === (auto ? binding.at : binding.tab) && x.account === binding.account && x.fresh === binding.fresh)) {
          throw new Error(t('対象画面を開き直してから撮影してください'));
        }
        if (state.loading || state.autoLogin || state.passkey || !ready) throw new Error(t('ログイン・データ・画面の準備を確認してください'));
        return state;
      };
      const state = check(), run = readReview(root, id);
      writable(run);
      const target = targetOf(run, targetId);
      const base = run.settings.after;
      if (!base || new URL(state.url).origin !== new URL(base).origin) throw new Error(t('登録した環境の画面で撮影してください'));
      const image = await deps.screenshot(auto ? binding?.at : undefined);
      if (!image || check().url !== state.url) throw new Error(t('撮影中に画面が変わりました。もう一度撮影してください'));
      const size = nativeImage.createFromDataURL(image).getSize();
      // Re-read after the asynchronous capture so another saved judgement is never overwritten.
      const current = readReview(root, id);
      writable(current);
      const sha = run.environment ? run.environment.claimedSha : run.settings.afterSha;
      targetOf(current, targetId).evidence.push({ id: randomUUID(), side: 'after', at: new Date().toISOString(), url: state.url, sha, versionSource: sha ? 'user' : 'unknown', image, ...size, conditions: JSON.stringify({ role: run.settings.role, data: run.settings.data, browser: state.conditions, device: state.device, zoom: state.zoom }), history: binding?.history.slice() ?? [] });
      return saveReview(root, current);
    };
    // 並んで動く確認どうしの、データの番（data-gate.ts）
    const gate = new DataGate();
    /** AI の確認 1 件ぶんの持ち場。AI の確認は同時に REVIEW_LANES 件まで、それぞれ別のタブで動く */
    const createLane = () => {
      const seat: Seat = { active: null, opening: false };
      let autoBinding: Binding | null = null;
      let planningTab: string | undefined;
      // 変更の流れ（#758）が開いた AI のタブ。次の context() でこのタブに縛る（見えているタブではなく）
      let requestedTab: string | undefined;
      // AI の確認は押したときのタブ（#732 の PR 用のタブ）に縛る。人が別のタブを見ていても続け、そのタブが閉じたら止める（#733）
      const first = () => {
        const active = seat.active;
        if (!active || active !== autoBinding || active.root !== deps.root() || active.epoch !== deps.epoch()) throw new Error(t('操作するタブが変わりました。自動確認を再開してください'));
        const problem = boundTabProblem(active, deps.tabState(active.tab), readReview(active.root, active.run), deps.baseUrl());
        if (problem) throw new Error(problem);
        return active;
      };
      const tabs = besideTabs<Binding>({
        first, current: () => autoBinding, tabState: deps.tabState,
        problem: (active, tab, state) => boundTabProblem({ ...active, tab }, state, readReview(active.root, active.run), deps.baseUrl()),
        refuse: (active, url) => reviewActionProblem({ action: 'goto', describe: '', path: url }, null, readReview(active.root, active.run).settings.after),
        openBeside: deps.changes.openBeside,
        close: (id) => { deps.automatic.endPage(id); deps.changes.endBeside(id); },
      });
      const bound = tabs.at;
      const review = new AutomaticReview({ ...deps.automatic, gate, endPage: () => { if (planningTab) deps.automatic.endPage(planningTab); }, progress: () => deps.changes.changed(), ended: (id, at) => changes.ended(id, at), context: (baseUrl, account) => {
        autoBinding = null;
        const pinned = requestedTab ? deps.tabState(requestedTab) : null;
        if (requestedTab && !pinned) throw new Error(t('PR の確認のタブが閉じられたので、自動確認を止めました'));
        planningTab = requestedTab ?? deps.state().tabs.find((tab) => tab.active)?.id;
        requestedTab = undefined;
        return deps.automatic.context(baseUrl, account ?? (pinned ? pinned.account || DEFAULT_ACCOUNT : undefined));
      }, root: deps.root, epoch: deps.epoch, ai: deps.ai, lang: deps.lang,
        read: async () => { const tab = bound(); const page = await deps.automatic.read(tab); bound(); return page; },
        act: async (step, stopped, changing) => {
          const tab = bound();
          if (stopped()) return { ok: false, reason: t('自動確認を停止しました') };
          let needsTurn = false;
          const result = await deps.automatic.act(step, () => { try { bound(); return stopped(); } catch { return true; } }, tab, (target) => {
            needsTurn = !changing && mayChangeData(step, target);
            return needsTurn ? t('ほかの確認が同じデータを使っているので、終わるのを待っています') : null;
          });
          bound();
          return needsTurn ? { ...result, needsTurn } : result;
        },
        screenshot: async () => { const tab = bound(); const image = await deps.screenshot(tab); bound(); return image; },
        tabs,
        open: async (run, target) => {
          // 前の対象で縛ったタブ、まだなら押したときのタブを使う。見えていなくてもよい
          const prior = autoBinding, tabId = prior?.tab ?? planningTab;
          const tab = tabId ? deps.tabState(tabId) : null;
          if (tabId && !tab) throw new Error(t('PR の確認のタブが閉じられたので、自動確認を止めました'));
          if (run.automation?.mode === 'inputs' && (((tab ?? deps.state()).account || DEFAULT_ACCOUNT) !== run.settings.role || new URL(deps.baseUrl()).origin !== new URL(run.settings.after).origin)) throw new Error(t('異常値を試す環境とアカウントを確認してください'));
          await open(seat, run.id, target.id, tabId);
          // 2 つ目からの対象は同じタブのまま（最初は、見えているタブで開いた新しいセッションのタブに移ってよい）
          if (prior && seat.active?.tab !== tabId) { seat.active = null; throw new Error(t('操作するタブが変わりました。自動確認を再開してください')); }
          autoBinding = seat.active; planningTab = seat.active?.tab;
        }, capture: (id, targetId) => capture(seat, id, targetId, true, true) });
      const lane = {
        review, seat,
        /** 縛ったタブと、確認項目を作っている最中の autoStart の鍵（画面が渡す PR の URL）。確認の id がまだ無い間に止めるために */
        tab: undefined as string | undefined, starting: undefined as string | undefined,
        /** tab に縛って work（始める・続きから）を呼ぶ */
        on: async <T>(tab: string | undefined, work: () => Promise<T>): Promise<T> => {
          requestedTab = tab;
          lane.tab = tab;
          try { return await work(); } finally { requestedTab = undefined; }
        },
      };
      return lane;
    };
    const lanes = Array.from({ length: how.lanes }, createLane);
    const freeLane = () => {
      const lane = lanes.find((x) => !x.review.busy);
      if (!lane) throw new Error(t('別の AI 操作またはテストが実行中です'));
      return lane;
    };
    const automatic = {
      get busy() { return lanes.some((x) => x.review.busy); },
      owns: (id: string) => lanes.some((x) => x.review.owns(id)),
      /** 動いている確認が使っているタブか（ほかの AI の操作を断るのはこのタブだけ） */
      holdsTab: (tab: string) => lanes.some((x) => x.review.busy && (x.tab === tab || x.seat.active?.tab === tab || x.seat.active?.extra.includes(tab))),
      /** key = 確認の id・縛ったタブの id・始めている最中の PR の URL。無ければ全部止める */
      stop: (key?: string, reason?: string) => {
        for (const x of lanes) if (key === undefined || x.review.owns(key) || (x.review.busy && (x.tab === key || x.starting === key))) x.review.stop(reason);
      },
    };
    // 押した PR 用のタブに結果を付ける（対象 0 件で画面を開かなかったときも、右の欄の「PR」に出す）。縛るタブはこの瞬間の見えているタブ
    const autoStart = async (url: string, options?: ReviewAutoOptions, allowOpen = false, tabId?: string, source?: Parameters<AutomaticReview['start']>[3]) => {
      const lane = freeLane();
      how.starting?.();
      const tab = tabId ?? deps.state().tabs.find((x) => x.active)?.id;
      lane.starting = url;
      try { const run = await lane.on(tabId, () => lane.review.start(url, options, allowOpen, source)); deps.tabRun(run, tab); return run; }
      finally { lane.starting = undefined; }
    };
    const autoResume = async (id: string, tabId?: string) => {
      const lane = freeLane();
      return lane.on(tabId, () => lane.review.resume(id));
    };
    // 上限まで動いている間に頼まれた確認は断らずに並べ、空いたら始める（#1559 #1701）。確かめるタブは頼まれたときのもの。
    // 確認が既存のテストを流している間は、新しいタブを開かない（テストの画面の前後に割り込まない）
    const turns = new ReviewTurns(() => how.busy() || deps.automatic.chatting() || lanes.some((x) => x.review.testing), how.lanes, () => lanes.filter((x) => x.review.busy).length);
    const visibleTab = () => deps.state().tabs.find((x) => x.active)?.id;
    const sameTarget = () => {
      const root = deps.root(), epoch = deps.epoch();
      return () => { if (root !== deps.root() || epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました')); };
    };
    // 変更の流れ（#758）: コミット・PR を変更にして AI を流す。CLI（changes start）と左の欄の両方から
    const changes = new ChangeFlow({
      root: deps.root, epoch: deps.epoch, baseUrl: deps.baseUrl,
      fetch: (ref, root) => fetchChangeSource(ref, root),
      turns, tabAccount: deps.changes.tabAccount,
      openTab: deps.changes.openTab, lookTab: deps.changes.lookTab, showTab: deps.changes.showTab, activateTab: deps.changes.activateTab,
      tabIds: () => deps.state().tabs.map((x) => x.id), beginAutoTab: deps.changes.beginAutoTab, endAutoTab: deps.changes.endAutoTab,
      activeTab: () => deps.state().tabs.find((x) => x.active)?.id ?? null,
      autoStart: (url, tabId, source) => autoStart(url, undefined, true, tabId, source), autoResume,
      auto: deps.changes.auto, setAuto: deps.changes.setAuto, between: commitsBetween, absent: deps.changes.absent, meter: deps.changes.meter,
      owns: how.owns, busy: () => automatic.busy || how.busy(), stop: how.stop ?? automatic.stop, unread: how.unread, quitting: deps.changes.quitting, continues: continuesCommit,
      readRun: (root, id) => { try { return readReview(root, id); } catch { return null; } },
      changed: deps.changes.changed,
      // まだ push していない手元のコミットだけ（push 済み・マージ済みのものは PR / MR として change:remote から出る）
      recent: async (root, limit) => (await git(root, ['log', '--first-parent', `--max-count=${limit}`, '--format=%H %cI', 'HEAD', '--not', '--remotes'], [128])).split('\n').map((x) => x.trim().split(' ')).filter(([sha]) => /^[a-f0-9]{40}$/.test(sha ?? '')).map(([sha, at]) => ({ sha, url: changeUrl(sha), at: at ?? '' })),
      lang: deps.lang,
      summarize: async (pr) => {
        const ai = deps.ai();
        if (!ai) return null;
        const lang = deps.lang();
        return { text: await summarizeChange(ai, pr, lang), lang };
      },
      assess: async (pr) => {
        const ai = deps.ai();
        if (!ai) return null;
        const lang = deps.lang();
        return { assessment: await assessChange(ai, pr, lang), lang };
      },
    });
    return {
      open, capture, lanes, automatic, autoStart, autoResume, turns, visibleTab, sameTarget, changes,
      idle: () => !automatic.busy && !changes.working,
      /** 確認のタブで起きた手を、撮る証拠の履歴に入れる。tabId = 手が起きたタブ */
      observe: (seats: Seat[], step: Step, state: BrowserState, tabId?: string) => {
        for (const { active } of seats) {
          if (active && active.epoch === deps.epoch() && active.root === deps.root() && (tabId ? tabId === active.tab || active.extra.includes(tabId) : state.tabs.some((tab) => tab.active && tab.id === active.tab)) && active.history.length < 1000) {
            active.history.push({ action: step.action, describe: step.describe.slice(0, 4000) });
          }
        }
      },
    };
  };
  const owns = (id: string): boolean => front.automatic.owns(id) || back.automatic.owns(id);
  const front: ReturnType<typeof station> = station(deps, {
    lanes: REVIEW_LANES, busy: deps.automatic.busy, owns, starting: () => highlights.clear(),
    stop: (key, reason) => (back.automatic.owns(key) ? back : front).automatic.stop(key, reason),
  });
  // 裏は同時に 1 件だけ。人の作業（開いているテスト先の確認・テスト・会話）が動いている間は始めない
  const back: ReturnType<typeof station> = station(deps.background, { lanes: 1, busy: () => deps.automatic.busy() || deps.automatic.chatting() || !front.idle(), owns, unread: true });
  const { open, capture, automatic, autoStart, autoResume, turns, visibleTab, sameTarget, changes } = front;
  handle('review:open', (_e, id: string, targetId: string) => open(human, id, targetId));
  handle('review:capture', (_e, id: string, targetId: string, ready: boolean) => capture(human, id, targetId, ready).then(shown));
  handle('review:autoStart', (_e, url: string, options?: ReviewAutoOptions) => {
    const tab = visibleTab();
    return turns.take(url, (claimed) => { const work = autoStart(url, options, false, tab); claimed(); return work; }, sameTarget());
  });
  handle('review:autoWaiting', (_e, key: string) => turns.waiting(key));
  // CI の手動承認（#1332）: 承認待ちの一覧・承認・起動したジョブの状態。テスト先が替わった後の応答は捨てる
  const approvals = new ApprovalBoard();
  handle('approval:list', async () => {
    const root = deps.root(), epoch = deps.epoch();
    const view = await approvals.list(root);
    return root === deps.root() && epoch === deps.epoch() ? view : { supported: false, items: [], launched: [] };
  });
  handle('approval:approve', (_e, id: number, allowDestroy: boolean) => approvals.approve(deps.root(), Number(id), allowDestroy === true));
  handle('approval:job', (_e, id: number) => approvals.job(deps.root(), Number(id)));
  handle('approval:open', (_e, id: number, which: 'plan' | 'job' | 'pipeline') => shell.openExternal(approvals.link(deps.root(), Number(id), which === 'plan' || which === 'pipeline' ? which : 'job')));
  // 一覧を開いた。開いていない間に見つけた変更（#1688）はここで「見た」になる
  handle('change:pick', () => {
    if (seeAway(deps.root(), (label) => changes.wants(label))) deps.changes.changed();
    return changes.pickRecent();
  });
  // 一覧に出す最近の PR / MR（GitHub の PR 一覧と同じ）。読めないとき（origin が GitHub / GitLab でない・ログインしていない）は理由を返し、一覧は手元の行だけ出す
  const activeLists = new WeakMap<Electron.WebContents, symbol>();
  handle('change:remote', async (event, id: string) => {
    const key = Symbol();
    activeLists.set(event.sender, key);
    const root = deps.root(), epoch = deps.epoch();
    try {
      const current = () => activeLists.get(event.sender) === key && !event.sender.isDestroyed()
        && root === deps.root() && epoch === deps.epoch() && deps.authorized(event);
      const items = await listRecentChanges(root, (partial) => {
        if (!current()) return false;
        event.senderFrame?.send('change:progress', id, partial);
        return true;
      });
      if (!current()) return { items: [] };
      return { items };
    } catch (e) { return { items: [], error: e instanceof Error ? e.message : String(e) }; }
  });
  // 一覧で選んだ変更を 1 つの変更にまとめて（AI は流さない）その id を返す。同じ中身をもうまとめてあれば、それを使う
  handle('change:bundle', async (_e, urls: string[]) => {
    if (!Array.isArray(urls) || urls.length > 200 || !urls.every((x) => typeof x === 'string')) throw new Error(t('まとめる変更を 2 件以上選んでください'));
    const key = (url: string) => [...(parseReviewPr(url).set ?? [])].sort().join('\n');
    const url = setChangeUrl(urls);
    const same = listChanges(deps.root()).find((c) => c.url.startsWith(SET_SCHEME) && key(c.url) === key(url));
    return same?.id ?? (await changes.start(url, 'ui', { flow: false, keepOthers: true, background: true })).change.id;
  });
  // 一覧の PR / MR の行を押した: 変更の行にして（AI は流さない）その id を返す
  handle('change:add', async (_e, url: string) => {
    const parsed = parseReviewPr(url).url;
    // まとめた変更の中の 1 件など、もう行があるもの（前の版も）はそれを開く
    const row = listChanges(deps.root()).find((c) => c.url === parsed);
    if (row && isReviewChange(parsed)) return row.id;
    const { change } = await changes.start(parsed, 'ui', { flow: false, keepOthers: true, background: true });
    return change.id;
  });
  handle('change:list', () => ({ auto: changes.settings().auto, changes: changes.list(), old: changes.old(0).total }));
  // 前の版（置き換わった変更）。畳みを開いたときに読む
  handle('change:old', (_e, limit?: number, skip?: number) => changes.old(Math.min(500, Number(limit) || 20), Math.max(0, Number(skip) || 0)));
  handle('change:get', (_e, id: string) => changes.get(String(id ?? '')) ?? null);
  handle('change:start', (_e, ref?: string, trigger: ChangeTrigger = 'ui') => changes.start(typeof ref === 'string' && ref ? ref : 'HEAD', trigger, { flow: true, background: true }));
  handle('change:flow', (_e, id: string) => { const change = changes.get(id); if (!change) throw new Error(t('変更が見つかりません')); return changes.start(change.url, 'ui', { flow: true, background: true }); });
  handle('change:open', (_e, id: string) => changes.open(id));
  handle('change:stop', (_e, id: string) => changes.stop(id));
  handle('change:intervene', (_e, id: string) => changes.intervene(id));
  // 比較範囲（リリース候補）の中の変更を変更として足す: PR / MR ならその URL、無ければコミット
  // sha を渡さなければ、範囲まるごとを 1 つの変更として足す
  handle('change:fromRange', async (_e, rangeId: string, sha?: string | null) => {
    const range = readReviewRange(deps.root(), String(rangeId ?? ''));
    if (sha === undefined || sha === null) return changes.start(rangeChangeUrl(range.from.sha, range.to.sha), 'ui', { flow: true, background: true });
    const change = range.changes.find((c) => c.sha === sha);
    if (!change) throw new Error(t('変更が見つかりません'));
    // PR / MR の URL で読めなければ（GitLab に届かない等）、手元の git にあるコミットとして開く
    if (change.pr) {
      const at = { root: deps.root(), epoch: deps.epoch() };
      try { return await changes.start(parseReviewPr(change.pr.url).url, 'ui', { flow: true, background: true }); } catch (e) {
        // テスト先が替わったための中止は、替わった先で読み直さない
        if (at.root !== deps.root() || at.epoch !== deps.epoch()) throw e;
      }
    }
    return changes.start(change.sha, 'ui', { flow: true, background: true });
  });
  handle('change:summary', (_e, id: string) => changes.summary(id).catch(() => null));
  handle('change:assessment', (_e, id: string) => changes.assessment(id).catch(() => null));
  handle('change:files', (_e, id: string) => changes.files(id));
  handle('change:codeReview', (_e, id: string) => changes.codeReview(id));
  handle('change:screenCheck', (_e, id: string) => changes.screenCheck(id));
  handle('change:screenShot', (_e, id: string, name: string) => changes.screenShot(id, name));
  handle('change:look', (_e, id: string, target: string) => changes.look(id, String(target ?? '')));
  handle('change:seen', (_e, id: string, target: string, on: boolean) => {
    if (typeof target !== 'string' || !target || target.length > 200) throw new Error(t('変更が見つかりません'));
    return changes.see(id, target, on === true);
  });
  handle('change:remove', (_e, id: string) => changes.remove(id));
  // デグレの疑いを Issue か PR / MR のコメントにする（#1497）。題・本文は人が画面で読み直したもの、写しは確認の記録から main が読む。
  // 作れないときは本文をクリップボードに入れ、Issue の作成画面か PR / MR を開く
  handle('change:report', async (_e, id: string, input: { to?: string; title?: string; body?: string; shots?: unknown }) => {
    const change = changes.get(id);
    if (!change) throw new Error(t('変更が見つかりません'));
    const root = deps.root();
    const to = input?.to === 'comment' ? 'comment' : 'issue';
    if (to === 'comment' && isReviewChange(change.url)) throw new Error(t('PR / MR の変更ではないので、コメントは付けられません'));
    const title = String(input?.title ?? '').slice(0, 1000), body = String(input?.body ?? '').slice(0, 60_000);
    const run = change.run ? readReview(root, change.run) : null;
    const ids = Array.isArray(input?.shots) ? input.shots.filter((x): x is string => typeof x === 'string').slice(0, 10) : [];
    const images: IssueImage[] = [];
    for (const targetId of ids) {
      const target = run?.targets.find((x) => x.id === targetId);
      const shot = target?.evidence.filter((e) => e.side === 'after' && e.image).at(-1);
      if (target && shot) images.push({ png: Buffer.from(shot.image.replace(/^data:image\/jpeg;base64,/, ''), 'base64'), type: 'image/jpeg', name: target.name });
    }
    const r = to === 'comment'
      ? await gitCommentOnChange(root, { url: change.url, body, images }, undefined, undefined, forgeNetFor)
      : await gitCreateIssue(root, { title, body, images }, undefined, undefined, forgeNetFor);
    if (r.state === 'created' && r.url) {
      await shell.openExternal(r.url);
      return { created: true, url: r.url, masked: r.masked };
    }
    clipboard.writeText(maskSecrets(body).text);
    if (r.url) await shell.openExternal(r.url);
    return { created: false, opened: Boolean(r.url), copied: true, reason: r.reason ?? '', masked: r.masked };
  });
  handle('change:auto', (_e, on?: boolean, kind?: ChangeAutoKind) => (typeof on === 'boolean' ? changes.setAuto(on, kind === 'merge' || kind === 'commit' ? kind : undefined) : changes.settings()));
  handle('review:autoResume', (_e, id: string) => {
    const root = deps.root(), tab = visibleTab(), run = readReview(root, id);
    const work = turns.take(id, (claimed) => { const started = autoResume(id, tab).finally(() => deps.changes.changed()); claimed(); return started; }, sameTarget());
    if (!turns.waiting(id)) return work;
    // 待つときはすぐ返す。始められなかった理由は、待っている人がもう見ていないので確認に残す（止めたときは前のまま）
    work.catch((e: unknown) => {
      try {
        const current = readReview(root, id);
        if (!current.automation || current.ended || e instanceof TurnCancelled) return;
        current.automation.status = 'stopped';
        current.automation.message = e instanceof Error ? e.message : String(e);
        saveReview(root, current);
      } catch { /* 確認が消えた・テスト先を閉じた */ }
    }).finally(() => deps.changes.changed());
    deps.changes.changed();
    return { ...run, queued: true };
  });
  // key = 止める確認（確認の id、始めている最中なら PR の URL）。並んでいるだけなら列から外し、動いている別の確認は止めない
  handle('review:autoStop', (_e, key?: string) => {
    if (key && turns.cancel(key)) return;
    automatic.stop(key);
  });
  handle('review:result', (_e, id: string, targetId: string, input: Pick<ReviewResult, 'state' | 'actual'>) => {
    const root = deps.root();
    return shown(saveReview(root, recordReviewResult(readReview(root, id), targetId, input, deps.actor())));
  });
  handle('review:hypotheses', async (_e, id: string, targetId: string) => {
    const root = deps.root(), epoch = deps.epoch(), run = readReview(root, id), target = targetOf(run, targetId);
    writable(run);
    if (target.hypotheses?.length) return shown(run);
    const ai = deps.ai();
    if (!ai) throw new Error(t('注意点を作るには設定で AI を接続してください'));
    const hypotheses = await generateHypotheses(ai, run, target, deps.lang());
    if (root !== deps.root() || epoch !== deps.epoch()) throw new Error(t('テスト先が変更されました'));
    const current = readReview(root, id);
    writable(current);
    targetOf(current, targetId).hypotheses = hypotheses;
    return shown(saveReview(root, current));
  });
  handle('review:hypothesisResult', (_e, id: string, targetId: string, noteId: string, state: string, reason: string, approved: boolean) => {
    const root = deps.root(), run = readReview(root, id), target = targetOf(run, targetId);
    writable(run);
    const note = target.hypotheses?.find((n) => n.id === noteId);
    if (!note || !approved || !['reproduced', 'not-reproduced', 'inconclusive'].includes(state) || typeof reason !== 'string' || !reason.trim() || reason.length > 8000) throw new Error(t('期待結果を確認し、判断の理由を入力してください'));
    if (run.superseded || (state !== 'inconclusive' && run.environment) || (state !== 'inconclusive' && !target.evidence.some((e) => e.side === 'after' && e.sha === run.pr.head))) throw new Error(t('対象の版を指定し、変更後の証拠を撮影してください'));
    note.verdict = { state: state as 'reproduced' | 'not-reproduced' | 'inconclusive', reason: reason.trim(), at: new Date().toISOString(), evidence: target.evidence.map((e) => e.id) };
    return shown(saveReview(root, run));
  });
  handle('review:end', (_e, id: string, reason: string) => {
    const root = deps.root(), run = readReview(root, id);
    writable(run);
    if (turns.has(id)) throw new Error(t('この確認は順番を待っています。先に止めてください'));
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 8000) throw new Error(t('終了する理由を入力してください'));
    run.ended = { at: new Date().toISOString(), reason: reason.trim(), unresolved: unresolvedReviewCount(run) };
    return saveReview(root, run);
  });
  handle('review:copy', (_e, id: string, targetId: string) => {
    const run = readReview(deps.root(), id), target = targetOf(run, targetId);
    clipboard.writeText(JSON.stringify({ pr: run.pr.url, head: run.pr.head, environment: run.environment, account: run.automation?.account, ancestor: run.pr.ancestor, screen: target.name, path: target.path, role: run.settings.role, data: run.settings.data, steps: target.steps, expected: target.expected, hypotheses: target.hypotheses, results: target.results, evidence: target.evidence.map(({ image: _image, ...rest }) => rest) }, null, 2));
  });
  handle('review:reveal', () => {
    const dir = reviewsDir(deps.root());
    if (fs.existsSync(dir)) shell.showItemInFolder(dir);
  });
  handle('review:trash', async (_e, id: string) => {
    turns.cancel(id);
    await shell.trashItem(reviewFile(deps.root(), id));
    deps.flowChanged();
  });
  // 確認の結果・自動確認の進み・版の更新・比較範囲、どの保存でも左の欄の「変更の流れ」を読み直させる（続けて起きる保存は 1 回にまとめる）
  let flowTimer: NodeJS.Timeout | null = null;
  onReviewSaved(() => {
    if (flowTimer) return;
    flowTimer = setTimeout(() => { flowTimer = null; deps.flowChanged(); }, 300);
  });
  const phone: PhoneReview = {
    verdicts: (root, past) => pendingVerdicts(root, past, (id) => owns(id) || turns.waiting(id)),
    record: (root, p, verdict, note) => {
      if (root !== deps.root()) throw new Error(t('テスト先が変更されました'));
      if (owns(p.runId) || turns.waiting(p.runId)) throw new Error(t('別の AI 操作またはテストが実行中です'));
      saveReview(root, recordSeenVerdict(readReview(root, p.runId), p.targetId, p.resultAt, verdict, note, deps.actor()));
      changes.see(p.changeId, p.targetId, true);
    },
    approvals: async (root) => {
      const view = await approvals.list(root);
      if (view.error) throw new Error(view.error);
      return view.supported ? view.items : [];
    },
    approve: (root, id, allowDestroy) => approvals.approve(root, id, allowDestroy),
  };
  // tabId = 手が起きたタブ。AI の確認中は見えていない PR の確認のタブの手も、人がそのタブで挟んだ手も記録に入れる
  return Object.assign((step: Step, state: BrowserState, tabId?: string) => {
    front.observe([human, ...front.lanes.map((x) => x.seat)], step, state, tabId);
    back.observe(back.lanes.map((x) => x.seat), step, state, tabId);
  }, {
    busy: () => automatic.busy, holdsTab: (tab: string) => automatic.holdsTab(tab) || back.automatic.holdsTab(tab), stop: () => { automatic.stop(); back.automatic.stop(); }, guide: guides.external.bind(guides), changes, phone,
    /** 開いていないテスト先を裏で確かめる持ち場（#1750） */
    background: { opened: (root: string) => back.changes.opened(root), idle: back.idle, checks: (root: string) => back.changes.checks(root) },
    /** 開いているテスト先の確認が、動いても待ってもいない */
    idle: front.idle,
  });
}
