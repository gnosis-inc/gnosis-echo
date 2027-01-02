import type { GitTrackView } from '@gnosis-echo/core';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { PageAiView } from '../main/browser/tab-turns';
import type { ReviewChangeView } from '../main/review/changes';
import type { ApprovalBoardView, ApprovalLaunch } from '../main/review/approval-board';
import type { ChangeAssessment } from '../main/review/assess';
import type { ReviewAutoOptions, ReviewEnvironment, ReviewSettings, ReviewRun, ReviewSummary, ReviewResult, ReviewPr, ReviewCandidate, ReviewCandidatePage, ReviewPreview, ReviewImpactPlan, ReviewHighlightResult, ReviewHighlightState, ReviewChecklist, ReviewChecklistKey, ReviewCheckItem, ReviewCheckCandidate, ReviewCheckOutcome, ReviewCheckResult, ReviewCheck, ReviewGuidePreview, ReviewRange, ReviewRangeRefs, ReviewRangeSummary, ReviewRelated, ReviewRelatedDecision, ReviewRelatedRef } from '../main/review/types';
import type { NewTask, TaskAction, TaskItem, TaskList } from '../main/review/tasks';
import type { ProjectBoard } from '@gnosis-echo/core';
import type { UpdateStatus } from '../main/app/update-policy';
import type { AuthStatus } from '../main/app/auth';
import type { WorkspaceStatus } from '../main/app/workspaces';
import type { ResultPlace, ResultsStatus } from '@gnosis-echo/core';
import type { BillingView } from '../main/app/billing';
import type { AppFrame, AppWindowState } from '../main/app/app-windows';
import type { MirrorInput } from '../main/app/app-mirror';
import type { SyncStatus } from '../main/app/account-sync';
import type { MobileDevice, MobileStatus } from '../main/app/mobile-link';
export type { MobileDevice, MobileStatus };
import type { VaultAction } from '../main/app/vault';
import type { CiHostStatus } from '../main/ci/ci-host';
export type { CiHostStatus };
import type { ChatView, SessionTreeTarget } from '../main/chat/chat-types';
import type { TargetLook } from '../main/app/target-look';
import type { JobAnswer, JobView } from '../main/jobs/job-types';
import type { AiBrowserView } from '../main/browser/ai-browsers';
import type { CliWaitView } from '../main/run/cli-waits';
export type { CliWaitView };
import type { AiConnectionDraft, AiConnectionView } from '@gnosis-echo/ai';
import type { UsageSummary } from '../main/ai/ai-usage';
import type { PromptLayer, PromptsView } from '@gnosis-echo/ai';
import type {
  CommitDetail,
  DriveEntry,
  FileDiff,
  GitCommit,
  GitResult,
  CatchUpView,
  CatchUpResult,
  GitStatus,
  LoginInput,
  NetDetail,
  NetEntry,
  NetRule,
  NetSpeed,
  TabMemory,
  ActionTiming,
  PullRequestResult,
  RemoteDoc,
} from '@gnosis-echo/core';
import type { TraceLine } from '../main/jobs/agent-trace';
import type { BrowserChoice } from '../main/browser/target-menu';
import type { AuditResult, BrowserState, StorageView, VerifyKind } from '../main/browser/browser-host';
import type { PaneId, PaneState } from '../main/browser/browser-panes';
import type { BranchTest, BrowserLog, Conditions, HistoryEntry, ReleaseFlow, Report, ReportStep, UrlSuggestion } from '@gnosis-echo/core';
import type { Authenticator, CaseResult, CommonLoginInfo, TestPlan } from '@gnosis-echo/core';
import type { ScheduleInput, ScheduleView, TestSummary } from '../main/index';
import type { IssueFields, IssueOptions, RunStats } from '@gnosis-echo/core';

/** Issue を作って開いた結果（作れなかったときは書く画面を開く） */
export type IssueOpened = { created: boolean; opened: boolean; copied: boolean; imageCopied?: boolean; url?: string; number?: number; reason?: string; masked?: number; dropped?: string[]; /** 作成画面に本文が入り切らず一部を省いたときの全文 */ fullBody?: string };
/** Issue の写し: 窓（PNG の data URL、ページの所は空）・窓の中の幅（CSS px）・見えているページの写しと枠（CSS px）・撮らなかったページがあるか・出す先 */
export type IssueCapture = {
  /** ページを映していないときだけ echo の窓の写し */
  window: string | null;
  width: number;
  height: number;
  pages: { shot: string; rect: { x: number; y: number; width: number; height: number }; url: string }[];
  skipped: boolean;
  steps: ReportStep[];
  console: BrowserLog[];
  requests: BrowserLog[];
  repo: string | null;
  /** 出す先を人が選べる（テスト先にリモートが無い） */
  canChooseRepo: boolean;
};
/** 設定 → プロンプト の中身と、登録済みの接続のモデル名 */
export type PromptsListView = PromptsView & { models: string[] };
/** 有料のメールが使えない理由。not_connected は「試す」で、まだ接続していないとき */
export type MailFailure = { ok: false; reason: 'signin' | 'no_contract' | 'no_credits' | 'provider_unavailable' | 'not_member' | 'unreachable' | 'cancelled' | 'invalid' | 'not_connected' | 'destination'; message: string };

/**
 * 描画プロセスに開ける唯一の窓口。
 * HTTPサーバを立てず IPC だけにしているのは、受信ポートを開けない環境
 * （ペルソナ2: 社内セキュリティでIPに穴あけできない）を前提にしているため。
 */
/** 接続の一覧の 1 行（core の NetSummary か、読めなかったもの） */
export type VpnListItem =
  | { name: string; kind: 'wireguard'; endpoints: string[]; allowedIPs: string[]; dns: string[] }
  | { name: string; kind: 'command'; program: string; direct: string[] }
  | { name: string; error: string };

/** 設定 → 結果の保存先。where は場所を 1 行にしたもの。鍵は入らない */
export type ResultsView = ResultsStatus & { place?: ResultPlace; where?: string; signedIn: boolean; workspaces: Array<{ id: string; name: string }> };

const api = {
  reviewChecklist: (url: string, environment?: ReviewEnvironment): Promise<ReviewChecklist> => ipcRenderer.invoke('review:checklist', url, environment),
  /** PR 用のタブを開く（同じ PR・実行先・アカウントのタブがあればそこへ移る） */
  reviewChecklistOpen: (url: string, environment?: ReviewEnvironment, run?: string): Promise<void> => ipcRenderer.invoke('review:checklistOpen', url, environment, run),
  /** 見えている PR 用のタブに出す確認を替える（null で確認項目に戻す） */
  reviewTabRun: (run: string | null): Promise<void> => ipcRenderer.invoke('review:tabRun', run),
  reviewChecklistSave: (url: string, key: ReviewChecklistKey, change: { items?: ReviewCheckItem[]; candidates?: ReviewCheckCandidate[] | null }): Promise<ReviewCheckItem[]> => ipcRenderer.invoke('review:checklistSave', url, key, change),
  reviewChecklistResult: (url: string, key: ReviewChecklistKey, environment: string, item: string, state: ReviewCheckOutcome, note: string): Promise<ReviewCheckResult> => ipcRenderer.invoke('review:checklistResult', url, key, environment, item, state, note),
  reviewChecklistSuggest: (url: string, key: ReviewChecklistKey, items: ReviewCheckItem[], environment?: ReviewEnvironment): Promise<ReviewCheckCandidate[]> => ipcRenderer.invoke('review:checklistSuggest', url, key, items, environment),
  reviewPreview: (url: string, environment?: ReviewEnvironment): Promise<ReviewPreview> => ipcRenderer.invoke('review:preview', url, environment),
  reviewGuideStart: (url: string, environment?: ReviewEnvironment): Promise<ReviewGuidePreview> => ipcRenderer.invoke('review:guideStart', url, environment),
  reviewGuidePrepare: (id: string): Promise<ReviewGuidePreview> => ipcRenderer.invoke('review:guidePrepare', id),
  reviewGuideSaveCheck: (id: string, check: ReviewCheck | null, checkId?: string): Promise<ReviewGuidePreview> => ipcRenderer.invoke('review:guideSaveCheck', id, check, checkId),
  reviewGuideRetrySave: (id: string): Promise<ReviewGuidePreview> => ipcRenderer.invoke('review:guideRetrySave', id),
  reviewGuideOpen: (id: string, page?: string): Promise<void> => ipcRenderer.invoke('review:guideOpen', id, page),
  reviewGuideClear: (): Promise<void> => ipcRenderer.invoke('review:guideClear'),
  /** The CLI changed the guide on screen (same PR, account and language). */
  onReviewGuideChanged: (cb: (preview: ReviewGuidePreview) => void): (() => void) => {
    const listener = (_e: unknown, preview: ReviewGuidePreview) => cb(preview);
    ipcRenderer.on('review:guideChanged', listener);
    return () => ipcRenderer.removeListener('review:guideChanged', listener);
  },
  reviewImpactPages: (id: string): Promise<ReviewImpactPlan> => ipcRenderer.invoke('review:impactPages', id),
  reviewHighlights: (id: string): Promise<ReviewHighlightResult> => ipcRenderer.invoke('review:highlights', id),
  reviewHighlightsHide: (id: string): Promise<void> => ipcRenderer.invoke('review:highlightsHide', id),
  reviewHighlightsState: (id: string): Promise<ReviewHighlightState> => ipcRenderer.invoke('review:highlightsState', id),
  reviewPreviewClear: (): Promise<void> => ipcRenderer.invoke('review:previewClear'),
  reviewPreviewNavigate: (id: string, screen: string): Promise<void> => ipcRenderer.invoke('review:previewNavigate', id, screen),
  reviewAutoStart: (url: string, options?: ReviewAutoOptions): Promise<ReviewRun> => ipcRenderer.invoke('review:autoStart', url, options),
  reviewAutoResume: (id: string): Promise<ReviewRun> => ipcRenderer.invoke('review:autoResume', id),
  /** key = 止める確認の id（始めている最中なら PR の URL）。順番待ちなら列から外すだけ */
  reviewAutoStop: (key?: string): Promise<void> => ipcRenderer.invoke('review:autoStop', key),
  /** その PR の確認が順番待ちか */
  reviewAutoWaiting: (key: string): Promise<boolean> => ipcRenderer.invoke('review:autoWaiting', key),
  reviewRelated: (ref: ReviewRelatedRef): Promise<ReviewRelated> => ipcRenderer.invoke('review:related', ref),
  reviewRelatedDecide: (ref: ReviewRelatedRef, decision: ReviewRelatedDecision): Promise<ReviewRelated> => ipcRenderer.invoke('review:relatedDecide', ref, decision),
  reviewList: (): Promise<ReviewSummary[]> => ipcRenderer.invoke('review:list'),
  reviewCandidates: (page = 1, state: 'open' | 'merged' = 'merged', targetBranch?: string | null, filter?: { author?: string; text?: string }): Promise<ReviewCandidatePage> => ipcRenderer.invoke('review:candidates', page, state, targetBranch, filter),
  tasksList: (): Promise<TaskList> => ipcRenderer.invoke('tasks:list'),
  tasksBoards: (): Promise<ProjectBoard[]> => ipcRenderer.invoke('tasks:boards'),
  tasksAct: (url: string, action: TaskAction): Promise<void> => ipcRenderer.invoke('tasks:act', url, action),
  tasksCreate: (input: NewTask): Promise<TaskItem> => ipcRenderer.invoke('tasks:create', input),
  tasksOpen: (url: string): Promise<void> => ipcRenderer.invoke('tasks:open', url),
  tasksOpenBoardUrl: (url: string): Promise<void> => ipcRenderer.invoke('tasks:openBoardUrl', url),
  reviewOpenPr: (id: string): Promise<void> => ipcRenderer.invoke('review:openPr', id),
  reviewSettings: (): Promise<ReviewSettings> => ipcRenderer.invoke('review:settings'),
  reviewInspect: (url: string): Promise<ReviewPr> => ipcRenderer.invoke('review:inspect', url),
  reviewRead: (id: string): Promise<ReviewRun> => ipcRenderer.invoke('review:read', id),
  reviewStart: (url: string, settings: ReviewSettings): Promise<ReviewRun> => ipcRenderer.invoke('review:start', url, settings),
  reviewLatest: (id: string): Promise<boolean> => ipcRenderer.invoke('review:latest', id),
  reviewOpen: (id: string, target: string): Promise<BrowserState> => ipcRenderer.invoke('review:open', id, target),
  reviewCapture: (id: string, target: string, ready: boolean): Promise<ReviewRun> => ipcRenderer.invoke('review:capture', id, target, ready),
  reviewResult: (id: string, target: string, input: Pick<ReviewResult, 'state' | 'actual'>): Promise<ReviewRun> => ipcRenderer.invoke('review:result', id, target, input),
  reviewHypotheses: (id: string, target: string): Promise<ReviewRun> => ipcRenderer.invoke('review:hypotheses', id, target),
  reviewHypothesisResult: (id: string, target: string, note: string, state: string, reason: string, approved: boolean): Promise<ReviewRun> => ipcRenderer.invoke('review:hypothesisResult', id, target, note, state, reason, approved),
  reviewEnd: (id: string, reason: string): Promise<ReviewRun> => ipcRenderer.invoke('review:end', id, reason),
  reviewCopy: (id: string, target: string): Promise<void> => ipcRenderer.invoke('review:copy', id, target),
  reviewReveal: (): Promise<void> => ipcRenderer.invoke('review:reveal'),
  reviewTrash: (id: string): Promise<void> => ipcRenderer.invoke('review:trash', id),
  reviewRangeRefs: (): Promise<ReviewRangeRefs> => ipcRenderer.invoke('review:rangeRefs'),
  reviewRangeList: (): Promise<ReviewRangeSummary[]> => ipcRenderer.invoke('review:rangeList'),
  reviewRangeRead: (id: string): Promise<ReviewRange> => ipcRenderer.invoke('review:rangeRead', id),
  reviewRangeStart: (from: string, to: string): Promise<ReviewRange> => ipcRenderer.invoke('review:rangeStart', from, to),
  reviewRangeOpen: (id: string, sha: string): Promise<void> => ipcRenderer.invoke('review:rangeOpen', id, sha),
  // 変更の流れ（開発中の自動起動 #758）
  changePick: (): Promise<number> => ipcRenderer.invoke('change:pick'),
  /** old = 前の版（置き換わった変更）の数。中身は changeOld で読む */
  changeList: (): Promise<{ auto: boolean; changes: ReviewChangeView[]; old: number }> => ipcRenderer.invoke('change:list'),
  changeOld: (limit?: number, skip?: number): Promise<{ total: number; changes: ReviewChangeView[] }> => ipcRenderer.invoke('change:old', limit, skip),
  /** 1 件（前の版も含む） */
  changeGet: (id: string): Promise<ReviewChangeView | null> => ipcRenderer.invoke('change:get', id),
  changeRemote: async (progress: (items: ReviewCandidate[]) => void): Promise<{ items: ReviewCandidate[]; error?: string }> => {
    const id = crypto.randomUUID();
    const listener = (_event: Electron.IpcRendererEvent, request: string, items: ReviewCandidate[]) => {
      if (request === id) progress(items);
    };
    ipcRenderer.on('change:progress', listener);
    try { return await ipcRenderer.invoke('change:remote', id); }
    finally { ipcRenderer.removeListener('change:progress', listener); }
  },
  // CI の手動承認（#1332）
  approvalList: (): Promise<ApprovalBoardView> => ipcRenderer.invoke('approval:list'),
  approvalApprove: (id: number, allowDestroy: boolean): Promise<ApprovalLaunch> => ipcRenderer.invoke('approval:approve', id, allowDestroy),
  approvalJob: (id: number): Promise<ApprovalLaunch> => ipcRenderer.invoke('approval:job', id),
  approvalOpen: (id: number, which: 'plan' | 'job' | 'pipeline'): Promise<void> => ipcRenderer.invoke('approval:open', id, which),
  changeAdd: (url: string): Promise<string> => ipcRenderer.invoke('change:add', url),
  changeBundle: (urls: string[]): Promise<string> => ipcRenderer.invoke('change:bundle', urls),
  changeStart: (ref?: string): Promise<{ change: ReviewChangeView; started: boolean; reason?: string }> => ipcRenderer.invoke('change:start', ref),
  changeFlow: (id: string): Promise<{ change: ReviewChangeView; started: boolean; reason?: string }> => ipcRenderer.invoke('change:flow', id),
  changeOpen: (id: string): Promise<void> => ipcRenderer.invoke('change:open', id),
  changeFromRange: (rangeId: string, sha?: string): Promise<{ change: ReviewChangeView; started: boolean; reason?: string }> => ipcRenderer.invoke('change:fromRange', rangeId, sha),
  changeFiles: (id: string): Promise<{ files: Array<{ path: string; status: string; previous?: string; patch?: string }>; body: string }> => ipcRenderer.invoke('change:files', id),
  changeSummary: (id: string): Promise<string | null> => ipcRenderer.invoke('change:summary', id),
  changeAssessment: (id: string): Promise<ChangeAssessment | null> => ipcRenderer.invoke('change:assessment', id),
  changeLook: (id: string, target: string): Promise<string | void> => ipcRenderer.invoke('change:look', id, target),
  /** AI が画面で確かめた結果（紙芝居つき #1271）と、そのスクショ 1 枚 */
  changeScreenCheck: (id: string): Promise<{ record: import('@gnosis-echo/code-review/screen').ScreenRecord; sameHead: boolean } | null> => ipcRenderer.invoke('change:screenCheck', id),
  changeScreenShot: (id: string, name: string): Promise<string | null> => ipcRenderer.invoke('change:screenShot', id, name),
  changeCodeReview: (id: string): Promise<{ record: import('@gnosis-echo/code-review/results').CodeReviewRecord; sameHead: boolean } | null> => ipcRenderer.invoke('change:codeReview', id),
  changeSeen: (id: string, target: string, on: boolean): Promise<ReviewChangeView> => ipcRenderer.invoke('change:seen', id, target, on),
  /** 止める（タブは見せない。順番待ちなら列から外すだけ） */
  changeStop: (id: string): Promise<ReviewChangeView> => ipcRenderer.invoke('change:stop', id),
  changeIntervene: (id: string): Promise<ReviewChangeView> => ipcRenderer.invoke('change:intervene', id),
  changeRemove: (id: string): Promise<void> => ipcRenderer.invoke('change:remove', id),
  /** デグレの疑いを Issue か PR / MR のコメントにする（#1497）。shots は写しを添える画面（確認の target id） */
  changeReport: (id: string, input: { to: 'issue' | 'comment'; title: string; body: string; shots: string[] }): Promise<{ created: boolean; url?: string; opened?: boolean; copied?: boolean; reason?: string; masked: number }> => ipcRenderer.invoke('change:report', id, input),
  /** 左上の「git の追跡」: テスト先ごとの追跡・AI の確認の入・切と、最近の調査 */
  gitTrack: (): Promise<GitTrackView> => ipcRenderer.invoke('git:track'),
  gitTrackSet: (path: string, set: { track?: boolean; ai?: boolean }): Promise<GitTrackView> => ipcRenderer.invoke('git:track:set', path, set),
  gitTrackAway: (on: boolean): Promise<GitTrackView> => ipcRenderer.invoke('git:track:away', on),
  changeAuto: (on?: boolean, kind?: 'merge' | 'commit'): Promise<{ auto: boolean; merge: boolean; commit: boolean }> => ipcRenderer.invoke('change:auto', on, kind),
  onChangeChanged: (cb: () => void): (() => void) => {
    const listener = () => cb();
    ipcRenderer.on('change:changed', listener);
    return () => ipcRenderer.removeListener('change:changed', listener);
  },
  /** 左の欄の「変更の流れ」: 保存した比較範囲（リリース候補）と、選んだ候補の変更ごとの確かめの状態 */
  reviewFlow: (): Promise<ReleaseFlow> => ipcRenderer.invoke('review:flow'),
  reviewFlowSelect: (id: string | null): Promise<ReleaseFlow> => ipcRenderer.invoke('review:flowSelect', id),
  /** 会話の AI が期間の変更を比較範囲にした: 「変更」の画面にその範囲を開く */
  onChangeShowRange: (cb: () => void): (() => void) => {
    const listener = () => cb();
    ipcRenderer.on('change:showRange', listener);
    return () => ipcRenderer.removeListener('change:showRange', listener);
  },
  onReviewFlowChanged: (cb: () => void): (() => void) => {
    const listener = () => cb();
    ipcRenderer.on('review:flowChanged', listener);
    return () => ipcRenderer.removeListener('review:flowChanged', listener);
  },
  /** 画面の言語（設定 → 言語、未設定なら OS）。描画の最初に要るので読み込み時に同期で取る */
  lang: ipcRenderer.sendSync('i18n:lang') as 'ja' | 'en',
  /** 画面の配色（設定 → 外観）。最初の描画の前に要るので読み込み時に同期で取る */
  theme: ipcRenderer.sendSync('settings:theme') as 'system' | 'light' | 'dark',
  /** echo の画面そのものの拡大率（中のブラウザのページとは別。ディスプレイごと）。読み込んだときの値で、今の値は getSettings と onUiZoomChanged */
  uiZoom: ipcRenderer.sendSync('settings:uiZoom') as number,
  /** 1 段拡大・縮小（0 = 元の大きさ）。変えた後の拡大率を返す */
  zoomUi: (dir: 1 | -1 | 0): Promise<number> => ipcRenderer.invoke('settings:zoomUi', dir),
  onUiZoomChanged: (cb: (zoom: number) => void): (() => void) => {
    const listener = (_e: unknown, zoom: number) => cb(zoom);
    ipcRenderer.on('settings:uiZoomChanged', listener);
    return () => ipcRenderer.removeListener('settings:uiZoomChanged', listener);
  },
  getSettings: () => ipcRenderer.invoke('settings:get'),
  /** 'system' は OS に合わせる。その場で切り替わる */
  setTheme: (value: 'system' | 'light' | 'dark'): Promise<'system' | 'light' | 'dark'> => ipcRenderer.invoke('settings:setTheme', value),
  /** 配色が変わった（CLI の app settings で変えたときも届く） */
  onThemeChanged: (cb: (value: 'system' | 'light' | 'dark') => void): (() => void) => {
    const listener = (_e: unknown, value: 'system' | 'light' | 'dark') => cb(value);
    ipcRenderer.on('settings:themeChanged', listener);
    return () => ipcRenderer.removeListener('settings:themeChanged', listener);
  },
  /** 'system' は OS に合わせる。変えると画面を読み直す */
  setLanguage: (value: 'system' | 'ja' | 'en'): Promise<'system' | 'ja' | 'en'> => ipcRenderer.invoke('settings:setLanguage', value),

  // gnosis-echo へのサインイン（既定のブラウザで行い、ディープリンクで戻る）。状態は onAuthChanged、戻りの失敗は onAuthError で届く
  authStatus: (): Promise<AuthStatus> => ipcRenderer.invoke('auth:status'),
  /** add = サインインしてある人を残したまま、別のアカウントを足す */
  signIn: (add = false) => ipcRenderer.invoke('auth:signIn', add),
  cancelSignIn: () => ipcRenderer.invoke('auth:cancel'),
  /** id を省くと使っているアカウント */
  signOut: (id?: string) => ipcRenderer.invoke('auth:signOut', id),
  /** 使うアカウントを替える（サーバーへの要求はその人のトークンになる） */
  switchAccount: (id: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:switch', id),
  onAuthChanged: (handler: (status: AuthStatus) => void): (() => void) => {
    const listener = (_e: unknown, status: AuthStatus) => handler(status);
    ipcRenderer.on('auth:changed', listener);
    return () => {
      ipcRenderer.removeListener('auth:changed', listener);
    };
  },
  // ワークスペース（チーム）。所属はサーバーで引く。作る・管理するは既定のブラウザ（Clerk の Account Portal）
  workspacesStatus: (): Promise<WorkspaceStatus> => ipcRenderer.invoke('workspaces:status'),
  selectWorkspace: (id: string): Promise<WorkspaceStatus> => ipcRenderer.invoke('workspaces:select', id),
  openWorkspacePortal: (which: 'create' | 'manage'): Promise<void> => ipcRenderer.invoke('workspaces:open', which),
  /** workspace を省けば今のワークスペース */
  billingStatus: (workspace?: string): Promise<BillingView> => ipcRenderer.invoke('billing:status', workspace),
  /** workspace のプランを変える（契約が無ければ Checkout、あれば支払いの管理の画面を既定のブラウザで開く） */
  billingCheckout: (workspace: string, plan: string): Promise<'checkout' | 'portal'> => ipcRenderer.invoke('billing:checkout', workspace, plan),
  billingPortal: (workspace: string): Promise<void> => ipcRenderer.invoke('billing:portal', workspace),
  // 設定とお気に入りの共有（サインイン中、同じアカウントの端末と）。状態は onSyncChanged で届く
  syncStatus: (): Promise<SyncStatus | null> => ipcRenderer.invoke('sync:status'),
  setSyncEnabled: (on: boolean): Promise<SyncStatus | null> => ipcRenderer.invoke('sync:setEnabled', on),
  syncNow: () => ipcRenderer.invoke('sync:now'),
  /** 秘密（AI の接続など）をサーバーに読めない形で共有するか */
  setSyncSecret: (kind: 'ai' | 'logins' | 'totp' | 'sessions' | 'passkeys', on: boolean): Promise<SyncStatus | null> => ipcRenderer.invoke('sync:setSecret', kind, on),
  /** 端末の承認・外す */
  vaultAction: (a: VaultAction): Promise<SyncStatus | null> => ipcRenderer.invoke('sync:vault', a),
  /** 別の端末から保存したログインが届いた */
  onCommonLoginsChanged: (handler: () => void): (() => void) => {
    const listener = () => handler();
    ipcRenderer.on('commonLogin:changed', listener);
    return () => {
      ipcRenderer.removeListener('commonLogin:changed', listener);
    };
  },
  /** AI の接続が変わった（この画面の設定で足した・直した・消した、別の端末から届いた） */
  onAiConnectionsChanged: (handler: () => void): (() => void) => {
    const listener = () => handler();
    ipcRenderer.on('ai:connectionsChanged', listener);
    return () => {
      ipcRenderer.removeListener('ai:connectionsChanged', listener);
    };
  },
  onSyncChanged: (handler: (status: SyncStatus) => void): (() => void) => {
    const listener = (_e: unknown, status: SyncStatus) => handler(status);
    ipcRenderer.on('sync:changed', listener);
    return () => {
      ipcRenderer.removeListener('sync:changed', listener);
    };
  },
  // スマホとつなぐ（#1439）: 様子・つなぐ（QR）・来たスマホを認める・外す・認証アプリの鍵を送るの入/切。状態は onMobileChanged で届く
  mobileStatus: (): Promise<MobileStatus> => ipcRenderer.invoke('mobile:status'),
  mobileStart: (): Promise<MobileStatus> => ipcRenderer.invoke('mobile:start'),
  mobileConfirm: (id: string): Promise<MobileStatus> => ipcRenderer.invoke('mobile:confirm', id),
  mobileRemove: (id: string): Promise<MobileStatus> => ipcRenderer.invoke('mobile:remove', id),
  mobileSetTotp: (id: string, on: boolean): Promise<MobileStatus> => ipcRenderer.invoke('mobile:setTotp', id, on),
  mobileSetApprove: (id: string, on: boolean): Promise<MobileStatus> => ipcRenderer.invoke('mobile:setApprove', id, on),
  onMobileChanged: (handler: (status: MobileStatus) => void): (() => void) => {
    const listener = (_e: unknown, status: MobileStatus) => handler(status);
    ipcRenderer.on('mobile:changed', listener);
    return () => {
      ipcRenderer.removeListener('mobile:changed', listener);
    };
  },
  /** サイトの「echo を開く」などから届いたリンク（gnosis-echo://workspaces、#1405）。起動の途中に届いた分は takeAppLink で取る */
  takeAppLink: (): Promise<'workspaces' | null> => ipcRenderer.invoke('app:takeLink'),
  onAppLink: (handler: (link: 'workspaces') => void): (() => void) => {
    const listener = (_e: unknown, link: 'workspaces') => handler(link);
    ipcRenderer.on('app:link', listener);
    return () => {
      ipcRenderer.removeListener('app:link', listener);
    };
  },
  onAuthError: (handler: (message: string) => void): (() => void) => {
    const listener = (_e: unknown, message: string) => handler(message);
    ipcRenderer.on('auth:error', listener);
    return () => {
      ipcRenderer.removeListener('auth:error', listener);
    };
  },

  // 初回起動（規約と宣誓 → お試し）と、対象の URL ごとの「検証する権限があります」
  getOnboarding: () => ipcRenderer.invoke('onboarding:get'),
  acceptTerms: (agreed: boolean, pledge: boolean) => ipcRenderer.invoke('onboarding:accept', agreed, pledge),
  declineTerms: () => ipcRenderer.invoke('onboarding:decline'),
  /** アンケートの答え（null は答えずに進む） */
  finishAbout: (answers: { role?: string; orgSize?: string; source?: string } | null) => ipcRenderer.invoke('onboarding:about', answers),
  privacySeen: () => ipcRenderer.invoke('onboarding:privacySeen'),
  endTutorial: () => ipcRenderer.invoke('onboarding:tutorialEnd'),
  openLegal: (which: 'terms' | 'privacy' | 'company') => ipcRenderer.invoke('legal:open', which),
  originConfirmed: (url: string): Promise<boolean> => ipcRenderer.invoke('origin:confirmed', url),
  confirmOrigin: (url: string) => ipcRenderer.invoke('origin:confirm', url),

  // プライバシー: 利用状況の送信への同意（送信先未設定の間は何も送らない）と診断情報
  onOnboardingChanged: (handler: (view: unknown) => void): (() => void) => {
    const listener = (_e: unknown, view: unknown) => handler(view);
    ipcRenderer.on('onboarding:changed', listener);
    return () => ipcRenderer.removeListener('onboarding:changed', listener);
  },
  onTelemetryChanged: (handler: (view: unknown) => void): (() => void) => {
    const listener = (_e: unknown, view: unknown) => handler(view);
    ipcRenderer.on('telemetry:changed', listener);
    return () => ipcRenderer.removeListener('telemetry:changed', listener);
  },
  getTelemetry: () => ipcRenderer.invoke('telemetry:get'),
  setTelemetry: (optedIn: boolean, via: 'onboarding' | 'settings') =>
    ipcRenderer.invoke('telemetry:set', optedIn, via),
  setCrashReports: (on: boolean) => ipcRenderer.invoke('telemetry:setCrash', on),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
  // 通知（対応待ち・終了・音の ON/OFF）。この PC の設定で、プロジェクトには入らない
  getNotifications: () => ipcRenderer.invoke('notifications:get'),
  setNotifications: (patch: { waiting?: boolean; finished?: boolean; sound?: boolean }) =>
    ipcRenderer.invoke('notifications:set', patch),
  revealCrashDumps: () => ipcRenderer.invoke('diagnostics:revealDumps'),
  // あなたの名前・この PC の名前（実行記録の「誰が・どこで」）
  getIdentity: () => ipcRenderer.invoke('identity:get'),
  setIdentity: (patch: { name?: string; hostLabel?: string }) => ipcRenderer.invoke('identity:set', patch),
  /** 別の端末で変えたあなたの名前が共有で届いた */
  onIdentityChanged: (handler: () => void): (() => void) => {
    const listener = () => handler();
    ipcRenderer.on('identity:changed', listener);
    return () => ipcRenderer.removeListener('identity:changed', listener);
  },
  // 保存容量: 実行記録（runs/）の上限（MB、プロジェクトごと）と、開いているプロジェクトの実測
  getStorage: () => ipcRenderer.invoke('storage:get'),
  setStorageQuota: (quotaMB: number) => ipcRenderer.invoke('storage:set', quotaMB),
  pruneRuns: () => ipcRenderer.invoke('storage:prune'),
  revealWorkspace: () => ipcRenderer.invoke('workspace:reveal'),

  // 同梱 CLI の PATH 登録（macOS: /usr/local/bin のリンク、Windows: ユーザー PATH）
  cliStatus: () => ipcRenderer.invoke('cli:status'),
  installCli: () => ipcRenderer.invoke('cli:install'),
  uninstallCli: () => ipcRenderer.invoke('cli:uninstall'),

  // プロジェクトは「リポジトリを開く」が主（ルートの echo-test/ を見る）。
  // git 管理外のフォルダはそのまま開く（お試し・個人利用）
  listRecents: () => ipcRenderer.invoke('recents:list'),
  /** 左の欄の木: テスト先 ▸ セッション（会話） */
  sessionTree: () => ipcRenderer.invoke('sessions:tree') as Promise<SessionTreeTarget[]>,
  /** いま開いているテスト先のアイコンの見た目を保存する（空なら自動の favicon に戻す #1470） */
  setTargetLook: (look: TargetLook) => ipcRenderer.invoke('targets:look:set', look) as Promise<SessionTreeTarget[]>,
  /** いま開いているテスト先のアイコンをサイトから読み直す（#1504）。取れなければ undefined */
  reloadTargetIcon: () => ipcRenderer.invoke('targets:icon:reload') as Promise<string | undefined>,
  onTargetIcons: (fn: () => void) => {
    const listener = () => fn();
    ipcRenderer.on('sessions:icons', listener);
    return () => { ipcRenderer.removeListener('sessions:icons', listener); };
  },
  /** echo が前に来た（true）・ほかのアプリに移った（false） */
  onAppActive: (fn: (active: boolean) => void): (() => void) => {
    const listener = (_e: unknown, active: boolean) => fn(active);
    ipcRenderer.on('app:active', listener);
    return () => { ipcRenderer.removeListener('app:active', listener); };
  },
  /** テスト先の行の右クリック（設定・既定のブラウザで開く・ブランチ・一覧から外す） */
  sessionReorder: (order: string[]) => ipcRenderer.invoke('sessions:reorder', order) as Promise<SessionTreeTarget[]>,
  sessionTargetMenu: (dir: string): Promise<import('../main/browser/target-menu').TargetContextRow[]> => ipcRenderer.invoke('sessions:targetMenu', dir),
  /** テスト先のまとまりの下の「＋ タブ」の一覧（空ならそのまま開く） */
  sessionNewTabMenu: (dir: string): Promise<import('../main/browser/target-menu').TargetContextRow[]> => ipcRenderer.invoke('sessions:newTabMenu', dir),
  sessionOpenExternal: (dir: string) => ipcRenderer.invoke('sessions:targetMenu', dir, true),
  /** 一覧から外す。開いていたテスト先を閉じた場合は true */
  sessionRemoveTarget: (dir: string): Promise<boolean> => ipcRenderer.invoke('sessions:removeTarget', dir),
  openProject: (dir: string) => ipcRenderer.invoke('project:open', dir),
  openProjectDialog: () => ipcRenderer.invoke('project:openDialog'),
  // 「＋ 新しいプロジェクト」。フォルダを選ぶ（作る）だけで、そのフォルダがプロジェクトになる
  /** 「＋ 新しいテスト先」: URL だけで作って開く（置き場はアプリのデータ） */
  createTarget: (url: string) => ipcRenderer.invoke('targets:create', url),
  /** 「リポジトリから取り込む」: 接続で一覧・clone して開く */
  listRepos: (service: 'github' | 'gitlab') => ipcRenderer.invoke('repos:list', service),
  importRepo: (url: string) => ipcRenderer.invoke('repos:import', url),
  /** 「リポジトリの紐付け」: リポジトリに既にテスト先があればそれを開き、無ければいまのテスト先を移して作る。url 無しはこの PC のフォルダを選ぶ（やめたら null） */
  attachRepo: (url?: string) => ipcRenderer.invoke('repos:attach', url),
  closeProject: () => ipcRenderer.invoke('project:close'),
  /** そのテスト先だけ閉じる（一覧には残す）。前に出しているテスト先が替わったら true */
  closeTarget: (dir: string): Promise<boolean> => ipcRenderer.invoke('project:closeTarget', dir),
  // ブランチ（git worktree）。プロジェクトがリポジトリの中にあるとき、他の worktree の
  // 同じ場所を同じプロジェクトのブランチとして並べる。git 管理外なら null
  // git（右の「git」タブ）。パスはリポジトリのルートからの相対。git 管理外なら状態は null
  gitStatus: (): Promise<GitStatus | null> => ipcRenderer.invoke('git:status'),
  gitDiff: (file: string, staged: boolean, context?: number): Promise<FileDiff> => ipcRenderer.invoke('git:diff', file, staged, context),
  gitLog: (onlyProject: boolean): Promise<GitCommit[]> => ipcRenderer.invoke('git:log', onlyProject),
  gitShow: (sha: string): Promise<CommitDetail> => ipcRenderer.invoke('git:show', sha),
  gitCommitDiff: (sha: string, file: string, context?: number): Promise<FileDiff> => ipcRenderer.invoke('git:commitDiff', sha, file, context),
  gitStage: (paths: string[]): Promise<void> => ipcRenderer.invoke('git:stage', paths),
  gitUnstage: (paths: string[]): Promise<void> => ipcRenderer.invoke('git:unstage', paths),
  gitDiscard: (paths: string[]): Promise<void> => ipcRenderer.invoke('git:discard', paths),
  gitCommit: (message: string, amend = false): Promise<GitResult> => ipcRenderer.invoke('git:commit', message, amend),
  gitUndoCommit: (): Promise<GitResult> => ipcRenderer.invoke('git:undoCommit'),
  gitFetch: (): Promise<GitResult> => ipcRenderer.invoke('git:fetch'),
  // 共有のブランチとの差（#989）。アプリ本体が裏で取得し、変わったら onGitRemote で知らせる
  gitCatchUpState: (): Promise<CatchUpView | null> => ipcRenderer.invoke('git:catchUpState'),
  gitCatchUp: (): Promise<CatchUpResult> => ipcRenderer.invoke('git:catchUp'),
  onGitRemote: (handler: () => void): (() => void) => {
    const listener = () => handler();
    ipcRenderer.on('git:remote', listener);
    return () => {
      ipcRenderer.removeListener('git:remote', listener);
    };
  },
  gitPull: (rebase = false): Promise<GitResult> => ipcRenderer.invoke('git:pull', rebase),
  gitPush: (): Promise<GitResult> => ipcRenderer.invoke('git:push'),
  gitSync: (): Promise<GitResult> => ipcRenderer.invoke('git:sync'),
  gitAbort: (): Promise<GitResult> => ipcRenderer.invoke('git:abort'),
  gitContinue: (): Promise<GitResult> => ipcRenderer.invoke('git:continue'),
  gitOpenPullRequest: (branch: string): Promise<void> => ipcRenderer.invoke('git:openPullRequest', branch),
  gitPullRequest: (message: string, branchName?: string): Promise<PullRequestResult> =>
    ipcRenderer.invoke('git:pullRequest', message, branchName),
  /** push 先のリポジトリに Issue を作って開く（作れなければ書く画面を開く） */
  gitIssue: (input: { title: string; body: string }): Promise<IssueOpened> => ipcRenderer.invoke('git:issue', input),
  /** 右上の「Issue」: いま見ている画面の写し（窓と、見えているページとその枠）と出す先のリポジトリ */
  issueCapture: (): Promise<IssueCapture> => ipcRenderer.invoke('issue:capture'),
  /** 「Issue」のボタンに重ねた・離れた。重ねてから写し終えるまで、ページに焦点が外れたことを伝えない（開いていたメニューが閉じないように） */
  issueHold: (on: boolean) => ipcRenderer.send('issue:hold', on),
  /** リモートの無いテスト先で、Issue を出すリポジトリを選ぶ（この PC に覚える）。選んだリポジトリの URL を返す */
  setIssueRepo: (url: string): Promise<string> => ipcRenderer.invoke('issue:repo:set', url),
  /** 出す先のリポジトリで選べる担当者・ラベルなど（ログインが無いなど、選べないときは null） */
  issueOptions: (): Promise<IssueOptions | null> => ipcRenderer.invoke('issue:options'),
  /** 書き込んだ写し（PNG の data URL）つきで Issue を作って開く（作れなければ写しをクリップボードに入れて書く画面を開く） */
  issueSubmit: (input: { title: string; body: string; /** 作成画面に入り切らないときの短い版（長い順） */ shorter?: string[]; png?: string | null; fields?: IssueFields }): Promise<IssueOpened> => ipcRenderer.invoke('issue:submit', input),

  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (config: unknown) => ipcRenderer.invoke('config:set', config),

  getNode: (nodeId: string) => ipcRenderer.invoke('node:get', nodeId),
  updateNode: (
    nodeId: string,
    patch: {
      title?: string;
      test?: boolean;
      pos?: { x: number; y: number };
      as?: string | null;
      steps?: unknown[];
      finally?: unknown[];
    },
  ) => ipcRenderer.invoke('node:update', nodeId, patch),

  listRuns: () => ipcRenderer.invoke('runs:list'),
  /** 期間（30 日）の成功率と落ちた理由。テスト先を開いていなければ null */
  runStats: (): Promise<RunStats | null> => ipcRenderer.invoke('runs:stats'),
  loadResultSteps: (runId: string, caseId: string) =>
    ipcRenderer.invoke('result:steps', runId, caseId),
  loadResult: (runId: string, caseId: string) => ipcRenderer.invoke('result:load', runId, caseId),
  diagnoseResult: (runId: string, caseId: string): Promise<CaseResult | null> => ipcRenderer.invoke('result:diagnose', runId, caseId),
  resolveDiagnosis: (runId: string, caseId: string, action: 'apply' | 'reject') => ipcRenderer.invoke('result:resolveDiagnosis', runId, caseId, action),
  loadScreenshot: (runId: string, caseId: string, rel: string) =>
    ipcRenderer.invoke('result:screenshot', runId, caseId, rel),
  /** download で受け取ったファイルをフォルダで見せる（開きはしない。対象サービスが返したファイルなので）。 */
  revealResultFile: (runId: string, caseId: string, rel: string) =>
    ipcRenderer.invoke('result:reveal-file', runId, caseId, rel),
  /** download で受け取ったファイルの中身（確認が比べる文字・画像）。renderer の DownloadViewer の DownloadView。 */
  viewResultFile: (runId: string, caseId: string, rel: string) =>
    ipcRenderer.invoke('result:download-view', runId, caseId, rel),

  /** all = ぜんぶ実行（テスト全部）、one = 操作の木のノード 1 件、test = テスト 1 本（tests/）、set = 選んだテスト、tag = タグに合うテスト（caseId はタグの並び） */
  startRun: (mode: 'all' | 'one' | 'test' | 'set' | 'tag', caseId?: string | string[]) =>
    ipcRenderer.invoke('run:start', mode, caseId),
  // テスト（操作と確認の DAG）の一覧と、1 本の展開・最後の結果
  testsList: (): Promise<TestSummary[]> => ipcRenderer.invoke('tests:list'),
  // ほかのブランチで足されたテスト（#1468。一覧の下に薄く出す）
  testsOtherBranches: (): Promise<BranchTest[]> => ipcRenderer.invoke('tests:otherBranches'),
  /** タグの付け外し（その場で）。決まりの形にそろえたタグを返す。使えないタグは断られる */
  testsAddTask: (input: { goal: string; persona: string; start?: string; title?: string; limits?: { minutes?: number; actions?: number; tokens?: number } }): Promise<{ id: string; title: string }> => ipcRenderer.invoke('tests:addTask', input),
  testsSetTags: (id: string, tags: string[]): Promise<string[]> => ipcRenderer.invoke('tests:setTags', id, tags),
  testsSetDevices: (id: string, devices: string[]): Promise<string[]> => ipcRenderer.invoke('tests:setDevices', id, devices),
  testsRemove: (ids: string[]): Promise<number> => ipcRenderer.invoke('tests:remove', ids),
  testPlan: (id: string): Promise<{ plan: TestPlan | null; problems: string[]; accounts: Record<string, string>; last: { runId: string; result: CaseResult } | null }> =>
    ipcRenderer.invoke('tests:plan', id),
  continueUser: () => ipcRenderer.invoke('run:continue'),
  /** awaitUserInput への回答（2段階認証コード等）。値は渡すだけで保持しない。 */
  sendInput: (value: string) => ipcRenderer.invoke('run:input', value),
  /** 手動のステップで止まっている間の、実況の画面での操作。値は渡すだけで保持しない。 */
  runScreen: (input: LoginInput) => ipcRenderer.send('run:screen', input),
  cancelRun: () => ipcRenderer.invoke('run:cancel'),

  // AI の接続（キーの値は main から返らない。下書きの apiKey が空なら今のキーのまま）
  aiConnections: () => ipcRenderer.invoke('ai:connections') as Promise<AiConnectionView[]>,
  /** 会話の入力欄で選べるモデル（先頭は接続に登録したモデル）。取れなければ登録したモデルだけ */
  aiModels: (id: string) => ipcRenderer.invoke('ai:models', id) as Promise<string[]>,
  saveAiConnection: (draft: AiConnectionDraft) => ipcRenderer.invoke('ai:saveConnection', draft) as Promise<AiConnectionView[]>,
  deleteAiConnection: (id: string) => ipcRenderer.invoke('ai:deleteConnection', id) as Promise<AiConnectionView[]>,
  setDefaultAiConnection: (id: string) => ipcRenderer.invoke('ai:setDefaultConnection', id) as Promise<AiConnectionView[]>,
  /** 既定より下の順番で 1 つ上（-1）か下（+1）へ */
  moveAiConnection: (id: string, delta: -1 | 1) => ipcRenderer.invoke('ai:moveConnection', id, delta) as Promise<AiConnectionView[]>,
  /** 上限に達したら順番の次の接続へ切り替えるか */
  aiFallback: () => ipcRenderer.invoke('ai:fallback') as Promise<boolean>,
  setAiFallback: (on: boolean) => ipcRenderer.invoke('ai:setFallback', on) as Promise<boolean>,
  testAiConnection: (draft: AiConnectionDraft) => ipcRenderer.invoke('ai:testConnection', draft) as Promise<boolean>,
  /** ChatGPT のプランでログインする（既定のブラウザが開く）。credential があればそのログインし直し、consent は改めて許可を求める */
  chatgptSignIn: (opts: { credential?: string; consent?: boolean }) =>
    ipcRenderer.invoke('ai:chatgptSignIn', opts) as Promise<{ credential: string; email?: string; planAllowed: boolean; models: Array<{ slug: string; name: string }> }>,
  chatgptCancel: () => ipcRenderer.invoke('ai:chatgptCancel') as Promise<void>,
  /** 設定で Claude API のモデルを選ぶ一覧（キーが空なら編集中の接続 id のキー）。読めなければ error */
  claudeModels: (draft: { id?: string; apiKey?: string }) => ipcRenderer.invoke('ai:claudeModels', draft) as Promise<{ models: Array<{ id: string; name: string }>; error?: string }>,
  chatgptModels: (credential: string) => ipcRenderer.invoke('ai:chatgptModels', credential) as Promise<Array<{ slug: string; name: string }>>,
  /** 保存しなかった下書きのログインを取り消して消す（接続が使っていれば残す） */
  chatgptDiscard: (credential: string) => ipcRenderer.invoke('ai:chatgptDiscard', credential) as Promise<void>,
  /** 接続ごとの使った量（今日・7 日・今月のトークン） */
  aiUsage: () => ipcRenderer.invoke('ai:usage') as Promise<Record<string, UsageSummary>>,
  /** その接続の提供元の利用状況の画面を既定のブラウザで開く（Claude・OpenAI・ChatGPT プランだけ） */
  openAiUsage: (connectionId: string) => ipcRenderer.invoke('ai:openUsage', connectionId) as Promise<void>,
  // システムプロンプト（model は見るモデル。省くと既定の接続のモデル）
  prompts: (model?: string) => ipcRenderer.invoke('prompts:view', model) as Promise<PromptsListView>,
  savePrompt: (input: { layer: PromptLayer; id: string; model: string | null; mode: 'append' | 'replace'; text: string }, model?: string) =>
    ipcRenderer.invoke('prompts:save', input, model) as Promise<PromptsListView>,
  deletePrompt: (input: { layer: PromptLayer; id: string; model: string | null }, model?: string) => ipcRenderer.invoke('prompts:delete', input, model) as Promise<PromptsListView>,
  trustProjectPrompts: (on: boolean, model?: string) => ipcRenderer.invoke('prompts:trust', on, model) as Promise<PromptsListView>,
  /** 使われていないタブを閉じるまでの時間（時間、0 = 閉じない）。保存した値を返す */
  setTabIdleHours: (hours: number): Promise<number> => ipcRenderer.invoke('settings:setTabIdleHours', hours),
  /** ぜんぶ実行で同時に走らせるテストの数（1〜8） */
  setRunConcurrency: (n: number) => ipcRenderer.invoke('settings:setRunConcurrency', n),
  setTestBrowser: (value: 'account' | 'fresh'): Promise<'account' | 'fresh'> => ipcRenderer.invoke('settings:setTestBrowser', value),
  setTrackers: (mode: 'block' | 'mark' | 'send'): Promise<'block' | 'mark' | 'send'> => ipcRenderer.invoke('settings:setTrackers', mode),
  /** 手元の PC で CI のジョブを回す様子（`gnosis-echo ci status`）。設定が無ければ configured: false */
  ciHostStatus: (): Promise<CiHostStatus> => ipcRenderer.invoke('ciHost:status'),
  /** minutes 分は新しいジョブを拾わない（`gnosis-echo ci pause`） */
  ciHostPause: (minutes: number): Promise<CiHostStatus> => ipcRenderer.invoke('ciHost:pause', minutes),
  ciHostResume: (): Promise<CiHostStatus> => ipcRenderer.invoke('ciHost:resume'),
  /** IP 制限のあるテスト先へ通す接続（VPN。#1141）。鍵を含まない要約だけ */
  vpnList: (): Promise<VpnListItem[]> => ipcRenderer.invoke('vpn:list'),
  /** 名前を付けて取り込む。text（貼った設定の中身）が無ければ WireGuard の設定ファイルを選ぶ（選ばなければ null） */
  vpnAdd: (name: string, text?: string): Promise<VpnListItem | null> => ipcRenderer.invoke('vpn:add', name, text),
  vpnCheck: (name: string): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('vpn:check', name),
  vpnRemove: (name: string): Promise<boolean> => ipcRenderer.invoke('vpn:remove', name),
  /** 共通のログインのサイト（どのブラウザでも同じログインを使う） */
  carrySites: (): Promise<string[]> => ipcRenderer.invoke('settings:carrySites'),
  setCarrySites: (sites: string[]): Promise<string[]> => ipcRenderer.invoke('settings:setCarrySites', sites),
  /** アプリ内の定期実行（開いているプロジェクトの分） */
  schedules: () => ipcRenderer.invoke('schedules:list') as Promise<ScheduleView[]>,
  saveSchedule: (input: ScheduleInput) => ipcRenderer.invoke('schedules:save', input) as Promise<ScheduleView[]>,
  /** 保留のテストを定期実行に入れる（人が画面で確かめてから） */
  acceptScheduleTests: (id: string, testIds: string[]) => ipcRenderer.invoke('schedules:accept', id, testIds) as Promise<ScheduleView[]>,
  removeSchedule: (id: string) => ipcRenderer.invoke('schedules:remove', id) as Promise<ScheduleView[]>,
  // 会話（AI と話しながら確認項目を作る）。状態は onChatUpdate で届く写し（ChatView）
  chatList: () => ipcRenderer.invoke('chat:list'),
  chatOpen: (id: string) => ipcRenderer.invoke('chat:open', id),
  /** connection は使う AI の接続（無ければ既定） */
  chatCreate: (input: { from?: string; account?: string; connection?: string; model?: string }) => ipcRenderer.invoke('chat:create', input),
  /** この会話で使う AI を替える（次の返事から） */
  chatSetConnection: (id: string, connectionId: string, model?: string) => ipcRenderer.invoke('chat:setConnection', id, connectionId, model),
  /** attachments は依頼に添える資料（renderer の lib/attachments.ts の AiAttachment[]）。consult があればその相談への返事 */
  /** seeing = 発言したときにアプリの真ん中に出ていたもの（main の chat-seeing.ts の ChatSeeing） */
  chatSend: (input: { id: string; text: string; attachments?: unknown[]; consult?: { jobId: string; consultationId: string }; seeing?: unknown }) =>
    ipcRenderer.invoke('chat:send', input),
  /** 会話の AI が push したときの PR/MR を作る画面を開く（会話に出した URL だけ） */
  chatOpenUrl: (id: string, url: string): Promise<void> => ipcRenderer.invoke('chat:openUrl', id, url),
  chatContinue: (id: string) => ipcRenderer.invoke('chat:continue', id),
  chatAnswer: (id: string, answer: { messageId: string; choice: string }) => ipcRenderer.invoke('chat:answer', id, answer),
  chatSetPlanItem: (input: { id: string; messageId: string; side: 'tests' | 'skipped'; index: number; selected: boolean }) =>
    ipcRenderer.invoke('chat:setPlanItem', input),
  chatSetPush: (input: { id: string; messageId: string; push: boolean }) => ipcRenderer.invoke('chat:setPush', input),
  chatStart: (id: string) => ipcRenderer.invoke('chat:start', id),
  chatStop: (id: string) => ipcRenderer.invoke('chat:stop', id),
  /** AI のブラウザの操作を止める（次の手の前で止まる）。key = 左の欄の行。その操作だけ止める。無ければ会話も CLI も全部 */
  browserAiStop: (key?: string) => ipcRenderer.invoke('browser:aiStop', key),
  chatDelete: (id: string) => ipcRenderer.invoke('chat:delete', id),
  /** 走っている探検・移し替えを止める */
  mapCancel: () => ipcRenderer.invoke('map:cancel'),
  /** AI が裏で動かしているブラウザ（仕事・確かめ・画面読み・移し替え・実行）。echo-browser の左の欄「AI」 */
  aiList: (): Promise<AiBrowserView[]> => ipcRenderer.invoke('ai:list'),
  /** 見ている間だけその行の画面を映す */
  aiWatch: (id: string, on: boolean) => ipcRenderer.invoke('ai:watch', id, on),
  /** 終わった行を閉じる */
  aiClear: (id: string) => ipcRenderer.invoke('ai:clear', id),
  /** AI のタブグループを解く（その枠のその節だけ。タブは閉じない） */
  browserUngroup: (group: string, pane: PaneId, session: string) => ipcRenderer.invoke('browser:ungroup', group, pane, session),
  onAiChanged: (handler: (views: AiBrowserView[]) => void): (() => void) => {
    const listener = (_e: unknown, views: AiBrowserView[]) => handler(views);
    ipcRenderer.on('ai:changed', listener);
    return () => {
      ipcRenderer.removeListener('ai:changed', listener);
    };
  },
  onAiFrame: (handler: (frame: { id: string; data: string; width: number; height: number }) => void): (() => void) => {
    const listener = (_e: unknown, frame: { id: string; data: string; width: number; height: number }) => handler(frame);
    ipcRenderer.on('ai:frame', listener);
    return () => {
      ipcRenderer.removeListener('ai:frame', listener);
    };
  },
  /** 今ある操作（cases/）を遷移図の手に移す。終わると要約が返る（数分） */
  modelImportCases: () => ipcRenderer.invoke('model:importCases'),
  /** 記録した手を、開始画面から始まる遷移図の操作にする */
  updateHand: (handId: string, patch: { title?: string; steps?: unknown[]; cleanup?: unknown[] }) => ipcRenderer.invoke('model:updateHand', handId, patch),
  confirmInsight: (id: string) => ipcRenderer.invoke('model:confirmInsight', id),
  /** note（全エージェント共通のメモリ） */
  notesList: () => ipcRenderer.invoke('notes:list'),
  notesAdd: (input: { kind: string; body: string }) => ipcRenderer.invoke('notes:add', input),
  notesConfirm: (id: string) => ipcRenderer.invoke('notes:confirm', id),
  notesShare: (id: string) => ipcRenderer.invoke('notes:share', id),
  notesDelete: (id: string) => ipcRenderer.invoke('notes:delete', id),
  notesReveal: () => ipcRenderer.invoke('notes:reveal'),
  /** 遷移図のフォルダ（model/screens の YAML）を開く */
  mapReveal: () => ipcRenderer.invoke('map:reveal'),
  /** 会話の AI がログインを頼んだ（main がログイン用のブラウザを開いた。画面を出す） */
  /** 会話の AI か CLI のエージェントが見えているタブを操作している（now = いまの手、by = 操作 / CLI）。並んで動くものを全部。終わると空 */
  onBrowserAi: (handler: (views: PageAiView[]) => void): (() => void) => {
    const listener = (_e: unknown, views: PageAiView[]) => handler(views);
    ipcRenderer.on('browser:ai', listener);
    return () => {
      ipcRenderer.removeListener('browser:ai', listener);
    };
  },
  onChatLogin: (handler: (req: { accountId: string; reason: string }) => void): (() => void) => {
    const listener = (_e: unknown, req: { accountId: string; reason: string }) => handler(req);
    ipcRenderer.on('chat:login', listener);
    return () => {
      ipcRenderer.removeListener('chat:login', listener);
    };
  },
  onChatUpdate: (handler: (view: ChatView) => void): (() => void) => {
    const listener = (_e: unknown, view: ChatView) => handler(view);
    ipcRenderer.on('chat:update', listener);
    return () => {
      ipcRenderer.removeListener('chat:update', listener);
    };
  },
  // 払い出した仕事（項目ごとの設計）と相談。一覧は onJobsUpdate で届く
  jobList: (): Promise<JobView[]> => ipcRenderer.invoke('job:list'),
  jobAnswer: (a: JobAnswer) => ipcRenderer.invoke('job:answer', a),
  jobStop: (id: string) => ipcRenderer.invoke('job:stop', id),
  jobRetry: (id: string) => ipcRenderer.invoke('job:retry', id),
  onJobsUpdate: (handler: (jobs: JobView[]) => void): (() => void) => {
    const listener = (_e: unknown, jobs: JobView[]) => handler(jobs);
    ipcRenderer.on('job:update', listener);
    return () => {
      ipcRenderer.removeListener('job:update', listener);
    };
  },
  /** 相談の画面を本文に出した・閉じた（その間だけ仕事のブラウザを映す）。映せなければ false */
  jobWatch: (jobId: string, on: boolean): Promise<boolean> => ipcRenderer.invoke('job:watch', { jobId, on }),
  /** 映している仕事のブラウザへの操作 */
  jobInput: (jobId: string, input: LoginInput) => ipcRenderer.send('job:input', { jobId, input }),
  onJobFrame: (handler: (frame: { jobId: string; data: string; width: number; height: number }) => void): (() => void) => {
    const listener = (_e: unknown, frame: { jobId: string; data: string; width: number; height: number }) => handler(frame);
    ipcRenderer.on('job:frame', listener);
    return () => {
      ipcRenderer.removeListener('job:frame', listener);
    };
  },
  /** 仕事の記録（AI との往復） */
  jobTrace: (jobId: string): Promise<TraceLine[]> => ipcRenderer.invoke('job:trace', jobId),
  jobTraceImage: (jobId: string, file: string): Promise<string | null> => ipcRenderer.invoke('job:traceImage', { jobId, file }),
  aiFix: (input: { runId: string; caseId: string; note?: string }) =>
    ipcRenderer.invoke('ai:fix', input),
  /** 依頼に添える資料を URL（Notion・Google ドライブ・Web ページ）から 1 件取る。 */
  fetchAttachmentUrl: (url: string): Promise<RemoteDoc> => ipcRenderer.invoke('attach:fetchUrl', url),
  /** Google ドライブの中を一覧する（資料を選ぶ画面用）。 */
  listDriveFiles: (opts?: { folderId?: string; query?: string }): Promise<DriveEntry[]> =>
    ipcRenderer.invoke('attach:driveList', opts),
  /** Google の画面でドライブのファイルを選ぶ（複数可）。サービスアカウントなら 'list'（echo の一覧で選ぶ）、やめたら null。 */
  pickDriveFiles: (): Promise<'list' | Array<{ id: string; name: string }> | null> => ipcRenderer.invoke('attach:drivePick'),
  fetchDriveFile: (id: string): Promise<RemoteDoc> => ipcRenderer.invoke('attach:driveFile', id),

  openTrace: (runId: string, caseId: string) => ipcRenderer.invoke('trace:open', runId, caseId),

  // アカウント（誰として動くか）と、そのログイン状態（保存済みブラウザ状態）。
  // MFA 等で毎回の自動ログインができないサービス向け
  getSession: () => ipcRenderer.invoke('session:get'),
  startLogin: (accountId: string) => ipcRenderer.invoke('session:login', accountId),
  saveLogin: () => ipcRenderer.invoke('session:save'),
  cancelLogin: () => ipcRenderer.invoke('session:cancel'),
  /** CLI（login・run の手での操作）が人を待っているもの */
  cliWaits: (): Promise<CliWaitView[]> => ipcRenderer.invoke('cli:waits'),
  cliWaitAnswer: (id: string, answer: 'done' | 'cancel') => ipcRenderer.invoke('cli:wait-answer', id, answer),
  onCliWaits: (handler: (views: CliWaitView[]) => void): (() => void) => {
    const listener = (_e: unknown, views: CliWaitView[]) => handler(views);
    ipcRenderer.on('cli:waits', listener);
    return () => {
      ipcRenderer.removeListener('cli:waits', listener);
    };
  },
  clearSession: (accountId: string) => ipcRenderer.invoke('session:clear', accountId),

  // アプリの中のブラウザ（echo-browser）。対象のページを echo の窓に埋めて人が操作する。
  // 枠の位置は renderer が測って送る（native の view なので DOM の上に重ねられない）
  // pane は 'a'（左・既定）か 'b'（「並べる」で開く右のペイン）
  // by = 人が開いたか（person）、画面が自動で開いたか（auto）。利用状況で分けて数える
  browserOpen: (input: { account?: string; device?: string; url?: string }, by: 'person' | 'auto', pane?: PaneId): Promise<BrowserState> =>
    ipcRenderer.invoke('browser:open', input, by, pane),
  browserClose: (pane?: PaneId) => ipcRenderer.invoke('browser:close', pane),
  browserBounds: (rect: { x: number; y: number; width: number; height: number }, pane?: PaneId) => ipcRenderer.send('browser:bounds', rect, pane),
  browserVisible: (visible: boolean, pane?: PaneId) => ipcRenderer.send('browser:visible', visible, pane),
  browserNav: (action: 'back' | 'forward' | 'reload' | 'stop', pane?: PaneId) => ipcRenderer.invoke('browser:nav', action, pane),
  browserReload: (how: 'hard' | 'clear', pane?: PaneId) => ipcRenderer.invoke('browser:reload', how, pane),
  browserGo: (url: string, pane?: PaneId) => ipcRenderer.invoke('browser:go', url, pane),
  /** URL 欄の予測: 開いたページとブックマーク（すぐ）、検索の予測（外に問い合わせる。URL に見える入力は空） */
  browserSuggest: (input: string): Promise<UrlSuggestion[]> => ipcRenderer.invoke('browser:suggest', input),
  browserSuggestSearch: (input: string): Promise<string[]> => ipcRenderer.invoke('browser:suggestSearch', input),
  /** そのペインのページを隠して写しを返す（URL 欄の予測をページの上に出す間） */
  browserCover: (on: boolean, pane?: PaneId): Promise<string | null> => ipcRenderer.invoke('browser:cover', on, pane),
  /** ページの開発者ツールを右の欄「開発者ツール」に出す（main が右のタブを切り替えさせる） */
  browserDevTools: (pane?: PaneId) => ipcRenderer.invoke('browser:devtools', pane),
  /** ページの上に重ねる部品（会話の窓・ペット・道具の窓・通知・実況の小窓・☰ のメニュー・操作の一覧）の場所。隠すなら null */
  overBounds: (kind: 'ops' | 'chat' | 'pet' | 'tools' | 'notice' | 'pip' | 'menu', rect: { x: number; y: number; width: number; height: number } | null) => ipcRenderer.send('over:bounds', kind, rect),
  /** 重ねた部品にキーの焦点を移す。null は元の窓へ戻す */
  overFocus: (kind: 'ops' | 'chat' | 'pet' | 'tools' | 'notice' | 'pip' | 'menu' | null) => ipcRenderer.send('over:focus', kind),
  /** 会話の窓と道具の窓のうち、前に出す方 */
  overFront: (kind: 'chat' | 'tools') => ipcRenderer.send('over:front', kind),
  /** 道具の窓の「開発者ツール」の場所（DevTools の native の view を重ねる）。出していなければ null */
  devtoolsBounds: (rect: { x: number; y: number; width: number; height: number } | null) => ipcRenderer.send('devtools:bounds', rect),
  /** 道具の窓の開発者ツールが調べているページ（頭に出す） */
  onDevtoolsTarget: (cb: (target: { title: string; url: string } | null) => void) => {
    const fn = (_e: unknown, target: { title: string; url: string } | null) => cb(target);
    ipcRenderer.on('devtools:target', fn);
    return () => {
      ipcRenderer.removeListener('devtools:target', fn);
    };
  },
  /** ページ内の検索（next = 同じ言葉で次へ、forward=false で前へ）。空なら止める */
  browserFind: (text: string, opts?: { forward?: boolean; next?: boolean }, pane?: PaneId) => ipcRenderer.invoke('browser:find', text, opts, pane),
  browserFindStop: (focusPage?: boolean, pane?: PaneId) => ipcRenderer.invoke('browser:findStop', focusPage, pane),
  /** 拡大・縮小（0 = 元の大きさ） */
  browserZoom: (dir: 1 | -1 | 0, pane?: PaneId) => ipcRenderer.invoke('browser:zoom', dir, pane),
  /** 共通のセッション: 保存したログインを入れる（true）・案内を閉じる（false） */
  browserSavedLogin: (fill: boolean, pane?: PaneId) => ipcRenderer.invoke('browser:savedLogin', fill, pane),
  browserChooseLogin: (account: string, pane?: PaneId) => ipcRenderer.invoke('browser:chooseLogin', account, pane),
  browserMailCodeChoices: (pane?: PaneId): Promise<{ host: string; user: string; inboxes: Array<{ id: string; kind: string; ok: boolean }> } | null> => ipcRenderer.invoke('browser:mailCodeChoices', pane),
  browserMailCodeTry: (inbox: string, pane?: PaneId): Promise<void> => ipcRenderer.invoke('browser:mailCodeTry', inbox, pane),
  removeMailCode: (id: string): Promise<void> => ipcRenderer.invoke('mailCode:remove', id),
  browserSavePrompt: (save: boolean, pane?: PaneId) => ipcRenderer.invoke('browser:savePrompt', save, pane),
  /** メニュー・ページのキーから枠への頼みごと（URL 欄へ・ページ内の検索） */
  onBrowserCommand: (handler: (c: { type: 'url' | 'find' | 'find-close' | 'find-next' | 'find-prev'; pane: PaneId }) => void): (() => void) => {
    const listener = (_e: unknown, c: { type: 'url' | 'find' | 'find-close' | 'find-next' | 'find-prev'; pane: PaneId }) => handler(c);
    ipcRenderer.on('browser:command', listener);
    return () => {
      ipcRenderer.removeListener('browser:command', listener);
    };
  },
  /** タブのアイコンの画像（大きくてタブの状態に載らないもの。iconKey があるときに取る） */
  browserTabIcon: (id: string): Promise<string | null> => ipcRenderer.invoke('browser:tabIcon', id),
  browserTab: (id: string, pane?: PaneId) => ipcRenderer.invoke('browser:tab', id, pane),
  /** タブを番号で（9 は最後）・隣のタブへ（焦点が echo 側にあるときのキー） */
  browserTabKey: (key: { type: 'nth'; n: number } | { type: 'step'; delta: 1 | -1 }, pane?: PaneId) => ipcRenderer.invoke('browser:tabKey', key, pane),
  browserTabClose: (id: string, pane?: PaneId) => ipcRenderer.invoke('browser:tabClose', id, pane),
  browserSessionMove: (tabId: string, target: string | null, after: boolean, pane?: PaneId): Promise<boolean> => ipcRenderer.invoke('browser:sessionMove', tabId, target, after, pane),
  browserTabMove: (id: string, target: string | null, after: boolean, pane?: PaneId): Promise<boolean> => ipcRenderer.invoke('browser:tabMove', id, target, after, pane),
  browserTabNew: (pane?: PaneId) => ipcRenderer.invoke('browser:tabNew', pane),
  /** テスト先を選んで新しいタブ: 開いたテスト先のタブの並びを戻し、並びがあったときだけ新しいタブを足す。browser を渡すとそのブラウザに 1 枚 */
  browserOpenTargetTab: (browser?: BrowserChoice): Promise<BrowserState> => ipcRenderer.invoke('browser:openTargetTab', browser),
  browserTabOpen: (input: { account: string; device: string; fresh?: number; common?: boolean; url?: string }, pane?: PaneId) => ipcRenderer.invoke('browser:tabOpen', input, pane),
  browserSideMenu: (at: { x: number; y: number }, target: { account: string; device: string; fresh?: number; common?: boolean; tabId?: string } | null, pane?: PaneId) =>
    ipcRenderer.invoke('browser:sideMenu', at, target, pane),
  browserSessionRegister: (fresh: number, device: string, label: string, pane?: PaneId) => ipcRenderer.invoke('browser:sessionRegister', fresh, device, label, pane),
  /** 節の右クリックの「名前を変える」「名前を付けてアカウントとして保存」: 左の欄のその節の名前を打ち込ませる */
  onBrowserSessionName: (handler: (target: { account: string; device: string; fresh?: number; pane: PaneId }) => void): (() => void) => {
    const listener = (_e: unknown, target: { account: string; device: string; fresh?: number; pane: PaneId }) => handler(target);
    ipcRenderer.on('browser:sessionName', listener);
    return () => {
      ipcRenderer.removeListener('browser:sessionName', listener);
    };
  },
  // お気に入り（URL 欄の下の列）
  browserBookmarks: (): Promise<Array<{ id: string; title: string; url: string; t: string; iconPath?: string; folder?: string }>> => ipcRenderer.invoke('browser:bookmarks'),
  /** フォルダと、お気に入り・フォルダを混ぜた並び（列の順） */
  browserBookmarkLayout: (): Promise<{ folders: Array<{ id: string; title: string }>; order: string[] }> => ipcRenderer.invoke('browser:bookmarkLayout'),
  /** ドラッグ＆ドロップ: folder に入れて（null は列にじかに）before の前へ（null は最後） */
  browserBookmarkMove: (id: string, to: { folder: string | null; before: string | null }): Promise<boolean> => ipcRenderer.invoke('browser:bookmarkMove', id, to),
  browserBookmarkFolderRename: (id: string, title: string) => ipcRenderer.invoke('browser:bookmarkFolderRename', id, title),
  browserBookmarkFolderMenu: (id: string, at: { x: number; y: number }) => ipcRenderer.invoke('browser:bookmarkFolderMenu', id, at),
  browserBookmarkBarMenu: (at: { x: number; y: number }) => ipcRenderer.invoke('browser:bookmarkBarMenu', at),
  browserBookmarkAdd: (pane?: PaneId) => ipcRenderer.invoke('browser:bookmarkAdd', pane),
  browserBookmarkOpen: (id: string, pane?: PaneId) => ipcRenderer.invoke('browser:bookmarkOpen', id, pane),
  browserBookmarkMenu: (id: string, at: { x: number; y: number }, pane?: PaneId) => ipcRenderer.invoke('browser:bookmarkMenu', id, at, pane),
  /** 列が変わった。added = いま足したもの・edit = 名前を打ち込ませるフォルダ・error = 足せなかったわけ（⌘D） */
  onBrowserBookmarks: (handler: (note: { added?: string; edit?: string; error?: string }) => void): (() => void) => {
    const listener = (_e: unknown, note?: { added?: string; edit?: string; error?: string }) => handler(note ?? {});
    ipcRenderer.on('browser:bookmarks', listener);
    return () => {
      ipcRenderer.removeListener('browser:bookmarks', listener);
    };
  },
  browserState: (): Promise<BrowserState> => ipcRenderer.invoke('browser:state'),
  /** 右のペイン（B）のいまの状態（テスト先を替えたあと、裏から戻した B を読み直す） */
  browserPaneState: (): Promise<PaneState> => ipcRenderer.invoke('browser:paneState'),
  /** このブランチだけの対象 URL（手元の上書き、_local）を消す。置くのは CLI の changes start --url だけ */
  clearLocalUrl: (): Promise<void> => ipcRenderer.invoke('config:clearLocalUrl'),
  useElectronApp: (): Promise<unknown> => ipcRenderer.invoke('config:useElectronApp'),
  /** 人が触るために echo の中で開いた Electron のアプリ（テスト先がアプリでなければ null） */
  appWindowState: (): Promise<AppWindowState | null> => ipcRenderer.invoke('app:windowState'),
  appWindowOpen: (): Promise<AppWindowState> => ipcRenderer.invoke('app:windowOpen'),
  /** 取り込んだリポジトリを動く状態にする（project.yaml の target.prepare）。終わりは onAppWindow で届く */
  appWindowPrepare: (): Promise<AppWindowState> => ipcRenderer.invoke('app:windowPrepare'),
  appWindowPrepareStop: (): Promise<void> => ipcRenderer.invoke('app:windowPrepareStop'),
  appWindowClose: (): Promise<void> => ipcRenderer.invoke('app:windowClose'),
  /** 映している間だけ画面を受ける。page で映す窓を選ぶ */
  appWatch: (on: boolean, page?: string): void => ipcRenderer.send('app:watch', on, page),
  appInput: (input: MirrorInput): void => ipcRenderer.send('app:input', input),
  /** 窓で触る（true）か、echo の中に映す（false）か */
  appWindowShown: (shown: boolean): Promise<void> => ipcRenderer.invoke('app:windowShown', shown),
  onAppFrame: (handler: (frame: AppFrame) => void): (() => void) => {
    const listener = (_e: unknown, frame: AppFrame) => handler(frame);
    ipcRenderer.on('app:frame', listener);
    return () => {
      ipcRenderer.removeListener('app:frame', listener);
    };
  },
  onAppWindow: (handler: (state: AppWindowState) => void): (() => void) => {
    const listener = (_e: unknown, state: AppWindowState) => handler(state);
    ipcRenderer.on('app:window', listener);
    return () => {
      ipcRenderer.removeListener('app:window', listener);
    };
  },
  /** main から本文を切り替える（browser = ブラウザを出す、tests = 人が枠の ⋯ でブラウザを閉じたのでテストの一覧へ） */
  onBrowserMode: (handler: (mode: 'tests' | 'browser') => void): (() => void) => {
    const listener = (_e: unknown, mode: 'tests' | 'browser') => handler(mode);
    ipcRenderer.on('browser:mode', listener);
    return () => {
      ipcRenderer.removeListener('browser:mode', listener);
    };
  },
  /** バグ報告: 範囲の手 ＋ console・通信の失敗 ＋ 誰が・どこで を組む / AI に題と手順を書いてもらう / issue を書く画面を開く */
  browserReportBuild: (range: { from: string; to: string }): Promise<Report> => ipcRenderer.invoke('browser:report:build', range),
  browserReportAi: (report: Report): Promise<{ title: string; steps: string[]; expected: string; actual: string }> => ipcRenderer.invoke('browser:report:ai', report),
  browserReportIssue: (input: { title: string; body: string }): Promise<{ opened: boolean; copied: boolean; reason?: string }> => ipcRenderer.invoke('browser:report:issue', input),
  /** 前回の写し（遷移図）といまの写しと違う所。この画面が遷移図に無ければ null */
  /** アクセシビリティの簡易監査（名前の無い入力欄・ボタン、alt の無い画像、コントラスト不足、見出しの飛び） */
  browserAudit: (pane?: PaneId): Promise<AuditResult | null> => ipcRenderer.invoke('browser:audit', pane),
  /** 指し方（target）の要素をページの中で光らせる */
  browserFlash: (target: Record<string, unknown>, pane?: PaneId): Promise<boolean> => ipcRenderer.invoke('browser:flash', target, pane),
  /** いまのページの Cookie / localStorage / sessionStorage を見る・書き換える */
  browserStorage: (pane?: PaneId): Promise<StorageView | null> => ipcRenderer.invoke('browser:storage', pane),
  browserCookieSet: (input: { name: string; value: string | null; domain?: string; path?: string; expires?: number; httpOnly?: boolean; secure?: boolean }, pane?: PaneId) =>
    ipcRenderer.invoke('browser:cookie:set', input, pane),
  browserPasskeyDelete: (id: string, pane?: PaneId) => ipcRenderer.invoke('browser:passkey:delete', id, pane),
  browserPasskeyChoice: (choice: 'echo' | 'cancel', pane?: PaneId) => ipcRenderer.invoke('browser:passkeyChoice', choice, pane),
  browserStorageSet: (kind: 'localStorage' | 'sessionStorage', name: string, value: string | null, pane?: PaneId) => ipcRenderer.invoke('browser:storage:set', kind, name, value, pane),
  /** 通信の一覧（見えているセッション）・行の中身・消す・止めている要求を通す / 失敗させる */
  netList: (pane?: PaneId): Promise<NetEntry[]> => ipcRenderer.invoke('net:list', pane),
  netDetail: (id: string, pane?: PaneId): Promise<NetDetail | null> => ipcRenderer.invoke('net:detail', id, pane),
  netClear: (pane?: PaneId) => ipcRenderer.invoke('net:clear', pane),
  netRelease: (id: string, how: 'continue' | 'fail', pane?: PaneId) => ipcRenderer.invoke('net:release', id, how, pane),
  /** 通信の細工（プロジェクトの _local）。置き換えは全部を渡す */
  netRules: (): Promise<NetRule[]> => ipcRenderer.invoke('net:rules'),
  netRulesSet: (rules: NetRule[]): Promise<NetRule[]> => ipcRenderer.invoke('net:rules:set', rules),
  onNetChanged: (handler: () => void): (() => void) => {
    const listener = () => handler();
    ipcRenderer.on('net:changed', listener);
    return () => {
      ipcRenderer.removeListener('net:changed', listener);
    };
  },
  /** 見えているセッションの下りの速さ（1 秒ごと、変わったときだけ届く） */
  netSpeed: (pane?: PaneId): Promise<NetSpeed | null> => ipcRenderer.invoke('net:speed', pane),
  browserMemory: (pane?: PaneId): Promise<TabMemory | null> => ipcRenderer.invoke('browser:memory', pane),
  browserTimings: (pane?: PaneId): Promise<ActionTiming[]> => ipcRenderer.invoke('browser:timings', pane),
  onBrowserTimings: (handler: (e: { pane: PaneId; timings: ActionTiming[] }) => void): (() => void) => {
    const listener = (_e: unknown, v: { pane: PaneId; timings: ActionTiming[] }) => handler(v);
    ipcRenderer.on('browser:timings', listener);
    return () => {
      ipcRenderer.removeListener('browser:timings', listener);
    };
  },
  onNetSpeed: (handler: (e: { pane: PaneId; speed: NetSpeed }) => void): (() => void) => {
    const listener = (_e: unknown, v: { pane: PaneId; speed: NetSpeed }) => handler(v);
    ipcRenderer.on('net:speed', listener);
    return () => {
      ipcRenderer.removeListener('net:speed', listener);
    };
  },
  onNetRules: (handler: (rules: NetRule[]) => void): (() => void) => {
    const listener = (_e: unknown, rules: NetRule[]) => handler(rules);
    ipcRenderer.on('net:rules', listener);
    return () => {
      ipcRenderer.removeListener('net:rules', listener);
    };
  },
  /** 条件のふり（位置・回線・時間帯・言語・時刻）。undefined で戻す */
  browserConditions: (patch: Partial<Conditions>, pane?: PaneId) => ipcRenderer.invoke('browser:conditions', patch, pane),
  /** フォームにテストデータを入れる（正常 / 境界 / 壊れた値）。入れた数 */
  browserFill: (flavor: 'normal' | 'edge' | 'broken', onlyEmpty?: boolean, pane?: PaneId): Promise<number> => ipcRenderer.invoke('browser:fill', flavor, onlyEmpty, pane),
  /** main からの短い知らせ（入れた数など） */
  onBrowserNotice: (handler: (message: string) => void): (() => void) => {
    const listener = (_e: unknown, message: string) => handler(message);
    ipcRenderer.on('browser:notice', listener);
    return () => {
      ipcRenderer.removeListener('browser:notice', listener);
    };
  },
  /** 「要素を見る」の道具を出す（種類）／しまう（null） */
  browserVerify: (kind: VerifyKind | null, pane?: PaneId) => ipcRenderer.invoke('browser:verify', kind, pane),
  /** 入力の同期（並べた 2 つに同じ手を入れる）の on/off */
  browserSync: (on: boolean) => ipcRenderer.invoke('browser:sync', on),
  /** 枠の頭の札（アカウント・端末）と ⋯ の中身は native のメニューで出す（ページの上に DOM を重ねられないため） */
  browserMenu: (which: 'more' | 'fill' | 'panes' | 'speed' | 'memory' | 'timing', at: { x: number; y: number }, pane?: PaneId) => ipcRenderer.invoke('browser:menu', which, at, pane),
  browserHistory: (day?: string): Promise<HistoryEntry[]> => ipcRenderer.invoke('browser:history', day),
  browserMark: (title: string): Promise<HistoryEntry | null> => ipcRenderer.invoke('browser:mark', title),
  /** 履歴の写し（_local/history の中のファイル）を data URL で */
  browserShot: (file: string): Promise<string | null> => ipcRenderer.invoke('browser:shot', file),
  /** いまの画面の写し（data URL） */
  browserScreenshot: (): Promise<string | null> => ipcRenderer.invoke('browser:screenshot'),
  onBrowserState: (handler: (state: BrowserState) => void): (() => void) => {
    const listener = (_e: unknown, state: BrowserState) => handler(state);
    ipcRenderer.on('browser:state', listener);
    return () => {
      ipcRenderer.removeListener('browser:state', listener);
    };
  },
  /** 右のペイン（B）の状態と入力の同期。B が無ければ state は null */
  onBrowserPane: (handler: (pane: PaneState) => void): (() => void) => {
    const listener = (_e: unknown, pane: PaneState) => handler(pane);
    ipcRenderer.on('browser:pane', listener);
    return () => {
      ipcRenderer.removeListener('browser:pane', listener);
    };
  },
  /** 人のログインをアプリの中のブラウザで待ち始めた / 終わった（設定・会話・実行中の依頼のどれでも） */
  onBrowserLogin: (handler: (e: { kind: 'start' | 'end'; accountId: string; label: string; then?: string; saved?: boolean }) => void): (() => void) => {
    const listener = (_e: unknown, e: { kind: 'start' | 'end'; accountId: string; label: string; saved?: boolean }) => handler(e);
    ipcRenderer.on('browser:login', listener);
    return () => {
      ipcRenderer.removeListener('browser:login', listener);
    };
  },
  onBrowserHistory: (handler: (entry: HistoryEntry) => void): (() => void) => {
    const listener = (_e: unknown, entry: HistoryEntry) => handler(entry);
    ipcRenderer.on('browser:history', listener);
    return () => {
      ipcRenderer.removeListener('browser:history', listener);
    };
  },
  addAccount: (input: { id: string; label: string; note?: string }) =>
    ipcRenderer.invoke('accounts:add', input),
  updateAccount: (input: { id: string; label: string; note?: string }) =>
    ipcRenderer.invoke('accounts:update', input),
  removeAccount: (accountId: string) => ipcRenderer.invoke('accounts:remove', accountId),
  setAutoLogin: (accountId: string, on: boolean) => ipcRenderer.invoke('login:auto', accountId, on),
  forgetLogin: (accountId: string) => ipcRenderer.invoke('login:forget', accountId),
  deleteAccountPasskey: (accountId: string, id: string) => ipcRenderer.invoke('login:passkeyDelete', accountId, id),
  // 共通のセッションで覚えたログイン（サイト = origin ごと）
  commonLogins: (): Promise<CommonLoginInfo[]> => ipcRenderer.invoke('commonLogin:list'),
  // 認証アプリの鍵（サイト × ログイン ID で 1 か所。どのブラウザからでも使う）。値は返さない
  // 右の「認証」タブ: 見えているタブのサイトの鍵と今のコード（人の画面だけ）・コードを入れる・画面の QR から登録
  authHere: (): Promise<{ origin: string; keys: Array<{ id: string; name: string; code: string | null; left: number; period: number; wait: number; fresh: number; chosen: boolean }> } | null> => ipcRenderer.invoke('auth:here'),
  authType: (id: string, next = false): Promise<void> => ipcRenderer.invoke('auth:type', id, next),
  authCancelType: (): Promise<void> => ipcRenderer.invoke('auth:cancelType'),
  authQr: (): Promise<{ label?: string; site: string } | null> => ipcRenderer.invoke('auth:qr'),
  authenticatorCodes: (): Promise<Array<Authenticator & { code: string | null; left: number; period: number; expiresAt: number; wait: number; fresh: number }>> => ipcRenderer.invoke('authenticator:codes'),
  authenticators: (): Promise<Authenticator[]> => ipcRenderer.invoke('authenticator:list'),
  addAuthenticator: (site: string, text: string, user?: string): Promise<Authenticator[] | null> => ipcRenderer.invoke('authenticator:add', site, text, user),
  removeAuthenticator: (id: string): Promise<Authenticator[] | null> => ipcRenderer.invoke('authenticator:remove', id),
  onAuthenticatorsChanged: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('authenticator:changed', listener);
    return () => {
      ipcRenderer.removeListener('authenticator:changed', listener);
    };
  },
  forgetCommonLogin: (origin: string): Promise<CommonLoginInfo[]> => ipcRenderer.invoke('commonLogin:forget', origin),
  deleteCommonPasskey: (id: string): Promise<CommonLoginInfo[]> => ipcRenderer.invoke('commonLogin:passkeyDelete', id),
  revealFiles: () => ipcRenderer.invoke('files:reveal'),
  // 右タブ「ファイル」。area: files = files/（upload が上げる資産）、received = アプリの中のブラウザで受け取ったもの
  filesList: () => ipcRenderer.invoke('files:list'),
  filesView: (area: 'files' | 'received', rel: string) => ipcRenderer.invoke('files:view', area, rel),
  /** paths が無ければ選ぶダイアログ。足した files/ の rel を返す */
  filesAdd: (paths?: string[]) => ipcRenderer.invoke('files:add', paths) as Promise<string[]>,
  /** テストが使っているのに無いファイルを、選んだファイルで置く */
  filesPlace: (rel: string) => ipcRenderer.invoke('files:place', rel) as Promise<boolean>,
  filesRename: (rel: string, name: string) => ipcRenderer.invoke('files:rename', rel, name) as Promise<string>,
  filesTrash: (area: 'files' | 'received', rel: string) => ipcRenderer.invoke('files:trash', area, rel),
  filesKeep: (rel: string) => ipcRenderer.invoke('files:keep', rel) as Promise<string>,
  filesReveal: (area: 'files' | 'received', rel?: string) => ipcRenderer.invoke('files:reveal', area, rel),
  /** 一覧の行をページ・Finder へドラッグする（OS のファイルのドラッグを始める） */
  filesDrag: (area: 'files' | 'received', rel: string) => ipcRenderer.send('files:drag', area, rel),
  /** 画面に落としたファイルの実体パス */
  pathOfFile: (file: File) => webUtils.getPathForFile(file),
  onFilesChanged: (handler: () => void): (() => void) => {
    const listener = () => handler();
    ipcRenderer.on('files:changed', listener);
    return () => {
      ipcRenderer.removeListener('files:changed', listener);
    };
  },
  onAccountsChanged: (handler: () => void): (() => void) => {
    const listener = () => handler();
    ipcRenderer.on('accounts:changed', listener);
    return () => {
      ipcRenderer.removeListener('accounts:changed', listener);
    };
  },
  openTarget: () => ipcRenderer.invoke('project:openTarget'),

  // プロジェクト設定: 参照（対象サービスのソース・ドキュメントへの読み取り専用ポインタ）と
  // シークレットの登録状況（値は返らない。登録の有無と保存元だけ）。
  listRefs: () => ipcRenderer.invoke('refs:list'),
  saveRefs: (references: unknown[]) => ipcRenderer.invoke('refs:save', references),
  pickRefDir: () => ipcRenderer.invoke('refs:pickDir'),
  syncRef: (refId: string) => ipcRenderer.invoke('refs:sync', refId),
  allowRef: (refId: string) => ipcRenderer.invoke('refs:allow', refId),
  openRef: (refId: string) => ipcRenderer.invoke('refs:open', refId),

  // 接続（GitHub / GitLab / Notion / Google Drive）。トークンは main がキーチェーンに入れ、
  // 取得系の API は無い（renderer に値が来ることはない）。
  connectionsStatus: () => ipcRenderer.invoke('connections:status'),
  githubSignIn: () => ipcRenderer.invoke('connections:githubSignIn'),
  githubSignInCancel: () => ipcRenderer.invoke('connections:githubCancel'),
  onGithubCode: (handler: (code: string) => void): (() => void) => {
    const listener = (_e: unknown, code: string) => handler(code);
    ipcRenderer.on('connections:githubCode', listener);
    return () => {
      ipcRenderer.removeListener('connections:githubCode', listener);
    };
  },
  googleSignIn: () => ipcRenderer.invoke('connections:googleSignIn'),
  googleSignInCancel: () => ipcRenderer.invoke('connections:googleCancel'),
  googleSignOut: () => ipcRenderer.invoke('connections:googleSignOut'),
  setConnection: (service: string, value: string) =>
    ipcRenderer.invoke('connections:set', service, value),
  testConnection: (service: string) => ipcRenderer.invoke('connections:test', service),
  /** この PC の gh（github）・glab（gitlab）のログインを使う・使うのをやめる */
  useCliLogin: (service: 'github' | 'gitlab', on: boolean) => ipcRenderer.invoke('connections:cliLogin', service, on),
  removeConnection: (service: string) => ipcRenderer.invoke('connections:rm', service),
  secretsStatus: () => ipcRenderer.invoke('secrets:status'),
  /** 値は入れるだけで返らない */
  secretsSet: (name: string, value: string, pages?: string[]) => ipcRenderer.invoke('secrets:set', name, value, pages),
  secretsPages: (name: string, pages: string[]) => ipcRenderer.invoke('secrets:pages', name, pages),
  secretsRename: (from: string, to: string) => ipcRenderer.invoke('secrets:rename', from, to),
  secretsForget: (name: string) => ipcRenderer.invoke('secrets:forget', name),
  resultsStatus: (): Promise<ResultsView> => ipcRenderer.invoke('results:status'),
  resultsConnect: (place: unknown, key: unknown, photos: boolean): Promise<ResultsView> => ipcRenderer.invoke('results:connect', place, key, photos),
  resultsPhotos: (on: boolean): Promise<ResultsView> => ipcRenderer.invoke('results:photos', on),
  resultsDisconnect: (): Promise<ResultsView> => ipcRenderer.invoke('results:disconnect'),
  resultsClear: (): Promise<ResultsView> => ipcRenderer.invoke('results:clear'),
  inboxesList: () => ipcRenderer.invoke('inboxes:list'),
  /** was = 名前を変えるときの元の id */
  inboxesSave: (inbox: unknown, was?: string) => ipcRenderer.invoke('inboxes:save', inbox, was),
  inboxesRemove: (id: string) => ipcRenderer.invoke('inboxes:remove', id),
  inboxesTry: (id: string) =>
    ipcRenderer.invoke('inboxes:try', id) as Promise<{ ok: true; items: Array<{ subject: string; to: string; from: string; at: string }>; more: boolean } | MailFailure>,
  /** 有料のメール（Gmail / Microsoft）。照合・接続の失敗は reason で返る */
  mailWorkspaces: () => ipcRenderer.invoke('mail:workspaces') as Promise<{ ok: true; items: Array<{ id: string; name: string; role: string }> } | MailFailure>,
  mailCheck: (workspace: string, provider: 'google' | 'microsoft') => ipcRenderer.invoke('mail:check', workspace, provider) as Promise<{ ok: true } | MailFailure>,
  /** echo-mail の受信箱（アドレス・今月の量）。所属と契約はサーバーが確かめる */
  echoMailInbox: (workspace: string) =>
    ipcRenderer.invoke('mail:echo-inbox', workspace) as Promise<{ ok: true; inbox: { address: string; code: string; domain: string; retentionDays: number; usage: { messages: number; dropped: number } } } | MailFailure>,
  /** origin = 取り出した値を入れてよいサイト（人がこの画面で確かめたもの）。外のブラウザで許可を待つ */
  inboxesConnect: (id: string, origin: string) => ipcRenderer.invoke('inboxes:connect', id, origin) as Promise<{ ok: true } | MailFailure>,
  inboxesConnectCancel: (id: string) => ipcRenderer.invoke('inboxes:connect-cancel', id),
  inboxesDisconnect: (id: string) => ipcRenderer.invoke('inboxes:disconnect', id),

  /**
   * プロジェクトのファイルがアプリの外（CLI・エディタ・git）で変わった通知。
   * 受けたら tree / runs / accounts を読み直す。
   */
  onProjectChanged: (handler: (info: { path: string }) => void): (() => void) => {
    const listener = (_e: unknown, info: { path: string }) => handler(info);
    ipcRenderer.on('project:changed', listener);
    return () => {
      ipcRenderer.removeListener('project:changed', listener);
    };
  },

  /** Windows / Linux のヘッダーの ☰ に描くアプリメニュー（mac は OS のメニューバー）と、その項目を押す */
  /** mac でもヘッダーに ☰ を出すか（開発起動の --window-menu） */
  windowMenu: process.argv.includes('--window-menu'),
  getAppMenu: (): Promise<AppMenuNode[]> => ipcRenderer.invoke('menu:get'),
  clickAppMenu: (id: string) => ipcRenderer.invoke('menu:click', id),

  /** OS メニューバー（ファイル → 開く… 等）が押された通知。処理は renderer が既存フローで行う。 */
  onMenuAction: (handler: (action: { type: string; dir?: string; url?: string; on?: boolean; browser?: BrowserChoice }) => void): (() => void) => {
    const listener = (_e: unknown, action: { type: string; dir?: string; url?: string; on?: boolean; browser?: BrowserChoice }) => handler(action);
    ipcRenderer.on('menu:action', listener);
    return () => {
      ipcRenderer.removeListener('menu:action', listener);
    };
  },

  /** 元の窓を最小化したか、戻したか。畳んでいる間だけ実況を外の小窓に出す */
  onWindowFolded: (handler: (folded: boolean) => void): (() => void) => {
    const listener = (_e: unknown, folded: boolean) => handler(Boolean(folded));
    ipcRenderer.on('win:folded', listener);
    return () => {
      ipcRenderer.removeListener('win:folded', listener);
    };
  },
  windowFolded: (): Promise<boolean> => ipcRenderer.invoke('win:folded'),
  /** 外の小窓から echo の窓を前に出す */
  windowUnfold: (): Promise<void> => ipcRenderer.invoke('win:unfold'),
  /** テストが走っている echo のタブの写し（data URL。撮れなければ null） */
  browserTabShot: (tabId: string): Promise<string | null> => ipcRenderer.invoke('browser:tabShot', tabId),

  /**
   * OS 通知が押された通知。対応待ちなら入力欄へ、終了なら結果へ案内する
   * （main はウィンドウを前に出すところまで。画面の移動は renderer が行う）。
   */
  onNotifyAction: (
    handler: (action: { type: 'focus-input' } | { type: 'open-wait'; id: string } | { type: 'open-result'; runId: string; caseId: string | null }) => void,
  ): (() => void) => {
    const listener = (_e: unknown, action: Parameters<typeof handler>[0]) => handler(action);
    ipcRenderer.on('notify:action', listener);
    return () => {
      ipcRenderer.removeListener('notify:action', listener);
    };
  },

  // 自動更新。確認・ダウンロード・再起動して適用。状態は onUpdateStatus で届く
  updateStatus: (): Promise<UpdateStatus | null> => ipcRenderer.invoke('update:status'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  cancelUpdate: () => ipcRenderer.invoke('update:cancel'),
  openUpdateLog: () => ipcRenderer.invoke('update:open-log'),
  onUpdateStatus: (handler: (status: UpdateStatus) => void): (() => void) => {
    const listener = (_e: unknown, status: UpdateStatus) => handler(status);
    ipcRenderer.on('update:status', listener);
    return () => {
      ipcRenderer.removeListener('update:status', listener);
    };
  },

  /** 戻り値は購読解除。useEffect のクリーンアップにそのまま渡せるよう void を返す。 */
  onRunEvent: (handler: (event: unknown) => void): (() => void) => {
    const listener = (_e: unknown, event: unknown) => handler(event);
    ipcRenderer.on('run:event', listener);
    return () => {
      ipcRenderer.removeListener('run:event', listener);
    };
  },
};

contextBridge.exposeInMainWorld('echo', api);

export type AppMenuNode = {
  id: string;
  type: 'normal' | 'separator' | 'checkbox' | 'radio' | 'submenu';
  label: string;
  enabled: boolean;
  checked: boolean;
  accelerator?: string;
  submenu?: AppMenuNode[];
};

export type EchoApi = typeof api;
