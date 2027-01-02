// 性能の約束の見張り（GNOSIS_ECHO_PERF=1 のときだけ。起動の途中の詰まりも測るので一番先に）
import './app/perf-probe';
import { forgeNetFor } from './git-net';
// 言語を先に決める（core の文は読み込んだときの言語で決まり、子のランナー・CLI も同じ言語にする）
import { systemLanguages } from './app/lang-boot';
import './app/session-keychain';
import { TargetIcons, confirmedIconOrigin, fetchTargetIcon, localTargetIcon } from './app/target-icons';
import { cleanTargetLook, type TargetLook } from './app/target-look';
import { registerReviewIpc } from './review/ipc';
import { RemoteWatch } from './app/remote-watch';
import { AutoCatchUp } from './app/auto-catch-up';
import { CommitWatch } from './review/commit-watch';
import { AwayWatch, shownCount } from './review/away-watch';
import { BackgroundReview, BackgroundTabs, BackgroundTests, backgroundAccount } from './review/background';
import { commitsBetween, readCommitReview } from './review/commit-source';
import { readChangeAuto, samePath as sameChangePath, writeChangeAuto, type ChangeAuto, type ChangeAutoKind, type ReviewChangeView } from './review/changes';
import { reviewLabel } from './review/state';
import { readReleaseFlow, selectReleaseCandidate } from './review/flow';
import { readReviewRange as readRangeFromGit } from './review/range';
import { startReviewRange } from './review/store';
import { reviewActionProblem } from './review/action-policy';
import { pinnedTabUsable } from './review/tab-binding';
import { reviewContext } from './review/context';
import { actOnProjectTask, createProjectTask, listProjectTasks, setForgeFixture } from './review/source';
import { parseNewTask, parseTaskAction, taskBoardUrl, type TaskItem } from './review/tasks';
import { reviewImpactContext, impactPath } from './review/impact';
import { waitForLook } from './review/look-login';
import { accountOfVisibleTab } from './review/visible-account';
import { FocusHold } from './browser/focus-hold';
import { isHumanOnlyTab } from './browser/human-only-tabs';
import { reviewTestResults } from './review/test-results';
import { parseReviewPr } from './review/github';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { BrowserWindow, ClipboardItem, Menu, MenuItem, app, clipboard, dialog, ipcMain, nativeImage, nativeTheme, net, powerMonitor, powerSaveBlocker, safeStorage, screen, shell, webContents, type WebContents } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import {
  currentLang as coreLang,
  startPageUrl,
  FAILURE_CATEGORY_LABEL,
  Account,
  DEFAULT_ACCOUNT,
  FILE_KIND_LABEL,
  extractFileText,
  COMMON_ACCOUNT,
  fileIn,
  fileOrTagIn,
  listFileTags,
  readFileTag,
  untrackFile,
  fileUses,
  forgetSecret,
  Inbox,
  readInbox,
  listSecrets,
  registeredSecretNames,
  keychainStore,
  type CiBox,
  registerSecret,
  setSecretPages,
  secretOrigins,
  setSecretOrigins,
  renameSecret,
  type SecretRow,
  importFileInto,
  placeFileInto,
  imageType,
  isAgentCheckRun,
  latestTestRun,
  listFilesIn,
  receivedDir,
  renameProjectFile,
  type FileKind,
  DEFAULT_RUNS_QUOTA_MB,
  takeCliTargets,
  Project,
  ProjectConfig,
  Reference,
  allConnectionStatuses,
  type ConnectionStatus,
  clearConnectionToken,
  fetchDriveFile,
  fetchRemoteDoc,
  hasSecret,
  keyringAvailable,
  ensureGitRepo,
  gitAbort,
  gitCommit,
  gitCommitFileDiff,
  gitContinue,
  gitDiffFile,
  gitDiscard,
  catchUp,
  appBusyOf,
  fileSwapRefusal,
  catchUpState,
  otherBranchTests,
  type BranchTest,
  catchUpTips,
  fetchForCatchUp,
  type CatchUpView,
  findRepoRoot,
  gitFreeBranchName,
  gitPublishFiles,
  gitPullRequestUrl,
  gitLog,
  gitPull,
  gitPullRequest,
  gitPush,
  gitShowCommit,
  gitStage,
  gitStatus,
  gitSync,
  gitUndoCommit,
  gitUnstage,
  listDriveFiles,
  loadOrCreateIdentity,
  listChecks,
  emptyStorageState,
  readStorageState,
  writeStorageState,
  forgetSavedLogin,
  listMailCodeLinks,
  removeMailCodeLink,
  loginKeychain,
  savedLoginInfo,
  loginAutoOf,
  passkeyInfos,
  passkeysPath,
  readPasskeys,
  removePasskey,
  withPasskeys,
  type PasskeyInfo,
  commonLoginPath,
  commonLoginsDir,
  listCommonLogins,
  setLoginAuto,
  addAuthenticator,
  authenticatorName,
  authenticatorsFile,
  listAuthenticators,
  migrateLoginTotp,
  readAuthenticator,
  removeAuthenticator,
  sameIdentity,
  sameTotpKey,
  totpUserOf,
  parseTotp,
  toOrigin,
  type SavedLoginInfo,
  mbToBytes,
  saveIdentity,
  measureRuns,
  initProject,
  initRepoProject,
  isProjectDir,
  openProjectWithEvidence,
  pruneRuns,
  referenceService,
  requireBaseUrl,
  requireRunnable,
  isAppTarget,
  androidTools,
  NO_APP_BROWSER,
  type ProjectTarget,
  resolveOpenTarget,
  isElectronAppDir,
  electronTargetFor,
  adaptStarterTestForApp,
  listReferences,
  allowRefDir,
  sessionKeys,
  setConnectionToken,
  signInGithub,
  cancelGithubSignIn,
  GITHUB_DEVICE_PAGE,
  signInGoogleDrive,
  signOutGoogleDrive,
  cancelGoogleSignIn,
  googleLogin,
  googleOAuthConfig,
  driveFileNames,
  syncReference,
  connectionStatus,
  testConnection,
  toCountBucket,
  toDurationBucket,
  type ConnectionService,
  type LoginInput,
  type Step,
  type TelemetrySettings,
  ORIGIN_NOT_CONFIRMED,
  legalUrl,
  attachDirFor,
  listRepoProjects,
  attachRepo,
  importRepo,
  listRemoteRepos,
  originOf,
  readOnboarding,
  SURVEY_URL,
  type RecommendedSetup,
  localNotesDir,
  listNotes,
  addNote,
  confirmNote,
  shareNote,
  deleteNote,
  runsAlone,
  cronPreview,
  projectKeyOf,
  type RunTrigger,
  serveControl,
  type ControlLink,
  type ControlLoginLinkRequest,
  type ControlRunLinkRequest,
  type RunnerEvent,
  type ControlBookmarkChange,
  type ControlChange,
  type ControlReply,
  CONTROL_AI_ACTIONS,
  CONTROL_ACCOUNT_ACTIONS,
  CONTROL_AUTHENTICATOR_ACTIONS,
  CONTROL_MEASURES,
  CONTROL_SYNC_ACTIONS,
  CONTROL_SYNC_SECRETS,
  CONTROL_VAULT_STEPS,
  CONTROL_UPDATE_ACTIONS,
  type ControlTotpResult,
  type ControlPasskey,
  type ControlRequest,
  type ControlTab,
  resolveControlTab,
  repoIdentitySync,
} from '@gnosis-echo/core';
import {
  addHand,
  casesToImport,
  findHand,
  deleteTestGraph,
  graphHasTask,
  listTestGraphs,
  normalizeTag,
  hasAllTags,
  tagsOf,
  loadModel,
  modelDir,
  planHand,
  planTest,
  setTestTags,
  addTaskTest,
  setTestDevices,
  tagRunLabel,
  readTestGraph,
  confirmInsight,
  updateHand,
  writeScreen,
  parseRunItemKey,
  runDevices,
  runItemKey,
  DEVICE_IDS,
  type CaseResult,
  type Device,
  type TestPlan,
  listNetConnections,
  removeNetConnection,
  saveNetConnection,
  stopNetRelay,
} from '@gnosis-echo/core';
import { RunBook } from './run/run-book';
import { detemplate, fixSeedForTest } from './jobs/fix-seed';
import { linkTargetOf } from './run/link-target';
import { CliWaits, loginWaitText, watchCliLogin } from './run/cli-waits';
import { RunController, untilStarted, type ControllerEvent, type RunCase, type RunTabProvider } from './run/run-controller';
import { isTabBridgeEvent, tabBridge } from './run/tab-bridge';
import { judgeProgress } from '@gnosis-echo/ai';
import { judgeCheck } from '@gnosis-echo/ai';
import { TaskAgents, type TaskPrompt } from '@gnosis-echo/core';
import { diagnoseFailure, resolveDiagnosis } from '@gnosis-echo/ai';
import { secretOnShot } from './browser/totp-qr';
import { SqliteRunRecorder } from './run/record-writer';
import { Scheduler, nextFireOf, resolveTarget, scheduleBy, scheduleSelection, scheduleStorage, testsWithTags, type Schedule, type ScheduleBy, type ScheduleOutcome, type ScheduleTest } from './run/scheduler';
import { pickDriveFiles } from './app/drive-picker.ts';
import { inPromptedFolder, shortenHome } from './app/display-path';
import { isWebUrl, openFolderSafely } from './app/safe-open';
import { repoFetch } from './app/repo-fetch';
import { removeTarget } from './app/remove-target';
import { closeTarget } from './app/close-target';
import { appLaunchConfirmed, appPrepareConfirmed, confirmAppLaunchSaved, confirmAppPrepareSaved } from './run/app-launch';
import { AppWindows } from './app/app-windows';
import { AppPageLink } from './app/app-page';
import { AndroidWindows } from './app/android-windows';
import type { MirrorInput } from './app/app-mirror';
import { isThemeSetting, usesDark, windowColors, type ThemeSetting } from './app/theme';
import { isLanguageSetting, resolveLang, type Lang, type LanguageSetting } from './app/language';
import { browserRows, targetContextRows, newTabRows, type BrowserChoice, type BrowserRow } from './browser/target-menu.ts';
import { collapseSameRepo, inTempDir, originOfRepoDir, sameRepoKey } from './browser/target-list.ts';
import { t, tc } from './i18n.ts';
import { authorizeMailAccess, DEFAULT_ECHO_SERVER, fetchMailAccess, fetchEchoMail, readEchoMail, setEchoMailReader, echoMailInbox, echoMailGrants, MailAccessError, setMailAuthorizer, listMailWorkspaces, fetchMailWorkspaces, setMailWorkspaceLister, mailAccessReason, mailOAuth, mailDestination, MailDestinationError, addAccount, inboxPreview, inboxSecretName, localeOf, redactNetDetail, redactNetUrl, redactStorage, removeAccount, removeInbox, saveInbox, updateAccount } from '@gnosis-echo/core';
import { readTrace, readTraceImage } from './jobs/agent-trace';
import { runAgentJob } from './jobs/agent-job';
import { LiveConsults } from './jobs/live-consults';
import {
  NO_AI_CONNECTION,
  USAGE_PAGES,
  connectionsView,
  historyFormat,
  createProvider,
  connectionOrder,
  moveConnection,
  FallbackProvider,
  listModels,
  withModel,
  defaultConnection,
  listClaudeModels,
  deleteConnection,
  migrateAiSettings,
  resolveDraft,
  editDraft,
  saveConnection,
  setDefaultConnection,
  type AiConnection,
  type AiConnectionDraft,
  answerEcho,
  pickDefault,
  readEchoAi,
  reconcileEcho,
  type EchoAiSettings,
} from '@gnosis-echo/ai';
import { hasPlainKey, isSealedKey, openAiKey, sealAiKey, sealConnections, type KeyCrypt } from '@gnosis-echo/ai';
import { pingProvider, type AiProvider } from '@gnosis-echo/ai';
import { ChatGptPlan } from '@gnosis-echo/ai';
import { clearResultPlace, connectResults, disconnectResults, parseResultKey, parseResultPlace, resultPlaceText, resultsStatus, setResultPhotos, type ResultsStatus } from '@gnosis-echo/core';
import type { ResultsView } from '../preload/index.ts';
import type { GitTrackView } from '@gnosis-echo/core';
import { AiMeter } from './review/ai-meter';
import { AiUsageLog } from './ai/ai-usage';
import { clearResume } from './jobs/job-resume';
import type { AiAttachment } from '@gnosis-echo/ai';
import { configureSystemPrompts, deleteOverride, overridesDir, promptsView, systemPrompt, writeOverride, type PromptLayer } from '@gnosis-echo/ai';
import { ChatController } from './chat/chat-controller';
import { parseSeeing } from './chat/chat-seeing';
import { taskOf } from './chat/agent-tasks';
import { migrateChatsToCommon } from './chat/chat-store';
import { tightenPrivateTree } from './chat/private-files';
import { allowsGoogleData } from './ai/ai-send-guard';
import { JobRunner, type DesignOutcome, type JobContext } from './jobs/job-runner';
import { newJob } from './jobs/job-store';
import { isActive, type Job, type JobAnswer } from './jobs/job-types';
import { listenTouch } from './browser/ai-pointer';
import { aiBrowsers, type AiBrowserHandle, type AiBrowserKind, type AiBrowserView } from './browser/ai-browsers';
import { ExploreSession } from './browser/explore-session';
import { MapController } from './map/map-controller';
import type { ChatAnswer, ChatView, SessionTreeTarget } from './chat/chat-types';
import { registerCiHost } from './ci/ci-host';
import { echoCliIn } from './app/echo-cli-run';
import { chatBusy } from './chat/chat-busy';
import { personAsker, screenCaller, screenLater } from './app/echo-screen-run';
import { ensureDevBrowsers, resolvePlaywrightCli, resolveRunnerEntry, runnerEnv, setUserTrackers } from './browser/runner-path';
import { LoginTurns, type LoginRef } from './browser/browser-login';
import { CLI_TAB_GROUP, VERIFY_KINDS, authenticatorCodes, clearTotpCache, sessionHostsForSync, setPageAiBusy, type BrowserHost, type BrowserOpenArgs, type BrowserState, type ReviewTabMark, type VerifyKind } from './browser/browser-host';
import { installNetProxyLogin, netRelay } from './browser/net-relays';
import type { ReviewEnvironment, ReviewMarkPr, ReviewRun } from './review/types';
import type { ActionTarget, DriveStep, PageView } from './browser/page-driver';
import { pageStepsProblem, runPageSteps, type PageActResult, type PageStep, type PageStepResult } from './browser/page-steps';
import { tabTaken } from './browser/tab-taken';
import { PageAiViews, TabTurns, type PageAiView } from './browser/tab-turns';
import { ChatTabs, ChatTarget, chatTabList, chatTabUrl } from './browser/chat-tab';
import { BrowserPanes, type PaneId } from './browser/browser-panes';
import { launchRestore } from './browser/launch-restore';
import { DevToolsDock } from './browser/devtools-dock';
import { passkeyCodec } from './browser/passkey-guard';
import { sessionStatePath } from './browser/session-state-path';
import { initSessionLog, sessionLog } from './browser/session-log';
import { DEFAULT_TAB_IDLE_HOURS, identityKey, type SessionPane } from './browser/browser-pane';
import { HistoryReflector } from './map/map-reflect';
import { NetInsightWriter, type NetObservation } from './map/net-insights';
import { NetRuleBook } from './browser/net-rule-book';
import { appBuildMissing, callerLabel, cleanCaller, resolveAppCwd, useMemoryKeyring } from '@gnosis-echo/core';
import { applySharedLoginChange, sharedCookies, carrySitesFor, carrySitesFrom, normalizeCarrySite, claimFreshStash, tidyKeptAccounts, dropKeptAccount, forgetFreshStash, readSavedLogin, freshSessionIdOf, keptStashIds, unkeepAllAccounts, listKeptAccounts, SUPPORT_EMAIL, asTrackerMode, resolveTrackers, type TestBrowser, type TrackerMode, type TrackerSettings, freshSessionPath, newFreshSessionId, pruneFreshSessions, prepareSessionKey, sealStoredSessions, sessionKeyState, NETWORK_PRESETS, addBookmark, COMMON_START_URL, DEFAULT_COMMON_ID, migrateCommonSessions, bookmarkIconPath, updateBookmark, commonSessionPath, bookmarksDir, defaultReportTitle, deviceLabel, listBookmarks, readBrowserLayout, readCommonLayout, withCommonLayout, writeCommonLayout, removeBookmark, writeBrowserLayout, addBookmarkFolder, bookmarkOrder, bookmarkTree, changeBookmarks, listBookmarkFolders, moveBookmark, removeBookmarkFolder, renameBookmarkFolder, setBookmarkIcon, gitIssueOptions, gitIssueRemoteUrl, canChooseIssueRepo, chooseIssueRepo, gitCreateIssue, forgeKindOf, maskSecrets, remoteWebUrl, type Conditions, type DataFlavor, describeRule, formatBytes, formatDuration, timingMs, historyDir, isDevice, issueUrl, readHistory, reportSteps, writeLocalTarget, type BrowserLog, type HistoryEntry, type Report, type ReportStep } from '@gnosis-echo/core';
import { readOtherTargetLayouts, writeOtherTargetLayouts } from '@gnosis-echo/core';
import { Updater } from './app/updater';
import { restorableState, type WindowState } from './app/window-state';
import { isPipPopout, isSidePopout, popoutRect } from './app/side-popout';
import { isOverKind, isOverWindow, overKindOf, readOverRect, type OverRect } from './app/over-name';
import { dropOverViews, focusOver, openOverView, rescaleOverViews, setOverFront, setOverRect } from './app/over-views';
import { displayKey, stepUiZoom, withZoom, zoomFor, type UiZooms } from './app/ui-zoom';
import { SourceUpdater } from './app/source-updater';
import { shortCommit, sourceOrigin, type BuildInfo } from './app/source-policy';
import { channelMenuChoices, updateChannel, type AppUpdater, type UpdateChannel } from './app/update-policy';
import { cliStatus, installCli, uninstallCli } from './app/cli-install';
import { initTelemetry, setCrashReports, setTelemetryOptIn, telemetryView, track } from './app/telemetry';
import { Onboarding } from './app/onboarding';
import { withAvatarData } from './app/avatars';
import type { IssueFields, SurveyAnswers, SurveyPayload } from '@gnosis-echo/core';
import { AUTH_SCHEME, AuthService, type AuthConfig } from './app/auth';
import { AppLinkInbox, parseAppLink } from './app/app-link';
import { isSetupPage, linkFromPage, setupScript } from './app/setup-page';
import { WorkspaceService } from './app/workspaces';
import { BillingService } from './app/billing';
import { AccountSync, NAME_MAX, SYNCED_SETTINGS, SyncClient } from './app/account-sync';
import { kindsToForget, ownerSignedOut, syncAccount } from './app/owner-signout';
import { MobileLink, type MobileCallContext, type MobileTotp } from './app/mobile-link';
import { MobileWork, type FailedTests } from './app/mobile-work';
import { mobileCallId, type MobileCallSource } from './app/mobile-calls';
import { answerBeforePerson, syncStatusForControl, VAULT_STEPS_NEED_PERSON, type Confirm } from './app/sync-control';
import { Vault, type CiKinds, type SecretSource, type VaultAction } from './app/vault';
import { aiSecretSource } from './ai/ai-sync';
import { loginSecretSources, secretSelection } from './browser/login-sync';
import { passkeySecretSource } from './browser/passkey-sync';
import { applySessionState, invalidateSessionState, sessionSecretSource, withSessionState } from './browser/session-sync';
import { diagnosticsBundle, exportDiagnostics, revealCrashDumps, sendCrashReports, startCrashCapture } from './app/crash';
import { RunPresence, type NotificationSettings } from './run/presence';
import { UrlSuggest } from './browser/url-suggest';
import releaseIcon from '../../build/icon.png?asset';
import releaseMacIcon from '../../build/icon-mac.png?asset';
import devIcon from '../../build/dev/icon.png?asset';
import devMacIcon from '../../build/dev/icon-mac.png?asset';
import { appDisplayName, configureAppName, isDevEdition, needsMockKeychain } from './app/app-name';
import { repairShortcuts, shortcutPaths, WINDOWS_APP_ID } from './app/windows-shortcuts';
import { runCode, sweepCodeRuns } from './code/code-runs';

// 開発起動と入れた開発版は白黒のアイコンと gnosis-echo-dev の名前にして、入れてある配布版と並んでも見分けられるようにする。
const devEdition = isDevEdition(app);
const appIcon = app.isPackaged && !devEdition ? releaseIcon : devIcon;
const macIcon = app.isPackaged ? releaseMacIcon : devMacIcon;
configureAppName(app);
// 使い捨ての HOME で起こした開発版は、どう起こされてもキーチェーンの窓を人の画面に出さない（ready より前に決める）
if (needsMockKeychain(app.isPackaged, process.platform, os.homedir(), os.userInfo().homedir)) app.commandLine.appendSwitch('use-mock-keychain');

// 自動の起動（性能の測定・echo で echo を試す）は、人の作業の前に割り込まないよう裏で開く。配布版では効かない
// echo の「アプリ」の中で開かれたとき（GNOSIS_ECHO_IN_ECHO）は、窓の見せ隠しを外側の echo のフック（app-hook）がするので、自分では隠れない
const backgroundWindow = !app.isPackaged && process.argv.includes('--background-window') && process.env.GNOSIS_ECHO_IN_ECHO !== '1';
// 自動の起動で開くプロジェクト（--open-project=<フォルダ>。開発起動だけ。echo-test/desktop が、手元に変更のある使い捨てのリポジトリを開かせる）。
// フォルダ選択はネイティブのダイアログでテストから触れないので、起動の引数で指す。相対パスはアプリのフォルダから
const openProjectArg = !app.isPackaged ? process.argv.find((a) => a.startsWith('--open-project='))?.slice('--open-project='.length) : undefined;
// 開発起動の --window-menu は、mac でも Windows / Linux と同じ ☰ のメニューをヘッダーに出す（echo-test/desktop をどの OS でも同じ手で回すため）。配布版では効かない
const windowMenuArg = !app.isPackaged && process.argv.includes('--window-menu');
// 開発起動の --memory-keyring は、キーチェーンの代わりにメモリを使う（echo-test/desktop が、試験のログインと認証アプリの鍵を開発者の PC のキーチェーンへ書かないため）。配布版では効かない
if (!app.isPackaged && process.argv.includes('--memory-keyring')) useMemoryKeyring();
// 開発起動の --forge-fixture=<ファイル> は、タスクの読み取りを偽の GitHub の応答で返す（echo-test/desktop のテスト先は origin が手元にあるため #1491）。配布版では効かない
{
  const forge = !app.isPackaged ? process.argv.find((a) => a.startsWith('--forge-fixture='))?.slice('--forge-fixture='.length) : undefined;
  if (forge) setForgeFixture(path.resolve(forge));
}
// mac は描画の少し後に OS 側でアプリごと前に来る（こちらの focus 呼び出しは無い）。Dock に出さず、前に来たらすぐ隠して元のアプリへ返す
if (backgroundWindow && process.platform === 'darwin') {
  app.setActivationPolicy('accessory');
  app.on('did-become-active', () => app.hide());
}

// Chromium 側の送信系（キャスト探索）は使わないので切る。
// 利用状況の送信は同意制（./telemetry）。同意が無ければ何も送らない。
app.commandLine.appendSwitch('disable-features', 'MediaRouter');

// クラッシュダンプは端末内に保存するだけ（どこにも送らない）。ready より前に始める。
startCrashCapture();

let win: BrowserWindow | null = null;
/** 右の欄の別窓（元の窓から開いたもの。⌘W はこれに焦点があればその窓を閉じる） */
const sidePopouts = new Set<BrowserWindow>();

// ---- 設定 ----
/** 新しいセッションの一時の置き場を、書かれないまま残しておく日数 */
const FRESH_SESSION_KEEP_DAYS = 30;

// VS Code と同じモデル: 1ウィンドウ=1プロジェクト（フォルダ）。
// 開いているプロジェクトの絶対パスと、最近開いたプロジェクトの一覧を持つ。

type Settings = EchoAiSettings & {
  /** API キーの暗号化を断られた・使えなかった版。その版では聞き直さない */
  aiKeySealSkippedFor?: string;
  currentProject?: string;
  recent?: string[];
  /** 開いたことのあるテスト先の名前と URL。人が開くまで読まないフォルダの行に出す */
  targetInfo?: Record<string, { name: string; baseUrl: string; key: string }>;
  /** テスト先のアイコンの見た目（画像の差し替え・色・文字の帯 #1470）。テスト先の鍵ごと。この PC の設定（同期しない） */
  targetLooks?: Record<string, TargetLook>;
  /** git の追跡を切ったテスト先（鍵。この PC だけ） */
  trackOff?: string[];
  /** 席を外している間も、自動の AI の確認を始める（既定は始めない） */
  aiWhileAway?: boolean;
  /**
   * ウィンドウの左の欄に並べるテスト先（並べた順）。開いたら足し、人が外すまで残す（最近のように 10 件で落とさない）。
   * 未設定のときは最近の一覧から始める
   */
  targets?: string[];
  /** 起動時・定期の更新確認をするか。未設定は true（外部通信を絞る環境ではメニューから切る） */
  autoUpdateCheck?: boolean;
  /** 先行版（rc）を受け取るか。'rc' のときだけ。この PC の設定（同期しない。docs/release.md「毎日の版出し」） */
  updateChannel?: UpdateChannel;
  /** 最後に更新を確認した時刻（ms）。起動を繰り返しても確認が連発しないように */
  lastUpdateCheckAt?: number;
  /** 利用状況の送信への同意と匿名 ID。 */
  telemetry?: TelemetrySettings;
  /** OS 通知（対応待ち・終了・音）。この PC の設定。 */
  notifications?: Partial<NotificationSettings>;
  /**
   * 実行記録（runs/）の保存上限（MB、プロジェクトごと）。実行が終わるたびに超えていれば古いランから消す。
   * 未設定は DEFAULT_RUNS_QUOTA_MB、0 は消さない。ディスクの事情は PC ごとなので、プロジェクトには入れない。
   */
  runsQuotaMB?: number;
  /** ぜんぶ実行で同時に走らせるテストの数（既定 3。1 で直列） */
  runConcurrency?: number;
  /** テストを走らせるブラウザ。account = アカウントのブラウザ（既定）/ fresh = テストごとに新しいブラウザで、同じログイン情報でログインする */
  testBrowser?: TestBrowser;
  /** 使われていないタブを閉じるまでの時間（時間。未設定は DEFAULT_TAB_IDLE_HOURS、0 は閉じない）。この PC の設定 */
  tabIdleHours?: number;
  /** 計測・広告の送信（この PC の既定。未設定は止める）。プロジェクトの trackers.mode があればそちらが勝つ */
  trackers?: TrackerMode;
  /**
   * 走っている実行の頼まれた中身と、終わったテスト。実行が終われば消す。残っていれば、実行の途中で echo が止まった
   * （更新・終了）ので、次にそのプロジェクトを開いたとき終わっていないテストを流し直す
   */
  pendingRun?: PendingRun;
  /**
   * 手で始めた探検。終われば消す。残っていれば途中で echo が止まったので、次にそのプロジェクトを開いたとき探検し直す
   * （自動の探検は、探検した記録が無ければ開いたときにまた走る）
   */
  pendingExplore?: { project: string; accountId: string };
  /** アプリ内の定期実行（この PC の設定。プロジェクトの鍵ごと） */
  schedules?: Schedule[];
  /** タグ指定は旧版が「ぜんぶ」と読まないよう、別の欄に保存する */
  tagSchedules?: Schedule[];
  /** prompts/ の上書きを使うと決めたプロジェクトの鍵（プロジェクトは信頼できない入力なので、決めるまで当てない） */
  promptProjects?: string[];
  /** メインウィンドウの位置・大きさ・最大化。次の起動（更新の再起動も）で戻す */
  windowState?: WindowState;
  /** 画面の言語。未設定・'system' は OS に合わせる */
  language?: LanguageSetting;
  /** 画面の配色。未設定・'system' は OS に合わせる。この PC の設定（端末ごとに画面も部屋も違うので共有しない） */
  theme?: ThemeSetting;
  /** echo の画面の拡大率（ディスプレイごと。覚えていなければ 1）。この PC の設定 */
  uiZooms?: UiZooms;
  /** サインイン中、設定とお気に入りを同じアカウントの端末と共有するか（未設定は true）。この PC の設定 */
  sync?: boolean;
  /** 秘密のうち、同じアカウントの端末とサーバーに読めない形で共有するもの（ai は未設定なら共有しない。ほかは未設定なら共有する = secretSelection）。この PC の設定 */
  syncSecrets?: { ai?: boolean; logins?: boolean; totp?: boolean; sessions?: boolean; passkeys?: boolean };
  /** 共通のログインのサイト（未設定は既定の一覧。空にすれば共通にしない。鍵の名前は前の「持ち込む」のまま） */
  carrySites?: string[];
  /** 今のワークスペース（Clerk の Organization の id、#577）。所属から外れていれば最初の 1 つを使う。この PC の設定 */
  workspace?: string;
};

/** all = ぜんぶ、one = 操作 1 件、test = テスト 1 本、set = 選んだテスト、tag = タグに合うテスト（caseId はタグの並び、AND） */
type RunMode = 'all' | 'one' | 'test' | 'set' | 'tag';
/** アプリを終えている途中（更新の再起動も）。止まったものの控えを消さない */
let quitting = false;
type PendingRun = { project: string; mode: RunMode; caseId?: string | string[]; done: string[]; trigger?: RunTrigger };

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');

/** いまの画面の言語。起動の最初（./app/lang-boot）に設定 → 言語（無ければ OS）から決まり、変えるまで変わらない */
const currentLang = (): Lang => coreLang();

/** あなたの名前を変える（同じアカウントの端末へも送る）。この PC の名前は共有しない */
function saveMyName(name: string): void {
  if (name.trim().length > NAME_MAX) throw new Error(t('名前は {max} 文字までです', { max: NAME_MAX }));
  saveIdentity(app.getPath('userData'), { name });
  accountSync?.soon();
}

function readSettings(): Settings {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) as Settings;
  } catch {
    return {};
  }
}

function writeSettings(patch: Settings): void {
  writeSettingsFile(patch);
  // 共有する設定を変えたら、同じアカウントの端末へ送る（AI の接続は共有すると決めたときだけ）
  const secret = readSettings().syncSecrets?.ai ? ['aiConnections', 'aiDefaultConnection'] : [];
  if (Object.keys(patch).some((k) => (SYNCED_SETTINGS as readonly string[]).includes(k) || secret.includes(k))) accountSync?.soon();
}

/** 書くだけ（別の端末から届いた設定を当てるときも、これで書く） */
function writeSettingsFile(patch: Settings): void {
  const next = { ...readSettings(), ...patch };
  const text = JSON.stringify(next, null, 2);
  // 暗号化が使えない環境では API キーが平文で残るので、最初から 0600 の一時ファイルに書いて置き換える（書きかけでも壊れない）
  const tmp = `${settingsPath()}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, settingsPath());
  } catch (e) {
    // 空き不足・Windows で掴まれているときなど。今の設定はそのまま残し、失敗として返す
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** 設定とお気に入りの共有（サインインの後ろで作る） */
let accountSync: AccountSync | undefined;

/** 実行記録の保存上限（MB）。壊れた値は既定に戻す。 */
/**
 * 同時に走らせるテストの数（1〜8）。既定は 1。並列はベータ: 同じアカウントのテストは保存した 1 つのログイン
 *（サーバー側のセッション）を共有するので、テナント切り替えのようにセッションを書き換える対象では互いを壊す。
 * ブラウザ 1 つで 300〜500MB 使うので上げすぎない
 */
function runConcurrency(): number {
  const v = Number(readSettings().runConcurrency ?? 1);
  return Number.isFinite(v) ? Math.min(8, Math.max(1, Math.round(v))) : 1;
}

/** 使われていないタブを閉じるまでの時間（時間、0 = 閉じない）。壊れた値は既定に戻す */
function tabIdleHours(): number {
  const v = Number(readSettings().tabIdleHours ?? DEFAULT_TAB_IDLE_HOURS);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_TAB_IDLE_HOURS;
}

/** ユーザー設定の計測・広告の送信 */
function userTrackers(): TrackerMode {
  return asTrackerMode(readSettings().trackers);
}

/** そのブラウザに当てる計測・広告の送信の扱い（共通のセッションはプロジェクトの外なので、ユーザー設定だけ） */
function trackersFor(a: { common?: boolean; projectRoot: string }): TrackerSettings {
  let project: ProjectConfig['trackers'] | undefined;
  try {
    project = a.common ? undefined : new Project(a.projectRoot).readConfig().trackers;
  } catch {
    // 読めなければユーザー設定
  }
  return resolveTrackers(project, userTrackers());
}

/** 開いたままのブラウザにもその場で効かせる */
function applyTrackers(): void {
  setUserTrackers(userTrackers());
  for (const h of panes.everyHost()) h.updateTrackers(trackersFor);
}

/** この起動で OS の鍵を使えたか。使えた後はキーチェーンの確認が出ない */
let osCryptOpened = false;
/** OS の鍵での暗号化（Electron の safeStorage）。使えなければ null */
const osCrypt: KeyCrypt = {
  encrypt: (plain) => {
    if (!safeStorage.isEncryptionAvailable()) return null;
    const data = safeStorage.encryptString(plain);
    osCryptOpened = true;
    return data;
  },
  decrypt: (data) => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const plain = safeStorage.decryptString(data);
      osCryptOpened = true;
      return plain;
    } catch {
      return null;
    }
  },
};

/** API キーの暗号化を断られた・使えなかったことを残す。その版ではもう聞かない */
function skipAiKeySeal(): void {
  sessionLog('ai-key not encrypted (safeStorage unavailable or refused)');
  writeSettings({ aiKeySealSkippedFor: app.getVersion() });
}

/** 暗号化を試してよいか。開発起動はキーチェーンの確認で止まらないよう封をしない（userData も配布版と別） */
const mayTrySeal = () => app.isPackaged && readSettings().aiKeySealSkippedFor !== app.getVersion();

/** 保存する API キーの形 */
function storedAiKey(plain: string): string {
  if (!plain || isSealedKey(plain) || !mayTrySeal()) return plain;
  const stored = sealAiKey(plain, osCrypt);
  if (stored === plain) skipAiKeySeal();
  return stored;
}

/**
 * 平文で残っている API キーに封をする。キーチェーンの確認で本体が止まりうるので、起動時や無人の実行ではなく、
 * 人が AI を使い始めるとき（会話の送信・接続の試験と保存）に呼ぶ
 */
function sealPlainAiKeys(): void {
  const s = readSettings();
  if (!hasPlainKey(s.aiConnections) || !mayTrySeal()) return;
  const sealed = sealConnections(s.aiConnections, osCrypt);
  if (sealed) writeSettings({ aiConnections: sealed });
  if (hasPlainKey(sealed ?? s.aiConnections)) skipAiKeySeal();
}

/** ChatGPT のプランのログイン（AI の接続の「ChatGPT プラン」） */
const chatgptPlan = new ChatGptPlan({
  dir: path.join(app.getPath('userData'), 'chatgpt-plan'),
  ...osCrypt,
  openExternal: (url) => shell.openExternal(url),
  // 会社のプロキシ（PAC）を通すため Node の fetch ではなく Electron の net を使う
  fetch: (url, init) => net.fetch(url, init),
});
/** AI を使った量（設定 → AI の接続 に今日・7 日・今月を出す） */
const aiUsage = new AiUsageLog(path.join(app.getPath('userData'), 'ai-usage'));
/** 変更の AI の確認 1 件ごとの量（左上の「git の追跡」に出す） */
const reviewMeter = new AiMeter();
/** OS のプロキシ設定（PAC）に乗る fetch */
const systemFetch = ((url: string | URL | Request, init?: RequestInit) => net.fetch(url instanceof URL ? url.href : url, init)) as typeof fetch;
const providerDeps = {
  crypt: osCrypt,
  planToken: (credential: string) => chatgptPlan.accessToken(credential),
  // Bedrock・Vertex AI。会社の出口の IP に絞ったキーが使えるよう、会社のプロキシ（PAC）を通す
  fetch: systemFetch,
  // echo のサーバーの AI（#1397）。トークンは呼ぶたびに読む。こちらもプロキシを通す
  echo: { server: () => echoServerUrl(), token: () => auth.accessToken(), fetch: systemFetch },
  onUsage: (connection: string, model: string, u: { input: number; output: number; cacheRead?: number; cacheWrite?: number }) => { aiUsage.record(connection, model, u); reviewMeter.add(u); },
};

/** ChatGPT のログイン情報を取り消して消す（ほかの接続がまだ使っていれば残す） */
async function removePlanCredential(credential: string): Promise<void> {
  if ((readSettings().aiConnections ?? []).some((c) => c.credential === credential)) return;
  await chatgptPlan.remove(credential).catch(() => {});
}

// ---- 同期・秘密の共有・認証アプリの鍵。画面の IPC と CLI の app sync / app authenticators が同じ処理を通る ----

function setSyncEnabledNow(on: boolean) {
  writeSettingsFile({ sync: on });
  void (on ? accountSync?.enable() : accountSync?.sync());
  return accountSync?.status() ?? null;
}
const SYNC_SECRET_KINDS = ['ai', 'logins', 'totp', 'sessions', 'passkeys'] as const;
async function setSyncSecretNow(kind: unknown, on: boolean) {
  if (!(SYNC_SECRET_KINDS as readonly unknown[]).includes(kind)) return accountSync?.status() ?? null;
  writeSettingsFile({ syncSecrets: { ...(readSettings().syncSecrets ?? {}), [kind as string]: on } });
  await accountSync?.sync();
  return accountSync?.status() ?? null;
}
/** 画面（と CLI）から頼める秘密の共有の操作か。CI の鍵は別の口 */
function isVaultAction(a: unknown): a is VaultAction {
  const v = a as VaultAction;
  return Boolean(
    v &&
      typeof v === 'object' &&
      (((v.type === 'start' || v.type === 'revoke') && typeof v.id === 'string') ||
        (v.type === 'approve' && typeof v.id === 'string' && typeof v.pub === 'string') ||
        (v.type === 'deny' && typeof v.id === 'string' && typeof v.commit === 'string') ||
        (v.type === 'confirm' && typeof v.ok === 'boolean') ||
        v.type === 'reset' ||
        v.type === 'rebuild'),
  );
}

// 認証アプリの鍵（サイト × ログイン ID で 1 か所。どのブラウザからでも使う）。値は返さない。変えたら同じアカウントの端末へも送る
const authDir = () => app.getPath('userData');
/** 戻せない操作（鍵の置き換え・削除）は、CLI から頼まれても画面のダイアログで人が確かめる */
async function confirmAuth(message: string, detail: string, ok: string): Promise<boolean> {
  const options = { type: 'warning' as const, message, detail, buttons: [ok, t('やめる')], defaultId: 1, cancelId: 1 };
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  return response === 0;
}
async function registerTotpFromScreenNow(confirm: Confirm = confirmAuth) {
  const host = browserHost.host;
  if (!host) throw new Error(t('ブラウザが開いていません'));
  const r = await host.registerTotpFromScreen((prevName) =>
    confirm(t('前に登録した認証アプリの鍵（{name}）を置き換えますか？', { name: prevName }), t('前の鍵は戻せません。サイトの 2 段階認証を設定し直していないなら、置き換えないでください。'), t('置き換える')),
  );
  if (r) accountSync?.soon();
  return r;
}
async function addAuthenticatorNow(site: unknown, text: unknown, user?: unknown, confirm: Confirm = confirmAuth) {
  const origin = toOrigin(String(site ?? '').trim());
  if (!origin || !/^https?:/.test(origin)) throw new Error(t('サイトが読めません'));
  const totp = String(text ?? '').trim();
  if (!parseTotp(totp)) throw new Error(t('認証アプリの鍵として読めません（otpauth:// で始まる URI か、英字と 2〜7 の数字の鍵）'));
  const id = (typeof user === 'string' ? user.trim().slice(0, 512) : '') || totpUserOf(totp);
  const prev = sameIdentity(authDir(), origin, id);
  const prevKey = prev ? readAuthenticator(authDir(), prev.id) : null;
  if (prev && prevKey && sameTotpKey(prevKey.totp, totp)) return listAuthenticators(authDir());
  if (prev && !(await confirm(t('前に登録した認証アプリの鍵（{name}）を置き換えますか？', { name: authenticatorName(prev) }), t('前の鍵は戻せません。サイトの 2 段階認証を設定し直していないなら、置き換えないでください。'), t('置き換える'))))
    return null;
  addAuthenticator(authDir(), { origin, totp, user: id, replace: Boolean(prev) });
  clearTotpCache();
  accountSync?.soon();
  return listAuthenticators(authDir());
}
async function removeAuthenticatorNow(id: unknown, confirm: Confirm = confirmAuth) {
  const a = listAuthenticators(authDir()).find((x) => x.id === String(id));
  if (!a) return listAuthenticators(authDir());
  if (!(await confirm(t('認証アプリの鍵（{name}）を消しますか？', { name: authenticatorName(a) }), t('消した鍵は戻せません。サイトの 2 段階認証を設定し直すまで、echo でコードを作れなくなります。'), t('消す')))) return null;
  removeAuthenticator(authDir(), a.id);
  clearTotpCache();
  accountSync?.soon();
  return listAuthenticators(authDir());
}

// ---- AI の接続。設定の画面と CLI の app ai が同じものを使う（キーの値は外に返さない）----
/**
 * 開いているはじめるページ（gnosis-echo.com/start/）に、つないであるかを知らせ直す（setup-page.ts）。無ければ何もしない。
 * repos: 読んだばかりの接続の一覧があれば使う（gh・glab に聞き直さない）
 */
function tellSetupPages(repos?: ConnectionStatus[]): void {
  const pages = () => webContents.getAllWebContents().filter((wc) => !wc.isDestroyed() && isSetupPage(wc.getURL()));
  if (pages().length === 0) return;
  void (async () => {
    const list = repos ?? (await allConnectionStatuses().catch(() => []));
    const script = setupScript({
      repo: list.some((c) => (c.service === 'github' || c.service === 'gitlab') && c.connected),
      ai: (readSettings().aiConnections ?? []).length > 0,
      account: auth.status().signedIn,
    });
    for (const wc of pages()) void wc.executeJavaScript(script).catch(() => undefined);
  })();
}
/** 接続を足した・直した・消した。会話の入力欄の「使う AI」が読み直す（設定を開く前から出ている欄にも出す） */
function aiConnectionsChanged(): void {
  tellSetupPages();
  win?.webContents.send('ai:connectionsChanged');
}
/** 会話の入力欄で選べるモデル（接続ごと）。提供元に聞いた一覧を、接続の中身が同じ間は覚えておく */
const modelLists = new Map<string, Promise<string[]>>();
function aiModelsFor(id: string): Promise<string[]> {
  const conn = (readSettings().aiConnections ?? []).find((c) => c.id === id);
  if (!conn) return Promise.resolve([]);
  const key = [conn.id, conn.kind, conn.model, conn.apiKey, conn.endpoint ?? '', conn.credential ?? '', JSON.stringify(conn.models ?? [])].join('\n');
  let list = modelLists.get(key);
  if (!list) {
    list = listModels(conn, { crypt: osCrypt, planModels: (credential) => chatgptPlan.models(credential) });
    for (const k of modelLists.keys()) if (k.startsWith(`${conn.id}\n`)) modelLists.delete(k);
    modelLists.set(key, list);
    // 取れなかった（登録したモデルだけ）ときは覚えない。次に開いたときに聞き直す
    void list.then((r) => {
      if (r.length <= 1) modelLists.delete(key);
    });
  }
  return list;
}
/** ChatGPT プランの下書きは、ログイン情報が手元にあることを確かめて、アカウントのメールを添える */
function resolveAiDraft(s: Settings, draft: AiConnectionDraft) {
  const conn = resolveDraft(s, draft);
  if (conn.kind !== 'chatgpt') return conn;
  const account = conn.credential ? chatgptPlan.account(conn.credential) : null;
  if (!account) throw new Error(t('「ChatGPT で続ける」を押してログインしてください'));
  return { ...conn, ...(account.email ? { account: account.email } : {}) };
}
function saveAiConnectionNow(draft: AiConnectionDraft) {
  sealPlainAiKeys();
  const s = readSettings();
  const conn = resolveAiDraft(s, draft);
  const prev = (s.aiConnections ?? []).find((c) => c.id === conn.id)?.credential;
  writeSettings(saveConnection(s, { ...conn, apiKey: storedAiKey(conn.apiKey) }));
  // ログインし直しで別のログイン情報に替えたら、前のものは取り消す
  if (prev && prev !== conn.credential) void removePlanCredential(prev);
  aiConnectionsChanged();
  return connectionsView(readSettings());
}
function deleteAiConnectionNow(id: string) {
  // echo の接続はワークスペースの一覧から出す（消しても次に読み直すと戻る）。使わないなら既定をほかにする
  if ((readSettings().aiConnections ?? []).find((c) => c.id === id)?.kind === 'echo') throw new Error(t('echo の AI は消せません。使わないときは、ほかの接続を既定にしてください'));
  const gone = (readSettings().aiConnections ?? []).find((c) => c.id === id)?.credential;
  writeSettings(deleteConnection(readSettings(), id));
  if (gone) void removePlanCredential(gone);
  aiConnectionsChanged();
  return connectionsView(readSettings());
}
function moveAiConnectionNow(id: string, delta: number) {
  writeSettings(moveConnection(readSettings(), id, delta < 0 ? -1 : 1));
  aiConnectionsChanged();
  return connectionsView(readSettings());
}
function setAiFallbackNow(on: boolean) {
  writeSettings({ aiFallback: on });
  aiConnectionsChanged();
  return on;
}
function setDefaultAiConnectionNow(id: string) {
  const s = readSettings();
  setDefaultConnection(s, id); // 無い id はここで断る
  // echo を既定にするときは前の既定を覚え（echo が使えなくなったら戻す）、echo からほかへ替えたらサインインし直しても戻さない
  writeSettings(pickDefault(s, id));
  aiConnectionsChanged();
  return connectionsView(readSettings());
}
async function testAiConnectionNow(draft: AiConnectionDraft): Promise<true> {
  sealPlainAiKeys();
  await pingProvider(createProvider(resolveAiDraft(readSettings(), draft), providerDeps));
  return true;
}
/** Claude API のモデルの一覧: 入れたキー（空なら編集中の接続の今のキー）で読む。読めなければ理由 */
async function claudeModelsFor(draft: { id?: string; apiKey?: string }): Promise<{ models: Array<{ id: string; name: string }>; error?: string }> {
  const typed = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : '';
  const existing = draft.id ? (readSettings().aiConnections ?? []).find((c) => c.id === draft.id && c.kind === 'anthropic') : undefined;
  const key = typed || (existing ? openAiKey(existing.apiKey, osCrypt, existing.label) : '');
  if (!key) return { models: [] };
  try {
    return { models: await listClaudeModels(key) };
  } catch (e) {
    return { models: [], error: e instanceof Error ? e.message : String(e) };
  }
}

// ---- 共通のセッションで保存したログイン・メールのコードの結びつけ・左のテスト先の一覧。画面の IPC と CLI の app logins / app targets が同じ処理を通る ----
// 共通のセッションで保存したログイン（サイトごと）: 認証アプリの鍵・忘れる。設定の「保存したログイン」
const commonLoginsHere = () => commonLoginsDir(commonSessionPath(app.getPath('userData')));
/** パスワードとパスキーをサイトごとに 1 つの行で（共通のセッションのパスキーは共通のセッションの保存の隣）。値は返さない */
function commonLoginList() {
  return withPasskeys(listCommonLogins(commonLoginsHere()), passkeysOf(commonSessionPath(app.getPath('userData'))));
}
function withCommonLogin(origin: string, fn: (sp: string) => void) {
  const sp = commonLoginPath(commonLoginsHere(), String(origin ?? ''));
  if (!sp) throw new Error(t('サイトが読めません'));
  fn(sp);
  return commonLoginList();
}
/** 変えたら同じアカウントの端末へも送る（保存したログインを共有しているとき） */
function forgetCommonLoginNow(origin: unknown) {
  return withCommonLogin(String(origin ?? ''), (sp) => (forgetSavedLogin(sp), accountSync?.soon()));
}
/** 一覧から外すだけ（テスト先のフォルダ・会話は消さない。開き直せば戻る）。開いているものなら閉じてから */
function removeTargetNow(dir: unknown) {
  return removeTarget(String(dir), {
    targets: windowTargets(),
    current: projectPath,
    // 一覧では同じリポジトリの別の置き場を 1 行にまとめているので、外すときもまとめて外す（#1445。残すと隠れていた行が出てくる）
    keyOf: (d) => sameRepoKeyOf(d) ?? targetKey(d),
    close: closeProject,
    save: (targets) => writeSettings({ targets }),
  });
}

// ---- テスト先の設定（project.yaml）。画面の設定と CLI の app config が同じ処理を通る ----
/** 設定画面は project.yaml の値そのものを見せて書く（手元の上書きは別の行） */
function configNow() {
  return withProject(null, (p) => ({ ...p.readProjectConfig(), localBaseUrl: p.localBaseUrl() }));
}
/** URL を入れる代わりに、リポジトリの Electron のアプリを試すテスト先にする（人が選んだときだけ。起動は初めて実行するときに確かめる） */
function useElectronAppNow() {
  const p = currentProject();
  if (!p) throw new Error(t('テスト先を開いていません'));
  const config = p.readProjectConfig();
  const root = electronAppRoot(p, config);
  if (!root) throw new Error(t('このテスト先のリポジトリは Electron のアプリではありません'));
  p.writeConfig({ ...config, target: electronTargetFor(p.root, root) });
  adaptStarterTestForApp(p); // 置いたままの初期テストは、入口を開く goto の無い形に（アプリは起動した窓が入口）
  return projectSummary();
}
/** 保存する。対象の URL が変わるときは、その URL を検証してよいと確かめてあることが要る */
function setConfigNow(config: unknown) {
  return withProject(null, (p) => {
    const before = p.readConfig();
    const next = ProjectConfig.parse(config);
    // 対象の URL が変わるときだけ確かめる（名前などほかの項目の保存は止めない）
    if (next.baseUrl !== p.readProjectConfig().baseUrl) {
      requireConfirmedOrigin(next.baseUrl);
      onboarding.confirmOrigin(next.baseUrl);
    }
    p.writeConfig(next);
    const after = p.readConfig();
    // 「VPN 接続」と URL を変えたら、このテスト先の開いているセッションにもその場で効かせる（#1141 #1726）
    for (const host of panes.everyHost()) {
      if (host.openArgs?.projectRoot !== p.root || host.openArgs.common) continue;
      const net = before.net !== after.net ? host.useNet(after.net).catch((e: unknown) => console.error('接続を切り替えられませんでした', e)) : Promise.resolve();
      // 新しい URL は、接続を切り替え終えてから開く
      if (before.baseUrl !== after.baseUrl) void net.then(() => host.useBaseUrl(before.baseUrl, after.baseUrl));
    }
    // 開いているブラウザにも、計測・広告の送信の扱いをその場で効かせる
    applyTrackers();
    // 開いた直後は URL が無く、地図の探検は見送っている。URL が入ったここで改めて始める
    if (!before.baseUrl && after.baseUrl) {
      try {
        maps.exploreIfMissing(p, DEFAULT_ACCOUNT, existingSession(p, DEFAULT_ACCOUNT));
      } catch {
        /* 探検できなくても保存は成功 */
      }
    }
    return after;
  });
}

// ---- システムプロンプトの上書き・最近開いたテスト先。画面の IPC と CLI の app prompts / app recents が同じ処理を通る ----
function promptsFor(model?: unknown) {
  const s = readSettings();
  const models = [...new Set((s.aiConnections ?? []).map((c) => c.model))];
  const m = typeof model === 'string' && model.trim() ? model.trim() : (defaultConnection(s)?.model ?? models[0] ?? '');
  return { ...promptsView(m, currentProject()?.root ?? null), models };
}
function savePromptNow(input: { layer?: unknown; id?: unknown; model?: unknown; mode?: unknown; text?: unknown }, model?: unknown) {
  writeOverride(overridesDir(input?.layer === 'project' ? 'project' : 'personal', currentProject()?.root ?? null), {
    id: String(input?.id ?? ''),
    model: input?.model ? String(input.model) : null,
    mode: String(input?.mode ?? ''),
    text: String(input?.text ?? ''),
  });
  return promptsFor(model);
}
function deletePromptNow(input: { layer?: unknown; id?: unknown; model?: unknown }, model?: unknown) {
  deleteOverride(overridesDir(input?.layer === 'project' ? 'project' : 'personal', currentProject()?.root ?? null), String(input?.id ?? ''), input?.model ? String(input.model) : null);
  return promptsFor(model);
}
function listRecentsNow() {
  const recent = readSettings().recent ?? [];
  const home = os.homedir();
  return recent.map((dir) => {
    // path は開く操作に使う絶対パス。画面に出すのは shown（ホーム配下は ~/ に縮めたもの）
    const shown = shortenHome(dir, home);
    if (readWouldPrompt(dir)) {
      const known = readSettings().targetInfo?.[dir];
      return { ok: true as const, path: dir, shown, name: unreadTargetName(dir), baseUrl: known?.baseUrl ?? '' };
    }
    try {
      const config = new Project(dir).readConfig();
      rememberTargetInfo(dir, config.name, config.baseUrl);
      return { ok: true as const, path: dir, shown, name: config.name, baseUrl: config.baseUrl };
    } catch (e) {
      return {
        ok: false as const,
        path: dir,
        shown,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  });
}

/** 既定の AI の接続。登録されていなければ null */
function currentAi(): AiProvider | null {
  return aiFor()?.provider ?? null;
}

/**
 * 会話・仕事が選んだ AI の接続とモデル。接続が無い・消えたなら既定の接続（モデルもその接続に登録したもの）。
 * key は実際に使う接続の id、model は選んだモデルが使えたときだけ
 */
function aiFor(connectionId?: string, model?: string): { provider: AiProvider; key: string; model?: string; allowsGoogleData: boolean } | null {
  const s = readSettings();
  const picked = connectionId ? (s.aiConnections ?? []).find((c) => c.id === connectionId) : undefined;
  const base = picked || defaultConnection(s);
  if (!base) return null;
  const conn = picked ? withModel(base, model) : base;
  const allows = allowsGoogleData(conn);
  return { provider: withFallback(s, conn, providerDeps), key: conn.id, ...(conn.model !== base.model ? { model: conn.model } : {}), allowsGoogleData: allows };
}

/**
 * conn で呼ぶ入口。切り替えを入れていれば、上限に達したら順番の次の接続へ（#1499、既定は切り替えない）。
 * Google の資料を送ってよい接続が先頭なら、送ってよい接続にだけ切り替える
 */
function withFallback(s: Settings, conn: AiConnection, deps: Parameters<typeof createProvider>[1]): AiProvider {
  const first = createProvider(conn, deps);
  const allows = allowsGoogleData(conn);
  const rest = s.aiFallback !== true ? [] : connectionOrder(s, conn.id).slice(1).filter((c) => !allows || allowsGoogleData(c));
  // 切り替え先が無くても通す（返事に接続の印が付き、控えから別の接続で再開しても履歴を直せる）
  return new FallbackProvider([{ id: conn.id, kind: conn.kind, format: historyFormat(conn), make: () => first }, ...rest.map((c) => ({ id: c.id, kind: c.kind, format: historyFormat(c), make: () => createProvider(c, deps) }))], first);
}

function runsQuotaMB(): number {
  const v = readSettings().runsQuotaMB;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_RUNS_QUOTA_MB;
}

/** 設定画面「保存容量」に見せる内容: 上限と、開いているプロジェクトの runs/ の実測。 */
function storageView(): {
  quotaMB: number;
  defaultMB: number;
  usage: { bytes: number; runs: number } | null;
} {
  return {
    quotaMB: runsQuotaMB(),
    defaultMB: DEFAULT_RUNS_QUOTA_MB,
    usage: withProject(null, (p) => {
      const runs = measureRuns(p.runsDir);
      return { bytes: runs.reduce((s, r) => s + r.bytes, 0), runs: runs.length };
    }),
  };
}


let projectPath: string | null = null;
let reviewProjectEpoch = 0;
// 開いているテスト先のコミットを拾う（開発中の自動起動 #758 の補助。主は Claude Code の hook → CLI changes start --auto）
// 開いているテスト先のリモートを裏で取得する（#989。画面の部品でなくアプリ本体が持つ）。結果が変わったら画面に知らせる
const remoteWatch = new RemoteWatch(
  (root) => fetchForCatchUp(root),
  (root) => {
    if (projectPath !== root) return;
    win?.webContents.send('git:remote');
    // 取得が済んだら、早送りできる遅れには自動で追いつく（#1468）
    if (!remoteWatch.current.fetching) void autoCatchUp?.tryNow();
  },
);
/** 追うブランチへ自動で追いつく（#1468）。git の守り（gitBusy）を持つ git の IPC の登録で作る */
let autoCatchUp: AutoCatchUp | undefined;
const commitWatch = new CommitWatch((root, sha, prev) => { if (tracked(root)) void observeReviewStep?.changes.detected(root, sha, prev); });
let observeReviewStep: ReturnType<typeof registerReviewIpc> | undefined;
/** 開いていないテスト先のコミットも拾って「変更」に行を足す（#1688）。アプリ（Electron・スマホ）のテスト先は「変更」が無いので見ない */
const awayWatch = new AwayWatch({
  targets: () => sessionTree().filter((x) => x.track).map((x) => ({ root: x.path, baseUrl: new Project(x.path).readConfig().baseUrl })),
  isCurrent: (root) => root === projectPath,
  tips: catchUpTips,
  fetch: async (root) => ({ auth: (await fetchForCatchUp(root))?.failure?.kind === 'auth' }),
  commits: commitsBetween,
  read: readCommitReview,
  onFound: (root) => {
    void backgroundReview.kick();
    // 見つけている間にそのテスト先を開いていたら、一覧も読み直す
    if (root === projectPath) win?.webContents.send('change:changed');
  },
});
/** git の追跡が入か（テスト先ごと。既定は入）。切なら、取得・追いつき・変更の行・AI の確認を全部止める */
const tracked = (dir: string): boolean => !(readSettings().trackOff ?? []).includes(sessionKeys(dir).key);
const watchRemote = (dir: string): void => remoteWatch.watch(dir, tracked(dir));
/** 席を外しているとみなす操作の無い時間（秒） */
const ABSENT_SEC = 10 * 60;
/** 席を外しているか（操作が無い・画面がロック）。「席を外している間も AI を使う」なら、いつも false */
const absent = (): boolean => !readSettings().aiWhileAway && ['idle', 'locked'].includes(powerMonitor.getSystemIdleState(ABSENT_SEC));
/** 席を外している間も AI を使うかを変える（左上の「git の追跡」・設定・CLI のどこから変えても、開いている画面を出し直す） */
function setAiWhileAway(on: boolean): void {
  writeSettings({ aiWhileAway: on });
  win?.webContents.send('change:changed');
}
/** 席に戻ったら、待たせていた AI の確認を始める */
function watchPresence(): void {
  let was = absent();
  setInterval(() => {
    const now = absent();
    if (was && !now && projectPath) void observeReviewStep?.changes.returned(projectPath);
    if (was && !now) void backgroundReview.kick();
    was = now;
  }, 15_000).unref();
}
/** 左上の「git の追跡」に出すもの */
function gitTrackView(): GitTrackView {
  const userData = app.getPath('userData');
  return {
    targets: sessionTree().filter((x) => x.track !== undefined).map((x) => ({
      path: x.path, name: x.name, current: x.current, track: x.track!, ai: Object.values(readChangeAuto(userData, sessionKeys(x.path).key)).includes(true),
      checks: (backgroundReview.root === x.path ? observeReviewStep?.background : observeReviewStep?.changes)?.checks(x.path) ?? [],
    })),
    away: readSettings().aiWhileAway === true,
    today: Object.values(aiUsage.summary()).reduce((n, u) => n + u.today.input + u.today.output, 0),
  };
}
/** 追跡・AI の確認を入・切する（kind = 取り込み・コミットの片方だけ。省けば両方）。AI の確認を入れたら追跡も入れる（追わなければ始まらない） */
function setGitTrack(dir: string, set: { track?: boolean; ai?: boolean; kind?: ChangeAutoKind }): void {
  const key = sessionKeys(dir).key;
  if (typeof set.ai === 'boolean') writeChangeAuto(app.getPath('userData'), key, set.ai, set.kind);
  const track = set.ai ? true : set.track;
  if (typeof track === 'boolean' && track !== tracked(dir)) {
    const rest = (readSettings().trackOff ?? []).filter((k) => k !== key);
    writeSettings({ trackOff: track ? rest : [...rest, key] });
    if (projectPath && sessionKeys(projectPath).key === key) watchRemote(projectPath);
  }
  refreshNewChanges(dir);
  win?.webContents.send('change:changed');
  win?.webContents.send('sessions:icons');
  void backgroundReview.kick();
}
/** テスト先の設定「自動で確かめる」の AI の確認。git の追跡が切なら切。本人の許可はアプリの保存領域に、テスト先の鍵（ブランチをまたいで同じ）で */
const changeAutosOf = (dir: string): ChangeAuto => (tracked(dir) ? readChangeAuto(app.getPath('userData'), sessionKeys(dir).key) : { merge: false, commit: false });
/** 取り込み・手元のコミットのどちらかが入 */
const changeAutoOf = (dir: string): boolean => { const { merge, commit } = changeAutosOf(dir); return merge || commit; };
/** 開いていないテスト先の AI の確認を裏で進める（#1750）。流すのは自動の確認が on のテスト先だけ。人の作業が動いている間は始めない */
const backgroundReview = new BackgroundReview({
  targets: () => (projectPath && !quitting ? sessionTree() : []).filter((x) => {
    if (x.current || x.appTarget || readWouldPrompt(x.path) || !changeAutoOf(x.path)) return false;
    const { baseUrl } = new Project(x.path).readConfig();
    return Boolean(baseUrl) && onboarding.originConfirmed(baseUrl);
  }).map((x) => x.path),
  auto: changeAutosOf,
  absent,
  ready: () => !backgroundHeld() && (observeReviewStep?.idle() ?? false),
  station: () => observeReviewStep?.background,
  cancelTests: () => backgroundTests.cancel(),
  changed: () => win?.webContents.send('sessions:icons'),
});
/** 人の作業が動いている（裏の確認は待つ） */
const backgroundHeld = (): boolean => controller.busy || chats.acting || jobs.busy || browserHost.waitingLogin;
/** 裏の確認が流しているテスト。人がテストを始めるときは譲る */
const backgroundTests = new BackgroundTests({ busy: () => controller.busy, cancel: () => controller.cancel(), release: () => backgroundReview.release() });
/** 人の作業を断る実行か（裏の確認のテストは断らない） */
const runBlocksPeople = (): boolean => backgroundTests.blocksPeople;
/** 裏で確認が終わり、まだ一覧で見ていない変更の数（テスト先ごと。自動の確認が off なら 0）。左の欄は何度も読み直すので、変わったときだけ数え直す */
const newChanges = new Map<string, number>();
function newChangesIn(dir: string): number {
  let n = newChanges.get(dir);
  if (n === undefined) {
    n = shownCount(dir, changeAutoOf);
    newChanges.set(dir, n);
  }
  return n;
}
function refreshNewChanges(dir: string): void {
  const before = newChanges.get(dir);
  newChanges.delete(dir);
  if (newChangesIn(dir) !== before) win?.webContents.send('sessions:icons');
}
/** ほかのブランチのテストの読み（テスト先と最後に取得できた時刻ごと） */
let otherBranchCache: { key: string; run: Promise<BranchTest[]> } | null = null;

function currentProject(): Project | null {
  // 証拠（録画・trace・スクショ）は userData/evidence/<鍵>/ に置く（リポジトリの中に runs/ を作らない）
  return projectPath ? projectAt(projectPath) : null;
}

/** そのフォルダのテスト先（裏に回したテスト先で動く AI の返事・組み立て用。開いているかは問わない） */
function projectAt(root: string): Project {
  return openProjectWithEvidence(root, app.getPath('userData')).project;
}

/** 裏に回したテスト先の AI が、見えているブラウザ・ログインを使おうとしたときの断り（AI が読んで利用者に伝える） */
function notShownTarget(root: string): string {
  return t('いま画面に出ているのは別のテスト先です。テスト先「{name}」を開いてから、もう一度頼んでください', { name: targetNameOf(root) });
}

/** 同じフォルダか（シンボリックリンク・大文字小文字の違いを本当の場所で比べる。消えたフォルダはそのまま比べる） */
function sameDir(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

/** テスト先の名前（project.yaml を読めなければフォルダ名） */
function targetNameOf(root: string): string {
  try {
    return new Project(root).readConfig().name;
  } catch {
    return path.basename(root);
  }
}

// ---- ログイン状態（保存済みブラウザ状態）----
// 保存先はアプリ設定領域。プロジェクトフォルダ（共有される資産）には置かない。
// Cookie 等は資格情報そのものなので、フォルダを zip して渡しても漏れないようにする。
// アカウント（誰として動くか）ごとに1ファイル: sessions/<projectKey>/<accountId>.json

function sessionsDirFor(project: Project): string {
  const base = path.join(app.getPath('userData'), 'sessions');
  // git 管理下なら本体リポジトリ由来のキー（ブランチ = worktree をまたいで同じ）。
  // 以前の「絶対パス」キーのフォルダが残っていれば新キーへ移す
  const { key, legacy } = sessionKeys(project.root);
  const dir = path.join(base, key);
  if (key !== legacy && !fs.existsSync(dir) && fs.existsSync(path.join(base, legacy))) {
    fs.renameSync(path.join(base, legacy), dir);
  }
  // 旧レイアウト（アカウント概念以前の sessions/<key>.json）は既定アカウントへ移す
  for (const k of [key, legacy]) {
    const file = path.join(base, `${k}.json`);
    if (fs.existsSync(file) && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.renameSync(file, path.join(dir, `${DEFAULT_ACCOUNT}.json`));
    }
  }
  return dir;
}

function sessionPathFor(project: Project, accountId: string): string {
  return path.join(sessionsDirFor(project), `${accountId}.json`);
}

/** 存在すればパスを返す（ランナーに --storage で渡す用）。 */
function existingSession(project: Project, accountId: string): string | undefined {
  const p = sessionPathFor(project, accountId);
  return fs.existsSync(p) ? p : undefined;
}

export type AccountInfo = Account & {
  /** project.yaml に無い暗黙の既定アカウント（as を書かないノードの実行者）。 */
  implicit?: boolean;
  saved: boolean;
  savedAt?: string;
  /** 保存したログイン（自動ログイン）。値は返さない */
  autoLogin: SavedLoginInfo;
  /** このアカウントのブラウザに入っている echo のパスキー（秘密鍵は返さない） */
  passkeys: PasskeyInfo[];
  /** ログインのメールのコードを任せた受信口（#845。サイトの表示名と受信口 id） */
  mailCode?: { id: string; host: string; inbox: string };
};

/** そのセッションの保存に入っている echo のパスキーの要約。開けなければ空 */
function passkeysOf(storagePath: string): PasskeyInfo[] {
  return passkeyInfos(readPasskeys(passkeysPath(storagePath), passkeyCodec()) ?? []);
}

/**
 * 保存したパスキーを 1 つ消す（設定から）。そのセッションのブラウザを開いていれば、その中からも消す
 * （開いている方の持ち物が、後で保存へ書き戻さないように）
 */
async function dropPasskey(storagePath: string, id: string): Promise<void> {
  for (const h of panes.everyHost()) {
    const a = h.openArgs;
    if (a && sessionStatePath(a) === storagePath) await h.deletePasskey(id);
  }
  removePasskey(passkeysPath(storagePath), id, passkeyCodec());
}

/**
 * プロジェクトのアカウント一覧と、それぞれのログイン状態の有無。
 * 既定アカウントは、as の無いルートがある・accounts が空・既定の保存がある、のいずれかなら出す。
 */
/**
 * 前の版で保存したログインの中に置いた認証アプリの鍵を、全部中央の置き場へ移す（印のあるものだけ。移したら印は消えるので 1 度きり）。
 * テスト先のアカウントは選んだことにする（そのブラウザでは前と同じ鍵を使う）。読めない鍵はそのまま残し、次に試す
 */
function migrateAllTotp(): void {
  const userData = app.getPath('userData');
  // 起動して最初の 1 回だけは、印の無い鍵も探す（ログインを保存する前に QR から登録した鍵には印が無い）。全部読めたら済みの印を書く
  const doneFile = path.join(userData, 'authenticators-migrated.json');
  const probeAll = !fs.existsSync(doneFile);
  const SIDE = /\.(login|autologin|meta|authenticators)\.json$/;
  const found: Array<{ sp: string; bind: boolean }> = [];
  const scan = (dir: string, bind: boolean) => {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (n.endsWith('.login.json')) {
        const sp = path.join(dir, n.replace(/\.login\.json$/, '.json'));
        if (probeAll || readSavedLogin(sp)?.totp) found.push({ sp, bind });
      } else if (probeAll && n.endsWith('.json') && !SIDE.test(n) && !names.includes(n.replace(/\.json$/, '.login.json'))) found.push({ sp: path.join(dir, n), bind });
    }
  };
  let projects: string[] = [];
  try {
    projects = fs.readdirSync(path.join(userData, 'sessions'));
  } catch {
    // まだ無い
  }
  for (const k of projects) scan(path.join(userData, 'sessions', k), true);
  scan(commonLoginsDir(commonSessionPath(userData)), false);
  let all = true;
  for (const f of found) {
    try {
      migrateLoginTotp(userData, f.sp, f.bind);
    } catch {
      // キーチェーンを読めない: 前の置き場に残し、次の起動でまた探す
      all = false;
    }
  }
  if (probeAll && all) fs.writeFileSync(doneFile, JSON.stringify({ v: 1, at: new Date().toISOString() }), 'utf8');
}

function listAccounts(project: Project): AccountInfo[] {
  const config = project.readConfig();
  const needsDefault = config.accounts.length === 0 || Boolean(existingSession(project, DEFAULT_ACCOUNT));
  const defs: Array<Account & { implicit?: boolean }> = [
    ...config.accounts,
    ...(needsDefault && !config.accounts.some((a) => a.id === DEFAULT_ACCOUNT)
      ? [{ id: DEFAULT_ACCOUNT, label: config.defaultAccountLabel ?? t('既定（アカウント未指定）'), implicit: true }]
      : []),
  ];
  const links = listMailCodeLinks(app.getPath('userData'));
  return defs.map((a) => {
    const p = sessionPathFor(project, a.id);
    const autoLogin = savedLoginInfo(p);
    const passkeys = passkeysOf(p);
    // 結びつけはサイト × ID のもの。行には、このアカウントで結びつけた、保存したログインのサイトのものを出す
    const origin = readSavedLogin(p)?.origin;
    const link = origin ? links.find((l) => l.account === a.id && l.origin === origin && config.inboxes?.some((b) => b.id === l.inbox)) : undefined;
    const mailCode = link ? { mailCode: { id: link.id, host: new URL(link.origin).host, inbox: link.inbox } } : {};
    if (!fs.existsSync(p)) return { ...a, saved: false, autoLogin, passkeys, ...mailCode };
    try {
      return { ...a, saved: true, savedAt: fs.statSync(p).mtime.toISOString(), autoLogin, passkeys, ...mailCode };
    } catch {
      return { ...a, saved: true, autoLogin, passkeys, ...mailCode };
    }
  });
}

function accountLabel(project: Project, accountId: string): string {
  return listAccounts(project).find((a) => a.id === accountId)?.label ?? accountId;
}

/**
 * ノード（記録・AI 生成の起点）が使うログイン状態。未保存なら人が読めるエラーにする
 * （黙って未ログインで走らせると、失敗の原因がテスト側に見えてしまう）。
 */
function sessionForNode(project: Project, nodeId: string | undefined, fallbackAccount?: string) {
  const accountId = nodeId ? project.accountOf(nodeId) : fallbackAccount ?? DEFAULT_ACCOUNT;
  const storageState = existingSession(project, accountId);
  return { accountId, storageState };
}

function requireSession(project: Project, nodeId: string | undefined, fallbackAccount?: string) {
  const r = sessionForNode(project, nodeId, fallbackAccount);
  // 既定アカウントで保存が無いのは「ログイン不要のサービス」の可能性があるので許す。
  // 明示的なアカウントで保存が無いのは、ほぼ確実に人の作業漏れなので止める。
  if (!r.storageState && r.accountId !== DEFAULT_ACCOUNT) {
    throw new Error(
      t('「{account}」としてまだログインしていません。下部バーの「アカウント」からログインしてください', { account: accountLabel(project, r.accountId) }),
    );
  }
  return r;
}

/** 実行するテストに、走らせるアカウントとログイン状態の保存先を付ける。 */
function runCaseFor(project: Project, caseId: string): RunCase {
  const id = project.accountOf(caseId);
  return {
    caseId,
    account: { id, label: accountLabel(project, id) },
    storagePath: sessionPathFor(project, id),
    requiresLogin: id !== DEFAULT_ACCOUNT,
    exclusive: (() => {
      try {
        return runsAlone(project.flattenTest(caseId));
      } catch {
        return false;
      }
    })(),
  };
}

/**
 * テスト（tests/ の操作と確認の DAG）を走らせる形にする。中で使うアカウント全部のログイン状態の場所を付ける。
 * 端末を決めていない節があれば、テストの devices の端末ごとに 1 件（無ければ主の端末だけ）。「テスト@端末」ならその端末の 1 件だけ。
 * 検査で問題があるテストは走らせない（理由を投げる）。
 */
function runGraphFor(project: Project, key: string): RunCase[] {
  const { test: testId, device } = parseRunItemKey(key);
  const { plan, problems } = planTest(project, testId);
  if (!plan || problems.length > 0) throw new Error(t('テスト「{id}」は直すところがあります: {problems}', { id: testId, problems: problems.join(' / ') }));
  // 共通のセッションの節（@common）はアカウントではない（ログインを頼まない。ログイン状態はランナーが GNOSIS_ECHO_COMMON_SESSION で受け取る）
  const ids = [...new Set(plan.units.map((u) => u.account))].filter((id) => id !== COMMON_ACCOUNT);
  const accounts = ids.map((id) => ({ id, label: accountLabel(project, id), storagePath: sessionPathFor(project, id), requiresLogin: id !== DEFAULT_ACCOUNT }));
  const first = accounts[0];
  const devices = runDevices(plan, project.readConfig().devices, device);
  return devices.map((d) => ({
    caseId: runItemKey(testId, d),
    testId,
    ...(d ? { device: d } : {}),
    account: { id: first.id, label: first.label },
    storagePath: first.storagePath,
    requiresLogin: first.requiresLogin,
    exclusive: plan.exclusive,
    graph: { accounts },
  }));
}

/** 遷移図の操作 1 件だけを走らせる形にする（節 1 つのテストと同じ。結果の id は手の id） */
function runHandFor(project: Project, handId: string): RunCase {
  const { plan, problems } = planHand(project, handId);
  if (!plan || problems.length > 0) throw new Error(t('操作「{id}」は走らせられません: {problems}', { id: handId, problems: problems.join(' / ') }));
  // 共通のセッションの節（@common）はアカウントではない（ログインを頼まない。ログイン状態はランナーが GNOSIS_ECHO_COMMON_SESSION で受け取る）
  const ids = [...new Set(plan.units.map((u) => u.account))].filter((id) => id !== COMMON_ACCOUNT);
  const accounts = ids.map((id) => ({ id, label: accountLabel(project, id), storagePath: sessionPathFor(project, id), requiresLogin: id !== DEFAULT_ACCOUNT }));
  const first = accounts[0];
  return {
    caseId: handId,
    account: { id: first.id, label: first.label },
    storagePath: first.storagePath,
    requiresLogin: first.requiresLogin,
    exclusive: plan.exclusive,
    graph: { accounts },
    hand: true,
  };
}

/** テストの一覧（画面用）。検査の問題も一緒に返す */

/** 最後の実行のタスクの節から、一覧の札の材料（タスクの節が無ければ無し） */
function taskMarks(result: CaseResult | undefined): TestSummary['tasks'] | undefined {
  const done = (result?.units ?? []).flatMap((u) => (u.task ? [u.task] : []));
  if (!done.length) return undefined;
  return { slower: done.some((x) => x.compared?.slower), notJudged: done.filter((x) => x.result === 'not-judged').length };
}

export type TestSummary = {
  id: string;
  title: string;
  purpose: string;
  features: string[];
  accounts: string[];
  units: number;
  problems: string[];
  /** 走らせられるが直したほうがよいもの（使えないタグを落とした、など） */
  warnings: string[];
  /** グループ（決まりの形にそろえたタグ。test-tags.ts） */
  tags: string[];
  /** タスクの節がある（ぜんぶ実行では流さない） */
  hasTask?: boolean;
  /** 最後の実行の結果（無ければ無し）。端末ごとに走るテストは主の端末の分 */
  last?: { runId: string; status: 'passed' | 'failed'; features?: CaseResult['features'] };
  /** 最後の実行のタスクの節の結果（無ければ無し）。一覧の札（前より詰まった・判断できなかった）に使う */
  tasks?: { slower: boolean; notJudged: number };
  /**
   * 実行の 1 件（テスト × 端末）。key は結果・実行状態の鍵（runItemKey）。端末を決めていない節があればテストの devices の
   * 端末ごと（無ければ主の端末だけ）、全部の節が決めていれば端末の無い 1 件
   */
  items: Array<{ key: string; device?: Device; last?: { runId: string; status: 'passed' | 'failed' } }>;
  /**
   * 流す端末を選ぶ欄の中身（端末を決めていない節があるテストだけ）。options = 選べる端末（project.yaml の devices と、
   * テストに書いた端末）、main = 主の端末、picked = テストに書いた流す端末（無ければ主の端末だけ）
   */
  devices?: { options: Device[]; main: Device; picked?: Device[] };
  /** 最後の実行で落ちた節が始まった画面と、その節のアカウント（「落ちた画面を開く」） */
  failedAt?: { account: string; device?: Device; screen: string; title: string; path: string };
};

/**
 * 最後の実行で最初に落ちた節が始まった画面。操作の節は手を起こした画面、確認の節はその前の節が着いた画面。
 * 遷移図に無い・落ちていなければ無し
 */
function failedAtOf(project: Project, plan: TestPlan | null, last: CaseResult | undefined): TestSummary['failedAt'] {
  if (!plan || !last?.units) return undefined;
  const model = plan.model ?? loadModel(project).model;
  let cur: string | undefined;
  for (const u of plan.units) {
    const at = u.at?.from ?? cur;
    if (last.units.some((x) => x.key === u.key && x.status === 'failed')) {
      const screen = model.screens.find((s) => s.id === at);
      if (!screen) return undefined;
      return { account: u.account, ...(u.device ? { device: u.device } : {}), screen: screen.id, title: screen.title, path: screen.path };
    }
    cur = u.at?.to ?? u.at?.from ?? cur;
  }
  return undefined;
}

function latestResult(project: Project, testId: string): { runId: string; result: CaseResult } | null {
  for (const run of project.listRuns()) {
    if (!run.cases.some((c) => c.caseId === testId)) continue;
    const result = project.readCaseResult(run.runId, testId);
    if (result) return { runId: run.runId, result };
  }
  return null;
}

function pushRecent(dir: string): void {
  const recent = [dir, ...(readSettings().recent ?? []).filter((r) => r !== dir)].slice(0, 10);
  writeSettings({ recent });
}

/** 左の欄のテスト先。同じテスト先のブランチ（worktree）は 1 つにまとめる（鍵が同じ） */
/** 人が開いていないのに、一覧のために読むと OS の確認が出るテスト先か */
function readWouldPrompt(dir: string): boolean {
  return !app.isPackaged && dir !== projectPath && inPromptedFolder(dir, os.homedir());
}

/** テスト先の鍵。読むと確認が出るフォルダは覚えた鍵で済ませる（知らなければ、どのテスト先とも別のものとして扱う） */
function targetKey(dir: string): string {
  return readWouldPrompt(dir) ? (readSettings().targetInfo?.[dir]?.key ?? dir) : sessionKeys(dir).key;
}

/** 読まずに出す行の名前。テスト先の多くは <リポジトリ>/echo-test なので、そのときは親のフォルダ名にする */
function unreadTargetName(dir: string): string {
  const known = readSettings().targetInfo?.[dir]?.name;
  if (known) return known;
  const base = path.basename(dir);
  return base === 'echo-test' ? path.basename(path.dirname(dir)) : base;
}

function rememberTargetInfo(dir: string, name: string, baseUrl: string): void {
  const known = readSettings().targetInfo ?? {};
  if (known[dir]?.name === name && known[dir]?.baseUrl === baseUrl && known[dir]?.key) return;
  writeSettings({ targetInfo: { ...known, [dir]: { name, baseUrl, key: sessionKeys(dir).key } } });
}

function windowTargets(): string[] {
  const st = readSettings();
  return st.targets ?? [...new Set([...(st.recent ?? []), ...(st.currentProject ? [st.currentProject] : [])])];
}

function addWindowTarget(dir: string): void {
  const list = windowTargets();
  const key = sessionKeys(dir).key;
  if (list.some((d) => d === dir || targetKey(d) === key)) {
    if (!readSettings().targets) writeSettings({ targets: list });
    return;
  }
  writeSettings({ targets: [...list, dir] });
}

/**
 * CLI で流したテスト先（CLI が userData/cli-targets/ に書き残したもの）を左の一覧に足す（#1339）。
 * 起動したときと、CLI から知らせ（cli-run）が来たときに呼ぶ（知らせのテスト先も足す。待ち行列を別のアプリが先に受け取っても漏らさない）。CLI は project.yaml を確かめてから書くので、
 * 読むと確認が出るフォルダは読まずに足す（一覧は読まずに名前を出せる）
 */
function addCliTargetsNow(also: string[] = []): void {
  let dirs: string[];
  try {
    dirs = takeCliTargets(app.getPath('userData'));
  } catch {
    dirs = [];
  }
  for (const dir of [...dirs, ...also.filter((d) => path.isAbsolute(d) && !dirs.includes(d))]) {
    // AI が一時フォルダーに作った写しで試したテスト先は足さない（使い捨てで、同じ名前が何行も並ぶ。#1445）
    if (inTempDir(dir)) continue;
    try {
      if (readWouldPrompt(dir)) {
        // 鍵を作る（git でフォルダを読む）と OS の確認が出るので、場所だけで足す（同じ場所が無ければ）
        const list = windowTargets();
        if (!list.includes(dir)) writeSettings({ targets: [...list, dir] });
        continue;
      }
      if (!isProjectDir(dir)) continue;
      addWindowTarget(dir);
      const config = new Project(dir).readConfig();
      rememberTargetInfo(dir, config.name, config.baseUrl);
    } catch {
      /* 読めないテスト先は足さない */
    }
  }
}

/**
 * 前の版が一覧に足した、一時フォルダーのテスト先を外す（#1445。CLI で試した写しが何行も残っていた）。
 * いま開いているテスト先は外さない
 */
function dropTempTargets(): void {
  const st = readSettings();
  if (!st.targets) return;
  const keep = st.targets.filter((d) => !inTempDir(d) || d === st.currentProject || d === projectPath);
  if (keep.length !== st.targets.length) writeSettings({ targets: keep });
}

/** 帯のテスト先を並べ替える。order は画面の並び（行の path）。画面に出ていないもの（読めないテスト先）は末尾に残す */
function reorderWindowTargets(order: string[]): void {
  const list = windowTargets();
  const out: string[] = [];
  for (const p of order) {
    const key = targetKey(p);
    const hit = list.find((d) => !out.includes(d) && (d === p || targetKey(d) === key));
    if (hit) out.push(hit);
  }
  writeSettings({ targets: [...out, ...list.filter((d) => !out.includes(d))] });
}

const targetIcons = new TargetIcons({
  dir: () => path.join(app.getPath('userData'), 'target-icons'),
  allowed: (url) => confirmedIconOrigin(url, readOnboarding(app.getPath('userData')).origins),
  changed: () => win?.webContents.send('sessions:icons'),
});

/** Electron のテスト先の画像を読むフォルダ。起動可能な範囲（プロジェクトのリポジトリ内）だけ */
function electronIconRoot(dir: string, config: ProjectConfig): string | undefined {
  if (config.target.kind !== 'electron') return;
  try {
    const root = fs.realpathSync(path.resolve(dir, config.target.cwd));
    const repo = fs.realpathSync(findRepoRoot(dir) ?? dir);
    const rel = path.relative(repo, root);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || readWouldPrompt(root)) return;
    return root;
  } catch { return; }
}

function targetIcon(dir: string, config: ProjectConfig): string | undefined {
  if (config.target.kind === 'web') return targetIcons.get({ kind: 'web', url: config.baseUrl });
  // スマホのアプリの画像はこの PC に無い。Electron は慣用の画像だけ読み、アプリは起動しない
  const root = electronIconRoot(dir, config);
  return root ? targetIcons.get({ kind: 'electron', root }) : undefined;
}

/**
 * いま開いているテスト先のアイコンをサイトから読み直す（#1504）。人が押したときだけ取りに行くので、確認済みでない origin（localhost など）も取る。
 * そのサイトを開いているタブがあればそのセッションで、無ければ /favicon.ico を Cookie なしで。画像の data URL か undefined
 */
async function reloadTargetIcon(): Promise<string | undefined> {
  if (!projectPath) throw new Error(t('テスト先を開いていません'));
  const config = new Project(projectPath).readConfig();
  if (config.target.kind === 'web') {
    const origin = new URL(config.baseUrl).origin;
    for (const host of panes.allHosts()) {
      const icon = await host.siteIcon(origin);
      if (icon) return icon;
    }
    return (await fetchTargetIcon(config.baseUrl).catch(() => undefined)) ?? undefined;
  }
  const root = electronIconRoot(projectPath, config);
  return root ? localTargetIcon(root) : undefined;
}

/**
 * 左の欄の木: テスト先 ▸ セッション（会話）。開いているテスト先はブランチ（worktree）でも、そのテスト先の行になる。
 * 読めないテスト先（消された・動かされた）は行ごと出さない
 */
/** AI の作業の種類ごとの、アイコンの説明での呼び方（言語を替えたら次から替わるよう、その都度引く） */
const aiDoing = (kind: AiBrowserKind): string => ({
  import: t('遷移図に移しています'),
  run: t('テストを実行しています'),
  job: t('テストを作っています'),
  check: t('確かめています'),
  look: t('画面を読んでいます'),
})[kind];

/**
 * そのテスト先で AI が動いているか（返事を考えている・確認項目を組み立てている・探検・実行など）。同じリポジトリのブランチ（worktree）も同じテスト先。
 * 左の欄の印に使う（切り替えても裏で続いていると分かるように）
 */
function aiWorkIn(dir: string): Pick<SessionTreeTarget, 'working' | 'doing' | 'waiting'> {
  try {
    const key = targetKey(dir);
    const rows = aiBrowsers.list().filter((v) => {
      if (!v.running || !v.project) return false;
      try {
        return targetKey(v.project) === key;
      } catch {
        return false;
      }
    });
    const doing = [...new Set(rows.map((v) => aiDoing(v.kind)))];
    const jobsDir = path.join(app.getPath('userData'), 'chats', key);
    // 相談の答え待ち・ログイン待ちは仕事の側でも見る（相談のブラウザを閉じた後・ブラウザを開く前のログイン待ち）
    const waiting = rows.some(aiRowWaiting) || jobs.waitingIn(jobsDir);
    const reviewing = backgroundReview.root !== null && targetKey(backgroundReview.root) === key;
    if (reviewing && !doing.includes(aiDoing('check'))) doing.push(aiDoing('check'));
    const working = reviewing || rows.length > 0 || jobs.activeIn(jobsDir) > 0 || chats.workingRoots().some((root) => sessionKeys(root).key === key);
    if (!working) return {};
    return { working: true, ...(doing.length ? { doing } : {}), ...(waiting ? { waiting: true } : {}) };
  } catch {
    return {};
  }
}

/**
 * AI の行が人の手を待っているか。仕事の行は仕事の側で決める（相談のブラウザの行は、答えた後も仕事が席に着くまで待ちのまま残るため）
 */
function aiRowWaiting(v: AiBrowserView): boolean {
  return v.jobId ? jobs.isWaiting(v.jobId) : v.waiting === true;
}

/**
 * 左の帯の「AI が作業中」の印の元（走っている AI の行・仕事の、テスト先と待ち）が変わったら、renderer に帯を読み直させる。
 * AI の行・仕事は細かく変わるので、組み合わせが変わったときだけ知らせる
 */
let aiWorkSig = '';
function aiWorkChanged(): void {
  const rows = aiBrowsers
    .list()
    .filter((v) => v.running)
    .map((v) => `a:${v.project ?? ''}:${v.kind}:${aiRowWaiting(v) ? 1 : 0}`);
  const js = jobs
    .list()
    .filter((j) => isActive(j.status))
    .map((j) => `j:${jobs.dirOf(j.id) ?? ''}:${jobs.isWaiting(j.id) ? 1 : 0}`);
  const sig = [...rows, ...js].sort().join('|');
  if (sig === aiWorkSig) return;
  aiWorkSig = sig;
  win?.webContents.send('sessions:icons');
}

/** テスト先の見た目（#1470）。自動の画像（favicon）は icon のまま渡し、差し替え・色・文字は look で重ねる */
function lookOf(key: string): { look?: TargetLook } {
  const look = readSettings().targetLooks?.[key];
  return look ? { look } : {};
}

function sessionTree() {
  const seen = new Set<string>();
  const currentKey = projectPath ? sessionKeys(projectPath).key : null;
  const out: SessionTreeTarget[] = [];
  for (const listed of windowTargets()) {
    if (readWouldPrompt(listed) && targetKey(listed) !== currentKey) {
      const key = targetKey(listed);
      const url = readSettings().targetInfo?.[listed]?.baseUrl;
      if (!seen.has(key)) out.push({ path: listed, name: unreadTargetName(listed), current: false, icon: url ? targetIcons.get({ kind: 'web', url }) : undefined, ...lookOf(key), ...aiWorkIn(listed) });
      seen.add(key);
      continue;
    }
    try {
      const key = targetKey(listed);
      if (seen.has(key)) continue;
      seen.add(key);
      const current = key === currentKey;
      const dir = current && projectPath ? projectPath : listed;
      const project = new Project(dir);
      const config = project.readConfig();
      out.push({ path: dir, name: config.name, current, icon: targetIcon(dir, config), ...lookOf(key), ...(config.target.kind !== 'web' ? { appTarget: true } : {}), ...(canAttachRepo(dir) ? { canAttachRepo: true } : {}), ...(newChangesIn(dir) > 0 ? { newChanges: newChangesIn(dir) } : {}), ...(config.target.kind === 'web' && !readWouldPrompt(dir) && repoIdentitySync(dir) ? { track: tracked(dir) } : {}), ...aiWorkIn(dir) });
    } catch {
      // 読めないものは飛ばす
    }
  }
  // 同じリポジトリの別の置き場（echo の取り込み先・Orca の作業場所・CI の clone）は 1 行に（#1445）
  // 隠す置き場で AI が動いている・待っているときは、残す行に印を寄せる
  return collapseSameRepo(out, (row) => sameRepoKeyOf(row.path), (keep, hidden) => {
    const doing = [...new Set([...(keep.doing ?? []), ...(hidden.doing ?? [])])];
    return {
      ...keep,
      ...(keep.working || hidden.working ? { working: true } : {}),
      ...(doing.length ? { doing } : {}),
      ...(keep.waiting || hidden.waiting ? { waiting: true } : {}),
    };
  });
}

/** 同じリポジトリの同じ場所なら同じになる鍵（origin が無い・読むと確認が出るフォルダは null） */
function sameRepoKeyOf(dir: string): string | null {
  if (readWouldPrompt(dir)) return null;
  const id = repoIdentitySync(dir);
  return id ? sameRepoKey(originOfRepoDir(id.repoDir), id.relative) : null;
}

// ---- アプリケーションメニュー ----
// Zed / VS Code と同じく、プロジェクトの開閉は OS のメニューバーから行う
// （ウィンドウ内にボタンを並べない）。メニューはネイティブなので、
// 押された事実だけを renderer に送り、実際の処理は既存の IPC フローに乗せる。

function sendMenuAction(payload: { type: string; dir?: string; url?: string; on?: boolean }): void {
  win?.webContents.send('menu:action', payload);
}

/** 「ブラウザ」メニューの効き先: 見えているアプリの中のブラウザ（ペイン）。2 つ並べているときはページに焦点がある方、なければ A */
function shownBrowser(): SessionPane | null {
  const focused = webContents.getFocusedWebContents();
  const owner = focused ? panes.ownerOf(focused) : null;
  const pane = (owner && panes.paneOf(owner)) ?? panes.a;
  return pane.isOpen && pane.isVisible ? pane : null;
}

const paneIdOf = (sp: SessionPane): PaneId => (sp === panes.pane('b') ? 'b' : 'a');

/** 枠（renderer）に頼む: URL 欄へ・ページ内の検索欄を開く／閉じる／次へ。開くときはページにある焦点を窓へ戻す */
function frameCommand(type: 'url' | 'find' | 'find-close' | 'find-next' | 'find-prev', sp: SessionPane): void {
  if (type === 'url' || type === 'find') win?.webContents.focus();
  win?.webContents.send('browser:command', { type, pane: paneIdOf(sp) });
}

/** 拡大・縮小（ブラウザが見えていればページ、なければアプリの画面） */
function zoomShown(dir: 1 | -1 | 0): void {
  const h = shownBrowser();
  if (h) return h.zoom(dir);
  zoomUi(dir);
}

// ---- echo の画面そのものの拡大・縮小（中のブラウザのページとは別。ディスプレイごとに覚える）----

const uiZoom = (): number => (win && !win.isDestroyed() && win.webContents.getZoomFactor()) || 1;
const windowDisplay = (w: BrowserWindow): string => displayKey(screen.getDisplayMatching(w.getBounds()));

/** 1 段変えて、いまのディスプレイの大きさとして覚える */
function zoomUi(dir: 1 | -1 | 0): void {
  if (!win || win.isDestroyed()) return;
  const key = windowDisplay(win);
  const saved = readSettings().uiZooms;
  writeSettings({ uiZooms: withZoom(saved, key, stepUiZoom(zoomFor(saved, key), dir)) });
  applyUiZoom();
}

/** いまのディスプレイで覚えている大きさにする。ページ・開発者ツール・重ねた部品は別の view なので、場所を合わせ直す */
function applyUiZoom(): void {
  if (!win || win.isDestroyed()) return;
  const zoom = zoomFor(readSettings().uiZooms, windowDisplay(win));
  if (Math.abs(uiZoom() - zoom) > 0.001) win.webContents.setZoomFactor(zoom);
  for (const w of sidePopouts) if (!w.isDestroyed()) w.webContents.setZoomFactor(zoom);
  for (const [pane, rect] of paneRects) panes.pane(pane)?.setBounds(toWindowPx(rect, zoom));
  if (devtoolsRect) devtools.setRect(toWindowPx(devtoolsRect, zoom));
  rescaleOverViews();
  win.webContents.send('settings:uiZoomChanged', zoom);
}

/** renderer から最後に届いた、ページと開発者ツールの場所（元の窓の CSS px） */
const paneRects = new Map<PaneId, OverRect>();
let devtoolsRect: OverRect | null = null;

/** 元の窓の CSS px → 窓の中の px（丸めは受け手がする） */
const toWindowPx = (r: OverRect, zoom = uiZoom()): OverRect => ({ x: r.x * zoom, y: r.y * zoom, width: r.width * zoom, height: r.height * zoom });

/** 右クリックのメニューを出す場所（元の窓の CSS px → 窓の中の px） */
const menuAt = (at?: { x: number; y: number }) => ({ x: Math.round((at?.x ?? 0) * uiZoom()), y: Math.round((at?.y ?? 0) * uiZoom()) });

/** ⌘D（見えているタブをお気に入りに）。中身はブラウザの IPC と一緒に作る */
let addShownFavorite: ((pane: PaneId) => void) | null = null;
/** CLI（browser bookmark）からのお気に入りの一覧・変更。中身はブラウザの IPC と一緒に作る */
let controlBookmarks: ((change: ControlBookmarkChange | undefined) => Promise<ControlReply>) | null = null;

type AppMenuNode = {
  id: string;
  type: 'normal' | 'separator' | 'checkbox' | 'radio' | 'submenu';
  label: string;
  enabled: boolean;
  checked: boolean;
  accelerator?: string;
  submenu?: AppMenuNode[];
};

// role だけの項目は Electron の既定の名前（英語）なので、自前で描くときは日本語にする
const ROLE_LABEL: Record<string, string> = {
  undo: t('元に戻す'),
  redo: t('やり直す'),
  cut: t('切り取り'),
  copy: t('コピー'),
  paste: t('貼り付け'),
  pasteandmatchstyle: t('スタイルを合わせて貼り付け'),
  delete: t('削除'),
  selectall: t('すべて選択'),
  reload: t('再読み込み'),
  forcereload: t('強制的に再読み込み'),
  toggledevtools: t('開発者ツール'),
  resetzoom: t('実際のサイズ'),
  zoomin: t('拡大'),
  zoomout: t('縮小'),
  togglefullscreen: t('フルスクリーン'),
  minimize: t('最小化'),
  zoom: t('拡大／縮小'),
  close: t('ウィンドウを閉じる'),
  quit: t('終了'),
};

/** アプリメニューを renderer で描ける形にする（Windows / Linux のヘッダーの ☰ 用） */
function serializeMenu(menu: Menu, prefix: string): AppMenuNode[] {
  return menu.items.flatMap((item, i) => {
    if (!item.visible) return [];
    const id = prefix ? `${prefix}.${i}` : String(i);
    // role だけの項目（コピー・再読み込み等）は既定のショートカットを Electron の内部から読む
    const accel =
      item.accelerator ??
      (item as MenuItem & { getDefaultRoleAccelerator?: () => string | undefined }).getDefaultRoleAccelerator?.();
    return [
      {
        id,
        type: item.submenu
          ? 'submenu'
          : item.type === 'separator' || item.type === 'checkbox' || item.type === 'radio'
            ? item.type
            : 'normal',
        label: (item.role && ROLE_LABEL[item.role.toLowerCase()]) || item.label,
        enabled: item.enabled,
        checked: item.checked,
        accelerator: accel ? String(accel).replace(/\b(CommandOrControl|CmdOrCtrl)\b/g, 'Ctrl') : undefined,
        submenu: item.submenu ? serializeMenu(item.submenu, id) : undefined,
      },
    ];
  });
}

function buildMenu(): void {
  const recents = (readSettings().recent ?? []).slice(0, 8);
  const hasProject = Boolean(projectPath);
  const isMac = process.platform === 'darwin';
  const aboutItems: MenuItemConstructorOptions[] = [
    { role: 'about', label: t('{name} について', { name: appDisplayName(app) }) },
    {
      label: t('アップデートを確認…'),
      click: () => void updater?.check(true),
    },
    {
      label: t('自動でアップデートを確認'),
      type: 'checkbox',
      checked: readSettings().autoUpdateCheck !== false,
      click: (item) => updater?.setAutoCheck(item.checked),
    },
    // 配信先から受け取る版だけ（ソースから更新の版は main をそのまま作るので要らない）
    ...(updater instanceof Updater && updater.enabled
      ? [
          {
            label: t('受け取る版'),
            submenu: channelMenuChoices(readSettings().updateChannel, app.getVersion()).map(({ channel, checked }) => ({
              label: { latest: t('正式版'), rc: t('先行版'), dev: t('開発版（毎晩）') }[channel],
              type: 'radio' as const,
              checked,
              click: () => {
                writeSettings({ updateChannel: channel });
                void updater?.check(true);
              },
            })),
          },
        ]
      : []),
  ];
  const settingsItem: MenuItemConstructorOptions = {
    label: t('設定…'),
    accelerator: 'CmdOrCtrl+,',
    enabled: hasProject,
    click: () => sendMenuAction({ type: 'open-settings' }),
  };
  const template: MenuItemConstructorOptions[] = [];
  // アプリ名のメニューは mac だけ。Windows ではメニュー名が package 名のまま並んでしまうので、
  // 中身を「ファイル」（設定）と「ヘルプ」（について・アップデート）に分けて入れる
  if (isMac) {
    template.push({
      // 標準の appMenu 相当 + Zed / VS Code と同じ「設定… ⌘,」
      label: appDisplayName(app),
      submenu: [
        ...aboutItems,
        { type: 'separator' },
        settingsItem,
        { type: 'separator' },
        { role: 'services', label: t('サービス') },
        { type: 'separator' },
        { role: 'hide', label: t('{name} を隠す', { name: appDisplayName(app) }) },
        { role: 'hideOthers', label: t('ほかを隠す') },
        { role: 'unhide', label: t('すべてを表示') },
        { type: 'separator' },
        { role: 'quit', label: t('{name} を終了', { name: appDisplayName(app) }) },
      ],
    });
  }
  template.push(
    {
      label: t('ファイル'),
      submenu: [
        {
          label: t('新しいテスト先…'),
          accelerator: 'CmdOrCtrl+N',
          click: () => sendMenuAction({ type: 'new-project' }),
        },
        {
          label: t('リポジトリから取り込む…'),
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction({ type: 'open-dialog' }),
        },
        {
          label: t('最近使ったテスト先'),
          submenu: recents.length
            ? recents.map((dir) => ({
                label: path.basename(dir),
                sublabel: shortenHome(dir, os.homedir()),
                click: () => sendMenuAction({ type: 'open-recent', dir }),
              }))
            : [{ label: t('（なし）'), enabled: false } as MenuItemConstructorOptions],
        },
        { type: 'separator' },
        {
          label: isMac ? t('Finder でテスト先のフォルダを表示') : t('エクスプローラーでテスト先のフォルダを表示'),
          enabled: hasProject,
          click: () => sendMenuAction({ type: 'reveal' }),
        },
        {
          label: t('テスト先を閉じる'),
          accelerator: 'Shift+CmdOrCtrl+W',
          enabled: hasProject,
          click: () => sendMenuAction({ type: 'close-project' }),
        },
        { type: 'separator' },
        ...(isMac ? [] : [settingsItem, { type: 'separator' } as MenuItemConstructorOptions]),
        // ⌘W は「ブラウザ」のタブを閉じるに譲る（ブラウザが見えていないときはそちらがウィンドウを閉じる）
        { label: t('ウィンドウを閉じる'), click: () => BrowserWindow.getFocusedWindow()?.close() },
        ...(isMac ? [] : [{ role: 'quit', label: t('終了') } as MenuItemConstructorOptions]),
      ],
    },
    { role: 'editMenu', label: t('編集') },
    {
      label: tc('menu', '表示'),
      submenu: [
        { label: t('拡大'), accelerator: 'CmdOrCtrl+Plus', click: () => zoomShown(1) },
        // ページに焦点があるときの ⌘= ⌘;（JIS の + のキー）はページのキー（page-keys）で拾う
        { label: t('縮小'), accelerator: 'CmdOrCtrl+-', click: () => zoomShown(-1) },
        { label: t('実際の大きさ'), accelerator: 'CmdOrCtrl+0', click: () => zoomShown(0) },
        { type: 'separator' },
        // キーは画面（App の keydown）とページ（browser-host）で拾う（Windows の AltGr の文字と JIS の + のため）。ここでは見せるだけ
        { label: t('echo の画面を拡大'), accelerator: 'Alt+CmdOrCtrl+Plus', registerAccelerator: false, click: () => zoomUi(1) },
        { label: t('echo の画面を縮小'), accelerator: 'Alt+CmdOrCtrl+-', registerAccelerator: false, click: () => zoomUi(-1) },
        { label: t('echo の画面を元の大きさに'), accelerator: 'Alt+CmdOrCtrl+0', registerAccelerator: false, click: () => zoomUi(0) },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('フルスクリーン') },
        { role: 'toggleDevTools', label: t('echo の開発者ツール'), accelerator: 'Alt+Shift+CmdOrCtrl+I' },
      ],
    },
    {
      // アプリの中のブラウザ（echo-browser）。見えているペイン（2 つ並べているときはページに焦点がある方）に効く
      label: t('ブラウザ'),
      submenu: [
        { label: t('新しいタブ'), accelerator: 'CmdOrCtrl+T', click: () => shownBrowser()?.newTab() },
        { label: t('閉じたタブを開き直す'), accelerator: 'Shift+CmdOrCtrl+T', click: () => void shownBrowser()?.reopenClosed() },
        {
          label: t('タブを閉じる'),
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            // 右の欄の別窓に焦点があれば、その窓を閉じる（元の窓に戻す）
            const focused = BrowserWindow.getFocusedWindow();
            if (focused && sidePopouts.has(focused)) return focused.close();
            const h = shownBrowser();
            if (h && h.activeTabId) h.closeTab(h.activeTabId);
            else BrowserWindow.getFocusedWindow()?.close();
          },
        },
        { label: t('次のタブ'), accelerator: 'Control+Tab', click: () => shownBrowser()?.nextTab(1) },
        { label: t('前のタブ'), accelerator: 'Control+Shift+Tab', click: () => shownBrowser()?.nextTab(-1) },
        { type: 'separator' },
        {
          label: t('アドレス欄へ'),
          accelerator: 'CmdOrCtrl+L',
          click: () => {
            const h = shownBrowser();
            if (h) frameCommand('url', h);
          },
        },
        {
          // ⌘F はアプリの「一覧の検索欄へ」と重なるので、キーはページに焦点があるとき（page-keys）と、ブラウザモードの renderer が拾う
          label: t('ページ内を検索'),
          accelerator: 'CmdOrCtrl+F',
          registerAccelerator: false,
          click: () => {
            const h = shownBrowser();
            if (h) frameCommand('find', h);
          },
        },
        {
          label: t('次を検索'),
          accelerator: 'CmdOrCtrl+G',
          click: () => {
            const h = shownBrowser();
            if (h) frameCommand('find-next', h);
          },
        },
        {
          label: t('前を検索'),
          accelerator: 'Shift+CmdOrCtrl+G',
          click: () => {
            const h = shownBrowser();
            if (h) frameCommand('find-prev', h);
          },
        },
        { type: 'separator' },
        {
          // ⌘D はページが先（スプレッドシートの「下へコピー」・デザインツールの「複製」など、ページ自身が使うことがある）。
          // メニューでは奪わず、ページが使わなかったときだけタブの preload が知らせてくる（browser:bookmark-key）。
          // アプリの画面に焦点があるときは renderer が拾う
          label: t('お気に入りに足す'),
          accelerator: 'CmdOrCtrl+D',
          registerAccelerator: false,
          click: () => {
            const h = shownBrowser();
            if (h) addShownFavorite?.(h === panes.pane('b') ? 'b' : 'a');
          },
        },
        { type: 'separator' },
        { label: t('戻る'), accelerator: 'CmdOrCtrl+[', click: () => shownBrowser()?.navigate('back') },
        { label: t('進む'), accelerator: 'CmdOrCtrl+]', click: () => shownBrowser()?.navigate('forward') },
        {
          label: t('再読み込み'),
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            const h = shownBrowser();
            if (h) h.navigate('reload');
            else if (!app.isPackaged) win?.webContents.reload();
          },
        },
        { label: t('キャッシュを使わずに再読み込み'), accelerator: 'Shift+CmdOrCtrl+R', click: () => shownBrowser()?.reloadHard() },
        { type: 'separator' },
        {
          label: t('URL をコピー'),
          accelerator: 'Shift+CmdOrCtrl+C',
          click: () => {
            const url = shownBrowser()?.state().url;
            if (url) clipboard.writeText(url);
          },
        },
        // マウスも焦点もページに置いたまま写す（重ねている間だけ出るメニューも残る。#1664）。キーは ⌘D と同じくページが先で、使わなかったときだけ受ける（browser:issue-key）。echo の画面に焦点があるときは renderer が拾う
        { label: t('Issue を書く'), accelerator: 'Shift+CmdOrCtrl+S', registerAccelerator: false, click: () => sendMenuAction({ type: 'write-issue' }) },
        { label: t('印刷…'), accelerator: 'CmdOrCtrl+P', click: () => shownBrowser()?.print() },
        // 開け閉めの切り替え（右の欄で開発者ツールを出していれば前のタブに戻す。renderer が決める）
        {
          label: t('ページの開発者ツール'),
          accelerator: 'Alt+CmdOrCtrl+I',
          click: () => {
            const host = shownBrowser()?.host;
            if (!host) return;
            devtoolsPane = panes.paneOf(host) === panes.pane('b') ? 'b' : 'a';
            sendMenuAction({ type: 'side-devtools-toggle' });
            devtools.sync();
          },
        },
      ],
    },
    { role: 'windowMenu', label: t('ウィンドウ') },
    {
      role: 'help',
      label: t('ヘルプ'),
      submenu: [
        {
          // テスト先「gnosis-echo」（試すページ）を開く。消していれば作り直し、終えた・飛ばしたチュートリアルもまた出す
          label: t('echo を試す'),
          click: () => {
            onboarding.restartTutorial();
            sendMenuAction({ type: 'open-try', dir: tryTargetDir() });
          },
        },
        {
          label: t('gnosis-echo.com を開く'),
          click: () => void shell.openExternal('https://gnosis-echo.com'),
        },
        {
          label: t('問い合わせる…'),
          click: () => void shell.openExternal(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(t('gnosis-echo について'))}`),
        },
        { type: 'separator' },
        {
          label: t('診断情報を書き出す…'),
          click: () => void exportDiagnostics(win),
        },
        {
          label: t('クラッシュ記録のフォルダを開く'),
          click: () => revealCrashDumps(),
        },
        ...(isMac ? [] : [{ type: 'separator' } as MenuItemConstructorOptions, ...aboutItems]),
      ],
    },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * タグを全部持つテスト（AND）の id。形は core の normalizeTag / tagsOf / hasAllTags で CLI の run --tag と同じ。
 * 形に合わないタグはどのテストにも合わない。画面の「タグで実行」と app run --tag がこれを呼ぶ
 */
function testIdsWithTags(project: Project, tags: readonly string[]): string[] {
  const want = tags.map((x) => normalizeTag(x) ?? x.trim());
  return listTestGraphs(project).flatMap((e) => (e.ok && hasAllTags(tagsOf(e.graph), want) ? [e.graph.id] : []));
}

/** 実行の頼み（ぜんぶ・1 件・テスト・選んだテスト・タグ）を、走らせるケースにする */
function casesFor(project: Project, mode: RunMode, caseId?: string | string[]): RunCase[] {
  let cases: RunCase[];
  if (mode === 'set') {
    // 右のテスト一覧で選んだテストだけ
    const ids = Array.isArray(caseId) ? caseId : [];
    if (ids.length === 0) throw new Error(t('テストが選ばれていません'));
    cases = ids.flatMap((id) => runGraphFor(project, id));
  } else if (mode === 'tag') {
    // タグに合うテスト（複数は AND。選び方は app run --tag と同じ testIdsWithTags）。0 件は「ぜんぶ」や成功に化けさせず、理由つきで断る
    const tags = Array.isArray(caseId) ? caseId : [];
    if (tags.length === 0) throw new Error(t('タグが指定されていません'));
    const ids = testIdsWithTags(project, tags);
    if (ids.length === 0) throw new Error(t('タグ「{tags}」に合うテストがありません', { tags: tags.join(t('」「')) }));
    const runnable = ids.filter((id) => {
      const r = planTest(project, id);
      return r.problems.length === 0;
    });
    if (runnable.length === 0) throw new Error(t('タグ「{tags}」のテストは直すところがあって走らせられません', { tags: tags.join(t('」「')) }));
    cases = runnable.flatMap((id) => runGraphFor(project, id));
  } else if (typeof caseId !== 'string' && caseId !== undefined) {
    throw new Error(t('テストの指定が正しくありません'));
  } else if (mode === 'one') {
    // 遷移図の操作 1 件。古い形の操作（cases/）の id なら今までどおり
    if (!caseId) throw new Error(t('操作が指定されていません'));
    cases = [findHand(loadModel(project).model, caseId) ? runHandFor(project, caseId) : runCaseFor(project, caseId)];
  } else if (mode === 'test') {
    if (!caseId) throw new Error(t('テストが指定されていません'));
    cases = runGraphFor(project, caseId);
  } else {
    // ぜんぶ実行 = テスト（tests/）全部。問題のあるテストと、タスクの節のあるテスト（選んだときだけ流す）は飛ばす
    const graphs = listTestGraphs(project).flatMap((e) => {
      if (!e.ok || graphHasTask(project, e.graph)) return [];
      const r = planTest(project, e.graph.id);
      return r.problems.length === 0 ? [e.graph.id] : [];
    });
    cases = graphs.flatMap((id) => runGraphFor(project, id));
  }
  return cases;
}

/** 実行を始める。止まっても（更新・終了）続きから流し直せるよう、頼まれた中身を設定に控え、終われば消す */
/** いま走っているのは、変更（PR / MR）の確認が流したテストか */
let reviewTestsRunning = false;

function startRun(
  project: Project,
  mode: RunMode,
  caseId: string | string[] | undefined,
  cases: RunCase[],
  done: string[] = [],
  trigger: RunTrigger = 'manual',
  review = false,
  background = false,
  onStarted?: (runId: string) => void,
): Promise<string> {
  if (!review && observeReviewStep?.busy()) throw new Error(t('別の AI 操作またはテストが実行中です'));
  if (controller.busy) throw new Error(runBook.backgroundRoot ? runningRefusal() : t('すでに実行中です'));
  // Reviews persist their own execution ID and wait for explicit resume. Do not also auto-resume them at startup.
  // 裏の実行も続きを控えない（止まった後、次に開いたテスト先で勝手に走り出さないように。CLI が頼み直す）
  if (!background) writeSettings({ pendingRun: review ? undefined : { project: project.root, mode, caseId, done, ...(trigger !== 'manual' ? { trigger } : {}) } });
  nextRunMode = mode === 'test' ? 'one' : mode === 'set' || mode === 'tag' ? 'all' : mode;
  // どのタグで回したかは記録（runs.label）に残す。人が付ける名前の欄はまだ無いので、ぶつからない
  const label = mode === 'tag' && Array.isArray(caseId) ? tagRunLabel(caseId) : undefined;
  reviewTestsRunning = review;
  return controller
    .start(project, cases, {
      trigger,
      ...(label ? { label } : {}),
      allowApp: (target) => appLaunchConfirmed(app.getPath('userData'), project.root, target),
      ...(background ? { unattended: 'background' as const, ownBrowser: true } : {}),
      ...(onStarted ? { onStarted } : {}),
    })
    .finally(() => {
      if (review) reviewTestsRunning = false;
      if (!quitting && !background) writeSettings({ pendingRun: undefined });
    });
}

/** どの回が裏の実行（画面で開いていないテスト先を CLI が走らせる #1196）かと、回ごとの要約 */
const runBook = new RunBook();

/** 実行中で始められないときの断り（裏で走っているなら、そのテスト先の名前つき） */
function runningRefusal(): string {
  const root = runBook.backgroundRoot;
  return root
    ? t('テスト先「{name}」を裏で実行中です。終わってから頼んでください（app status で様子を見る）', { name: targetNameOf(root) })
    : t('実行中です。終わってから頼む（app status で様子を見る）');
}

/**
 * CLI の app run が、画面で開いていないテスト先を裏で走らせる（#1196）。人が見ている画面（テスト先・タブ）は替えない。
 * 人がいない前提（ログインは頼まずに飛ばし、画面での操作待ちは待たずに失敗）で、echo のタブを借りず自前の見えないブラウザで走る。
 * 始められなければ理由を throw する（app run がそのまま返す）
 */
function startBackgroundRun(project: Project, mode: RunMode, caseId: string | string[] | undefined, onStarted: (runId: string) => void): Promise<string> {
  if (chats.busyIn(project.root)) throw new Error(t('AI が考えている最中は実行できません。少し待ってから実行してください'));
  const config = project.readConfig();
  requireRunnable(config);
  // 裏では人に聞けない。確かめたことのない起動内容なら走らせない
  if (config.target.kind === 'electron' && !appLaunchConfirmed(app.getPath('userData'), project.root, config.target)) throw new Error(t('このアプリの起動を確かめていません。一度、手で実行してください'));
  const cases = casesFor(project, mode, caseId);
  return runBook.inBackground(project.root, onStarted, (started) => startRun(project, mode, caseId, cases, [], 'cli', false, true, started));
}

let appLaunchAsking = false;

/** project.yaml に書かれたアプリを起動する前に、初めて・内容が変わったときだけ人に確かめる（開いたリポジトリの中身が手元で動くため） */
async function confirmAppLaunch(root: string, target: Extract<ProjectTarget, { kind: 'electron' }>): Promise<void> {
  if (appLaunchAsking) throw new Error(t('アプリの起動を確かめている最中です'));
  appLaunchAsking = true;
  try {
    const options = {
      type: 'warning' as const,
      message: t('このアプリを起動しますか？'),
      detail: `${t('project.yaml に書かれた内容で、この PC でプログラムが動きます。信頼できるリポジトリのときだけ起動してください。場所・cwd・args が同じ間は、中身が更新されても聞き直しません。')}\n\n${shortenHome(root, os.homedir())}\ncwd: ${target.cwd}\nargs: ${target.args.join(' ')}`,
      buttons: [t('起動する'), t('やめる')],
      defaultId: 1,
      cancelId: 1,
    };
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response !== 0) throw new Error(t('アプリの起動をやめました'));
    confirmAppLaunchSaved(app.getPath('userData'), root, target);
  } finally {
    appLaunchAsking = false;
  }
}

/** AI がアプリを起動する前（会話・払い出し）: まだ確かめていない起動内容なら人に確かめ、確かめた内容のままかを見直す */
async function ensureAppLaunch(project: Project): Promise<void> {
  const target = project.readConfig().target;
  if (target.kind !== 'electron' || appLaunchConfirmed(app.getPath('userData'), project.root, target)) return;
  // 画面に出ていないテスト先のアプリの起動は聞かない（人がどのテスト先の話か分からない）
  if (currentProject()?.root !== project.root) throw new Error(notShownTarget(project.root));
  await confirmAppLaunch(project.root, target);
  const now = project.readConfig().target;
  if (now.kind !== 'electron' || !appLaunchConfirmed(app.getPath('userData'), project.root, now)) throw new Error(t('アプリの起動を確かめている間に状況が変わりました。もう一度開いてください'));
}

// AI の試し走りも、確かめていないアプリは起動しない（裏の仕事・再開した仕事も）
ExploreSession.appAllowed = (root, target) => appLaunchConfirmed(app.getPath('userData'), root, target);

/** 人が触るために echo の中で開いた Electron のアプリ（テスト先ごと。データはアカウントごとに残す） */
const appWindows = new AppWindows({
  dataDir: (root, account) => path.join(app.getPath('userData'), 'app-data', projectKeyOf(root), account),
  // 開発起動はキーチェーンの確認で止まらないよう封をしない（userData も配布版と別）
  crypt: app.isPackaged ? osCrypt : null,
  onChange: (root, state) => {
    if (currentProject()?.root === root) win?.webContents.send('app:window', withPrepare(currentProject(), state));
  },
  onFrame: (root, frame) => {
    if (currentProject()?.root === root) win?.webContents.send('app:frame', frame);
  },
});

/**
 * 人が触るために echo の中に映すスマホ（Android）の端末（テスト先ごと）。画面と IPC は Electron と同じ app:* を使う。
 * PC でリポジトリのコードは動かさず、端末に渡す値は project.yaml を読む時に形を確かめているので、起動の確認は出さない
 */
const androidWindows = new AndroidWindows({
  tools: () => androidTools({ env: process.env, home: os.homedir(), platform: process.platform, exists: (f) => fs.existsSync(f) }),
  exec: (file, args, timeout) =>
    new Promise((resolve) => execFile(file, args, { encoding: 'buffer', timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (e, out) => resolve(e ? null : out))),
  spawn: (file, args) => {
    const child = spawn(file, args, { stdio: 'ignore', windowsHide: true });
    return {
      kill: () => void child.kill(),
      // 起動できなかった（ENOENT 等）は error で届く。受けないと main の例外になる
      onExit: (cb) => {
        child.on('exit', (code) => cb(code));
        child.on('error', (e) => cb(null, e));
      },
    };
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  onChange: (root, state) => {
    if (currentProject()?.root === root) win?.webContents.send('app:window', state);
  },
  onFrame: (root, frame) => {
    if (currentProject()?.root === root) win?.webContents.send('app:frame', frame);
  },
});

/** いまのテスト先の「アプリ」の状態（Electron・スマホ。Web なら null） */
function appWindowState(p: Project): ReturnType<AppWindows['state']> | null {
  const kind = p.readConfig().target.kind;
  if (kind === 'electron') return withPrepare(p, appWindows.state(p.root, DEFAULT_ACCOUNT));
  if (kind === 'mobile') return androidWindows.state(p.root);
  return null;
}

/** いまのテスト先がスマホなら、その端末の映しを使う（Electron の口と同じ名前で振り分ける） */
function isMobileProject(p: Project): boolean {
  try {
    return p.readConfig().target.kind === 'mobile';
  } catch {
    return false;
  }
}

/** いまのテスト先のアプリを開く（echo の中に映す）。起動の確認はテストの実行と同じ（初めて・内容が変わったときだけ） */
async function openAppWindow(): Promise<ReturnType<AppWindows['state']>> {
  const project = currentProject();
  if (!project) throw new Error(t('テスト先を開いていません'));
  const target = project.readConfig().target;
  if (target.kind === 'mobile') return androidWindows.open(project.root, target, DEFAULT_ACCOUNT);
  if (target.kind !== 'electron') throw new Error(t('このテスト先はアプリではありません'));
  // まだ一度もビルドしていない（取り込んだばかり）なら、断らずに準備へ回す。準備の確認は prepareAppWindow が取る
  if ((target.prepare?.length ?? 0) > 0 && appBuildMissing(resolveAppCwd(project.root, target.cwd), target.args)) return prepareAppWindow();
  if (!appLaunchConfirmed(app.getPath('userData'), project.root, target)) {
    await confirmAppLaunch(project.root, target);
    const now = currentProject()?.readConfig().target;
    const same = now?.kind === 'electron' && appLaunchConfirmed(app.getPath('userData'), project.root, now);
    if (currentProject()?.root !== project.root || !same) throw new Error(t('アプリの起動を確かめている間に状況が変わりました。もう一度開いてください'));
  }
  return withPrepare(project, await appWindows.open(project.root, target, DEFAULT_ACCOUNT));
}

/** 画面に「準備する」を出すか（project.yaml の target に prepare があるか） */
function withPrepare(project: Project | null, state: ReturnType<AppWindows['state']>): ReturnType<AppWindows['state']> {
  let canPrepare = false;
  try {
    const target = project?.readConfig().target;
    canPrepare = target?.kind === 'electron' && (target.prepare?.length ?? 0) > 0;
  } catch {
    // 読めない project.yaml は出さない
  }
  return { ...state, canPrepare };
}

/** project.yaml の準備のコマンドを流す前に、初めて・内容が変わったときだけ人に確かめる（起動と同じく、開いたリポジトリの中身が手元で動くため） */
async function confirmAppPrepare(root: string, commands: string[]): Promise<void> {
  if (appPrepareConfirmed(app.getPath('userData'), root, commands)) return;
  const options = {
    type: 'warning' as const,
    message: t('このリポジトリを準備しますか？'),
    detail: `${t('project.yaml に書かれたコマンドを、リポジトリの一番上で順に流します。依存するパッケージの取得やビルドで、この PC でプログラムが動きます。信頼できるリポジトリのときだけ準備してください。コマンドが同じ間は、リポジトリの中身が更新されても聞き直しません。')}\n\n${shortenHome(root, os.homedir())}\n${commands.map((c) => `$ ${c}`).join('\n')}`,
    buttons: [t('準備する'), t('やめる')],
    defaultId: 1,
    cancelId: 1,
  };
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  if (response !== 0) throw new Error(t('準備をやめました'));
  confirmAppPrepareSaved(app.getPath('userData'), root, commands);
}

/** いまのテスト先のリポジトリを準備する（npm ci・ビルドなど。取り込んだばかりのリポジトリは動かない） */
async function prepareAppWindow(): Promise<ReturnType<AppWindows['state']>> {
  const project = currentProject();
  if (!project) throw new Error(t('テスト先を開いていません'));
  const target = project.readConfig().target;
  if (target.kind !== 'electron') throw new Error(t('このテスト先はアプリではありません'));
  const commands = target.prepare ?? [];
  if (commands.length === 0) throw new Error(t('project.yaml の target に prepare がありません'));
  await confirmAppPrepare(project.root, commands);
  // 確かめている間に project.yaml が変わったら、確かめた内容で流さない
  const now = currentProject()?.readConfig().target;
  if (currentProject()?.root !== project.root || now?.kind !== 'electron' || JSON.stringify(now.prepare ?? []) !== JSON.stringify(commands)) {
    throw new Error(t('準備を確かめている間に状況が変わりました。もう一度押してください'));
  }
  // 終わるのを待たない（長い。進み具合は app:window で届く）
  void appWindows.prepare(project.root, now, DEFAULT_ACCOUNT).catch((e: unknown) => sessionLog(`app prepare failed: ${e instanceof Error ? e.message : String(e)}`));
  return withPrepare(project, appWindows.state(project.root, DEFAULT_ACCOUNT));
}

/** 人（画面・CLI）が始める実行。trigger は記録に残すきっかけ（画面は manual、動いているアプリに頼む app run は cli） */
function startRunByPerson(mode: RunMode, caseId?: string | string[], trigger: RunTrigger = 'manual', onStarted?: (runId: string) => void): Promise<string> {
  const yielded = backgroundTests.yield();
  if (yielded) return yielded.then(() => startRunByPerson(mode, caseId, trigger, onStarted));
  const project = currentProject();
  if (!project) throw new Error(t('テスト先を開いていません'));
  // 別のテスト先で考えている会話は、このテスト先のタブに触らない（切り替えたら断る）ので止めない
  if (chats.busyIn(project.root)) throw new Error(t('AI が考えている最中は実行できません。少し待ってから実行してください'));
  if (browserHost.waitingLogin) throw new Error(t('ログイン用のブラウザを閉じてから実行してください'));
  const config = project.readConfig();
  requireRunnable(config);
  // 始められないときはここまでで同期に断る（app run がこの断りをそのまま返す）。確かめるのはその後
  const cases = casesFor(project, mode, caseId);
  const go = () => {
    const runMode = mode === 'test' ? 'one' : mode === 'set' || mode === 'tag' ? 'all' : mode;
    track('run_started', { mode: runMode, tests: toCountBucket(cases.length) });
    // ログインの有無はここでは見ない。必要になった時点（保存が無い・切れている）で
    // 実行を対応待ちにしてログインを頼み、保存した状態で続ける。
    return startRun(project, mode, caseId, cases, [], trigger, false, false, onStarted);
  };
  if (config.target.kind !== 'electron' || appLaunchConfirmed(app.getPath('userData'), project.root, config.target)) return go();
  return confirmAppLaunch(project.root, config.target).then(() => {
    // 確かめている間に別の実行が始まった・テスト先が替わったかもしれない
    const now = currentProject()?.readConfig().target;
    const same = now?.kind === 'electron' && appLaunchConfirmed(app.getPath('userData'), project.root, now);
    if (controller.busy || currentProject()?.root !== project.root || !same) throw new Error(t('アプリの起動を確かめている間に状況が変わりました。もう一度実行してください'));
    return go();
  });
}

// ---- 定期実行（アプリ内。設定の「自動で確かめる」）----

function listSchedules(): Schedule[] {
  const settings = readSettings();
  return [...(settings.schedules ?? []), ...(settings.tagSchedules ?? [])];
}

function writeSchedules(schedules: Schedule[]): void {
  writeSettings(scheduleStorage(schedules));
}

/**
 * いま走っている（始めようとしている）定期実行。queue:start で runId を結び、queue:end で結果を行に書く。
 * 一度に走る実行は 1 つなので、取り違えない
 */
let scheduledRun: { scheduleId: string; runId?: string } | null = null;

/** 定期実行の行の「起きたこと」に結果を書く（その行が消されていれば何もしない） */
function recordScheduleResult(scheduleId: string, result: NonNullable<ScheduleOutcome['result']>): void {
  writeSchedules(listSchedules().map((s) => (s.id === scheduleId && s.last ? { ...s, last: { ...s.last, result } } : s)));
}

/** 対象を決めるのに要る、いまあるテスト（読めるものだけ。タグは core の tagsOf で整えたもの） */
function scheduleTests(project: Project): ScheduleTest[] {
  return listTestGraphs(project).flatMap((e) => (e.ok ? [{ id: e.graph.id, title: e.graph.title, tags: tagsOf(e.graph), ...(graphHasTask(project, e.graph) ? { task: true } : {}) }] : []));
}

/**
 * 時刻が来た定期実行を走らせる。対象は「ぜんぶ / テストの id / タグ」のどれか 1 つ。
 * タグに合うテストが無い・合うものが全部保留なら走らせず、理由を throw する（行の「起きたこと」に残る。黙って「ぜんぶ」や成功にしない）
 */
function startScheduledRun(s: Schedule): Promise<void> {
  const project = currentProject();
  if (!project) throw new Error(t('テスト先を開いていません'));
  const config = project.readConfig();
  requireRunnable(config);
  // 定期実行は人がいないので聞けない。確かめたことのない起動内容なら走らせない
  if (config.target.kind === 'electron' && !appLaunchConfirmed(app.getPath('userData'), project.root, config.target)) throw new Error(t('このアプリの起動を確かめていません。一度、手で実行してください'));
  const target = resolveTarget(s, scheduleTests(project));
  if (target.error) throw new Error(target.error);
  const mode: RunMode = target.by === 'all' ? 'all' : 'set';
  let ids = target.by === 'all' ? undefined : target.run;
  if (target.by === 'tags') {
    // タグで実行（casesFor の 'tag'）と同じく、直すところのあるテストは外す（1 件混ざって回全体が始まらないように）
    ids = target.run.filter((id) => {
      const r = planTest(project, id);
      return r.problems.length === 0;
    });
    if (ids.length === 0) throw new Error(t('タグ「{tags}」のテストは直すところがあって走らせられません', { tags: (s.tags ?? []).join(t('」「')) }));
  }
  const cases = casesFor(project, mode, ids);
  if (cases.length === 0) throw new Error(t('実行できるテストがありません'));
  track('run_started', { mode: 'all', tests: toCountBucket(cases.length) });
  const what =
    target.by === 'tags'
      ? t('タグ {tags}: {n} 件', { tags: (s.tags ?? []).join(' '), n: target.run.length }) + (target.held.length ? t('・保留 {n} 件', { n: target.held.length }) : '')
      : target.by === 'tests'
        ? t('テスト {n} 件', { n: target.run.length })
        : t('ぜんぶ');
  win?.webContents.send('run:event', { type: 'log', message: t('定期実行（{cron}）を始めます: {what}', { cron: s.cron, what }) });
  // queue:start は準備を待ってから出る。結び先は呼ぶ前に置き、始められなければ下の finally で外す（準備中も busy なので、別の回とは結ばれない）
  const pending = { scheduleId: s.id };
  scheduledRun = pending;
  try {
    return startRun(project, mode, ids, cases, [], 'schedule').then(() => undefined).finally(() => {
      if (scheduledRun === pending) scheduledRun = null;
    });
  } catch (e) {
    scheduledRun = null;
    throw e;
  }
}

const scheduler = new Scheduler({
  list: listSchedules,
  save: (id, patch) => writeSchedules(listSchedules().map((s) => (s.id === id ? { ...s, ...patch } : s))),
  projectKey: () => (projectPath ? projectKeyOf(projectPath) : null),
  // 人が始める実行と同じ条件で止める（AI が考えている最中・ログイン用のブラウザが開いている間は始めない）
  busy: () => {
    // 時刻が来た実行にも裏の確認のテストは譲る（止め終わった次の回で始まる）
    void backgroundTests.yield();
    return controller.busy || chats.busy || browserHost.waitingLogin;
  },
  start: startScheduledRun,
  log: (message) => win?.webContents.send('run:event', { type: 'log', message }),
});

/**
 * 画面に出す定期実行（開いているプロジェクトの分、次回つき）。running はいま走っている定期実行、waiting はその実行が人の手を待っている種類。
 * by = どれで選んだか、count = いま走る件数、held = タグに合うが人が確かめていないテスト、
 * login = 対象（走るもの・保留）が使うのに、まだログインを保存していないアカウント（定期実行は人に頼めず飛ばすので、先に画面でログインしておく）、
 * error = 書き方の誤り・いま走らせられない理由（0 件・全部保留）
 */
export type ScheduleView = Schedule & {
  by: ScheduleBy;
  count: number;
  held: Array<{ id: string; title: string }>;
  login: Array<{ id: string; label: string }>;
  next: string | null;
  error?: string;
  running?: boolean;
  waiting?: 'login' | 'continue' | 'input';
};

/** テストが使うアカウントのうち、ログインが要るのにまだ保存が無いもの（定期実行は人にログインを頼めず、そのテストを飛ばす） */
function loginsMissing(project: Project, testIds: readonly string[]): Array<{ id: string; label: string }> {
  const out = new Map<string, string>();
  for (const id of testIds) {
    const { plan, problems } = planTest(project, id);
    if (!plan || problems.length > 0) continue;
    for (const a of new Set(plan.units.map((u) => u.account))) {
      if (a === COMMON_ACCOUNT || a === DEFAULT_ACCOUNT || out.has(a)) continue;
      if (!fs.existsSync(sessionPathFor(project, a))) out.set(a, accountLabel(project, a));
    }
  }
  return [...out].map(([id, label]) => ({ id, label }));
}

function scheduleViews(): ScheduleView[] {
  if (!projectPath) return [];
  const key = projectKeyOf(projectPath);
  const project = currentProject();
  const tests = project ? scheduleTests(project) : [];
  return listSchedules()
    .filter((s) => s.project === key)
    .map((s) => {
      const { error: cronError } = cronPreview(s.cron);
      const target = resolveTarget(s, tests);
      const error = cronError ?? target.error;
      const login = project && s.enabled ? loginsMissing(project, [...target.run, ...target.held.map((x) => x.id)]) : [];
      const running = scheduledRun?.scheduleId === s.id && scheduledRun.runId !== undefined && controller.runId === scheduledRun.runId;
      const waiting = running ? controller.waiting?.kind : undefined;
      return { ...s, by: target.by, count: target.run.length, held: target.held, login, next: nextFireOf(s), ...(error ? { error } : {}), ...(running ? { running } : {}), ...(waiting ? { waiting } : {}) };
    });
}

/** 足す・書き換える要求。tests と tags はどちらか一方（両方来たら拒む）。無い項目は今の値のまま（入/切・時刻だけの変更で対象や known を触らない） */
export type ScheduleInput = { id?: string; cron?: string; tests?: string[]; tags?: string[]; known?: string[]; enabled?: boolean };

/**
 * 足す（id 無し）か書き換える。書き換えたら、その時刻から後の回を数え直す。
 * タグで選ぶとき、人が確かめて入れた known は「画面に並べた一覧をそのまま送ってきたもの」だけを受け、いま合うものに限る
 * （保存のときに数え直さない。画面を見てから保存するまでに git pull で来たテストは保留のまま）。
 * CLI・制御口（from = 'control'）から足したものは known を空にし、全部保留から始める（出力を読むのが人とは限らない）
 */
function saveSchedule(input: ScheduleInput, from: 'screen' | 'control' = 'screen'): ScheduleView[] {
  if (!projectPath) throw new Error(t('テスト先を開いていません'));
  const project = currentProject();
  const all = listSchedules();
  const prev = input.id ? all.find((s) => s.id === input.id) : undefined;
  if (input.id && !prev) throw new Error(t('定期実行「{id}」はありません（app schedule で id を確かめる）', { id: input.id }));
  const cron = input.cron === undefined ? prev?.cron : String(input.cron).trim().split(/\s+/).join(' ');
  if (!cron) throw new Error(t('くり返し（cron）が指定されていません'));
  const { error } = cronPreview(cron);
  if (error) throw new Error(error);
  const fields: Partial<Schedule> = {
    cron,
    enabled: input.enabled === undefined ? (prev?.enabled ?? true) : input.enabled !== false,
    since: new Date().toISOString(),
    ...scheduleSelection(input, prev, project ? scheduleTests(project) : [], from),
  };
  if (prev) {
    writeSchedules(all.map((s) => (s.id === prev.id ? { ...s, ...fields } : s)));
  } else {
    writeSchedules([...all, { id: `s-${crypto.randomUUID().slice(0, 8)}`, project: projectKeyOf(projectPath), ...(fields as Pick<Schedule, 'cron' | 'enabled' | 'since'>) }]);
  }
  return scheduleViews();
}

/** 保留のテストを入れる（画面の「入れる」だけ。制御口には出さない）。いまタグに合うものだけ known に足し、合わなくなった id は外す */
function acceptScheduleTests(id: string, testIds: string[]): ScheduleView[] {
  const project = currentProject();
  if (!project) throw new Error(t('テスト先を開いていません'));
  const all = listSchedules();
  const s = all.find((x) => x.id === id);
  if (!s || scheduleBy(s) !== 'tags') throw new Error(t('定期実行「{id}」はありません（app schedule で id を確かめる）', { id }));
  const hits = new Set(testsWithTags(scheduleTests(project), s.tags ?? []).map((x) => x.id));
  const want = new Set(testIds.map(String));
  const known = [...new Set([...(s.known ?? []).filter((x) => hits.has(x)), ...[...hits].filter((x) => want.has(x))])];
  writeSchedules(all.map((x) => (x.id === id ? { ...x, known } : x)));
  return scheduleViews();
}

function removeSchedule(id: string): ScheduleView[] {
  writeSchedules(listSchedules().filter((s) => s.id !== id));
  return scheduleViews();
}

/** 終わったテストを控えに足す（続きから流し直すときに飛ばす） */
function markRunDone(caseId: string): void {
  // 裏の実行は続きを控えない。別のテスト先の控え（止まる前の実行）に、裏の回のテストを足さない
  if (quitting || runBook.backgroundRoot) return;
  const p = readSettings().pendingRun;
  if (p && !p.done.includes(caseId)) writeSettings({ pendingRun: { ...p, done: [...p.done, caseId] } });
}

/** 手で始めた探検。止まっても（更新・終了）次に開いたとき探検し直せるよう、設定に控えて、終われば消す */
function exploreTracked(project: Project, accountId: string, storageState: string | undefined): void {
  const run = maps.explore(project, accountId, storageState);
  const mine = { project: project.root, accountId };
  writeSettings({ pendingExplore: mine });
  void run
    .finally(() => {
      const p = readSettings().pendingExplore;
      if (p?.project === mine.project && p.accountId === mine.accountId) writeSettings({ pendingExplore: undefined });
    })
    .catch(() => undefined);
}

/** 人（画面・CLI）が始める探検。そのアカウントのログイン状態が要る */
function startExplore(accountId: string): void {
  const project = currentProject();
  if (!project) throw new Error(t('テスト先を開いていません'));
  requireBaseUrl(project.readConfig());
  const id = Account.shape.id.parse(accountId || DEFAULT_ACCOUNT);
  const { storageState } = requireSession(project, undefined, id);
  exploreTracked(project, id, storageState);
}

/** 前回、手で始めた探検の途中で echo が止まった（更新・終了）なら、開いているプロジェクトでそのアカウントの探検をし直す */
function resumeInterruptedExplore(): void {
  const pending = readSettings().pendingExplore;
  const project = currentProject();
  if (!pending || !project || path.resolve(pending.project) !== path.resolve(project.root) || maps.busy) return;
  writeSettings({ pendingExplore: undefined });
  try {
    exploreTracked(project, pending.accountId, existingSession(project, pending.accountId));
  } catch {
    /* 探検できなくても開くのは止めない */
  }
}

/** 前回、実行の途中で echo が止まった（更新・終了）なら、開いているプロジェクトの終わっていないテストを流し直す */
function resumeInterruptedRun(): void {
  const yielded = backgroundTests.yield();
  if (yielded) return void yielded.then(resumeInterruptedRun);
  const pending = readSettings().pendingRun;
  const project = currentProject();
  if (!pending || !project || path.resolve(pending.project) !== path.resolve(project.root) || controller.busy) return;
  const config = project.readConfig();
  // 止まっている間に起動内容が変わったかもしれない。確かめていないものは流さず、続きは残す
  if (config.target.kind === 'electron' && !appLaunchConfirmed(app.getPath('userData'), project.root, config.target)) {
    win?.webContents.send('run:event', { type: 'log', message: t('このアプリの起動を確かめていません。一度、手で実行してください') });
    return;
  }
  writeSettings({ pendingRun: undefined });
  let cases: RunCase[];
  try {
    cases = casesFor(project, pending.mode, pending.caseId).filter((c) => !pending.done.includes(c.caseId));
  } catch (e) {
    win?.webContents.send('run:event', { type: 'log', message: t('止まる前の実行の続きを始められませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) });
    return;
  }
  if (cases.length === 0) return;
  win?.webContents.send('run:event', { type: 'log', message: t('echo が止まったので、途中だった実行の続き（{n} 件）を流します', { n: cases.length }) });
  startRun(project, pending.mode, pending.caseId, cases, pending.done, pending.trigger).catch((e: unknown) => {
    win?.webContents.send('run:event', { type: 'log', message: t('止まる前の実行の続きを始められませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) });
  });
}

/**
 * はじめるページ（gnosis-echo.com/start/）のテスト先「gnosis-echo」。そこから試すページ（/try/）へ進む。アプリのデータの targets/ に置き、無ければ作る。
 * echo の機能を一通り触るチュートリアルは、このテスト先の中で進む（テストに・通信などテスト先の道具が全部使える）
 */
function tryTargetDir(): string {
  const dir = path.join(app.getPath('userData'), 'targets', 'gnosis-echo');
  if (!isProjectDir(dir)) initProject(dir, { name: 'gnosis-echo', baseUrl: startPageUrl(currentLang()) });
  return dir;
}

/** 初回起動を終えた新しい人に 1 回だけ、テスト先「gnosis-echo」を作って開く（いつもの画面はこれを開いた状態で始まる） */
function openTryTargetOnce(): void {
  if (!onboarding.takeTryTarget()) return;
  try {
    // 起動の引数で開くものを指してあるときは、試すページの代わりにそれを開く（規約への同意が済んでから。開いた時点で「前から使っている人」になり、同意の画面が飛ぶので）
    openProject(openProjectArg ? path.resolve(app.getAppPath(), openProjectArg) : tryTargetDir());
    track('project_opened', { how: 'try' });
  } catch {
    // 作れなくても始められる（ヘルプの「echo を試す」から作れる）
  }
}

const targetsBase = () => path.join(app.getPath('userData'), 'targets');

/**
 * URL だけで作ったテスト先（アプリのデータの下）を git にする。会話ごとのワークスペースは git の worktree なので、
 * どのテスト先も中身は git にそろえる。鍵は git にする前のままなので、ログイン状態・会話・記録はそのまま。
 * 人が選んだフォルダには触らない。
 */
async function gitTarget(dir: string): Promise<void> {
  if (path.relative(targetsBase(), dir).startsWith('..')) return;
  try {
    await ensureGitRepo(dir, sessionKeys(dir).legacy);
  } catch (e) {
    console.error('テスト先を git にできませんでした', e);
  }
}

/** 画面から始めたメールの接続の許可待ち。プロジェクトを替える・閉じると止める（保存先がずれないように） */
const mailConnecting = new Set<() => void>();
const stopMailConnecting = () => {
  for (const stop of [...mailConnecting]) stop();
  mailConnecting.clear();
};

function openProject(
  dir: string,
  opts: { recent?: boolean } = {},
): { path: string; name: string; baseUrl: string } {
  const config = new Project(dir).readConfig(); // 読めなければ throw
  // 別のテスト先（ブランチ）に移る。どのテスト先のブラウザも（並べた B も）閉じず・隠さず 1 列に残し、替えた先のがあれば前に出す
  // （ページを読み直さない）。同じリポジトリのブランチ同士も同じ（書き戻しはそのブラウザが変えた分だけを重ねる #1346）
  panes.switchProject(projectPath, dir);
  panes.a.moveCommonTo(dir, sessionKeys(dir).key);
  aiBrowsers.clearEnded();
  // 左の欄の並びは、最近の一覧が並べ替わる前の順で始める
  addWindowTarget(dir);
  rememberTargetInfo(dir, config.name, config.baseUrl);
  reviewProjectEpoch++;
  stopMailConnecting();
  // 前のテスト先の Android の写しは止める（画面の片付けの appWatch(false) は切り替えた後に届き、新しいテスト先に振り分けられる）
  androidWindows.unwatchAll();
  projectPath = dir;
  writeSettings({ currentProject: dir });
  void gitTarget(dir);
  // ブランチ（worktree）の切り替えは「最近」に積まない。最近はプロジェクト単位で 1 件にしておく
  if (opts.recent !== false) pushRecent(dir);
  watchProject(dir);
  void commitWatch.watch(dir);
  watchRemote(dir);
  buildMenu(); // 最近一覧と「閉じる」の有効状態を反映
  // 払い出してあった仕事を読み、前回途中だったものを再開する（相談中は答えを待ち続ける）
  jobs.open();
  // AI が返事を考えている最中に止まった会話と、途中で止まった実行は、続きから
  void chats.resumeInterrupted();
  setImmediate(() => {
    if (projectPath !== dir) return;
    resumeInterruptedRun();
    resumeInterruptedExplore();
    scheduler.tick();
    // 裏で確かめていたら手を離させてから、開いた側で続きと、開いていない間に見つけた変更の AI の確認を始める（#1688・#1750）
    backgroundReview.release(dir);
    void observeReviewStep?.changes.opened(dir);
    // 前に開いていたテスト先の、途中の確認は裏で続ける
    void backgroundReview.kick();
  });
  // 過去の runs/（プロジェクトの中）を実行記録に取り込み、実体を userData へ移して runs/ を消す。
  // 起動を待たせないよう後回しにし、済みのものは飛ぶ
  setImmediate(() => {
    if (projectPath !== dir) return;
    const r = runRecords.migrateLegacy(dir);
    if (r.moved > 0) {
      win?.webContents.send('run:event', {
        type: 'log',
        message: t('過去の実行 {n} 件を実行記録に取り込み、録画・trace をアプリの保存領域へ移しました（プロジェクトの runs/ は消えます）', { n: r.moved }),
      });
      win?.webContents.send('project:changed', { path: 'runs' });
    }
    // 既定アカウントで探検した記録が無ければ裏で探検する（ログイン画面なら書かずに終わり、ログイン保存の直後に改めて走る）
    try {
      const project = new Project(dir);
      // 規約の同意と、この対象を検証する権限の確認が済むまでは裏で触らない（確かめたときに改めて始める）
      if (onboarding.allowsTarget(project.readConfig().baseUrl)) {
        maps.exploreIfMissing(project, DEFAULT_ACCOUNT, existingSession(project, DEFAULT_ACCOUNT));
      }
    } catch {
      /* 探検できなくても開くのは止めない */
    }
  });
  return { path: dir, name: config.name, baseUrl: config.baseUrl };
}

/** 閉じると裏に回したテスト先のブラウザ（AI が使っているタブ）も閉じるので、AI が動いている間は閉じない（切り替えはできる） */
function assertCanCloseProject(): void {
  if (runBlocksPeople() || chats.busy || observeReviewStep?.busy()) throw new Error(t('別の AI 操作またはテストが実行中です'));
  if (panes.allHosts().some((host) => host.waitingLogin)) throw new Error(t('ログイン用のブラウザを閉じてから操作してください'));
  if (jobs.busy) throw new Error(t('確認項目を組み立てている最中はテスト先を閉じられません。会話から止めてください'));
}

/** 左の欄のテスト先を 1 つだけ閉じる（見出しの中ボタン #1555）。一覧（左上のアイコン）には残す。前に出しているテスト先が替わったら true */
function closeTargetNow(dir: string): boolean {
  return closeTarget(dir, {
    current: projectPath,
    open: panes.openRoots(),
    order: sessionTree().map((x) => x.path),
    assertCanClose: (current) => {
      if (current) return assertCanCloseProject();
      const hosts = panes.everyHost().filter((h) => h.identity?.root === dir);
      if (aiWorkIn(dir).working || hosts.some((h) => h.state().tabs.some((x) => x.ai))) throw new Error(t('別の AI 操作またはテストが実行中です'));
      if (hosts.some((h) => h.waitingLogin)) throw new Error(t('ログイン用のブラウザを閉じてから操作してください'));
    },
    switchTo: (next) => {
      chats.reset();
      openProject(next);
    },
    closeProject,
    closeBrowsers: () => void panes.closeRoot(dir),
  });
}

/** メニューバーの「閉じる」と「一覧から外す」で同じ保護・後片付けを通す。 */
/** 返すのは、ブラウザを閉じ終わる（ログインの書き戻しが済む）まで。断る理由があればその場で投げる */
function closeProject(): Promise<void> {
  assertCanCloseProject();
  // 全部のブラウザを閉じるので、裏の確認も手を離す（次に開いたときに続ける）
  backgroundReview.release();
  chats.reset();
  liveConsults.closeAll();
  // 共通のセッションは残す（テスト先を閉じてもブラウザとして使い続ける）
  const closed = panes.closeAll({ keepCommon: true }).then(() => panes.a.moveCommonTo('', ''));
  jobs.close();
  reviewProjectEpoch++;
  stopMailConnecting();
  androidWindows.unwatchAll();
  projectPath = null;
  writeSettings({ currentProject: undefined });
  watchProject(null);
  commitWatch.close();
  remoteWatch.watch(null);
  buildMenu();
  return closed;
}

/** 後からリポジトリに紐付けられるテスト先か: URL だけで始めた（echo のデータの下にある）もので、まだリモートが無い */
function canAttachRepo(dir: string): boolean {
  if (path.relative(targetsBase(), dir).startsWith('..')) return false;
  const id = repoIdentitySync(dir);
  return !id || (id.relative === '' && !originOfRepoDir(id.repoDir));
}

/** いま開いているテスト先に、リポジトリ（root はその一番上）をつけて開き直す。鍵が同じなので、ログイン・会話・記録は続く（#1570） */
async function attachRepoNow(from: string, root: string) {
  // 取り込みを待つ間にテスト先を替えていたら、別のテスト先を写さない
  if (projectPath !== from) throw new Error(t('テスト先が切り替わったので、リポジトリの紐付けをやめました'));
  attachDirFor(from, root); // つけられないなら、閉じる前に断る
  const key = sessionKeys(from).key;
  await closeProject();
  let dir = from;
  let opened: ReturnType<typeof openProject>;
  try {
    dir = await attachRepo(from, root);
    const swap = (list: string[]) => [...new Set(list.map((d) => (targetKey(d) === key ? dir : d)))];
    writeSettings({ targets: swap(windowTargets()), recent: swap(readSettings().recent ?? []) });
  } finally {
    // 写せなかったときは元のテスト先を開き直す
    opened = openProject(dir);
  }
  track('project_opened', { how: 'repo' });
  return { opened };
}

// ---- プロジェクトフォルダの監視 ----
// 真実はファイルなので、CLI・エディタ・git pull などアプリの外で cases/ や project.yaml が
// 変わることは普通に起きる。変更を検知して renderer に知らせ、読み直させる。
// （renderer 側は project:changed を受けて tree / runs / accounts を再取得する）

let projectWatcher: fs.FSWatcher | null = null;
let changedTimer: NodeJS.Timeout | null = null;

function watchProject(dir: string | null): void {
  projectWatcher?.close();
  projectWatcher = null;
  if (changedTimer) {
    clearTimeout(changedTimer);
    changedTimer = null;
  }
  if (!dir || !fs.existsSync(dir)) return;
  try {
    projectWatcher = fs.watch(dir, { recursive: true }, (_event, filename) => {
      const rel = String(filename ?? '');
      // 実行中の runs/ 配下（スクショ・steps.jsonl が刻々と増える）は、実行完了時に
      // renderer が自分で読み直すので無視する。実行していない時の runs/ 変化（CLI の実行結果）は拾う
      if (rel.startsWith('runs') && controller.busy) return;
      // アプリの中のブラウザの履歴（手のたびに jsonl と写しが増える）は browser:history で renderer に届く。
      // 拾うと移動のたびにプロジェクト全体を読み直す
      if (/^_local[\\/]history([\\/]|$)/.test(rel)) return;
      // 一時ファイル・OS のゴミは無視
      if (/(^|\/)\.DS_Store$|~$|\.swp$/.test(rel)) return;
      if (changedTimer) clearTimeout(changedTimer);
      changedTimer = setTimeout(() => {
        changedTimer = null;
        win?.webContents.send('project:changed', { path: rel });
      }, 400);
    });
    projectWatcher.on('error', () => {
      projectWatcher?.close();
      projectWatcher = null;
    });
  } catch {
    /* 監視できない環境でもアプリは動く（手動の再読み込みに頼る） */
  }
}

/**
 * 起動時の初期プロジェクト解決。前回開いていたプロジェクトがあればそれを開き、無ければウェルカム画面。
 * echo はこの PC のフォルダ（Documents 等）に自分から何も置かず、何も走査しない。
 * テストは対象サービスのリポジトリの echo-test/ に置くのが前提で、置き場を echo が決めない
 */
function resolveInitialProject(): void {
  const s = readSettings();
  if (s.currentProject && isProjectDir(s.currentProject)) {
    projectPath = s.currentProject;
    watchProject(projectPath);
    void commitWatch.watch(projectPath);
    watchRemote(projectPath);
  }
}

// ---- 実行 ----

/** OS 側の見える化（Dock の進捗バー・バッジ・OS 通知）。設定は settings.json の notifications。 */
const presence = new RunPresence(
  () => win,
  {
    read: () => readSettings().notifications,
    write: (notifications) => writeSettings({ notifications }),
  },
);

// 初回起動（規約と宣誓 → 推奨設定 → AI の接続）と URL ごとの確認。状態は userData/onboarding.json（CLI と共有）
const onboarding = new Onboarding({
  userData: app.getPath('userData'),
  existingUser: () => {
    const st = readSettings();
    return Boolean(st.currentProject) || (st.recent ?? []).length > 0;
  },
  knownUrls: () => {
    const st = readSettings();
    const urls: string[] = [];
    for (const dir of new Set([...(st.currentProject ? [st.currentProject] : []), ...(st.recent ?? [])])) {
      try {
        const p = new Project(dir);
        urls.push(p.readProjectConfig().baseUrl, p.localBaseUrl() ?? '');
      } catch {
        /* 開けないプロジェクトは飛ばす */
      }
    }
    return urls.filter(Boolean);
  },
  askTelemetry: () => telemetryView().ask,
  sendSurvey: async (answers: SurveyAnswers) => {
    const payload: SurveyPayload = { ...answers, appVersion: app.getVersion(), os: process.platform, lang: currentLang() };
    // 会社のプロキシ（PAC）を通すため Electron の net を使う
    // ECHO_SURVEY_URL は開発用（手元の wrangler dev に向ける。本番の表に試しの答えを入れない）
    const res = await net
      .fetch(process.env.ECHO_SURVEY_URL || SURVEY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      })
      .catch(() => {
        throw new Error(t('アンケートを送れませんでした。ネットワークにつながっているか確かめてください'));
      });
    if (!res.ok) throw new Error(t('アンケートを送れませんでした（{status}）', { status: res.status }));
  },
  // 画面では聞かずに入れるので、PC で決まる値だけ（更新・通知・コマンドラインは今の既定のまま）。名前は未設定のときだけ
  applySetup: async (v: RecommendedSetup) => {
    writeSettings({ runConcurrency: v.runConcurrency, runsQuotaMB: v.runsQuotaMB });
    if (v.name && v.name.trim().length <= NAME_MAX && !loadOrCreateIdentity(app.getPath('userData')).name) saveMyName(v.name);
  },
});

/** URL を対象にする前に、そのオリジンを「検証する権限があります」と確かめたか（画面で確かめてから書く） */
function requireConfirmedOrigin(url: string | null | undefined): void {
  if (url && !onboarding.originConfirmed(url)) throw new Error(ORIGIN_NOT_CONFIRMED);
}

/** 直前に run:start IPC で頼まれた実行の種類。準備中も busy なので、次の queue:start はこの実行のもの。 */
let nextRunMode: 'all' | 'one' = 'all';

/**
 * いまの実行の進み具合。テレメトリ（件数と所要時間の段階だけ）と、Dock・通知の両方が見る。
 * titles は run:start で受けたテスト名（通知の本文に使う）。
 */
let runStat: {
  startedAt: number;
  mode: 'all' | 'one';
  tests: number;
  done: number;
  waiting: boolean;
  titles: Map<string, string>;
  /** 落ちたテスト（スマホに直しを頼むか聞く） */
  failed: string[];
  currentCase: string | null;
  firstFailed: string | null;
} | null = null;

/**
 * 受動の確認（#572）: 通信の一覧が変わったら少し待って、テスト先ごとに通信から気づきを拾い遷移図の画面に付ける。
 * 新しい通信は出さない（一覧を読むだけ）。echo 共通のセッションは見ない（networkSeen が空）
 */
const netWriters = new Map<string, NetInsightWriter>();
let netInsightTimer: NodeJS.Timeout | null = null;
const NET_INSIGHT_WAIT_MS = 3000;
function scheduleNetInsights(): void {
  if (netInsightTimer) return;
  netInsightTimer = setTimeout(() => {
    netInsightTimer = null;
    const byRoot = new Map<string, NetObservation[]>();
    for (const h of panes.allHosts()) {
      const root = h.targetRoot;
      if (!root) continue;
      const seen = h.networkSeen();
      if (seen.length === 0) continue;
      byRoot.set(root, [...(byRoot.get(root) ?? []), { seen, disturbed: h.networkDisturbed }]);
    }
    for (const [root, observations] of byRoot) netWriterFor(root).run(observations);
  }, NET_INSIGHT_WAIT_MS);
}
function netWriterFor(root: string): NetInsightWriter {
  let w = netWriters.get(root);
  if (!w) {
    const project = () => {
      try {
        return new Project(root);
      } catch {
        return null;
      }
    };
    w = new NetInsightWriter({
      project,
      baseUrl: () => {
        try {
          return project()?.readConfig().baseUrl || null;
        } catch {
          return null;
        }
      },
      load: () => {
        const p = project();
        return p ? loadModel(p) : { model: { screens: [] }, securityUnread: [] };
      },
      changed: () => {
        if (currentProject()?.root === root) win?.webContents.send('project:changed', { path: 'model' });
      },
      // 実行ログに出すのは見ているテスト先の分だけ
      log: (message) => {
        if (currentProject()?.root === root) win?.webContents.send('run:event', { type: 'log', message });
      },
    });
    netWriters.set(root, w);
  }
  return w;
}

/**
 * 操作の履歴を遷移図へ反映する（テスト先ごと）。見えているテスト先のページも、裏に回したテスト先のページも、
 * そのページのテスト先の 1 つに溜める（見えているかどうかで溜め先を分けない）
 */
const reflectors = new Map<string, HistoryReflector>();
function reflectorFor(root: string): HistoryReflector {
  let r = reflectors.get(root);
  if (!r) {
    const project = () => {
      try {
        return new Project(root);
      } catch {
        return null;
      }
    };
    r = new HistoryReflector({
      baseUrl: () => {
        try {
          return project()?.readConfig().baseUrl || null;
        } catch {
          return null;
        }
      },
      model: () => {
        const p = project();
        return p ? loadModel(p).model : { screens: [] };
      },
      write: (screens) => {
        const p = project();
        if (!p) return;
        for (const s of screens) writeScreen(p, s);
        if (currentProject()?.root === p.root) win?.webContents.send('project:changed', { path: 'model' });
      },
      // 実行ログに出すのは見ているテスト先の分だけ（裏のテスト先の反映を、いまの対象のことのように見せない）
      log: (message) => {
        if (currentProject()?.root === root) win?.webContents.send('run:event', { type: 'log', message });
      },
    });
    reflectors.set(root, r);
  }
  return r;
}

/** URL 欄の予測（開いたページ・ブックマーク・検索） */
const urlSuggest = new UrlSuggest({ baseDir: () => app.getPath('userData'), bookmarks: () => listBookmarks(app.getPath('userData')) });
/** 全体の回線の速さ（NETWORK_PRESETS の id、undefined = 通常）。開いている全セッションと、後から開くセッションに効く */
let throttle: string | undefined;

/** 通信の細工（プロジェクトの _local/net-rules.json）。変わったら全セッションの Fetch を当て直す */
const netBook = new NetRuleBook({
  changed: (rules, why) => {
    win?.webContents.send('net:rules', rules);
    if (why !== 'hit') for (const h of panes.everyHost()) void h.refreshNetRules();
  },
});

/** アプリの中のブラウザ（echo-browser）。対象のページを窓に埋めて人が操作する */
/** ほかのテスト先のタブを裏で開き直す進み具合（#1513。restoreOtherTargets）。pending = テスト先 → 開き終わり */
const parkedRestore = { started: false, done: false, pending: new Map<string, Promise<unknown>>() };
const panes = new BrowserPanes({
  tabIdleHours: () => tabIdleHours(),
  syncSessionLogout: () => readSettings().sync !== false && secretSelection(readSettings().syncSecrets).sessions === true,
  win: () => win,
  preload: path.join(__dirname, '../preload/browser.js'),
  emitState: (state) => {
    win?.webContents.send('browser:state', state);
    devtools.sync();
    sweepRunRows();
  },
  emitPane: (pane) => {
    win?.webContents.send('browser:pane', pane);
    devtools.sync();
    sweepRunRows();
  },
  // 名前の無いブラウザのログイン画面で選ぶログイン情報: このテスト先のアカウントのうち、そのサイトのログインを保存してあるもの
  loginsFor: (projectRoot, origin) => {
    if (!projectRoot) return [];
    const p = new Project(projectRoot);
    return listAccounts(p).map((a) => ({ account: a.id, storagePath: sessionPathFor(p, a.id) })).filter((x) => readSavedLogin(x.storagePath)?.origin === origin);
  },
  // 共通のログイン（Google・Vercel など）: 決めたサイトのログインは echo の中で 1 つ。正は共通のセッションの保存。
  // テスト先そのもののサイトは共通にしない。共通のセッションは対象を持たないので一覧の全部
  sharedLogins: {
    sitesFor: (args) => {
      const sites = carrySitesFrom(readSettings().carrySites);
      return args.common ? sites : carrySitesFor(sites, args.baseUrl);
    },
    // 共通のセッションが開いていれば、いまの状態を書き戻してから、書き戻しと重ならないように読む
    read: async (_args, sites) => {
      await Promise.all(panes.everyHost().filter((h) => h.isOpen && h.openArgs?.common).map((h) => h.flushState()));
      const file = commonSessionPath(app.getPath('userData'));
      return withSessionState(file, async () => sharedCookies(fs.existsSync(file) ? readStorageState(file) : null, sites));
    },
    // あるブラウザでログイン・ログアウトした: 変わった分を、ほかの開いているブラウザと共通のセッションの保存へ入れる
    changed: async (from, site, change) => {
      await Promise.all(panes.everyHost().filter((h) => h !== from && h.isOpen).map((h) => h.applySharedLogin(site, change)));
      const file = commonSessionPath(app.getPath('userData'));
      await withSessionState(file, async () => {
        const cur = fs.existsSync(file) ? readStorageState(file) : emptyStorageState();
        // 開けない保存を空として上書きしない
        if (!cur) throw new Error(t('共通のセッションの保存を開けませんでした'));
        const next = applySharedLoginChange(cur, change);
        if (next !== cur) writeStorageState(file, next);
      });
    },
  },
  // ページの開発者ツールは右の欄「開発者ツール」に出す（別窓にしない）
  onDevTools: (host, at) => {
    devtoolsPane = panes.paneOf(host) === panes.pane('b') ? 'b' : 'a';
    sendMenuAction({ type: 'side-devtools' });
    if (at) devtools.inspect(at.x, at.y);
    else devtools.sync();
  },
  // はじめるページ（gnosis-echo.com/start/）のボタンと、接続の状態
  onPageLink: (pageUrl, target, ai) => {
    const link = linkFromPage(pageUrl, target);
    // AI が自分のタブで押しても、人の画面に設定を出さない
    if (link && !ai) appLinks.push(link);
    return link !== null;
  },
  onPageReady: (wc) => {
    if (isSetupPage(wc.getURL())) tellSetupPages();
  },
  // ページに焦点があるときの ⌘F・⌘1〜9・隣のタブ（アプリのショートカットと重なるのでメニューにしていないもの）
  onKey: (key, host) => {
    if (key.type === 'ui-zoom') return zoomUi(key.dir);
    const sp = panes.paneOf(host);
    if (!sp) return;
    if (key.type === 'find' || key.type === 'find-close') frameCommand(key.type, sp);
    else if (key.type === 'zoom') sp.zoom(key.dir);
    else if (key.type === 'tab') sp.selectTab(key.n);
    else sp.nextTab(key.delta);
  },
  // 更新・終了のあと同じ並び（セッション・タブ・並べた B）で開き直すため、変わるたびに書いておく
  saveLayout: (layout) => {
    const p = currentProject();
    if (p) writeBrowserLayout(p.root, layout);
  },
  saveCommonLayout: (sessions) => writeCommonLayout(app.getPath('userData'), sessions),
  // 見ていないテスト先のタブの並び（#1513）。起動して裏で開き直し終えるまでは書かない（まだ戻していない分を消さない）
  saveOtherLayouts: (targets) => {
    if (parkedRestore.done) writeOtherTargetLayouts(app.getPath('userData'), targets);
  },
  // 新しいセッションのログインも更新・終了のあと残るよう、開いている間は echo 本体の一時の置き場へ書き戻す
  newStash: () => freshSessionPath(app.getPath('userData'), newFreshSessionId()),
  // 残した新しいアカウント（タブを全部閉じてもログインしていれば残す。台帳と置き場は echo 本体の fresh-sessions/）
  keptAccounts: (root) => {
    const r = root ?? currentProject()?.root;
    return r ? listKeptAccounts(app.getPath('userData'), r) : [];
  },
  claimFresh: (root, s) => {
    const r = root ?? currentProject()?.root;
    const id = freshSessionIdOf(s.stash);
    if (r && id) claimFreshStash(app.getPath('userData'), r, { fresh: s.fresh, device: s.device, stash: id });
  },
  keptStashPath: (id) => (/^f-[a-z0-9]+$/.test(id) ? freshSessionPath(app.getPath('userData'), id) : null),
  forgetKept: (root, stash) => {
    const r = root ?? currentProject()?.root;
    const id = freshSessionIdOf(stash) ?? stash;
    if (r) dropKeptAccount(app.getPath('userData'), r, id);
    try {
      forgetFreshStash(stash.endsWith('.json') ? stash : freshSessionPath(app.getPath('userData'), id));
    } catch (e) {
      win?.webContents.send('run:event', { type: 'log', message: String(e instanceof Error ? e.message : e) });
    }
  },
  emitHistory: (entry) => {
    win?.webContents.send('browser:history', entry);
    const p = currentProject();
    if (p) reflectorFor(p.root).onEntry(entry);
  },
  syncBlocked: () => Boolean(observeReviewStep?.busy()),
  observeStep: (step, host, tabId) => observeReviewStep?.(step, host.state(), tabId),
  // 裏に回したテスト先のページの履歴は、そのテスト先の遷移図へ（いま見ているテスト先の画面の履歴には流さない）
  emitParkedHistory: (entry, root) => reflectorFor(root).onEntry(entry),
  log: (message) => win?.webContents.send('run:event', { type: 'log', message }),
  onFilesChanged: () => win?.webContents.send('files:changed'),
  onAccountsChanged: () => win?.webContents.send('accounts:changed'),
  onVisit: (url) => urlSuggest.visit(url),
  onTitle: (url, title) => urlSuggest.title(url, title),
  onFavicon: (args, url, icon) => {
    try {
      if (args.common || !windowTargets().some((dir) => targetKey(dir) === args.projectKey)) return;
      const config = new Project(args.projectRoot).readConfig();
      if (config.target.kind !== 'web' || new URL(url).origin !== new URL(config.baseUrl).origin) return;
      targetIcons.get({ kind: 'web', url: config.baseUrl }, icon);
    } catch { /* 閉じた・設定が変わった対象は更新しない */ }
  },
  net: {
    rules: (root) => netBook.list(root),
    hit: (root, id) => netBook.hit(root, id),
    changed: () => {
      win?.webContents.send('net:changed');
      scheduleNetInsights();
    },
    // 見えているセッションの速さだけを、そのペインの枠へ
    speed: (host, speed) => {
      const pane: PaneId = panes.a.has(host) ? 'a' : 'b';
      if (panes.host(pane) === host) win?.webContents.send('net:speed', { pane, speed });
    },
    timings: (host) => {
      const pane: PaneId = panes.a.has(host) ? 'a' : 'b';
      if (panes.host(pane) === host) win?.webContents.send('browser:timings', { pane, timings: host.timings() });
    },
    throttle: () => throttle,
  },
});
/** ペイン A（ログイン待ち・会話に添えるはこちら） */
const browserHost = panes.a;
/** 右の欄の開発者ツールが調べるペイン（枠の下の console・⋯・「検証」を押した方） */
let devtoolsPane: PaneId = 'a';
const devtools = new DevToolsDock({
  win: () => win,
  target: () => {
    // 並べるのをやめたら A へ。ページを隠している間（遷移図・ダイアログ）もつないだまま（console の中身を残す）
    const sp = devtoolsPane === 'b' && panes.split ? panes.pane('b') : panes.a;
    return sp?.isOpen ? (sp.host?.pageContents() ?? null) : null;
  },
  onTarget: (target) => win?.webContents.send('devtools:target', target),
});
/** 実行中のログイン依頼（RunController）もアプリの中のブラウザで。保存先のファイル名がアカウント */
const browserLogin = {
  start: (project: Project, storagePath: string) => startLoginFor(project, path.basename(storagePath, '.json')),
  cancel: () => browserHost.cancelLogin(),
};

/**
 * AI のブラウザ = echo のタブ。画面読み・組み立て・確かめは、そのアカウント×主の端末のセッションに裏でタブを開いて
 * そこを操作する（人と同じ Cookie。左の欄ではそのセッションのタブとして並ぶ）。人が前に出さなかったタブは終わったら閉じる
 */
let aiLeaseSeq = 0;
ExploreSession.echoTabs = async ({ key, account, projectRoot, onPopup }) => {
  const project = currentProject();
  if (!project || !win) return null;
  // 裏に回したテスト先の AI（切り替えた後に始まった組み立てなど）は、画面のテスト先のセッションにタブを開かない。
  // そのときはランナーが自分のブラウザで動く（echo のタブに出ないだけで、組み立ては続く）
  if (project.root !== projectRoot) return null;
  const config = project.readConfig();
  if (!config.baseUrl) return null;
  const id = Account.shape.id.parse(account || DEFAULT_ACCOUNT);
  const lease = `${key}#${++aiLeaseSeq}`;
  const { tabId, wc } = await browserHost.openAi(
    {
      projectRoot: project.root,
      projectKey: sessionKeys(project.root).key,
      baseUrl: config.baseUrl,
      account: id,
      device: config.devices[0] ?? 'pc',
      storagePath: sessionPathFor(project, id),
      // AI の探検のタブも、テスト先の接続（project.yaml の net）を通す
      ...(config.net ? { net: config.net } : {}),
    },
    { id: lease, row: key, onPopup },
  );
  return {
    id: lease,
    tabId,
    tab: wc,
    end: () => void browserHost.endAi(lease).catch((e) => console.error('AI のタブを閉じられませんでした', e)),
    closeTab: (tab) => browserHost.closeAiTab(tab as Electron.WebContents),
  };
};

/**
 * 実行記録（誰が・どこで・いつ・どの定義で・どの環境に・どうだった）。userData の SQLite。
 * 画面操作の記録（アプリの中のブラウザの履歴）とは別物なので名前を変えてある。
 */
const runRecords = new SqliteRunRecorder(app.getPath('userData'), (message) =>
  win?.webContents.send('run:event', { type: 'log', message }),
);

/**
 * テストの実行も echo のタブで（AI のブラウザ = echo のタブ）。ランナーがブラウザ（アカウント×端末）ごとに頼み、
 * そのセッションに裏でタブを開く。人はそのタブをそのまま見て触れる。終わってもタブは残す
 */
const runEchoTabs: RunTabProvider = async ({ project, key, account, device, onPopup, onHumanStep, onWaiting }) => {
  if (!win) throw new Error(t('echo の画面がありません'));
  const lease = `${key}#${++aiLeaseSeq}`;
  // 終わってもタブは残す（終わった画面をそのまま見て触れる。放っておけば設定の時間で閉じる）。
  // 変更の確認が流すテストは、変更の数 × テストの数だけ増えるので、人が見ていなければ閉じる
  const use = { id: lease, row: key, onPopup, onHumanStep, keep: !reviewTestsRunning };
  const own = testBrowser() === 'fresh' ? borrowedLogin(project, { account, device }) : null;
  // ログインの順番待ち・コードの切り替わり待ちの間、ランナーを諦めさせない
  const beat = own ? setInterval(() => onWaiting?.(), 20_000) : undefined;
  if (own) onWaiting?.();
  // 新しいブラウザはテストごとに増えるので、人が見ていなければ終わったら閉じる
  const opened = own ? await openBorrowed(own, { ...use, keep: false }).finally(() => clearInterval(beat)) : null;
  const { tabId, wc } = opened ?? (await browserHost.openAi(browserArgs(project, { account, device }), use));
  const note =
    testBrowser() !== 'fresh' || opened ? undefined
      : own ? t('新しいブラウザでログインできなかったので、アカウントのブラウザで走らせます')
        : t('自動で入れる保存したログインが無いので、アカウントのブラウザで走らせます');
  return {
    id: lease,
    tabId,
    tab: wc,
    ...(note ? { note } : {}),
    end: () => browserHost.endAi(lease).catch((e) => console.error('実行のタブを閉じられませんでした', e)),
    closeTab: (tab) => browserHost.closeAiTab(tab as Electron.WebContents),
    aiInput: (tab, on, kind) => browserHost.aiInput(tab as Electron.WebContents, on, kind),
  };
};

/**
 * タブが変わったら、タブが無くなった終わった実行の行を左の欄から消す（行を押すと空の写しになるので）。
 * タブの知らせは続けて来るので次の回にまとめる（ペインを作っている最中にも呼ばれるので、その場では panes に触らない）
 */
let runRowSweep: NodeJS.Immediate | null = null;
function sweepRunRows(): void {
  if (runRowSweep) return;
  runRowSweep = setImmediate(() => {
    runRowSweep = null;
    aiBrowsers.clearRunsWithoutTabs(panes.everyHost().flatMap((h) => h.state().tabs));
  });
}

/** テストの実行も AI のブラウザの欄に 1 件 1 行で載せる（echo のタブで走るならそのタブを指す。自前のブラウザなら写しが流れてくる） */
const runBrowsers = new Map<string, AiBrowserHandle>();
/** step:start を受けて結果待ちの行があるケース（止まった後の手は step:start なしで step:end だけ来る） */
const runStepOpen = new Set<string>();
let runBrowsersRunId = '';
/** 実行を始めたテスト先（途中でテスト先を替えても、後から始まる行はこちらに付ける） */
let runBrowsersProject: string | null = null;
function noteRunForAi(event: ControllerEvent): void {
  if (event.type === 'queue:start') {
    runBrowsersRunId = event.runId;
    runBrowsersProject = event.projectRoot;
    return;
  }
  if (event.type === 'queue:end') {
    // 中止などで run:end が来なかった分も閉じる
    for (const h of runBrowsers.values()) h.end();
    runBrowsers.clear();
    runStepOpen.clear();
    return;
  }
  const caseId = (event as { caseId?: string }).caseId;
  if (!caseId) return;
  if (event.type === 'run:tab') {
    runBrowsers.get(caseId)?.using({ tabId: event.tabId, lease: event.lease, account: event.account });
    return;
  }
  if (event.type === 'run:start') {
    runBrowsers.get(caseId)?.end();
    runBrowsers.set(caseId, aiBrowsers.open({ key: `run:${runBrowsersRunId}:${caseId}`, kind: 'run', title: event.title, account: event.account, ...(runBrowsersProject ? { project: runBrowsersProject } : {}), ...(event.device ? { device: event.device } : {}), watch: () => undefined }));
    return;
  }
  const h = runBrowsers.get(caseId);
  if (!h) return;
  showRunEvent(h, event, caseId, runStepOpen);
  if (event.type === 'run:end') runBrowsers.delete(caseId);
}

/** 実行の知らせを AI の欄の行に出す（アプリの実行と CLI の実行で同じ）。stepOpen = step:start を受けて結果待ちの行があるケース */
function showRunEvent(h: AiBrowserHandle, event: ControllerEvent | RunnerEvent, caseId: string, stepOpen: Set<string>): void {
  switch (event.type) {
    case 'step:start':
      h.waiting(false);
      h.op(event.describe);
      stepOpen.add(caseId);
      break;
    case 'step:end': {
      const st = event.record.status;
      const result = st === 'passed' ? t('通った') : st === 'failed' ? (event.record.error?.split('\n')[0] ?? t('止まった')) : t('走らせず');
      const kind = st === 'passed' ? ('ok' as const) : st === 'failed' ? ('fail' as const) : ('skip' as const);
      if (stepOpen.delete(caseId)) h.settle(result, kind);
      else h.push([{ label: event.record.describe, result, kind }]);
      break;
    }
    case 'step:human':
      h.interject([{ label: t('人: {describe}', { describe: event.record.describe }), kind: 'ok' }]);
      break;
    case 'frame':
      h.frame({ data: event.data, width: event.width ?? 1280, height: event.height ?? 720 });
      break;
    case 'await:user':
    case 'await:input':
    case 'await:login':
      h.waiting(true);
      break;
    case 'await:login:end':
      h.waiting(false);
      break;
    case 'run:end':
      h.end();
      stepOpen.delete(caseId);
      break;
  }
}

let cliRunSeq = 0;
/** ログイン状態の置き場の鍵。/tmp と /private/tmp のようなリンク違いは同じにする */
const sessionKeyOf = (root: string): string => {
  try {
    return sessionKeys(fs.realpathSync(root)).key;
  } catch {
    return sessionKeys(root).key;
  }
};
/** つなぎっぱなしの頼みのテスト先。貸せないなら理由を言って断り、null */
function linkedProject(projectRoot: unknown, conn: ControlLink): Project | null {
  const refuse = (error: string) => {
    conn.send({ ok: false, error });
    conn.close();
    return null;
  };
  if (!win) return refuse(t('echo の画面がありません'));
  // 貸すタブはそのテスト先のログイン状態で開く。左の一覧にあるテスト先（同じリポジトリの別の worktree を含む）の頼みにだけ貸す。
  // CLI で流したテスト先は一覧に自動で載る（#1339）ので、触ってよいかの歯止めは下の browserArgs（検証の権限を確かめた URL か）
  // 読むと OS の確認が出るフォルダは読まない（一覧から外して探す）
  const root = typeof projectRoot === 'string' ? linkTargetOf(projectRoot, projectPath, windowTargets().filter((dir) => !readWouldPrompt(dir)), sessionKeyOf) : null;
  if (!root) return refuse(t('このテスト先は echo の一覧にありません'));
  try {
    const project = projectAt(root);
    // URL が無い・検証してよいと確かめていないなら、テストを落とさずに先に断る（CLI は自前のブラウザで走る）
    browserArgs(project, {});
    return project;
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
}
/**
 * CLI の実行（gnosis-echo run）を echo のタブで走らせる（つなぎっぱなしの口）。CLI が runner の知らせを流し、
 * アプリはタブを貸して CDP を中継する。左の AI の欄にも 1 件 1 行で載せる。頼めるのは左の一覧にあるテスト先のアカウントだけ。
 * 前に出ているのが別のテスト先でも、裏でそのテスト先のタブを開く（人が見ているタブは替えない #1551）
 */
function linkCliRun(req: ControlRunLinkRequest, conn: ControlLink): void {
  const project = linkedProject(req.projectRoot, conn);
  if (!project) return;
  const known = new Set([DEFAULT_ACCOUNT, ...project.readConfig().accounts.map((a) => a.id)]);
  const key = `run:cli-${Date.now()}-${++cliRunSeq}`;
  const row = aiBrowsers.open({ key, kind: 'run', title: String(req.title).slice(0, 200), project: project.root, watch: () => undefined });
  const stepOpen = new Set<string>();
  let tabId: string | undefined;
  /** いま操作しているタブのアカウント（お知らせに、誰として操作するかを出す） */
  let who = '';
  const bridge = tabBridge({
    echoTabs: runEchoTabs,
    project,
    key,
    accounts: (Array.isArray(req.accounts) ? req.accounts : []).filter((a) => typeof a === 'string' && known.has(a)),
    write: (cmd) => conn.send(cmd),
    onUse: (use) => {
      tabId = use.tabId;
      who = accountLabel(project, use.account);
      row.using(use);
    },
  });
  /** 手での操作（awaitUser）を待っている間のお知らせ */
  let wait: { end: () => void } | null = null;
  const waitForHuman = (message: string) => {
    wait?.end();
    const text = `${String(req.title).slice(0, 200)}${who ? t('（{who}）', { who }) : ''}: ${message.replace(/\s+/g, ' ').slice(0, 300)}`;
    const w = cliWaits.open({ kind: 'user', text, ...(tabId ? { tabId } : {}) }, (a) => {
      w.end();
      conn.send(a === 'done' ? { type: 'user:continue' } : { type: 'run:cancel' });
    });
    wait = w;
    presence.notifyCliWait(w.id, text);
  };
  conn.send({ ok: true });
  conn.onMessage((m) => {
    if (m.type === 'await:user') waitForHuman(String(m.message ?? ''));
    else if (m.type === 'step:start' || m.type === 'step:end' || m.type === 'run:end') wait?.end();
    if (isTabBridgeEvent(m)) bridge.on(m);
    else if (typeof m.type === 'string' && CLI_ROW_EVENTS.has(m.type)) showRunEvent(row, m as unknown as RunnerEvent, key, stepOpen);
  });
  conn.onClose(() => {
    wait?.end();
    row.end();
    void bridge.close();
  });
}

/** CLI（login・run の手での操作）が人を待っている間のお知らせ */
const cliWaits = new CliWaits();
cliWaits.onChange = (views) => win?.webContents.send('cli:waits', views);

/**
 * CLI のログイン（gnosis-echo login）。そのアカウントのタブを裏で開き、人がログインするのを待って保存する。
 * 人が見ているタブは替えず、アプリも前に出さない（お知らせと OS の通知だけ）。アプリの実行・会話のログイン待ちとは別
 */
async function linkCliLogin(req: ControlLoginLinkRequest, conn: ControlLink): Promise<void> {
  // 前に CLI で流したことのないテスト先は一覧に無い。人がこのテスト先にログインすると言っているので足す
  if (typeof req.projectRoot === 'string') addCliTargetsNow([req.projectRoot]);
  const project = linkedProject(req.projectRoot, conn);
  if (!project) return;
  const account = String(req.account);
  const fail = (e: unknown) => {
    conn.send({ ok: false, error: e instanceof Error ? e.message : String(e) });
    conn.close();
  };
  if (![DEFAULT_ACCOUNT, ...project.readConfig().accounts.map((a) => a.id)].includes(account)) return fail(t('アカウント "{id}" は project.yaml にありません', { id: account }));
  const lease = `cli-login#${++aiLeaseSeq}`;
  let tabId: string;
  try {
    ({ tabId } = await browserHost.openAi(browserArgs(project, { account }), { id: lease, row: lease, onPopup: () => undefined, keep: true }));
    // すぐ人のタブにする（AI のタブのままだと、打ったログインを保存せず、別窓のログインも裏で開く）
    await browserHost.endAi(lease);
  } catch (e) {
    return fail(e);
  }
  const label = accountLabel(project, account);
  const text = loginWaitText(project.readConfig().name, label);
  const host = () => browserHost.hostOfTab(tabId);
  let wait: { id: string; end: () => void } | null = null;
  // もうログイン済みならすぐ終わるので、ログイン画面が出てから（出なければ少し待って）知らせる
  let notified = false;
  const notify = () => {
    if (!wait || notified) return;
    notified = true;
    presence.notifyCliWait(wait.id, text);
  };
  const later = setTimeout(notify, 6_000);
  const login = watchCliLogin({
    conn,
    look: async () => {
      const r = (await host()?.tabLoginLook(tabId)) ?? 'gone';
      if (r === 'login-screen') notify();
      return r;
    },
    save: async (how) => (await host()?.tabLoginSave(tabId, how)) ?? 'gone',
    onEnd: () => {
      clearTimeout(later);
      wait?.end();
    },
  });
  conn.send({ ok: true });
  wait = cliWaits.open({ kind: 'login', text, tabId }, login.answer);
}
/** CLI から AI の欄の行に出す知らせ（画面の写し・AI への問いは受けない） */
const CLI_ROW_EVENTS = new Set(['step:start', 'step:end', 'step:human', 'await:user', 'await:input', 'await:login', 'await:login:end', 'run:end']);

/**
 * 実行中は PC を眠らせない（アイドルでのスリープを止める。蓋を閉じる・手で眠らせるのは止めない）。
 * 取るのは実行の間だけで、人の手を待っている間は controller が外す。id は 1 つだけ持ち、二重に取らない
 */
let awakeId: number | null = null;
function keepAwake(on: boolean): void {
  if (on) {
    if (awakeId === null || !powerSaveBlocker.isStarted(awakeId)) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (awakeId !== null) {
    if (powerSaveBlocker.isStarted(awakeId)) powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
}

/**
 * 実行中に使う AI。実行は人がいないことがある。キーチェーンの確認で本体を止めないよう、まだ開いていない封は人が見ているときだけ開く。
 * 読めなくても実行は止めず、理由を返す（判定は結果の画面から人が頼み直せる）
 */
function runAi(sealedReason: string): { ai: AiProvider | null; reason?: string } {
  const conn = defaultConnection(readSettings());
  if (conn && isSealedKey(conn.apiKey) && !osCryptOpened && !win?.isFocused()) return { ai: null, reason: sealedReason };
  try {
    return { ai: currentAi() };
  } catch (e) {
    return { ai: null, reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * タスクの節の AI（#1002）。節の実行 1 回ごとに流れを持つ。使った量は AI の使用量の記録に入れたうえで、節ごとにも数える
 *（AI の量の上限と結果のため）。アプリの実行と CLI の実行（task-turn）で同じものを使う
 */
/** タスクの節のシステムプロンプト（そのプロジェクト・モデルの上書きを重ねた文） */
const taskPromptFor = (root: string | null): TaskPrompt => (id, model) => systemPrompt(id, model, root);
const taskAgents = new TaskAgents((onUsage) => {
  const { ai, reason } = runAi(t('AI のキーをまだ読み込んでいないため、タスクの節を動かせません（echo の「設定 → AI の接続」で「試す」を押すと読み込みます。そのあと、もう一度流してください）'));
  const s = readSettings();
  const conn = ai ? defaultConnection(s) : null;
  if (!ai || !conn) return { ai: null, reason };
  return {
    ai: withFallback(s, conn, {
      ...providerDeps,
      onUsage: (connection: string, model: string, u: { input: number; output: number; cacheRead?: number; cacheWrite?: number }) => {
        providerDeps.onUsage(connection, model, u);
        onUsage(u);
      },
    }),
  };
});

const controller = new RunController((event: ControllerEvent) => {
  // 裏の実行（#1196）: 人が見ている画面・AI の欄・OS の通知には出さない。結果はそのテスト先の実行履歴に残る
  if (runBook.note(event)) return;
  noteRunForAi(event);
  switch (event.type) {
    case 'queue:start':
      if (scheduledRun && scheduledRun.runId === undefined) scheduledRun.runId = event.runId;
      runStat = {
        startedAt: Date.now(),
        mode: nextRunMode,
        tests: event.caseIds.length,
        done: 0,
        waiting: false,
        titles: new Map(),
        failed: [],
        currentCase: null,
        firstFailed: null,
      };
      presence.progress(0, runStat.tests, false);
      break;
    case 'run:start':
      if (runStat) {
        runStat.titles.set(event.caseId, event.title);
        runStat.currentCase = event.caseId;
      }
      break;
    case 'await:user':
    case 'await:input':
      if (runStat) {
        runStat.waiting = true;
        presence.progress(runStat.done, runStat.tests, true);
        presence.waiting(1);
        presence.notifyWaiting({
          // 並列実行なので「いま走っている 1 件」ではなく、待っているケースの名前を出す
          caseTitle: runStat.titles.get((event as { caseId?: string }).caseId ?? runStat.currentCase ?? '') ?? '',
          message: event.type === 'await:user' ? event.message : event.prompt,
          kind: event.type === 'await:user' ? 'user' : 'input',
          timeoutMs: event.type === 'await:input' ? event.timeoutMs : undefined,
        });
      }
      break;
    case 'await:login':
      if (runStat) {
        runStat.waiting = true;
        presence.progress(runStat.done, runStat.tests, true);
        presence.waiting(1);
        presence.notifyWaiting({
          caseTitle: runStat.titles.get(event.caseId) ?? '',
          message:
            event.reason === 'expired'
              ? t('「{account}」のログインが切れています。ログインし直してください', { account: event.label })
              : t('「{account}」としてログインしてください', { account: event.label }),
          kind: 'user',
        });
      }
      break;
    case 'run:skipped':
      if (runStat) {
        runStat.done += 1;
        presence.progress(runStat.done, runStat.tests, false);
      }
      break;
    case 'await:login:end':
    case 'step:start':
      // 対応待ちの次のステップが始まった = 人の手は終わった
      if (runStat?.waiting) {
        runStat.waiting = false;
        presence.waiting(0);
        presence.progress(runStat.done, runStat.tests, false);
      }
      break;
    case 'run:end':
      if (runStat) {
        runStat.done += 1;
        runStat.waiting = false;
        if (event.status === 'failed') {
          runStat.firstFailed ??= event.caseId;
          runStat.failed.push(event.caseId);
        }
        presence.waiting(0);
        presence.progress(runStat.done, runStat.tests, false);
      }
      break;
    case 'queue:end':
      presence.clear();
      if (!event.cancelled) {
        mobileRunEnd = { runId: event.runId, passed: event.passed, failed: event.failed, at: Date.now() };
        noteFailedForMobile(event.runId);
      }
      // 実行のあいだ待たせていた追いつきを試す（#1468）
      setImmediate(() => void autoCatchUp?.tryNow());
      if (scheduledRun?.runId === event.runId) {
        recordScheduleResult(scheduledRun.scheduleId, { runId: event.runId, passed: event.passed, failed: event.failed, skipped: event.skipped, cancelled: event.cancelled, finishedAt: new Date().toISOString() });
        scheduledRun = null;
      }
      if (runStat) {
        track('run_finished', {
          result: event.cancelled ? 'cancelled' : event.failed > 0 ? 'failed' : 'passed',
          tests: toCountBucket(runStat.tests),
          failed: toCountBucket(event.failed),
          duration: toDurationBucket(Date.now() - runStat.startedAt),
        });
        // 終了の通知は「ぜんぶ実行」だけ。1 件の実行は目の前で見ているのが普通で、中止は本人の操作
        if (runStat.mode === 'all' && !event.cancelled) {
          presence.notifyFinished({
            runId: event.runId,
            passed: event.passed,
            failed: event.failed,
            newlyFailed: event.newlyFailed.map((caseId) => ({
              caseId,
              title: runStat?.titles.get(caseId) ?? caseId,
            })),
            firstFailed: runStat.firstFailed,
          });
        }
        runStat = null;
      }
      break;
    default:
      break;
  }
  win?.webContents.send('run:event', event);
}, browserLogin, () => mbToBytes(runsQuotaMB()), runRecords, runConcurrency, { entry: resolveRunnerEntry, env: runnerEnv }, {
  onCaseDone: markRunDone,
  echoTabs: runEchoTabs,
  // 窓を閉じている間（mac で窓だけ閉じた定期実行など）は、いままでどおり自前のブラウザで
  echoTabsReady: () => Boolean(win && !win.isDestroyed()),
  keepAwake,
  // 対象を起こす確認はタブと同じ道で送る。Node の fetch は OS のプロキシ・PAC を通らず、プロキシの先の対象で毎回 2 分待っていた（#1100）
  warmupFetch: (url, init) => net.fetch(url, init),
  // IP 制限のあるテスト先: project.yaml の net の中継口を開いて、ランナーと起動の確認を通す（#1141）
  openNet: (name) => netRelay(name),
  // 長い上限の確認が時間切れになったら、画面を AI に見せて延長するかを決める（#528）
  judgeProgress: (project, q) => {
    const { ai, reason } = runAi(t('AI のキーをまだ読み込んでいないため延長しません'));
    return judgeProgress(ai, q, project.root, reason);
  },
  // タスクの節: 画面を AI に見せて次の 1 手を聞く（#1002）
  taskTurn: (project, turn) => taskAgents.turn(turn, taskPromptFor(project.root)),
  // expectAi: 読んだ文字を AI に見せて、見ることと過去との違いを判断させる（#961）
  judgeCheck: (project, q) => {
    const { ai, reason } = runAi(t('AI のキーをまだ読み込んでいないため判断できません'));
    return judgeCheck(ai, q, project.root, reason);
  },
  diagnose: async (project, runId, caseId, signal) => {
    const { ai, reason } = runAi(t('AI のキーをまだ読み込んでいないため判定していません。結果の画面からもう一度判定できます'));
    await diagnoseFailure(project, runId, caseId, ai, signal, reason);
    const diagnosis = project.readCaseResult(runId, caseId)?.diagnosis;
    if (diagnosis && !runBook.backgroundRoot) win?.webContents.send('run:event', { type: 'log', message: `${caseId}: ${t('失敗（{category}）', { category: FAILURE_CATEGORY_LABEL[diagnosis.category] + (diagnosis.fixes.length ? t('・修正案あり') : '') })}: ${diagnosis.summary}` });
  },
});

// 自動更新。app-update.yml を読んだり codesign を呼んだりするので whenReady で作る
let updater: AppUpdater | null = null;

/** electron.vite.config.ts が焼き込むビルド元（コミットと origin）。 */
declare const __ECHO_BUILD__: BuildInfo | undefined;

/**
 * 配信先が設定されたビルド（正式リリース）は配信版の更新、手元でビルドした版は「ソースから更新」。
 * どちらでもない版（CI の未署名ビルドなど）は更新確認をしない。
 */
function createUpdater(deps: ConstructorParameters<typeof Updater>[0]): AppUpdater {
  const feed = new Updater(deps);
  if (feed.enabled || !app.isPackaged) return feed;
  const origin = sourceOrigin(typeof __ECHO_BUILD__ === 'undefined' ? undefined : __ECHO_BUILD__, process.platform, {
    // Windows の portable 版は一時フォルダに展開されて動くので入れ替えられない
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR),
  });
  if (!origin) return feed;
  // 版番号は手元のビルドでは変わらないので、「について」にビルド元のコミットを出す
  app.setAboutPanelOptions({ version: shortCommit(origin.commit) });
  return new SourceUpdater(deps, origin);
}

/** プロジェクトを開いていなくても UI が落ちないよう、null を素通しする。 */
function withProject<T>(fallback: T, fn: (project: Project) => T): T {
  const project = currentProject();
  if (!project) return fallback;
  return fn(project);
}

/** URL がまだ無いテスト先で、リポジトリの一番上が Electron のアプリなら、そのリポジトリのルート（「Electron のアプリとして試す」を出す） */
function electronAppRoot(project: Project, config: ProjectConfig): string | null {
  if (config.target.kind !== 'web' || config.baseUrl) return null;
  const root = findRepoRoot(project.root);
  return root && isElectronAppDir(root) ? root : null;
}

function projectSummary(): { path: string; name: string; baseUrl: string; baseUrlLocal: boolean; appTarget: boolean; electronApp: boolean } | null {
  const project = currentProject();
  if (!project) return null;
  try {
    const config = project.readConfig();
    // baseUrl はこのブランチだけの上書き（_local）があればそちら。画面には必ず「上書き中」と分かるように出す
    return { path: project.root, name: config.name, baseUrl: config.baseUrl, baseUrlLocal: project.localBaseUrl() !== null, appTarget: config.target.kind !== 'web', electronApp: electronAppRoot(project, config) !== null };
  } catch {
    return null;
  }
}

/** AI 機能の成否だけを計測する（依頼文・結果・エラー内容は送らない）。 */
/** 会話の保存先（アプリ設定領域。プロジェクトごと。worktree をまたいで同じキー）。 */
/** 仕事（組み立て・直す仕事）と会話のメモの置き場（テスト先ごと）。会話そのものは chatsDirAll */
function chatsDirFor(project: Project): string {
  return path.join(app.getPath('userData'), 'chats', sessionKeys(project.root).key);
}

/** 会話の置き場（全部のテスト先で共通。会話はその時に開いているテスト先に対して動く） */
function chatsDirAll(): string {
  return path.join(app.getPath('userData'), 'chats-all');
}

/** 遷移図（対象の画面と手）の探検。結果は共有の model/ と手元の _local/model/ に書く */
// AI が裏で動かしているブラウザ（仕事・確かめ・画面読み・移し替え・実行）を echo-browser の左の欄「AI」へ
listenTouch((tab, point, press) => void panes.allHosts().some((h) => h.aiTouched(tab, point, press)));
aiBrowsers.onChange = (views) => {
  win?.webContents.send('ai:changed', views);
  // テスト・探検の今の手を、ページの上のカーソルの横にも出す
  for (const v of views) {
    const now = v.running && !v.waiting && v.tabId ? v.ops.at(-1)?.label : undefined;
    if (now) browserHost.hostOfTab(v.tabId!)?.aiSay(v.tabId!, now);
  }
  aiWorkChanged();
};
// AI の行が消えたら（人が閉じた・プロジェクトを替えた・古い終わった行を落とした）、その AI のタブグループも解く
// （名前の無いグループを残さない。タブは人のタブとして残る）
aiBrowsers.onDrop = (id) => {
  // 裏に回したテスト先の右の枠（parkedB）も含めた全部のセッション
  for (const h of panes.everyHost()) h.ungroup(id);
};
aiBrowsers.onFrame = (id, frame) => win?.webContents.send('ai:frame', { id, ...frame });
aiBrowsers.currentProject = () => projectPath;

const maps = new MapController();

/**
 * 相談のあいだ開いたまま待つ仕事のブラウザ（echo の中に映して、その場で操作してもらう）。
 * 開いたまま待つのは 5 件まで、30 分答えが無ければ閉じる（答えが来たら仕事が開き直して再生する）
 */
const liveConsults = new LiveConsults({
  max: 5,
  idleMs: 30 * 60_000,
  emitFrame: (jobId, frame) => win?.webContents.send('job:frame', { jobId, ...frame }),
  changed: () => undefined,
});

/**
 * できたテストを会話のブランチに積んで push する（core の gitPublishFiles。作業ツリーには触らない）。
 * PR を作る画面は勝手に開かない（他の項目がまだ組み立て中のことがある）。全部終わってからカードの「PR」で開く
 */
async function publishForAgent(project: Project, input: { branch: string; files: string[]; message: string }) {
  const root = findRepoRoot(project.root);
  if (!root) throw new Error(t('git 管理外のテスト先です'));
  const realRoot = fs.realpathSync.native(root);
  const files = input.files.map((f) => {
    const real = fs.existsSync(f) ? fs.realpathSync.native(f) : path.join(fs.realpathSync.native(path.dirname(f)), path.basename(f));
    return path.relative(realRoot, real).split(path.sep).join('/');
  });
  return gitPublishFiles(project.root, { branch: input.branch, files, message: input.message });
}

/** 仕事のループが使う遷移図の口（遷移図を引く・足す・地図作りの子に探検させる）と、できたテストの push */
function agentDepsFor(project: Project) {
  return {
    publish: (input: { branch: string; files: string[]; message: string }) => publishForAgent(project, input),
    live: liveConsults,
    maps: {
      load: (accountId: string) => maps.load(project, accountId),
      addScreen: (accountId: string, input: Parameters<MapController['addJobScreen']>[2]) => maps.addJobScreen(project, accountId, input),
      markBroken: (accountId: string, screenId: string, broken: Parameters<MapController['markBroken']>[3]) =>
        maps.markBroken(project, accountId, screenId, broken),
      explore: (accountId: string, storageState: string | undefined, opts: { fromSteps?: Step[]; depth: number }) =>
        maps.exploreFor(project, accountId, storageState, opts),
    },
  };
}

/** 直す仕事（実行結果の「AI にテストを直させる」）。作る仕事と同じループで、始め方と終わり方だけが違う */
async function fixJob(job: Job, ctx: JobContext): Promise<DesignOutcome> {
  // 頼んだテスト先で直す（いま開いているテスト先が替わっていても）
  const project = ctx.root ? projectAt(ctx.root) : currentProject();
  if (!project) throw new Error(t('テスト先を開いていません'));
  const ai = currentAi();
  if (!ai) throw new Error(NO_AI_CONNECTION);
  return runAgentJob(
    job,
    ctx,
    {
      ai,
      project,
      dir: chatsDirFor(project),
      session: (nodeId, account) => sessionForNode(project, nodeId, account),
      account: (accountId) => {
        const a = listAccounts(project).find((x) => x.id === accountId);
        return { label: a?.label ?? accountId, note: a?.note };
      },
      ...agentDepsFor(project),
    },
    null,
  );
}

/**
 * 払い出した仕事（項目ごとの設計・直す仕事）を回すワーカー群。中身はエージェントのループ（agent-job.ts）。
 * 同時に 3 件まで。ログイン中は新しい仕事を始めない（保存したログイン状態を書き換えるため）
 */
const jobs = new JobRunner({
  dir: () => {
    const project = currentProject();
    return project ? chatsDirFor(project) : null;
  },
  root: () => currentProject()?.root ?? null,
  allDirs: () => {
    const root = path.join(app.getPath('userData'), 'chats');
    try {
      return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name));
    } catch {
      return [];
    }
  },
  concurrency: 3,
  canStart: () => !browserHost.waitingLogin,
  design: (job, ctx) => (job.kind === 'fix' ? fixJob(job, ctx) : chats.designJob(job, ctx)),
  emit: (list) => {
    win?.webContents.send('job:update', list);
    aiWorkChanged();
  },
  // 仕事のアカウントのログインが無い・切れたとき。相談ではなく、会話・設定と同じログインの待ち
  login: (accountId, _reason, root) => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    // ログインは見えているブラウザで頼む。仕事のテスト先が裏に回っているなら頼めない
    if (root && project.root !== root) throw new Error(notShownTarget(root));
    if (browserHost.waitingLogin) throw new Error(t('別のログイン用のブラウザが開いています。閉じてから頼んでください'));
    if (runBlocksPeople()) throw new Error(t('実行中はログインできません'));
    return startLoginFor(project, accountId, { then: t('組み立てを続ける') });
  },
  cancelLogin: () => browserHost.cancelLogin(),
});

/**
 * アプリの中のブラウザをそのアカウントで開き、人がログインを終える（か、やめる）まで待つ
 * （設定の「ログイン」・会話の AI の login の道具・実行中の依頼、の全部から）。
 * 終わったら待っていた仕事を始め、保存できたアカウントの探検の記録が無ければ探検する。
 * 開いたままのブラウザがログイン画面でなければ、見ていたタブを残して入口を新しいタブで開く
 */
async function startLoginFor(project: Project, accountId: string, opts: { then?: string } = {}): Promise<{ saved: boolean }> {
  const config = project.readConfig();
  requireBaseUrl(config);
  const account = Account.shape.id.parse(accountId || DEFAULT_ACCOUNT);
  const label = accountLabel(project, account);
  let result = { saved: false };
  try {
    win?.webContents.send('browser:login', { kind: 'start', accountId: account, label, ...(opts.then ? { then: opts.then } : {}) });
    const args: BrowserOpenArgs = {
      projectRoot: project.root,
      projectKey: sessionKeys(project.root).key,
      baseUrl: config.baseUrl,
      account,
      device: config.devices[0] ?? 'pc',
      storagePath: sessionPathFor(project, account),
      trackers: resolveTrackers(config.trackers, userTrackers()),
      // VPN の中にしか無いログイン画面にも届くように、テスト先の接続（project.yaml の net）を通す
      ...(config.net ? { net: config.net } : {}),
    };
    await browserHost.openForLogin(args);
    result = await browserHost.waitForLogin();
  } finally {
    win?.webContents.send('browser:login', { kind: 'end', accountId: account, label, saved: result.saved });
  }
  jobs.pump();
  if (result.saved && currentProject()?.root === project.root) maps.exploreIfMissing(project, account, sessionPathFor(project, account));
  return result;
}

/** 変更の確認が自分のタブを開いている間（見えているタブが一瞬そのタブに替わりうる）。ほかの操作は、開き終わって元のタブに戻るまで待つ */
let reviewTabOpening: Promise<unknown> | null = null;

/** 変更の確認が使っているタブなら、断る理由（tabId が無ければ見えているタブ） */
function reviewHolds(tabId?: string): string | null {
  const id = tabId ?? (browserHost.isOpen ? browserHost.activeTabId : null);
  return tabTaken({ review: Boolean(id && observeReviewStep?.holdsTab(id)), run: false });
}

/** 会話の AI がそのタブ（無ければ見えているタブ）を操作してよいか。流れているテストのタブも断る（人の手を待って止まっている間はよい）。見えているタブは、裏の確認のテスト（#1750）では断らない */
function chatTabTaken(tabId?: string): string | null {
  const active = browserHost.isOpen ? browserHost.state().tabs.find((x) => (tabId ? x.id === tabId : x.active)) : undefined;
  return tabTaken({ review: false, run: Boolean(active?.ai && (tabId ? controller.busy : runBlocksPeople()) && !controller.waiting) });
}

/**
 * 人の見ているタブ（ペイン A）を読む・操作する口。会話の AI（browser_read / browser_act）と、CLI を使うエージェント
 * （`gnosis-echo browser`。動いているアプリへの口 app-control）が同じものを使う。
 * 操作の間は左の欄「AI」に今の手を出し、ブラウザを見せる（renderer がブラウザモードへ）。同じタブの手は 1 つずつ順に起こし
 * （会話と CLI から同時に頼まれても手が混ざらない）、別のタブの手は並んで動く（#1771）。「止める」は選んだ行だけに効く
 */
const pageDrive = (() => {
  const turns = new TabTurns();
  // tabId = 決まったタブを操作している（PR の確認。左の一覧ではそのタブの行に印を出す）
  // doing = 今その手を起こしている（act）・画面を読んでいる（read）。無ければ手と手の間（AI が考えている）
  const views = new PageAiViews((list) => {
    setPageAiBusy(list.length > 0);
    win?.webContents.send('browser:ai', list);
  });
  const show = (view: Omit<PageAiView, 'key'>) => views.show(view);
  const chatBy = () => tc('ai-kind', '操作');
  /** 頼みが触るタブ（指していなければ見えているタブ）の列に並ぶ。変更の確認が自分のタブを開いている間は、開き終わるまで触らない */
  const inTurn = <T>(by: string, tabId: string | undefined, work: () => Promise<T>): Promise<T> =>
    turns.run(() => tabId ?? (browserHost.isOpen ? browserHost.activeTabId : null), work, by === 'PR review' ? undefined : () => reviewTabOpening);
  /** 動いている CLI の頼み。止めるのは頼みごと（後から来た頼みが、前の頼みの「止める」を取り消さない） */
  const cliCalls = new Set<{ key: string; stop: boolean }>();
  const asCli = async <T>(by: string, tabId: string | undefined, work: (stopped: () => boolean) => Promise<T>): Promise<T> => {
    const call = { key: PageAiViews.key(by, tabId), stop: false };
    cliCalls.add(call);
    try {
      return await work(() => call.stop);
    } finally {
      cliCalls.delete(call);
      // 同じ名乗りが同じタブに頼んだ続きが残っていれば、表示はそのまま
      if (![...cliCalls].some((x) => x.key === call.key)) views.end((v) => v.key === call.key);
    }
  };
  const actNow = async (step: PageStep, by: string, stopped: () => boolean, tabId?: string, hold?: (target: ActionTarget | null) => string | null, blocked?: () => string | null): Promise<PageActResult> => {
    if (by !== 'PR review') {
      const taken = reviewHolds(tabId) ?? blocked?.();
      if (taken) return { ok: false, reason: taken };
    }
    if (stopped()) return { ok: false, reason: t('自動確認を停止しました') };
    show({ now: step.describe, running: true, by, doing: 'act', ...(tabId ? { tabId } : {}) });
    // タブを指した操作は、人が別のタブを見ていてもそのタブに効く（閉じていたらやめる）
    if (tabId) {
      const host = browserHost.hostOfTab(tabId);
      if (!host) return { ok: false, reason: t('操作するタブが閉じられました') };
      // hold = 断るのではなく、番が来るまで起こさない（並んで動くほかの確認を待つ）。「できませんでした」とは出さない
      let held: string | null = null;
      const r = await host.aiAct(step as unknown as DriveStep, stopped, by === 'PR review' ? (target) => reviewActionProblem(step, target, host.tabState(tabId)?.url ?? '') ?? (held = hold?.(target) ?? null) : undefined, tabId);
      show({ now: held ?? (r.ok ? step.describe : t('{step} → できませんでした', { step: step.describe })), running: true, by, tabId });
      return r;
    }
    if (!browserHost.isOpen) {
      if (step.action !== 'goto') return { ok: false, reason: t('ブラウザが開いていません（goto で開く）') };
      // renderer がブラウザモードに入って開く（既定のアカウント・前の並び）
      for (const t0 = Date.now(); !browserHost.isOpen; ) {
        if (Date.now() - t0 > 20_000 || stopped()) return { ok: false, reason: t('ブラウザを開けませんでした') };
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    const host = browserHost.host;
    if (!host) return { ok: false, reason: t('ブラウザが開いていません') };
    // 手の中身は page-driver が 1 つずつ確かめる（JSON をそのまま渡す）
    const r = await host.aiAct(step as unknown as DriveStep, stopped, by === 'PR review' ? (target) => reviewActionProblem(step, target, host.state().url) : undefined);
    show({ now: r.ok ? step.describe : t('{step} → できませんでした', { step: step.describe }), running: true, by });
    return r;
  };
  return {
    /**
     * 会話の AI が見えているタブを読む。手を起こした後なら、読んでいる間は帯に「読んでいる」と出す
     * （読むだけの番では帯を出さない。ブラウザへ画面を切り替えるのは手を起こすときだけ）
     */
    readShown: async () => {
      const key = PageAiViews.key(chatBy());
      const was = views.get(key);
      if (was) show({ ...was, doing: 'read' });
      try {
        return (await browserHost.host?.aiRead()) ?? null;
      } finally {
        if (was && views.get(key)?.doing === 'read') show({ ...was, doing: undefined });
      }
    },
    /** tabId を指せばそのタブ（見えていなくてもよい。閉じていれば null） */
    read: async (tabId?: string) => (await (tabId ? browserHost.hostOfTab(tabId) : browserHost.host)?.aiRead(tabId)) ?? null,
    /** tabId を指せばそのタブ（見えていなくてもよい）。指さなければ見えているタブ。blocked = 順番が来て触る直前に、断る理由を返す */
    act: (step: PageStep, by: string, stopped: () => boolean, tabId?: string, hold?: (target: ActionTarget | null) => string | null, blocked?: () => string | null): Promise<PageActResult> =>
      inTurn(by, tabId, () => actNow(step, by, stopped, tabId, hold, blocked)),
    /** そのタブを指した会話・確認の操作が終わった（CLI の頼みは自分で外す）。tabId が無ければ確認の表示を全部外す */
    end: (tabId?: string) => views.end((v) => (tabId ? v.tabId === tabId && ![...cliCalls].some((x) => x.key === v.key) : v.by === 'PR review')),
    /** 会話の、見えているタブの操作が終わった。並んで動いているほかの表示は消さない */
    endShown: () => views.end((v) => v.key === PageAiViews.key(chatBy())),
    /** 共通のタブに保存したログインを入れる（手と同じ順番待ち・AI の欄に出す。stopped が立てば次の手の前でやめる） */
    login: (by: string, stopped: () => boolean, blocked?: () => string | null) =>
      inTurn(by, undefined, async () => {
        const taken = reviewHolds() ?? blocked?.();
        if (taken) throw new Error(taken);
        show({ now: t('保存したログインを入れる'), running: true, by });
        return browserHost.fillSavedLoginFor(by, stopped);
      }),
    /**
     * 見えているタブのコードの欄に、認証アプリの鍵でコードを打つ（AI・CLI。人がメニューから押すのと同じ。コードも鍵も返さない）。
     * key = 使う鍵。サイトに鍵が複数あって、このブラウザで選んでいなければ choose で鍵の名前を返す（頼んだ側が選んで頼み直す）
     */
    totp: (by: string, stopped: () => boolean, key?: string, blocked?: () => string | null) =>
      inTurn(by, undefined, async (): Promise<{ result: ControlTotpResult; page: PageView | null }> => {
        const taken = reviewHolds() ?? blocked?.();
        if (taken) throw new Error(taken);
        // 順番待ちの間に止められたら打たない
        if (stopped()) return { result: { kind: 'failed', reason: t('止めました') }, page: null };
        const host = browserHost.host;
        if (!host?.canUseTotp) return { result: { kind: 'none', reason: t('見えているタブでは認証アプリを使えません') }, page: null };
        const { entries, chosen } = host.totpChoices('always');
        if (entries.length === 0) return { result: { kind: 'none', reason: t('このサイトの認証アプリの鍵がありません。人が道具の窓の「認証」で登録する（画面の QR からでもよい）') }, page: await host.aiRead() };
        if (!key && entries.length > 1 && !chosen) return { result: { kind: 'choose', reason: t('このサイトの鍵が複数あります。どれを使うか選んでください'), keys: entries }, page: null };
        show({ now: t('認証アプリのコードを入れる'), running: true, by });
        let result: ControlTotpResult;
        try {
          await host.typeTotpCode(key, by, stopped);
          result = { kind: 'typed' };
        } catch (e) {
          result = { kind: 'failed', reason: e instanceof Error ? e.message : String(e) };
        }
        return { result, page: await host.aiRead() };
      }),
    /** CLI の頼みでコードを打つ。終わったら AI の欄を外す */
    async cliTotp(key?: string, by = 'CLI') {
      return asCli(by, undefined, (stopped) => this.totp(by, stopped, key));
    },
    /** CLI の頼みでログインする。終わったら AI の欄を外す */
    async cliLogin(by = 'CLI'): Promise<Awaited<ReturnType<typeof browserHost.fillSavedLoginFor>>> {
      return asCli(by, undefined, (stopped) => this.login(by, stopped));
    },
    /** CLI の頼み 1 つ分（手の列）。tabId = CLI のタブ（無ければ見えているタブ）、by = 左の欄に出す名乗り（CLI-名前）。終わったら AI の欄を外す */
    async cli(steps: unknown[], tabId?: string, by = 'CLI', blocked?: () => string | null): Promise<{ results: PageStepResult[]; stopped: boolean }> {
      return asCli(by, tabId, (stopped) => runPageSteps(steps, (step) => this.act(step, by, stopped, tabId, undefined, blocked), { stopped }));
    },
    /** 会話の AI が、この番でそのタブを指して操作しているか（裏に開いた自分のタブなど） */
    chatOn: (tabId: string) => Boolean(views.get(PageAiViews.key(chatBy(), tabId))),
    /** 止める。key = 左の欄の行（その操作だけ止める）。無ければ全部 */
    stop: (key?: string) => {
      const view = key ? views.get(key) : undefined;
      if (key && !view) return;
      for (const call of cliCalls) if (!key || call.key === key) call.stop = true;
      if (!view || view.by === 'PR review') observeReviewStep?.stop();
      if (!view || view.by === chatBy()) chats.stopTurn();
    },
  };
})();

/** CLI にもメニューと同じ表示名を名乗る。 */
const controlAppName = () => appDisplayName(app);

// echo 共通のセッション（どのプロジェクトでも使うメール・チャット等）。ログイン状態は echo 本体の userData に置く
const commonBase = () => app.getPath('userData');
/**
 * 共通のセッション（端末に 1 つ）の開き方。テスト先を開いていなくても開ける（開いたらすぐブラウザとして使う）。
 * そのときは projectRoot が空で、履歴・遷移図・ファイルには何も書かない（共通のセッションはもともと書かない）
 */
const commonArgs = (p: Project | null, input: { device?: string; url?: string } = {}): BrowserOpenArgs => {
  const device = isDevice(input.device) ? input.device : (p?.readConfig().devices[0] ?? 'pc');
  return { projectRoot: p?.root ?? '', projectKey: p ? sessionKeys(p.root).key : '', baseUrl: COMMON_START_URL, account: DEFAULT_COMMON_ID, device, storagePath: commonSessionPath(commonBase()), common: true, url: input.url, trackers: resolveTrackers(undefined, userTrackers()) };
};

// 誰として（アカウント）・どの端末で を 1 組にして開く。ログイン状態は保存ファイルと常に同期する
const browserArgs = (p: Project, input: { account?: string; device?: string; url?: string }): BrowserOpenArgs => {
  const config = p.readConfig();
  requireBaseUrl(config);
  requireConfirmedOrigin(config.baseUrl);
  // アカウントの指定が無ければ、名前のある最初のアカウント（無ければ既定）
  const account = Account.shape.id.parse(input.account || listAccounts(p).find((a) => !a.implicit)?.id || DEFAULT_ACCOUNT);
  const device = isDevice(input.device) ? input.device : (config.devices[0] ?? 'pc');
  return { projectRoot: p.root, projectKey: sessionKeys(p.root).key, baseUrl: config.baseUrl, account, device, storagePath: sessionPathFor(p, account), url: input.url, trackers: resolveTrackers(config.trackers, userTrackers()), ...(config.net ? { net: config.net } : {}) };
};

/**
 * 新しいセッション（保存ファイルを持たない）の開き方。履歴の「誰として」は既定（アカウント未指定）にする
 * （遷移図に無いアカウントを書き込まない）。番号はペインが振る
 */
const freshArgs = (p: Project, input: { device?: string; url?: string }): BrowserOpenArgs => ({ ...browserArgs(p, { ...input, account: DEFAULT_ACCOUNT }), storagePath: '' });
type BorrowedLogin = { args: BrowserOpenArgs & { login: LoginRef }; savedAt: string; loginUrl?: string };
/**
 * アカウントのログイン情報だけを借りて、新しいブラウザを開く開き方（#1705。Cookie は写さず、そのブラウザでログインする）。
 * 保存したログインが無い・自動ログインを切ってあるアカウントは null（アカウントのブラウザを使う）
 */
function borrowedLogin(p: Project, input: { account?: string; device?: string; url?: string }): BorrowedLogin | null {
  const args = browserArgs(p, input);
  const { account, storagePath } = args;
  const saved = readSavedLogin(storagePath);
  if (!saved || !loginAutoOf(storagePath)) return null;
  // ログイン画面はテスト先と同じサイトのものだけ開く
  const same = URL.canParse(saved.loginUrl) && new URL(saved.loginUrl).origin === new URL(args.baseUrl).origin;
  return { args: { ...args, storagePath: '', login: { account, storagePath } }, savedAt: saved.savedAt, ...(same ? { loginUrl: saved.loginUrl } : {}) };
}
const loginTurns = new LoginTurns();
/** 借りたログイン情報で入った新しいブラウザ。入れなければ null */
function openBorrowed(own: BorrowedLogin, lease?: Parameters<typeof browserHost.openAi>[1]): Promise<{ tabId: string; wc: Electron.WebContents } | null> {
  return loginTurns.run(own.args.login.storagePath, own.savedAt, () => browserHost.openLoggedIn(own.args, { ...(lease ? { lease } : {}), ...(own.loginUrl ? { loginUrl: own.loginUrl } : {}) }));
}
/** 前の並びのセッションを開き直す開き方。消したアカウント・外した端末なら開かない。新しいセッションは一時の置き場から */
const restorableArgs = (p: Project | null, s: { account: string; device: string; url: string; fresh?: number; common?: boolean; stash?: string; login?: boolean }): BrowserOpenArgs | null => {
  // テスト先が無いときは共通のセッションだけ開き直す
  if (!p) return s.common ? commonArgs(null, s) : null;
  if (!p.readConfig().devices.includes(s.device as never)) return null;
  // 共通のセッションは 1 つ（前の版の名前付きの共通・新しい共通のセッションも、ここで開き直す）
  if (s.common) return commonArgs(p, s);
  if (s.fresh) {
    try {
      // 並び（テスト先のフォルダの中 = 信頼できない入力）の置き場は、台帳でこのテスト先・番号・端末のものか確かめてから
      const owned = s.stash ? claimFreshStash(commonBase(), p.root, { fresh: s.fresh, device: s.device, stash: s.stash }) : false;
      const stash = s.stash && owned ? freshSessionPath(commonBase(), s.stash) : undefined;
      // 選んであったログイン情報（消したアカウント・ログインを忘れたアカウントなら、選んでいない新しいブラウザとして開く）
      const login = s.login && listAccounts(p).some((a) => a.id === s.account) && readSavedLogin(sessionPathFor(p, s.account)) ? { account: s.account, storagePath: sessionPathFor(p, s.account) } : undefined;
      return { ...freshArgs(p, s), ...(stash ? { stash } : {}), ...(login ? { account: login.account, login } : {}) };
    } catch {
      return null;
    }
  }
  if (!listAccounts(p).some((a) => a.id === s.account)) return null;
  try {
    return browserArgs(p, s);
  } catch {
    return null;
  }
};

/**
 * そのテスト先で新しいタブを開けるブラウザ（まとまりの下の ＋ タブ・テスト先の ⋯ で選ぶ。並びは target-menu.ts）。
 * 選ばせても開けないテスト先（URL がまだ無い・権限を確かめていない・アプリ・読むと OS の確認が出る）は空
 */
function targetBrowserRows(dir: string): BrowserRow[][] {
  try {
    if (readWouldPrompt(dir)) return [];
    const p = new Project(dir);
    const config = p.readConfig();
    if (!config.baseUrl || isAppTarget(config.target)) return [];
    requireConfirmedOrigin(config.baseUrl);
    return browserRows({
      accounts: listAccounts(p),
      devices: config.devices,
      // 見ているテスト先なら、見ているブラウザの端末で
      device: (dir === projectPath ? panes.a.identity?.device : undefined) ?? config.devices[0] ?? 'pc',
      open: panes.a.sessions().filter((s) => !s.common && s.root === p.root),
      kept: listKeptAccounts(app.getPath('userData'), p.root),
      deviceLabel: (d) => deviceLabel(d as Device),
    });
  } catch {
    return [];
  }
}

/** CLI に見せるタブの一覧（左の欄の並び。お気に入りの常駐タブは出さない） */
function controlTabs(caller = ''): ControlTab[] {
  if (!browserHost.isOpen) return [];
  const target = cliTarget(caller);
  const callers = cliCallersByTab();
  return browserHost.listTabs().map((tab, i) => ({
    n: i + 1,
    id: tab.id,
    session: tab.common ? t('共通') : tab.fresh ? `${t('ブラウザ {n}', { n: tab.fresh })}${tab.login ? ` (${tab.account}@${tab.device})` : ''}` : `${tab.account}@${tab.device}`,
    title: tab.title,
    url: tab.url,
    active: tab.active,
    ...(tab.aiGroup ? { group: tab.aiGroup } : {}),
    ...(tab.review ? { review: tab.review.label } : {}),
    ...(tab.id === target ? { cli: true } : {}),
    ...(callers.has(tab.id) ? { callers: callers.get(tab.id) } : {}),
  }));
}

/** CLI に見せる、残した新しいアカウント（タブの無い節） */
function controlKept(): Array<{ session: string; fresh: number; device: string }> {
  return (browserHost.state().kept ?? []).map((k) => ({ session: t('ブラウザ {n}', { n: k.fresh }), fresh: k.fresh, device: k.device }));
}

/**
 * CLI が操作するタブ（browser open で裏に開いた・browser tab で選んだ）。人が見ているタブを切り替えずに、
 * read・act・shot はこのタブに効く。閉じていれば無し（見えているタブに効く）。
 * 頼んだ CLI の名乗りごとに持つ（#1438。いくつものエージェントが同時に使っても、互いの操作先を奪わない）。名乗らない前の版の CLI は ''
 */
const cliTabs = new Map<string, string>();
function cliTarget(caller = ''): string | undefined {
  const id = cliTabs.get(caller);
  if (id && !browserHost.hasTab(id)) cliTabs.delete(caller);
  return cliTabs.get(caller);
}
/** タブ → そのタブを操作先にしている名乗り（閉じたタブは忘れる） */
function cliCallersByTab(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [caller, id] of [...cliTabs]) {
    if (!browserHost.hasTab(id)) {
      cliTabs.delete(caller);
      continue;
    }
    out.set(id, [...(out.get(id) ?? []), caller]);
  }
  return out;
}
/** CLI が立てたタブのグループ（名乗りごと。名乗らない前の版の CLI は CLI_TAB_GROUP のまま） */
const cliGroup = (caller: string) => (caller ? `${CLI_TAB_GROUP}:${caller}` : CLI_TAB_GROUP);

/** CLI が渡した id から、タブの id（番号は断る。resolveControlTab） */
function controlTabId(want: string): { id: string } | { error: string } {
  const r = resolveControlTab(controlTabs(), want, panes.released);
  return 'tab' in r ? { id: r.tab.id } : r;
}

/** CLI が頼んだプロジェクトの切り替えを、画面が済ませるまで待つ（10 秒まで） */
async function waitProjectOpen(dir: string): Promise<boolean> {
  for (const t0 = Date.now(); Date.now() - t0 < 10_000; ) {
    if (projectPath && path.resolve(projectPath) === path.resolve(dir)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/** CLI（`gnosis-echo browser`）からの頼み。人の見ているタブを読む・操作する */
/** 履歴に区切りを入れる（画面の「区切り」と CLI の browser mark）。題が無ければ時刻 */
function markHistory(title: unknown): HistoryEntry | null {
  const name = String(title ?? '').trim();
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return browserHost.mark(name || t('{time} の区切り', { time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }));
}

/** app ai（画面の設定 → AI の接続 と同じ処理）。接続は id か名前で指す */
async function controlAi(req: Extract<ControlRequest, { op: 'ai' }>): Promise<ControlReply> {
  const list = () => connectionsView(readSettings());
  const ref = (req.id ?? req.draft?.id ?? '').trim();
  const pick = () => {
    const all = readSettings().aiConnections ?? [];
    const hit = all.find((c) => c.id === ref) ?? (all.filter((c) => c.label === ref).length === 1 ? all.find((c) => c.label === ref) : undefined);
    if (!hit) throw new Error(t('AI の接続「{ref}」はありません（app ai で見える id か名前）', { ref }));
    return hit;
  };
  /** 保存済みの接続を直す・試すときは、省いた項目を今の値のまま引き継ぐ（画面は全部の欄を送るが、CLI・MCP は変える項目だけ） */
  // 種類・エンドポイント（キーの送り先）を変えるなら、保存済みのキーは引き継がない（editDraft が断る）
  const draft = (): AiConnectionDraft => (ref ? editDraft(pick(), req.draft ?? {}) : { ...req.draft });
  switch (req.action) {
    case 'list':
      return { ok: true, op: 'ai', connections: list() };
    case 'usage':
      return { ok: true, op: 'ai', connections: list(), usage: aiUsage.summary() };
    case 'models': {
      // 保存の前に Claude のキーで読む（画面の「モデルを読む」と同じ）
      if (!ref && req.draft?.kind && req.draft.kind !== 'anthropic') throw new Error(t('保存の前にモデルを読めるのは Claude API だけです'));
      if (!ref && req.draft?.apiKey) {
        const r = await claudeModelsFor({ apiKey: req.draft.apiKey });
        return { ok: true, op: 'ai', connections: list(), models: r.models.map((m) => m.id), ...(r.error ? { modelsError: r.error } : {}) };
      }
      return { ok: true, op: 'ai', connections: list(), models: await aiModelsFor(pick().id) };
    }
    case 'save':
      return { ok: true, op: 'ai', connections: saveAiConnectionNow(draft()) };
    case 'delete':
      return { ok: true, op: 'ai', connections: deleteAiConnectionNow(pick().id) };
    case 'default':
      return { ok: true, op: 'ai', connections: setDefaultAiConnectionNow(pick().id) };
    case 'up':
    case 'down':
      return { ok: true, op: 'ai', connections: moveAiConnectionNow(pick().id, req.action === 'up' ? -1 : 1) };
    case 'fallback':
      if (typeof req.on === 'boolean') setAiFallbackNow(req.on);
      return { ok: true, op: 'ai', connections: list(), fallback: readSettings().aiFallback === true };
    case 'test':
      await testAiConnectionNow(draft());
      return { ok: true, op: 'ai', connections: list(), tested: true };
    default:
      return { ok: false, error: t('app ai でできるのは {list}', { list: CONTROL_AI_ACTIONS.join(' / ') }) };
  }
}

// ---- この PC の設定（画面の設定と CLI の app settings が同じ処理を通る）----

function basicSettings() {
  return { runConcurrency: runConcurrency(), testBrowser: testBrowser(), tabIdleHours: tabIdleHours(), trackers: userTrackers(), language: readSettings().language ?? 'system', theme: themeSetting() };
}
function themeSetting(): ThemeSetting {
  const v = readSettings().theme;
  return isThemeSetting(v) ? v : 'system';
}
const themeColors = () => windowColors(usesDark(themeSetting(), nativeTheme.shouldUseDarkColors));
/** 窓の地の色と、Windows / Linux の右上のボタンの色を今の配色に揃える（画面の中は renderer が切り替える） */
function paintWindows(): void {
  const colors = themeColors();
  for (const w of sidePopouts) if (!w.isDestroyed()) w.setBackgroundColor(colors.panel);
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(colors.bg);
  if (process.platform !== 'darwin') win.setTitleBarOverlay({ color: colors.panel, symbolColor: colors.fg });
}
function setThemeSetting(value: unknown): ThemeSetting {
  if (!isThemeSetting(value)) throw new Error(t('配色の値が違います'));
  writeSettings({ theme: value });
  paintWindows();
  if (win && !win.isDestroyed()) win.webContents.send('settings:themeChanged', value);
  return value;
}
/** 言語を保存する。表示の言語が変わるなら relaunch（言語は起動の最初に決まるので再起動が要る） */
function setLanguageSetting(value: unknown): { language: 'system' | 'ja' | 'en'; relaunch: boolean } {
  if (!isLanguageSetting(value)) throw new Error(t('言語の値が違います'));
  writeSettings({ language: value });
  return { language: value, relaunch: resolveLang(value, systemLanguages()) !== currentLang() };
}
function setCarrySitesSetting(sites: unknown): string[] {
  if (!Array.isArray(sites)) throw new Error(t('サイトの一覧を読めませんでした'));
  const bad = sites.find((x) => typeof x !== 'string' || !normalizeCarrySite(x));
  if (bad !== undefined) throw new Error(t('{site} はサイトとして読めません', { site: String(bad) }));
  writeSettings({ carrySites: carrySitesFrom(sites) });
  return carrySitesFrom(readSettings().carrySites);
}
function setTrackersSetting(mode: unknown): TrackerMode {
  writeSettings({ trackers: asTrackerMode(mode) });
  applyTrackers();
  return userTrackers();
}
function setTabIdleHoursSetting(n: unknown): number {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0 || v > 24 * 365) throw new Error(t('時間の値が違います'));
  writeSettings({ tabIdleHours: v });
  return tabIdleHours();
}
function setRunConcurrencySetting(n: unknown): number {
  const v = Math.min(8, Math.max(1, Math.round(Number(n))));
  if (!Number.isFinite(v)) throw new Error(t('1〜8 の数を入れてください'));
  writeSettings({ runConcurrency: v });
  return runConcurrency();
}
function testBrowser(): TestBrowser {
  return readSettings().testBrowser === 'fresh' ? 'fresh' : 'account';
}
function setTestBrowserSetting(value: unknown): TestBrowser {
  if (value !== 'account' && value !== 'fresh') throw new Error(t('テストのブラウザの値が違います'));
  writeSettings({ testBrowser: value });
  return testBrowser();
}
function setIdentitySetting(patch: unknown) {
  const p = (patch && typeof patch === 'object' ? patch : {}) as { name?: unknown; hostLabel?: unknown };
  if ('name' in p) saveMyName(typeof p.name === 'string' ? p.name : '');
  if (!('hostLabel' in p)) return loadOrCreateIdentity(app.getPath('userData'));
  return saveIdentity(app.getPath('userData'), { hostLabel: typeof p.hostLabel === 'string' ? p.hostLabel : '' });
}
function setRunsQuotaSetting(quotaMB: unknown) {
  const n = typeof quotaMB === 'number' ? quotaMB : Number(quotaMB);
  if (!Number.isFinite(n) || n < 0) throw new Error(t('保存上限は 0 以上の数で指定してください'));
  writeSettings({ runsQuotaMB: Math.round(n) });
  return storageView();
}
function pruneRunsNow() {
  if (controller.busy) throw new Error(t('実行中は整理できません。終わってからもう一度押してください'));
  const result = withProject(null, (p) => {
    const r = pruneRuns(p.runsDir, mbToBytes(runsQuotaMB()));
    if (r.deleted.length > 0) runRecords.evidenceDeleted(p, r.deleted);
    return r;
  });
  return { result, ...storageView() };
}

/** CLI の app settings: 渡された項目を画面と同じ処理で変え、いまの設定をまとめて返す */
function controlSettings(req: Extract<ControlRequest, { op: 'settings' }>): ControlReply {
  const set = req.set ?? {};
  // 書く前に全部の値を確かめる（途中の値で断って、前の項目だけ保存されたままにしない）
  if (set.language !== undefined && !isLanguageSetting(set.language)) throw new Error(t('言語の値が違います'));
  if (set.theme !== undefined && !isThemeSetting(set.theme)) throw new Error(t('配色の値が違います'));
  if (set.tabIdleHours !== undefined && !(Number.isFinite(Number(set.tabIdleHours)) && Number(set.tabIdleHours) >= 0 && Number(set.tabIdleHours) <= 24 * 365)) throw new Error(t('時間の値が違います'));
  if (set.runConcurrency !== undefined && !Number.isFinite(Number(set.runConcurrency))) throw new Error(t('1〜8 の数を入れてください'));
  if (set.testBrowser !== undefined && set.testBrowser !== 'account' && set.testBrowser !== 'fresh') throw new Error(t('テストのブラウザの値が違います'));
  if (set.carrySites !== undefined) {
    if (!Array.isArray(set.carrySites)) throw new Error(t('サイトの一覧を読めませんでした'));
    const bad = set.carrySites.find((x) => typeof x !== 'string' || !normalizeCarrySite(x));
    if (bad !== undefined) throw new Error(t('{site} はサイトとして読めません', { site: String(bad) }));
  }
  if (set.runsQuotaMB !== undefined && !(Number.isFinite(Number(set.runsQuotaMB)) && Number(set.runsQuotaMB) >= 0)) throw new Error(t('保存上限は 0 以上の数で指定してください'));
  if (req.prune && controller.busy) throw new Error(t('実行中は整理できません。終わってからもう一度押してください'));
  let relaunch = false;
  let pruned: unknown;
  if (set.language !== undefined) relaunch = setLanguageSetting(set.language).relaunch;
  if (set.theme !== undefined) setThemeSetting(set.theme);
  if (set.tabIdleHours !== undefined) setTabIdleHoursSetting(set.tabIdleHours);
  if (set.runConcurrency !== undefined) setRunConcurrencySetting(set.runConcurrency);
  if (set.testBrowser !== undefined) setTestBrowserSetting(set.testBrowser);
  if (set.trackers !== undefined) setTrackersSetting(set.trackers);
  if (set.carrySites !== undefined) setCarrySitesSetting(set.carrySites);
  if (set.notifications) presence.update(set.notifications);
  if (set.identity) setIdentitySetting(set.identity);
  if (set.runsQuotaMB !== undefined) setRunsQuotaSetting(set.runsQuotaMB);
  if (req.prune) pruned = pruneRunsNow().result;
  // 言語が変わったら、答えを返してから再起動する（画面の設定と同じ）
  if (relaunch)
    setTimeout(() => {
      app.relaunch();
      app.quit();
    }, 500);
  return {
    ok: true,
    op: 'settings',
    settings: {
      ...basicSettings(),
      carrySites: carrySitesFrom(readSettings().carrySites),
      notifications: presence.settings(),
      identity: loadOrCreateIdentity(app.getPath('userData')),
      storage: storageView(),
    },
    ...(pruned !== undefined ? { pruned } : {}),
    ...(relaunch ? { relaunch: true } : {}),
  };
}

/** app update（画面の「更新」と同じ）。配信先の無いビルド（開発起動など）では status が null */
async function controlUpdate(req: Extract<ControlRequest, { op: 'update' }>): Promise<ControlReply> {
  const u = updater;
  if (!u || req.action === 'status') return { ok: true, op: 'update', status: u?.snapshot ?? null };
  if (req.action === 'check') await u.check(true);
  else if (req.action === 'download') {
    // 取ってくるのは長く、ソースからの更新ではビルドが済むとそのまま入れて再起動する（画面の「更新する」と同じ）。待たずに答える
    void u.download().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 200));
  }
  else if (req.action === 'cancel') u.cancel();
  else if (req.action === 'install') {
    if (u.snapshot.state !== 'downloaded') return { ok: false, error: t('入れられる更新がありません（app update download で先に取ってくる）') };
    // 答えを返してから入れ直す（アプリが閉じるので）
    setTimeout(() => u.install(), 500);
    return { ok: true, op: 'update', status: u.snapshot, installing: true };
  } else return { ok: false, error: t('app update でできるのは {list}', { list: CONTROL_UPDATE_ACTIONS.join(' / ') }) };
  return { ok: true, op: 'update', status: u.snapshot };
}

/** app account（画面のアカウントの欄と同じ）。sign-in は既定のブラウザでサインインの画面を開くだけで、済ませるのは人 */
async function controlAccount(req: Extract<ControlRequest, { op: 'account' }>): Promise<ControlReply> {
  const id = req.id?.trim() || undefined;
  switch (req.action) {
    case 'status':
      return { ok: true, op: 'account', auth: auth.status(), workspaces: await workspaces.status() };
    case 'sign-in':
      await auth.signIn({ add: req.add === true });
      return { ok: true, op: 'account', auth: auth.status() };
    case 'sign-out':
      await auth.signOut(id);
      return { ok: true, op: 'account', auth: auth.status() };
    case 'switch':
      if (!id) return { ok: false, error: t('切り替えるアカウントの id を渡してください（app account で見える）') };
      return { ok: true, op: 'account', auth: auth.switchTo(id) };
    case 'workspace':
      if (!id) return { ok: false, error: t('ワークスペースの id を渡してください（app account で見える）') };
      const selected = await workspaces.select(id);
      void refreshEchoAi();
      return { ok: true, op: 'account', auth: auth.status(), workspaces: selected };
    case 'billing':
      return { ok: true, op: 'account', auth: auth.status(), billing: await billing.status(id) };
    default:
      return { ok: false, error: t('app account でできるのは {list}', { list: CONTROL_ACCOUNT_ACTIONS.join(' / ') }) };
  }
}

/** app sync（画面の「同期」と同じ）。同期のしくみが無い（サインインしていない等）ときは status が null */
async function controlSync(req: Extract<ControlRequest, { op: 'sync' }>): Promise<ControlReply> {
  // CI の鍵（読み取りの資格と復号の鍵）は画面で 1 回だけ見せるもの。CLI・MCP には返さない
  const reply = (status: unknown, waiting?: string): ControlReply => ({ ok: true, op: 'sync', status: syncStatusForControl(status), ...(waiting ? { waiting } : {}) });
  switch (req.action) {
    case 'status':
      return reply(accountSync?.status());
    case 'on':
    case 'off':
      return reply(setSyncEnabledNow(req.action === 'on'));
    case 'now':
      await accountSync?.sync();
      return reply(accountSync?.status());
    case 'secret':
      if (!(CONTROL_SYNC_SECRETS as readonly unknown[]).includes(req.kind)) return { ok: false, error: t('共有する秘密の種類は {list}', { list: CONTROL_SYNC_SECRETS.join(' / ') }) };
      return reply(await setSyncSecretNow(req.kind, req.on === true));
    case 'vault': {
      const v = req.vault;
      // 承認・断るに要る端末の鍵と約束は、今の状態の端末の一覧から補う（CLI は端末の id だけを渡す）
      const device = v?.id ? accountSync?.status().vault?.devices?.find((d) => d.id === v.id) : undefined;
      if (v?.id && !device) return { ok: false, error: t('端末「{id}」はありません（app sync で見える）', { id: v.id }) };
      const action = v?.type === 'approve' ? { type: v.type, id: v.id, pub: device?.pub } : v?.type === 'deny' ? { type: v.type, id: v.id, commit: device?.commit } : v;
      if (!isVaultAction(action)) return { ok: false, error: t('秘密の共有の操作が違います（{list}）', { list: CONTROL_VAULT_STEPS.join(' / ') }) };
      // 端末を外す・共有を作り直すは画面では二度押し。CLI・MCP からは画面のダイアログで人が確かめ、待たずに答える
      if (VAULT_STEPS_NEED_PERSON.includes(action.type)) {
        const name = action.type === 'revoke' ? (device?.name ?? action.id) : '';
        const r = await answerBeforePerson(confirmAuth, async (confirm) => {
          const ok =
            action.type === 'revoke'
              ? await confirm(t('端末「{name}」を秘密の共有から外しますか？', { name }), t('外した端末がもう受け取った秘密は、その端末で使えるままです。'), t('外す'))
              : await confirm(t('秘密の共有を作り直しますか？'), t('サーバーの共有を消して作り直します。ほかの端末はすべて承認し直しになります。'), t('作り直す'));
          if (ok) await accountSync?.vaultAction(action);
        });
        return reply(accountSync?.status(), 'waiting' in r ? r.waiting : undefined);
      }
      await accountSync?.vaultAction(action);
      return reply(accountSync?.status());
    }
    default:
      return { ok: false, error: t('app sync でできるのは {list}', { list: CONTROL_SYNC_ACTIONS.join(' / ') }) };
  }
}

/** app authenticators（画面の「認証」と同じ）。鍵とコードの値は返さない（コードは browser totp で欄に打つ） */
async function controlAuthenticators(req: Extract<ControlRequest, { op: 'authenticators' }>): Promise<ControlReply> {
  const list = () => {
    migrateAllTotp();
    return listAuthenticators(authDir());
  };
  switch (req.action) {
    case 'list':
      return { ok: true, op: 'authenticators', items: list() };
    case 'here': {
      const here = browserHost.host?.totpHere() ?? null;
      return { ok: true, op: 'authenticators', items: list(), here: here ? { origin: here.origin, keys: here.keys.map(({ id, name, chosen }) => ({ id, name, chosen })) } : null };
    }
    // 置き換え・削除は画面のダイアログで人が確かめる。CLI・MCP は押されるのを待たず、確かめを待っている理由で答える
    case 'qr': {
      const r = await answerBeforePerson(confirmAuth, (confirm) => registerTotpFromScreenNow(confirm));
      if ('waiting' in r) return { ok: true, op: 'authenticators', items: list(), waiting: r.waiting };
      return { ok: true, op: 'authenticators', items: list(), added: r.result, ...(r.result ? {} : { cancelled: true as const }) };
    }
    case 'add': {
      const r = await answerBeforePerson(confirmAuth, (confirm) => addAuthenticatorNow(req.site, req.key, req.user, confirm));
      if ('waiting' in r) return { ok: true, op: 'authenticators', items: list(), waiting: r.waiting };
      return { ok: true, op: 'authenticators', items: r.result ?? list(), ...(r.result ? {} : { cancelled: true as const }) };
    }
    case 'remove': {
      if (!req.id) return { ok: false, error: t('消す鍵の id を渡してください（app authenticators で見える）') };
      const r = await answerBeforePerson(confirmAuth, (confirm) => removeAuthenticatorNow(req.id, confirm));
      if ('waiting' in r) return { ok: true, op: 'authenticators', items: list(), waiting: r.waiting };
      return { ok: true, op: 'authenticators', items: r.result ?? list(), ...(r.result ? {} : { cancelled: true as const }) };
    }
    default:
      return { ok: false, error: t('app authenticators でできるのは {list}', { list: CONTROL_AUTHENTICATOR_ACTIONS.join(' / ') }) };
  }
}

async function handleControl(req: ControlRequest): Promise<ControlReply> {
  // 頼んだ CLI の名乗り（#1438）。操作先のタブ・立てたタブのグループ・左の欄の「CLI-名前」を分ける
  const caller = cleanCaller(req.caller);
  const by = callerLabel(caller);
  if (req.op === 'mail-workspaces') return { ok: true, op: 'mail-workspaces', items: await listMailWorkspaces() };
  if (req.op === 'mail-access') {
    try {
      return { ok: true, op: 'mail-access', config: await authorizeMailAccess(req) };
    } catch (e) {
      // echo-mail と同じく、わけは同じ理由で返す（サーバーの文はここで捨てる）
      if (e instanceof MailAccessError) return { ok: true, op: 'mail-access', reason: e.reason };
      throw e;
    }
  }
  if (req.op === 'echo-mail') {
    try {
      return { ok: true, op: 'echo-mail', result: await readEchoMail(req.request) };
    } catch (e) {
      // 契約なし・サインインなどのわけは runner・CLI に同じ理由で返す（文は向こうで作る。サーバーの文はここで捨てる）
      if (e instanceof MailAccessError) return { ok: true, op: 'echo-mail', reason: e.reason };
      throw e;
    }
  }
  const project = currentProject();
  if (req.op === 'side') {
    // 右の欄の別窓（CLI の app side）。出し入れは画面が持つので頼み、窓ができた・消えたのを待つ
    if (req.popout !== undefined && sidePopouts.size > 0 !== req.popout) {
      if (!win) return { ok: false, error: t('アプリの窓がありません') };
      sendMenuAction({ type: 'side-popout', on: req.popout });
      for (let i = 0; i < 30 && sidePopouts.size > 0 !== req.popout; i++) await new Promise((r) => setTimeout(r, 100));
      if (sidePopouts.size > 0 !== req.popout) return { ok: false, error: req.popout ? t('道具の窓を別窓に出せませんでした（テスト先を開いていないと別窓に出せません）') : t('道具の窓を元の窓に戻せませんでした') };
    }
    return { ok: true, op: 'side', popout: sidePopouts.size > 0 };
  }
  if (req.op === 'ai') return controlAi(req);
  if (req.op === 'update') return controlUpdate(req);
  if (req.op === 'account') return controlAccount(req);
  if (req.op === 'sync') return controlSync(req);
  if (req.op === 'authenticators') return controlAuthenticators(req);
  if (req.op === 'prompts') {
    const view = req.action === 'save' ? savePromptNow(req.override ?? {}, req.model) : req.action === 'delete' ? deletePromptNow(req.override ?? {}, req.model) : promptsFor(req.model);
    return { ok: true, op: 'prompts', view };
  }
  if (req.op === 'recents') return { ok: true, op: 'recents', items: listRecentsNow() };
  if (req.op === 'cli-run') {
    // CLI で流したテスト先を左の一覧に出し（一覧の読み直しは sessions:icons で頼む）、
    // 開いているテスト先と同じ（worktree 違いも同じ鍵）なら、書き終えた記録を履歴に読み直させる
    addCliTargetsNow(typeof req.dir === 'string' ? [req.dir] : []);
    win?.webContents.send('sessions:icons');
    if (req.phase === 'end' && projectPath && typeof req.dir === 'string' && targetKey(projectPath) === targetKey(req.dir)) {
      win?.webContents.send('project:changed', { path: 'runs' });
    }
    return { ok: true, op: 'cli-run' };
  }
  if (req.op === 'logins') {
    if (req.action === 'forget') return { ok: true, op: 'logins', logins: forgetCommonLoginNow(req.origin) };
    if (req.action === 'unlink') {
      const id = String(req.id ?? '');
      if (!listMailCodeLinks(app.getPath('userData')).some((l) => l.id === id)) return { ok: false, error: t('メールのコードの結びつけが見つかりません: {id}', { id }) };
      removeMailCodeLink(app.getPath('userData'), id);
    }
    // メールのコードの結びつけ（サイト × ID → 受信口）。中身のコードは持っていない
    const mailCodes = listMailCodeLinks(app.getPath('userData')).map(({ id, origin, user, inbox, held }) => ({ id, origin, ...(user ? { user } : {}), inbox, ...(held ? { held: true } : {}) }));
    return { ok: true, op: 'logins', logins: commonLoginList(), mailCodes };
  }
  if (req.op === 'config') {
    if (!currentProject()) return { ok: false, error: t('テスト先を開いていません') };
    if (req.action === 'electron') useElectronAppNow();
    // 渡した項目だけ今の値に重ねて、画面の保存と同じ確かめ・後始末を通す
    if (req.action === 'set') setConfigNow({ ...currentProject()?.readProjectConfig(), ...(req.patch ?? {}) });
    const config = configNow() as { baseUrl?: string } | null;
    return { ok: true, op: 'config', config, originConfirmed: config?.baseUrl ? onboarding.originConfirmed(config.baseUrl) : null };
  }
  if (req.op === 'targets') {
    if (req.action === 'remove') {
      const dir = String(req.dir ?? '');
      const hit = sessionTree().find((x) => x.path === dir || targetKey(x.path) === targetKey(dir) || x.name === dir);
      if (!hit) return { ok: false, error: t('テスト先が一覧にありません: {dir}', { dir }) };
      const closed = removeTargetNow(hit.path);
      return { ok: true, op: 'targets', targets: sessionTree(), ...(closed ? { closed: true } : {}) };
    }
    return { ok: true, op: 'targets', targets: sessionTree() };
  }
  if (req.op === 'git-track') {
    if (req.track !== undefined || req.ai !== undefined) {
      const dir = String(req.target ?? projectPath ?? '');
      const hit = sessionTree().find((x) => x.track !== undefined && (x.path === dir || targetKey(x.path) === targetKey(dir) || x.name === dir));
      if (!hit) return { ok: false, error: t('テスト先が一覧にありません: {dir}', { dir }) };
      setGitTrack(hit.path, { track: req.track, ai: req.ai });
    }
    if (typeof req.away === 'boolean') setAiWhileAway(req.away);
    return { ok: true, op: 'git-track', view: gitTrackView() };
  }
  if (req.op === 'diagnostics') return { ok: true, op: 'diagnostics', bundle: diagnosticsBundle() };
  if (req.op === 'telemetry') {
    if (typeof req.crashReports === 'boolean') setCrashReports(req.crashReports);
    const v = req.optedIn === undefined ? telemetryView() : setTelemetryOptIn(req.optedIn, 'cli');
    // 同意の画面ではテスト先がまだ開いていないので、テスト先を見る前に答える。画面を開いたままでも次の段へ進める
    win?.webContents.send('onboarding:changed', onboarding.view());
    win?.webContents.send('telemetry:changed', v);
    return {
      ok: true,
      op: 'telemetry',
      consent: v.consent.effective,
      ...(v.consent.effective === 'disabled' ? { reason: v.consent.reason } : {}),
      ask: v.ask,
      crashReports: v.crash.effective === 'enabled',
    };
  }
  if (req.op === 'status') {
    const tab = browserHost.isOpen ? browserHost.state().tabs.find((t) => t.active) : undefined;
    return {
      ok: true,
      op: 'status',
      app: controlAppName(),
      projectRoot: project?.root ?? null,
      projectName: project ? project.readConfig().name : null,
      browserOpen: browserHost.isOpen,
      url: tab?.url ?? null,
      title: tab?.title ?? null,
      savedLogin: browserHost.isOpen ? await browserHost.savedLoginHere() : null,
      totp: browserHost.host?.canUseTotp ? browserHost.host.totpChoices('never').entries : [],
      autoLogin: browserHost.isOpen ? browserHost.state().autoLogin : null,
      savePrompt: browserHost.host?.savePromptHere ?? null,
      busy: appBusyOf({ running: controller.busy, building: jobs.busy }),
    };
  }
  if (req.op === 'totp') {
    const r = await pageDrive.cliTotp(typeof req.key === 'string' && req.key ? req.key : undefined, by);
    return { ok: true, op: 'totp', ...r };
  }
  // 見えているタブのセッションの、保存したログインで自動ログインするかを見る・切り替える（ログアウトした画面を確かめるときに切る）
  if (req.op === 'autologin') {
    const host = browserHost.host;
    const at = host?.savedLoginAt() ?? null;
    if (!host || !at) return { ok: false, error: t('ブラウザが開いていません') };
    const recipe = readSavedLogin(at);
    // パスワードを保存していない（パスキーだけの）アカウントでも入切を書く
    const saved = Boolean(recipe) || passkeysOf(at).length > 0;
    if (typeof req.auto === 'boolean') setLoginAuto(at, req.auto);
    const tab = browserHost.state().tabs.find((x) => x.active);
    return {
      ok: true,
      op: 'autologin',
      session: tab?.common ? t('共通') : tab?.fresh ? t('ブラウザ {n}', { n: tab.fresh }) : `${tab?.account ?? ''}@${tab?.device ?? ''}`,
      saved,
      auto: loginAutoOf(at),
      state: host.state().autoLogin,
    };
  }
  if (req.op === 'net') {
    if (!browserHost.isOpen) return { ok: false, error: t('ブラウザが開いていません') };
    if (req.id) {
      let detail = null;
      for (const h of browserHost.allHosts()) if (!detail) detail = await h.networkDetail(String(req.id));
      if (!detail) return { ok: false, error: t('通信「{id}」はありません（browser net の一覧で id を確かめる）', { id: String(req.id) }) };
      return { ok: true, op: 'net-detail', detail: redactNetDetail(detail) };
    }
    const want = req.tab ? controlTabId(String(req.tab)) : null;
    if (want && 'error' in want) return { ok: false, error: want.error };
    const tabId = want?.id ?? null;
    // セッションごとの記録を、左の欄のタブ全部ぶん時刻の順に
    const entries = browserHost
      .allHosts()
      .flatMap((h) => h.network())
      .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
      .filter((e) => !tabId || e.tabId === tabId)
      .map((e) => ({ ...e, url: redactNetUrl(e.url) }));
    return { ok: true, op: 'net', entries, tabs: controlTabs(caller) };
  }
  if (req.op === 'app') {
    return {
      ok: true,
      op: 'app',
      state: {
        projectRoot: project?.root ?? null,
        run: controller.busy
          ? { runId: controller.runId ?? null, waiting: controller.waiting, ...(runBook.running ? { projectRoot: runBook.running.projectRoot, background: runBook.running.background } : {}) }
          : null,
        exploring: maps.running?.accountId ?? null,
        finished: runBook.finished,
      },
    };
  }
  if (req.op === 'open-project') {
    const dir = path.resolve(String(req.dir ?? ''));
    try {
      new Project(dir).readConfig();
    } catch {
      return { ok: false, error: t('{dir} はテスト先のフォルダではありません（project.yaml を読めません）', { dir }) };
    }
    if (runBlocksPeople()) return { ok: false, error: t('実行中はテスト先を切り替えられません') };
    // 画面のメニュー「最近」と同じ道で開く（画面が開き直す）
    sendMenuAction({ type: 'open-recent', dir });
    return (await waitProjectOpen(dir)) ? { ok: true, op: 'done' } : { ok: false, error: t('アプリがテスト先を開きませんでした（アプリの画面にエラーが出ていないか見る）') };
  }
  if (req.op === 'net-clear') {
    for (const h of browserHost.allHosts()) h.clearNetwork();
    return { ok: true, op: 'done' };
  }
  if (req.op === 'net-release') {
    for (const h of browserHost.allHosts()) h.releaseHeld(String(req.id), req.fail ? 'fail' : 'continue');
    return { ok: true, op: 'done' };
  }
  if (req.op === 'console') {
    const since = typeof req.since === 'string' ? req.since : '';
    return { ok: true, op: 'console', logs: panes.logs(since, '9999').filter((l) => l.kind === 'console') };
  }
  // お気に入りは echo 本体（userData）のもの。テスト先を開いていなくても扱える
  if (req.op === 'settings') return controlSettings(req);
  if (req.op === 'bookmarks') return controlBookmarks ? controlBookmarks(req.change) : { ok: false, error: t('ブラウザの準備ができていません') };
  // ここから下は見えているタブ（セッション）に効く
  const host = browserHost.host;
  if (req.op === 'shot') {
    let dataUrl: string | null = null;
    const target = cliTarget(caller);
    try {
      dataUrl = !browserHost.isOpen ? null : target ? ((await browserHost.hostOfTab(target)?.screenshot(target)) ?? null) : await browserHost.screenshot();
    } catch (e) {
      // 認証アプリの QR が出ているなど、写しを渡せない理由はそのまま返す
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    return dataUrl ? { ok: true, op: 'shot', dataUrl } : { ok: false, error: t('ブラウザが開いていません') };
  }
  if (req.op === 'storage' || req.op === 'storage-set') {
    if (!host) return { ok: false, error: t('ブラウザが開いていません') };
    if (req.op === 'storage-set') {
      const name = String(req.name ?? '').trim();
      if (!name) return { ok: false, error: t('名前がありません') };
      const value = req.value === null || req.value === undefined ? null : String(req.value);
      if (req.kind === 'cookie') await host.setCookie({ name, value, domain: req.domain, path: req.path });
      else await host.setStorage(req.kind === 'sessionStorage' ? 'sessionStorage' : 'localStorage', name, value);
    }
    const view = await host.storageView();
    return view ? { ok: true, op: 'storage', storage: redactStorage(view) } : { ok: false, error: t('ブラウザが開いていません') };
  }
  if (req.op === 'measure') {
    if (!host) return { ok: false, error: t('ブラウザが開いていません') };
    const what = CONTROL_MEASURES.find((w) => w === req.what);
    if (!what) return { ok: false, error: t('測れるのは {list}', { list: CONTROL_MEASURES.join(' / ') }) };
    const value = what === 'audit' ? await host.audit() : what === 'memory' ? await host.memory() : what === 'timings' ? host.timings() : host.speed();
    return { ok: true, op: 'measure', what, value };
  }
  if (req.op === 'fill') {
    if (!host) return { ok: false, error: t('ブラウザが開いていません') };
    const flavor = (['normal', 'edge', 'broken'] as const).find((f) => f === req.flavor) ?? 'normal';
    return { ok: true, op: 'fill', filled: await host.fillForm(flavor, req.onlyEmpty !== false) };
  }
  if (req.op === 'mark') {
    if (!host) return { ok: false, error: t('ブラウザが開いていません') };
    return { ok: true, op: 'mark', entry: markHistory(req.title) };
  }
  if (req.op === 'conditions') {
    if (!host) return { ok: false, error: t('ブラウザが開いていません') };
    if (req.patch) await host.setConditions(req.patch);
    return { ok: true, op: 'conditions', conditions: host.state().conditions };
  }
  // 共通のセッションはテスト先を開いていなくても使う
  if (req.op === 'login') {
    if (!browserHost.isOpen) return { ok: false, error: t('ブラウザが開いていません') };
    const { result, page } = await pageDrive.cliLogin(by);
    return { ok: true, op: 'login', result, page };
  }
  // 「パスワードを保存しますか」に答える（人が画面のモーダルで答えるのと同じ。値は渡らない）
  if (req.op === 'save-login') {
    const host = browserHost.host;
    const site = host?.savePromptHere ?? null;
    if (!host || !site) return { ok: false, error: t('見えているタブでは、パスワードを保存するかを聞いていません') };
    const r = host.answerSavePrompt(req.save === true);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, op: 'save-login', site, saved: req.save === true };
  }
  // パスキーの一覧・消す（設定の「保存したログイン」とアカウントと同じ。秘密鍵は返さない）
  if (req.op === 'passkeys') {
    const places: Array<{ sp: string; where: ControlPasskey['where'] }> = [
      { sp: commonSessionPath(app.getPath('userData')), where: { common: true } },
      ...(project ? listAccounts(project).map((a) => ({ sp: sessionPathFor(project, a.id), where: { account: a.id } })) : []),
    ];
    const list = () => places.flatMap((x) => passkeysOf(x.sp).map((k) => ({ ...k, where: x.where })));
    let removed: string | undefined;
    if (req.rm) {
      const hit = places.find((x) => passkeysOf(x.sp).some((k) => k.id === req.rm));
      if (!hit) return { ok: false, error: t('パスキー「{id}」はありません（browser passkeys で確かめる）', { id: String(req.rm) }) };
      await dropPasskey(hit.sp, String(req.rm));
      removed = String(req.rm);
    }
    return { ok: true, op: 'passkeys', passkeys: list(), ...(removed ? { removed } : {}) };
  }
  if (req.op === 'task-get' || req.op === 'task-cancel') {
    // タスク = CLI から頼んだ会話。人が画面で始めた会話は読ませない・止めさせない
    const id = String(req.taskId ?? '');
    let view: ChatView;
    try {
      view = chats.open(id);
    } catch {
      return { ok: false, error: t('タスク「{id}」はありません', { id }) };
    }
    if (view.via !== 'cli') return { ok: false, error: t('タスク「{id}」はありません', { id }) };
    if (req.op === 'task-cancel') {
      if (view.phase !== 'thinking') return { ok: false, error: t('タスク「{id}」はもう終わっています', { id }) };
      chats.stopTurn(id);
    }
    return { ok: true, op: 'task', task: taskOf(chats.open(id), chats.isThinking(id), view.workingOn?.name ?? project?.readConfig().name ?? null) };
  }
  if (!project) return { ok: false, error: t('echo でテスト先を開いていません') };
  // 会話・仕事・AI のブラウザの管理（画面の左の欄と仕事の一覧と同じ処理）
  if (req.op === 'chats') {
    let started: unknown;
    if (req.remove) {
      chats.delete(String(req.remove));
      mobileAsks.delete(String(req.remove));
    }
    if (req.connection) chats.setConnection(String(req.connection.id), String(req.connection.connectionId), typeof req.connection.model === 'string' ? req.connection.model : undefined);
    if (req.start) started = await withOutcome('ai_generate', () => chats.startBuild(String(req.start)));
    return { ok: true, op: 'chats', chats: chats.list(), ...(started !== undefined ? { started } : {}) };
  }
  if (req.op === 'jobs') {
    if (req.stop) jobs.stop(String(req.stop));
    if (req.retry) jobs.retry(String(req.retry));
    if (req.answer) jobs.answer(String(req.answer.jobId), String(req.answer.consultationId), String(req.answer.choice), typeof req.answer.note === 'string' ? req.answer.note : undefined);
    return { ok: true, op: 'jobs', jobs: jobs.list() };
  }
  if (req.op === 'job-trace') {
    const dir = chatsDirFor(project);
    if (req.image) return { ok: true, op: 'job-trace', trace: [], image: readTraceImage(dir, String(req.jobId), String(req.image)) };
    return { ok: true, op: 'job-trace', trace: readTrace(dir, String(req.jobId)) };
  }
  if (req.op === 'ai-browsers') {
    if (req.clear) aiBrowsers.clear(String(req.clear));
    return { ok: true, op: 'ai-browsers', items: aiBrowsers.list() };
  }
  if (req.op === 'task-send') {
    const text = String(req.text ?? '').trim();
    if (!text) return { ok: false, error: t('依頼の文がありません') };
    const real = (p: string) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return p;
      }
    };
    // 別のテスト先を開いているアプリに頼むと、違う対象を確かめて「できた」と返してしまう
    if (req.projectRoot && real(String(req.projectRoot)) !== real(project.root)) {
      return { ok: false, error: t('アプリは別のテスト先（{name}）を開いています。app open でこのテスト先を開いてから頼む', { name: project.readConfig().name }) };
    }
    let id = String(req.taskId ?? '');
    if (id) {
      let view: ChatView;
      try {
        view = chats.open(id);
      } catch {
        return { ok: false, error: t('タスク「{id}」はありません', { id }) };
      }
      if (view.via !== 'cli') return { ok: false, error: t('タスク「{id}」はありません', { id }) };
      if (view.phase === 'thinking') return { ok: false, error: t('AI が返事を考えています。agent get で終わるのを待ってから送る') };
    }
    // 同時に動かすタスクは 1 つ（人の見ているタブを取り合わせない）
    if (chats.agentBusy) return { ok: false, error: t('別のタスクを考えています。agent get で終わるのを待ってから頼む') };
    if (!id) {
      // 会話は画面の一覧にも出る（人が見て・答えられる）
      id = chats.create({ via: 'cli' }).id;
      track('chat_created', {});
    }
    sealPlainAiKeys();
    // 返事は裏で考える（数分かかる）。CLI は task-get で様子を見る。考え始められなかった理由は会話に残す
    const sent = chats.send(id, text, [], undefined, 'cli', typeof req.title === 'string' && req.title.trim() ? req.title : undefined);
    sent.catch((e: unknown) => {
      try {
        const chat = chats.open(id);
        if (chat.phase !== 'thinking') chats.note(id, e instanceof Error ? e.message : String(e));
      } catch {
        // 会話が消えた
      }
    });
    await Promise.race([sent.then(() => undefined, () => undefined), new Promise((r) => setTimeout(r, 50))]);
    return { ok: true, op: 'task', task: taskOf(chats.open(id), chats.isThinking(id), project.readConfig().name) };
  }
  // 変更の流れ（#758。CLI の checks）。流すのは裏で進め、ここはすぐ返す（Claude Code の hook を待たせない）
  if (req.op === 'change-list' || req.op === 'change-start' || req.op === 'change-stop' || req.op === 'change-takeover' || req.op === 'change-remove' || req.op === 'change-auto' || req.op === 'change-seen') {
    if (!observeReviewStep) return { ok: false, error: t('アプリの準備ができていません') };
    const flow = observeReviewStep.changes;
    const view = ({ root: _root, away: _away, pending: _pending, ...rest }: ReviewChangeView): ControlChange => rest;
    // 画面を開いたときと同じく、最近のコミットを先に拾う（AI は流さない）
    const autos = () => { const { auto, merge, commit } = flow.settings(); return { auto, autos: { merge, commit } }; };
    if (req.op === 'change-list' && req.old) return { ok: true, op: 'changes', ...autos(), changes: flow.old(Number(req.old) || 20).changes.map(view) };
    if (req.op === 'change-list') { await flow.pickRecent().catch(() => 0); return { ok: true, op: 'changes', ...autos(), changes: flow.list().map(view) }; }
    if (req.op === 'change-auto') {
      if (typeof req.on === 'boolean') flow.setAuto(req.on, req.when === 'merge' || req.when === 'commit' ? req.when : undefined);
      return { ok: true, op: 'changes', ...autos(), changes: flow.list().map(view) };
    }
    if (req.op === 'change-remove') { flow.remove(String(req.id ?? '')); return { ok: true, op: 'done' }; }
    if (req.op === 'change-seen') {
      const id = String(req.id ?? '');
      const change = typeof req.screen === 'string' && req.screen ? flow.see(id, req.screen, req.on !== false) : flow.list().find((c) => c.id === id);
      if (!change) return { ok: false, error: t('変更が見つかりません') };
      return { ok: true, op: 'change-screens', change: view(change), screens: flow.screens(id) };
    }
    if (req.op === 'change-stop' || req.op === 'change-takeover') {
      const id = String(req.id ?? '');
      return { ok: true, op: 'change', change: view(req.op === 'change-stop' ? flow.stop(id) : flow.intervene(id)), started: false };
    }
    const dir = req.dir ? path.resolve(String(req.dir)) : project.root;
    if (!sameChangePath(dir, project.root)) {
      // 別のブランチ（worktree）: echo はブランチを切り替えない（追うブランチ 1 本で動く）。そのブランチは PR を出して「PR の確認」で確かめる
      if (req.auto) return { ok: true, op: 'change', change: null, started: false, skipped: t('いま開いているテスト先のブランチではないので、何もしません') };
      return { ok: false, error: t('いま開いているテスト先と別のブランチです。echo はブランチを切り替えません。PR を出して --change <PR の URL> で確かめる') };
    }
    const ref = typeof req.ref === 'string' && req.ref ? req.ref : 'HEAD';
    if (req.auto && !tracked(project.root)) return { ok: true, op: 'change', change: null, started: false, skipped: t('このテスト先の git の追跡が切なので、何もしません') };
    const r = await observeReviewStep.changes.start(ref, req.auto ? 'hook' : 'cli', { flow: true, auto: Boolean(req.auto), onlyIfNew: Boolean(req.auto), background: true, foreground: !req.auto });
    return { ok: true, op: 'change', change: view(r.change), started: r.started, ...(r.reason ? { skipped: r.reason } : {}) };
  }
  if (req.op === 'review-flow') {
    // 左の欄の「変更の流れ」と同じもの。select で候補を選ぶ・外す（画面と同じ保存処理を通り、画面も読み直す）
    if (req.select !== undefined) {
      if (req.select !== null && typeof req.select !== 'string') return { ok: false, error: t('比較範囲が見つかりません') };
      selectReleaseCandidate(project.root, req.select);
      win?.webContents.send('review:flowChanged');
    }
    return { ok: true, op: 'review-flow', flow: readReleaseFlow(project.root) };
  }
  if (req.op === 'review-guide') {
    // PR の確認項目。画面と同じ保存キー・検証を通す（保存ファイルを外から書き換えさせない）
    const account = String(req.account || browserHost.state().account || DEFAULT_ACCOUNT), lang = req.lang ?? currentLang();
    if (!listAccounts(project).some((a) => a.id === account)) return { ok: false, error: t('アカウント「{id}」はありません（accounts で確かめる）', { id: account }) };
    if (lang !== 'ja' && lang !== 'en') return { ok: false, error: t('--lang は ja / en のどれか') };
    if (!observeReviewStep) return { ok: false, error: t('アプリの準備ができていません') };
    const action = req.action;
    if (!action || !['read', 'prepare', 'add', 'edit', 'rm'].includes(action.kind)) return { ok: false, error: t('確認項目の操作が正しくありません') };
    if (action.kind === 'prepare' && (runBlocksPeople() || chats.acting || jobs.busy || observeReviewStep.busy())) return { ok: false, error: t('別の AI 操作またはテストが実行中です') };
    return { ok: true, op: 'review-guide', guide: await observeReviewStep.guide(String(req.url ?? ''), account, lang, action as Parameters<typeof observeReviewStep.guide>[3]) };
  }
  if (req.op === 'run') {
    await backgroundTests.yield();
    if (controller.busy) return { ok: false, error: runningRefusal() };
    // 開いているのと別のテスト先を頼まれたら、画面を切り替えずに裏で走らせる（#1196）
    let target = project;
    let background = false;
    if (typeof req.project === 'string' && req.project.trim()) {
      const dir = path.resolve(req.project);
      if (!project || !sameDir(dir, project.root)) {
        if (!isProjectDir(dir)) return { ok: false, error: t('{dir} はテスト先のフォルダではありません（project.yaml を読めません）', { dir }) };
        target = projectAt(dir);
        background = true;
      }
    }
    if (!target) return { ok: false, error: t('テスト先を開いていません') };
    // 確かめる画面の答えは待てない（--wait が前の結果を返してしまう）ので、確かめていなければ断る
    const runTarget = target.readConfig().target;
    if (runTarget.kind === 'electron' && !appLaunchConfirmed(app.getPath('userData'), target.root, runTarget)) return { ok: false, error: t('このアプリの起動を確かめていません。一度、手で実行してください') };
    let ids = Array.isArray(req.ids) ? req.ids.map(String) : [];
    let mode: RunMode = req.mode === 'set' ? 'set' : req.mode === 'one' ? 'one' : 'all';
    const tags = Array.isArray(req.tags) ? req.tags.map(String).filter((x) => x.trim()) : [];
    if (tags.length > 0) {
      // タグで選ぶ（画面の「タグで実行」と同じ testIdsWithTags）。
      // 合うテストが 0 件なら「ぜんぶ」に化けさせず、始める前にここで断る（--wait が前の結果を返さないように）
      ids = testIdsWithTags(target, tags);
      if (ids.length === 0) return { ok: false, error: t('タグ「{tags}」に合うテストがありません', { tags: tags.join(t('」「')) }) };
      mode = 'set';
    }
    // 始められないとき（テストが無い・ログイン用のブラウザが開いている等）はここで断る。始まったら終わりを待たずに返す。
    // 外から始めた回だと分かるよう、記録の trigger は cli（履歴に「コマンドライン」と出る）
    const pick = mode === 'set' ? ids : mode === 'one' ? ids[0] : undefined;
    let run: Awaited<ReturnType<typeof untilStarted>>;
    try {
      run = await untilStarted((onStarted) => (background ? startBackgroundRun(target, mode, pick, onStarted) : startRunByPerson(mode, pick, 'cli', onStarted)));
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    run.finished.catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      if (background) sessionLog(`background run failed: ${message}`);
      else win?.webContents.send('run:event', { type: 'log', message });
    });
    return { ok: true, op: 'run', runId: run.runId, projectRoot: target.root, background };
  }
  if (req.op === 'run-continue' || req.op === 'run-input' || req.op === 'run-cancel') {
    if (!controller.busy) return { ok: false, error: t('実行していません') };
    if (req.op === 'run-cancel') controller.cancel();
    else {
      const w = controller.waiting;
      const want = req.op === 'run-input' ? 'input' : 'continue';
      if (w?.kind !== want) return { ok: false, error: w ? t('いま待っているのは「{text}」です（app status で確かめる）', { text: w.text }) : t('人の手を待っていません') };
      if (req.op === 'run-input') controller.sendInput(String(req.value ?? ''));
      else controller.continueUser();
    }
    return { ok: true, op: 'done' };
  }
  if (req.op === 'explore') {
    if (maps.running) return { ok: false, error: t('探検中です（{account}）。終わってから頼む', { account: maps.running.accountId }) };
    startExplore(String(req.account ?? ''));
    return { ok: true, op: 'done' };
  }
  if (req.op === 'app-prepare') {
    const p = currentProject();
    if (!p) return { ok: false, error: t('テスト先を開いていません') };
    if (p.readConfig().target.kind !== 'electron') return { ok: false, error: t('このテスト先はアプリではありません') };
    if (req.action === 'stop') appWindows.stopPrepare(p.root);
    if (req.action === 'start') await prepareAppWindow();
    const st = withPrepare(p, appWindows.state(p.root, DEFAULT_ACCOUNT));
    return { ok: true, op: 'app-prepare', state: { canPrepare: st.canPrepare === true, preparing: st.preparing === true, appOpen: st.status !== 'closed', log: st.log ?? [], error: st.error ?? null } };
  }
  if (req.op === 'explore-cancel') {
    maps.cancel();
    return { ok: true, op: 'done' };
  }
  if (req.op === 'schedules') {
    if (req.save) saveSchedule(req.save, 'control');
    else if (req.remove) {
      if (!scheduleViews().some((x) => x.id === req.remove)) return { ok: false, error: t('定期実行「{id}」はありません（app schedule で id を確かめる）', { id: String(req.remove) }) };
      removeSchedule(String(req.remove));
    }
    return { ok: true, op: 'schedules', tagSelection: true, schedules: scheduleViews().map(({ project: _p, since: _s, known: _k, ...rest }) => rest) };
  }
  if (req.op === 'rules') {
    const rules = Array.isArray(req.set) ? netBook.set(project.root, req.set) : netBook.list(project.root);
    return { ok: true, op: 'rules', rules };
  }
  if (req.op === 'task-turn') {
    // CLI の実行のタスクの節。アプリの実行と同じ TaskAgents で次の手を聞く（節の流れは session ごとにアプリが持つ）
    return { ok: true, op: 'task-turn', reply: await taskAgents.turn(req.turn, taskPromptFor(project.root)) };
  }
  if (req.op === 'judge-check') {
    // CLI の実行の expectAi。アプリの AI の接続で判断する（実行中の判定と同じ。結果は CLI の実行が記録に書く）
    const { ai, reason } = runAi(t('AI のキーをまだ読み込んでいないため判断できません'));
    return { ok: true, op: 'judge-check', verdict: await judgeCheck(ai, req.question, project.root, reason) };
  }
  if (req.op === 'diagnose') {
    if (runBlocksPeople()) return { ok: false, error: t('実行中の判定が終わってから頼んでください') };
    // 判定は失敗した結果にだけ付く（見つからない・失敗していないときに黙って何もしないと、CLI から区別できない）
    const result = project.readCaseResult(String(req.runId), String(req.caseId));
    if (!result) return { ok: false, error: t('実行「{run}」のテスト「{id}」の結果がアプリから見えません', { run: String(req.runId), id: String(req.caseId) }) };
    if (result.status !== 'failed') return { ok: false, error: t('失敗した実行だけを判定できます') };
    await diagnoseFailure(project, String(req.runId), String(req.caseId), currentAi());
    return { ok: true, op: 'done' };
  }
  if (req.op === 'read') return { ok: true, op: 'read', page: await pageDrive.read(cliTarget(caller)) };
  if (req.op === 'act') {
    const target = cliTarget(caller);
    // タスクの AI が触るタブ（見えているタブと、AI が選んだ裏のタブ）には外から手を混ぜない。ほかのタブは並んで操作できる（#1771）。
    // 手の途中で人がタブを替えることもあるので、1 手ごとに触る直前にも見る
    const agentTaken = () =>
      chats.agentBusy && (!target || target === browserHost.activeTabId || pageDrive.chatOn(target)) ? t('echo の AI がタスクでブラウザを操作しています。agent get で終わるのを待つか、agent cancel で止めてから頼む') : null;
    const taken = agentTaken();
    if (taken) return { ok: false, error: taken };
    const problem = pageStepsProblem(req.steps);
    if (problem) return { ok: false, error: problem };
    if (browserHost.waitingLogin) return { ok: false, error: t('echo がログインを待っています。人がログインし終えてから頼む') };
    // 保存を聞いている間はページを隠している（人には写しが見えている）ので、その裏で操作しない
    if ((target ? browserHost.hostOfTab(target) : browserHost.host)?.savePromptHere) return { ok: false, error: t('パスワードを保存するかを聞いています。browser save-login yes か no で答えてから頼む') };
    const { results, stopped } = await pageDrive.cli(req.steps, target, by, agentTaken);
    return { ok: true, op: 'act', results, stopped, page: await pageDrive.read(cliTarget(caller)) };
  }
  if (req.op === 'tabs') return { ok: true, op: 'tabs', tabs: controlTabs(caller), page: null, kept: controlKept() };
  if (req.op === 'tab' || req.op === 'close') {
    const want = controlTabId(String(req.id ?? ''));
    if ('error' in want) return { ok: false, error: want.error };
    const { id } = want;
    // 選んだタブを CLI の操作先にする（人が見ているタブは切り替えない）
    if (req.op === 'tab') cliTabs.set(caller, id);
    else browserHost.closeTab(id);
    const page = req.op === 'tab' ? await pageDrive.read(id) : null;
    return { ok: true, op: 'tabs', tabs: controlTabs(caller), page };
  }
  if (req.op === 'move') {
    // 左の欄の並べ替え（画面のドラッグ＆ドロップと同じ決まり。AI・CLI のタブとその位置は動かさない）
    const want = controlTabId(String(req.id ?? ''));
    if ('error' in want) return { ok: false, error: want.error };
    const toWant = req.to === null || req.to === undefined ? null : controlTabId(String(req.to));
    if (toWant && 'error' in toWant) return { ok: false, error: toWant.error };
    const { id } = want;
    const to = toWant?.id ?? null;
    if (req.browser) {
      if (!browserHost.moveSession(id, to, Boolean(req.after))) return { ok: false, error: t('このブラウザはそこへ動かせません（共通のブラウザは動かさない・AI や CLI のタブの番号が変わる移動はしない・並びが変わらない）') };
      return { ok: true, op: 'tabs', tabs: controlTabs(caller), page: null };
    }
    const tabs = controlTabs(caller);
    const me = tabs.find((x) => x.id === id);
    const peers = tabs.filter((x) => x.session === me?.session).map((x) => x.id);
    if (to && !peers.includes(to)) return { ok: false, error: t('別のブラウザのタブの所へは動かせません（ログイン状態はブラウザのもの。ブラウザごと動かすなら --browser）') };
    const i = peers.indexOf(id);
    const j = to ? peers.indexOf(to) : -1;
    // すでにその位置なら、何もせずに済んだことにする（頼み直しても同じ答え）
    const already = to === id || (!to ? i === peers.length - 1 : req.after ? peers[j + 1] === id : peers[j - 1] === id);
    if (!already && !browserHost.moveTab(id, to, Boolean(req.after))) return { ok: false, error: t('AI のタブは動かせず、AI のタブの位置が変わる所へも動かせません（左の欄の見出しの × でグループを解けば動かせる）') };
    return { ok: true, op: 'tabs', tabs: controlTabs(caller), page: null };
  }
  if (req.op === 'open') {
    const url = String(req.url ?? '').trim();
    if (!/^https?:\/\//.test(url)) return { ok: false, error: t('開く URL は http:// か https:// で始めてください') };
    if (browserHost.waitingLogin) return { ok: false, error: t('echo がログインを待っています。人がログインし終えてから頼む') };
    // 保存を聞いている間はページを隠している（人には写しが見えている）ので、その裏で操作しない
    if (browserHost.host?.savePromptHere) return { ok: false, error: t('パスワードを保存するかを聞いています。browser save-login yes か no で答えてから頼む') };
    if ([req.common, req.in, req.account].filter(Boolean).length > 1) return { ok: false, error: t('--common・--in・--account はどれか 1 つ') };
    let opened: string | null = null;
    if (req.common) {
      // 開く途中でテスト先が替わった: 替えた先のタブを動かさない
      // CLI（外のエージェント）が立てたタブは、左の欄で CLI のグループの下に並べる
      opened = await browserHost.openTabBehind({ ...commonArgs(project), url }, cliGroup(caller));
      if (!opened) return { ok: false, error: t('テスト先が替わったので、開きませんでした') };
    } else if (req.in) {
      // そのタブと同じブラウザ（ログイン状態）に新しいタブで。裏に開き、前には出さない
      const want = controlTabId(String(req.in));
      if ('error' in want) return { ok: false, error: want.error };
      opened = browserHost.newTabBehind(want.id, url, cliGroup(caller));
    } else if (req.account) {
      // テスト先のそのアカウントのブラウザに（開いていなければ開く。画面の「開く」と同じ置き場）
      const account = String(req.account);
      if (!listAccounts(project).some((a) => a.id === account)) return { ok: false, error: t('アカウント「{id}」はありません（accounts で確かめる）', { id: account }) };
      if (isAppTarget(project.readConfig().target)) return { ok: false, error: t('テスト先がアプリなので、ブラウザでは開けません') };
      let args: BrowserOpenArgs;
      try {
        args = browserArgs(project, { account, url });
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      opened = await browserHost.openTabBehind(args, cliGroup(caller));
      if (!opened) return { ok: false, error: t('テスト先が替わったので、開きませんでした') };
    } else {
      if (!browserHost.isOpen) return { ok: false, error: t('ブラウザが開いていません（--common で共通のブラウザに、--account <id> でテスト先のアカウントのブラウザに開く）') };
      // CLI が操作しているタブがあればそのブラウザに、無ければ見えているブラウザに（どちらも裏に開く）
      const beside = cliTarget(caller) ?? browserHost.activeTabId;
      opened = beside ? browserHost.newTabBehind(beside, url, cliGroup(caller)) : null;
    }
    if (!opened) return { ok: false, error: t('開けませんでした') };
    // 開いたタブを CLI の操作先にする（人が見ているタブは替えない）
    cliTabs.set(caller, opened);
    // 読み込みを待ってから並べる（先に並べると開いたタブの題・URL がまだ空）
    const page = await pageDrive.read(opened);
    return { ok: true, op: 'tabs', tabs: controlTabs(caller), page };
  }
  return { ok: false, error: t('知らない頼みです') };
}

/** 会話の AI が裏に開いたタブ（会話ごと） */
const chatTabs = new ChatTabs();

const chats = new ChatController({
  jobs,
  ai: aiFor,
  googleDriveConnected: async () => {
    // 送信を止めるのは Google のログインが外れたとき。サービスアカウントの鍵があっても接続ありにしない
    const s = await connectionStatus('gdrive');
    return s.google?.signedIn === true;
  },
  clearResume: (project, jobId) => clearResume(chatsDirFor(project), jobId),
  project: currentProject,
  projectAt,
  chatsDir: chatsDirAll,
  jobsDir: chatsDirFor,
  session: (project, nodeId, account) => sessionForNode(project, nodeId, account),
  account: (project, accountId) => {
    const a = listAccounts(project).find((x) => x.id === accountId);
    return { label: a?.label ?? accountId, note: a?.note };
  },
  login: async (project, accountId, reason) => {
    if (currentProject()?.root !== project.root) throw new Error(notShownTarget(project.root));
    if (browserHost.waitingLogin) throw new Error(t('別のログイン用のブラウザが開いています。閉じてから頼んでください'));
    if (runBlocksPeople()) throw new Error(t('実行中はログインできません'));
    const done = startLoginFor(project, accountId);
    // ログインの画面は renderer が出す（会話の中のカードと「ブラウザ」）
    win?.webContents.send('chat:login', { accountId, reason });
    return done;
  },
  otherBusy: () =>
    // テストの実行中・変更の確認中は、いつもどおり頼める（#1734）。取り合うのは同じタブだけなので、操作の口（page・pageDrive）がタブごとに断る。
    // 人のログインを待っている間だけは、読んで答えるだけにする（#1725）
    chatBusy({ login: controller.loginWanted, loggingIn: browserHost.waitingLogin }),
  // 会話には遷移図の索引だけを渡す（全文を毎ターン送らない。画面の中身は AI が map_screen で開く）
  siteMap: (project, accountId) => maps.index(project, accountId),
  confirmApp: ensureAppLaunch,
  // 会話の AI がコードを動かしてファイル（テストデータ）を作る。箱は別スレッドの QuickJS、置き場は userData/code-runs（24 時間で消す）
  runCode: (code, timeMs) => runCode({ base: app.getPath('userData'), code, timeMs }),
  // 会話の AI が echo 自身の機能を使う（CLI と同じ処理を通る。通すコマンドは chat/echo-cli-policy.json）
  echoCli: (project) => echoCliIn(project.root),
  // CLI に無い画面の機能は、画面と同じ関数を呼ぶ（呼べるものと人の確認が要るものは chat/echo-screen-policy.json）
  echoScreen: (project) => {
    const call = screenCaller(() => win, () => currentProject()?.root === project.root);
    return { call, later: screenLater(call, () => chats.busy), ask: personAsker(() => win) };
  },
  // 会話で頼まれた期間の変更: 比較範囲として保存・選び、見ているテスト先なら「変更」の画面に開く
  changeRange: async (project, since, until, branch) => {
    const range = startReviewRange(project.root, await readRangeFromGit(project.root, since, until ?? branch ?? 'HEAD', branch));
    selectReleaseCandidate(project.root, range.id);
    win?.webContents.send('review:flowChanged');
    if (currentProject()?.root === project.root) win?.webContents.send('change:showRange');
    return range;
  },
  accounts: (project) => {
    const list = project.readConfig().accounts;
    const all = list.length > 0 ? list : [{ id: DEFAULT_ACCOUNT, label: accountLabel(project, DEFAULT_ACCOUNT) }];
    return all.map((a) => ({ id: a.id, label: a.label, note: 'note' in a ? a.note : undefined, saved: Boolean(existingSession(project, a.id)), password: savedLoginInfo(sessionPathFor(project, a.id)).saved }));
  },
  // 会話の AI が人の見ているタブ（ペイン A）を読む・操作する（CLI のエージェントと同じ口）。
  // 考えている間に別のテスト先へ切り替えたら、見えているタブはそのテスト先のものなので触らない
  // テスト先が Electron のアプリのとき、会話の AI が触るのは echo に映しているアプリ（人が見ているのと同じ窓）
  appPage: (project, stopped) => {
    const link = new AppPageLink(() => appWindows.aiPage(project.root));
    const shown = () => currentProject()?.root === project.root;
    return {
      openApp: async () => {
        if (!shown()) throw new Error(notShownTarget(project.root));
        if (!appWindows.isOpen(project.root)) await openAppWindow();
        await appWindows.ready(project.root, stopped);
      },
      read: async () => {
        if (!shown()) throw new Error(notShownTarget(project.root));
        return link.read();
      },
      act: async (step) => {
        if (!shown()) return { ok: false, reason: notShownTarget(project.root) };
        return link.act(step as unknown as DriveStep, stopped);
      },
      shot: async () => {
        const v = shown() ? await link.shot() : null;
        if (!v) return null;
        if (secretOnShot(nativeImage.createFromBuffer(Buffer.from(v.data, 'base64')), v.text, true)) throw new Error(t('画面に認証アプリの鍵が出ているので、写しを渡しません'));
        return v.data;
      },
      end: () => link.close(),
    };
  },
  page: (project, stopped, chatId) => {
    const shown = () => currentProject()?.root === project.root;
    // 確かめの結果に添える写真は、AI が最後に見たタブのもの（人が別のタブに切り替えていても）
    let readTab: string | null = null;
    /** AI に見せる画面を読む（id が無ければ見えているタブ）。どのタブを見せたかを控える */
    const look = async (id?: string) => {
      const tab = id ?? browserHost.host?.activeTabId ?? null;
      const v = await (id ? pageDrive.read(id) : pageDrive.readShown());
      readTab = v ? tab : null;
      return v;
    };
    // ログイン・コードは順番を待ってから触る。待つ前に控えると、変更の確認が開いている間のタブを写しかねないので、触る直前に控える
    const holdTab = () => {
      const taken = chatTabTaken();
      if (!taken) readTab = browserHost.host?.activeTabId ?? null;
      return taken;
    };
    const by = tc('ai-kind', '操作');
    const target = new ChatTarget({ exists: (id) => browserHost.hasTab(id) });
    const used = new Set<string>();
    const listed = () => {
      chatTabs.prune((id) => browserHost.hasTab(id));
      return chatTabList(browserHost.isOpen ? browserHost.listTabs() : [], { mine: (id) => chatTabs.has(chatId, id), target: (id) => target.is(id), taken: (id) => reviewHolds(id) ?? chatTabTaken(id) });
    };
    /** ログイン・コードは、見えているタブにだけ入れられる */
    const onlyShown = () => {
      if (target.id) throw new Error(t('保存したログインと認証コードは、利用者が見ているタブにだけ入れられます。browser_tab の shown で戻るか、利用者に頼んでください'));
    };
    return {
      tabs: {
        list: async () => {
          if (!shown()) throw new Error(notShownTarget(project.root));
          return listed();
        },
        open: async (raw, account) => {
          if (!shown()) throw new Error(notShownTarget(project.root));
          if (browserHost.waitingLogin) throw new Error(t('echo がログインを待っています。人がログインし終えてから頼む'));
          const url = chatTabUrl(raw, project.readConfig().baseUrl);
          if (!url) throw new Error(t('開く URL は http:// か https:// で始めてください'));
          if (account && !listAccounts(project).some((a) => a.id === account)) throw new Error(t('アカウント「{id}」はありません（accounts で確かめる）', { id: account }));
          if (stopped()) throw new Error(t('止めました'));
          await reviewTabOpening;
          // アカウントの指定が無ければ、いま操作しているタブと同じブラウザ（ログイン状態）に。どちらも裏に開き、前には出さない
          // 見えているタブをテスト・確認が使っていれば、そのブラウザは終わると閉じるので、同じアカウントのブラウザの方に開く
          const from = account ? undefined : (target.id ?? (browserHost.isOpen ? browserHost.activeTabId : null)) ?? undefined;
          const lent = from && (reviewHolds(from) ?? chatTabTaken(from)) ? browserHost.tabState(from)?.tabs.find((x) => x.id === from)?.account : undefined;
          const as = account ?? (lent && listAccounts(project).some((a) => a.id === lent) ? lent : undefined);
          const id = from && lent === undefined ? browserHost.newTabBehind(from, url, cliGroup('echo')) : await browserHost.openTabBehind(browserArgs(project, { account: as, url }), cliGroup('echo'));
          if (!id) throw new Error(t('開けませんでした'));
          chatTabs.add(chatId, id);
          target.set(id);
          return look(id);
        },
        use: async (id) => {
          if (!shown()) throw new Error(notShownTarget(project.root));
          if (id !== null && !listed().some((x) => x.id === id)) throw new Error(t('そのタブはありません。browser_tab の list で確かめてください'));
          target.set(id);
          return look(id ?? undefined);
        },
        own: () => target.id !== undefined,
      },
      read: async () => {
        if (!shown()) throw new Error(notShownTarget(project.root));
        return look(target.id);
      },
      shot: async () => {
        if (!readTab || !shown()) return null;
        const url = await browserHost.hostOfTab(readTab)?.screenshot(readTab);
        return url?.replace(/^data:[^,]*,/, '') ?? null;
      },
      act: async (step) => {
        if (!shown()) return { ok: false, reason: notShownTarget(project.root) };
        let id: string | undefined;
        try {
          id = target.id;
        } catch (e) {
          return { ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
        if (id) used.add(id);
        return pageDrive.act(step, by, stopped, id, undefined, () => chatTabTaken(id));
      },
      login: async () => {
        if (!shown()) throw new Error(notShownTarget(project.root));
        onlyShown();
        return pageDrive.login(by, stopped, holdTab);
      },
      savedLogin: async () => (shown() && !target.id ? browserHost.savedLoginHere() : null),
      totp: async (key?: string) => {
        if (!shown()) throw new Error(notShownTarget(project.root));
        onlyShown();
        return pageDrive.totp(by, stopped, key, holdTab);
      },
      end: () => {
        for (const id of used) pageDrive.end(id);
        pageDrive.endShown();
      },
    };
  },
  agent: agentDepsFor,
  checks: {
    begin: (ws, input) => runRecords.begin(ws, input),
    // 確かめだけを使う人の証拠も、保存容量の上限で片付ける（テストの実行中なら、その終わりに片付く）
    // いま閉じた記録と、最新のテストの実行の証拠は残す
    recorded: (ws, runId) => {
      const quota = mbToBytes(runsQuotaMB());
      if (controller.busy || !(quota > 0)) return;
      const latest = latestTestRun(ws.listRuns())?.runId;
      const r = pruneRuns(ws.runsDir, quota, [runId, ...(latest ? [latest] : [])]);
      if (r.deleted.length > 0) runRecords.evidenceDeleted(ws, r.deleted);
    },
    secretShown: (shot, text) => secretOnShot(nativeImage.createFromBuffer(Buffer.from(shot, 'base64')), text, true),
  },
  git: {
    canPush: async (project) => Boolean((await gitStatus(project.root))?.remote),
    reserve: (project, wanted) => gitFreeBranchName(project.root, wanted),
  },
  emit: (view) => {
    win?.webContents.send('chat:update', view);
    noteChatForMobile(view);
  },
});

/** 会話の発言 1 回。文や添付の中身は見ない。AI の失敗は turn の中で会話に出て戻るので、成否は送らない */
async function trackChatMessage<T>(attachments: unknown, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await fn();
  } finally {
    track('chat_message_sent', { duration: toDurationBucket(Date.now() - started), attachments: Array.isArray(attachments) && attachments.length > 0 });
  }
}

async function withOutcome<T>(name: 'ai_generate' | 'ai_fix', fn: () => Promise<T>): Promise<T> {
  try {
    const r = await fn();
    track(name, { outcome: 'ok' });
    return r;
  } catch (e) {
    track(name, { outcome: 'error' });
    throw e;
  }
}

let updatesStarted = false;
function startUpdates(): void {
  if (updatesStarted || !updater || onboarding.pendingBeforeUpdates()) return;
  updatesStarted = true;
  updater.start();
}

/** PR 用のタブの印（#732）。key = テスト先・PR・実行先・アカウント（同じならタブは 1 つ） */
function reviewMark(root: string, source: ReviewMarkPr, place: string, account: string, environment?: ReviewEnvironment, run?: string): ReviewTabMark {
  const pr = parseReviewPr(source.url);
  return {
    key: JSON.stringify([root, pr.url, place, account]), url: pr.url,
    label: reviewLabel({ url: pr.url, number: pr.number, head: pr.sha ?? '', change: source.change }),
    ...(source.title ? { title: source.title } : {}),
    ...(environment ? { environment } : {}), ...(run ? { run } : {}),
  };
}

/** 確認を開いたタブ（いま見えているタブ）に、その確認の印を付ける。右の欄の「PR」がそのタブで結果を出す */
function markRunTab(root: string, run: ReviewRun, place: string, account: string): BrowserState {
  const id = browserHost.activeTabId;
  if (id) browserHost.markTab(id, reviewMark(root, run.pr, place, account, run.environment, run.id));
  return browserHost.state();
}

/** AI の確認に使うアカウント = 見えているタブのもの。決められないブラウザなら理由を投げる（visible-account.ts） */
function visibleReviewAccount(): string {
  const state = browserHost.state(), p = currentProject();
  return accountOfVisibleTab(state.tabs, () => (p ? listAccounts(p) : [])) ?? (state.account || DEFAULT_ACCOUNT);
}

/**
 * 開いていないテスト先を裏で確かめる持ち場（#1750）がテスト先ごとに使うもの。開いているテスト先・見えているタブには触らず、
 * 裏のブラウザだけで動く。テスト先は backgroundReview.root、人が開いたら epoch が進んで途中の確認は手を離す
 */
function backgroundStation(): Parameters<typeof registerReviewIpc>[0]['background'] {
  const project = (): Project => {
    if (!backgroundReview.root) throw new Error(t('テスト先が変更されました'));
    return projectAt(backgroundReview.root);
  };
  const tabs = new BackgroundTabs({
    begin: (id) => browserHost.beginAutoReview(id),
    end: (id) => browserHost.endAutoReview(id),
    endLease: (lease) => browserHost.endAi(lease).catch((e) => console.error('AI のタブを閉じられませんでした', e)),
  });
  const tabOf = (id: string) => browserHost.tabState(id)?.tabs.find((tab) => tab.id === id);
  const human = (): never => { throw new Error(t('テスト先を開いてから操作してください')); };
  return {
    automatic: {
      context: (baseUrl, account) => {
        const p = project(), base = baseUrl ?? p.readConfig().baseUrl;
        requireConfirmedOrigin(base);
        return { ...reviewContext(p.root, account ?? DEFAULT_ACCOUNT), baseUrl: base };
      },
      // 始めてよいかは順番待ち（ipc.ts の back）が見る。始まった後に人が作業を始めても、タブが別なので止めない
      busy: () => false,
      chatting: () => false,
      read: (tabId) => pageDrive.read(tabId),
      act: (step, stopped, tabId, hold) => pageDrive.act(step, 'PR review', stopped, tabId, hold),
      endPage: (tabId) => pageDrive.end(tabId),
      cancelTests: () => backgroundTests.cancel(),
      testResults: (tests, execution) => reviewTestResults(project(), tests, execution),
      tests: async (ids, started, run) => {
        const p = project(), epoch = backgroundReview.epoch;
        const known = reviewContext(p.root, run.automation?.account ?? DEFAULT_ACCOUNT).tests.filter((test) => ids.includes(test.id));
        if (known.length !== ids.length) throw new Error(t('AI が指定したテストは見つかりません'));
        const runnable = known.filter((test) => !test.problems.length).map((test) => test.id);
        const cases = runnable.length ? casesFor(p, 'set', runnable) : [];
        const required = cases.map(({ caseId, testId }) => ({ caseId, testId }));
        if (!cases.length) return reviewTestResults(p, known, { runId: '', testIds: ids, cases: required });
        // テストの実行はアプリに 1 つ。人のテスト・確認が終わるのを待つ
        while (controller.busy || observeReviewStep?.busy()) {
          await new Promise((r) => setTimeout(r, 500));
          if (epoch !== backgroundReview.epoch) throw new Error(t('テスト先が変更されました'));
        }
        return backgroundTests.run(async () => {
          const running = await untilStarted((onStarted) => runBook.inBackground(p.root, onStarted, (begun) => startRun(p, 'set', runnable, cases, [], 'manual', false, true, begun)));
          try { started({ runId: running.runId, testIds: ids, cases: required }); }
          catch (e) { controller.cancel(); await running.finished.catch(() => {}); throw e; }
          return reviewTestResults(p, known, { runId: await running.finished, testIds: ids, cases: required });
        });
      },
    },
    epoch: () => backgroundReview.epoch,
    ai: currentAi,
    lang: currentLang,
    root: () => project().root,
    baseUrl: () => project().readConfig().baseUrl,
    state: () => browserHost.state(),
    tabState: (id) => browserHost.tabState(id),
    screenshot: (id) => (id ? browserHost.hostOfTab(id)?.screenshot(id) : undefined) ?? Promise.resolve(null),
    // 確認は開いたタブのまま進む。使えなくなっていたら開き直さない（人の見ているタブを動かさない）
    open: async (run, _target, tabId) => {
      requireConfirmedOrigin(run.settings.after);
      const pinned = tabId ? browserHost.tabState(tabId) : null;
      if (!tabId || !pinned) throw new Error(t('PR の確認のタブが閉じられたので、自動確認を止めました'));
      if (!pinnedTabUsable(pinned, tabId, run, run.settings.after, undefined)) throw new Error(t('操作するタブが変わりました。自動確認を再開してください'));
      return { ...pinned, tabs: pinned.tabs.map((tab) => ({ ...tab, active: tab.id === tabId })) };
    },
    tabRun: (run, id) => {
      const review = id ? tabOf(id)?.review : undefined;
      if (id && run && review?.url === run.pr.url) browserHost.markTab(id, { ...review, run: run.id });
    },
    changes: {
      // 保存したログインのあるアカウント（無ければ最初のアカウント）で確かめる
      tabAccount: () => {
        const p = project(), accounts = listAccounts(p);
        return backgroundAccount(accounts, (id) => Boolean(readSavedLogin(sessionPathFor(p, id)))) ?? DEFAULT_ACCOUNT;
      },
      openTab: async (pr, run, given) => {
        const p = project(), epoch = backgroundReview.epoch, base = p.readConfig().baseUrl;
        requireConfirmedOrigin(base);
        const account = given ?? DEFAULT_ACCOUNT, mark = reviewMark(p.root, pr, '', account, undefined, run);
        const found = browserHost.reviewTab(mark.key);
        if (found) return found;
        const own = borrowedLogin(p, { url: base, account, device: 'pc' });
        let id = own ? (await openBorrowed(own))?.tabId : undefined, leased: string | undefined;
        for (let tries = 0; !id; tries++) {
          if (epoch !== backgroundReview.epoch) throw new Error(t('テスト先が変更されました'));
          const lease = `review#${++aiLeaseSeq}`;
          try {
            id = (await browserHost.openAi(browserArgs(p, { url: base, account, device: 'pc' }), { id: lease, row: lease, onPopup: () => {} })).tabId;
            leased = lease;
          } catch (e) {
            // 開いている間に人がほかのテスト先へ移ると断られる。確かめているテスト先は同じなので、開き直す
            if (tries >= 2) throw e;
          }
        }
        tabs.opened(id, leased);
        browserHost.markTab(id, mark);
        if (epoch !== backgroundReview.epoch) {
          tabs.begin(id);
          await tabs.close(id);
          throw new Error(t('テスト先が変更されました'));
        }
        return id;
      },
      // 裏のタブは前に出さない
      activateTab: () => {},
      beginAutoTab: (id) => tabs.begin(id),
      endAutoTab: (id) => void tabs.close(id),
      openBeside: (tab, url) => browserHost.reviewTabBeside(tab, url),
      endBeside: (id) => void browserHost.endAutoReview(id),
      lookTab: human,
      showTab: human,
      changed: () => {
        const root = backgroundReview.root;
        mobileWork.changed();
        if (root) refreshNewChanges(root);
        if (root && root === projectPath) win?.webContents.send('change:changed');
      },
      auto: () => changeAutosOf(project().root),
      setAuto: human,
      absent, meter: reviewMeter,
      quitting: () => quitting,
    },
  };
}

function registerIpc(): void {
  const reviewSessions = new Map<string, number>();
  /** AI の確認のタブを開く（#758）。順番待ち（ReviewTurns）が会話の終わりを待った後に呼ばれる。その後に始まった会話では断らない（#1734） */
  const openChangeTab = async (pr: ReviewMarkPr, run?: string, given?: string): Promise<string> => {
    if ((runBlocksPeople() && !reviewTestsRunning) || jobs.busy) throw new Error(t('別の AI 操作またはテストが実行中です'));
    const epoch = reviewProjectEpoch;
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const base = p.readConfig().baseUrl;
    requireConfirmedOrigin(base);
    const account = given ?? visibleReviewAccount();
    const mark = reviewMark(p.root, pr, '', account, undefined, run);
    panes.setSync(false);
    // 人のブラウザ・ほかの変更の調査と条件が混ざらないように、同じログイン情報の新しいブラウザで調べる（#1705）。
    // ログインし直せないアカウントは、今までどおりアカウントのブラウザにタブを足す
    const own = browserHost.reviewTab(mark.key) ? null : borrowedLogin(p, { url: base, account, device: 'pc' });
    const alone = own ? await openBorrowed(own) : null;
    if (epoch !== reviewProjectEpoch) {
      if (alone) browserHost.closeTab(alone.tabId);
      throw new Error(t('テスト先が変更されました'));
    }
    if (alone) browserHost.markTab(alone.tabId, mark);
    else await browserHost.openReviewTab(browserArgs(p, { url: base, account, device: 'pc' }), mark);
    if (epoch !== reviewProjectEpoch) throw new Error(t('テスト先が変更されました'));
    const id = browserHost.reviewTab(mark.key);
    const opened = id ? browserHost.tabState(id)?.tabs.find((tab) => tab.id === id) : undefined;
    if (!id || !opened || opened.account !== account || (opened.fresh && !opened.login) || opened.common) throw new Error(t('対象画面を開けませんでした'));
    return id;
  };
  observeReviewStep = registerReviewIpc({
    background: backgroundStation(),
    preview: {
      interaction: () => browserHost.host?.reviewInteraction ?? 0,
      context: (environment) => {
        const p = currentProject();
        if (!p) throw new Error(t('テスト先を開いていません'));
        requireConfirmedOrigin(environment?.url ?? p.readConfig().baseUrl);
        const state = browserHost.state(), account = state.account || DEFAULT_ACCOUNT;
        return reviewImpactContext(p.root, account, state.tabs.filter(tab => tab.account === account && !tab.common && !isHumanOnlyTab(tab.id)), environment?.url);
      },
      open: async (screenPath, environment) => {
        if (runBlocksPeople() || chats.acting || jobs.busy || observeReviewStep?.busy()) throw new Error(t('別の AI 操作またはテストが実行中です'));
        const epoch = reviewProjectEpoch;
        const p = currentProject();
        if (!p) throw new Error(t('テスト先を開いていません'));
        const base = environment?.url ?? p.readConfig().baseUrl, url = new URL(screenPath ?? base, base);
        requireConfirmedOrigin(base);
        if (!impactPath(url.toString(), base)) throw new Error(t('画面のパスは登録した環境の中を指定してください'));
        const state = browserHost.state();
        if (environment) {
          const account = state.account || DEFAULT_ACCOUNT, key = JSON.stringify([p.root, account, url.origin]);
          const fresh = reviewSessions.get(key);
          const args = { ...browserArgs(p, { url: url.toString(), account, device: 'pc' }), baseUrl: base, storagePath: '' };
          panes.setSync(false);
          const opened = fresh && state.tabs.some(tab => tab.fresh === fresh && tab.root === p.root)
            ? { state: await browserHost.open({ ...args, fresh }), fresh }
            : await browserHost.openReviewSession(args);
          if (epoch !== reviewProjectEpoch) throw new Error(t('テスト先が変更されました'));
          if (opened.state.tabs.find(tab => tab.active)?.fresh !== opened.fresh) throw new Error(t('対象画面を開き直してから撮影してください'));
          reviewSessions.set(key, opened.fresh);
          return;
        }
        if (state.url === url.toString()) return;
        await browserHost.open(browserArgs(p, { url: url.toString(), account: state.account || DEFAULT_ACCOUNT, device: 'pc' }));
      },
      // PR 用のタブ（#732）。同じ PR・実行先・アカウントのタブがあれば読み直さずにそこへ移る（人が確かめている途中のページを動かさない）。
      // 実行先を明示したときは、今まで通りテスト先・アカウント・origin ごとの空のセッションの中に開く
      openPr: async (pr, environment, run) => {
        if (runBlocksPeople() || chats.acting || jobs.busy || observeReviewStep?.busy()) throw new Error(t('別の AI 操作またはテストが実行中です'));
        const epoch = reviewProjectEpoch;
        const p = currentProject();
        if (!p) throw new Error(t('テスト先を開いていません'));
        const base = environment?.url ?? p.readConfig().baseUrl;
        requireConfirmedOrigin(base);
        const state = browserHost.state(), account = state.account || DEFAULT_ACCOUNT;
        const mark = reviewMark(p.root, pr, environment?.url ?? '', account, environment, run);
        const found = browserHost.reviewTab(mark.key);
        if (found) {
          // 履歴から選んだ確認は、そのタブの右の欄に出す（ページは動かさない）
          if (run) browserHost.markTab(found, mark);
          return browserHost.activateTab(found);
        }
        panes.setSync(false);
        if (environment) {
          const key = JSON.stringify([p.root, account, new URL(base).origin]), fresh = reviewSessions.get(key);
          const args = { ...browserArgs(p, { url: base, account, device: 'pc' }), baseUrl: base, storagePath: '' };
          if (fresh && state.tabs.some(tab => tab.fresh === fresh && tab.root === p.root)) await browserHost.openReviewTab({ ...args, fresh }, mark);
          else reviewSessions.set(key, (await browserHost.openReviewSession(args, mark)).fresh);
        } else await browserHost.openReviewTab(browserArgs(p, { url: base, account, device: 'pc' }), mark);
        if (epoch !== reviewProjectEpoch) throw new Error(t('テスト先が変更されました'));
      },
      page: async (environment) => {
        const p = currentProject(), base = environment?.url ?? p?.readConfig().baseUrl;
        if (!base) return null;
        requireConfirmedOrigin(base);
        const state = browserHost.state();
        if (!state.url || new URL(state.url).origin !== new URL(base).origin || state.loading || state.autoLogin || state.passkey) return null;
        if (environment) {
          const fresh = reviewSessions.get(JSON.stringify([p!.root, state.account || DEFAULT_ACCOUNT, new URL(base).origin]));
          if (!fresh || !state.tabs.some(tab => tab.active && tab.fresh === fresh && tab.root === p!.root)) return null;
        }
        const page = await browserHost.host?.reviewHighlightPage();
        return page && new URL(page.url).origin === new URL(base).origin ? page : null;
      },
    },
    automatic: {
      context: (baseUrl, account) => {
        const p = currentProject();
        if (!p) throw new Error(t('テスト先を開いていません'));
        const base = baseUrl ?? p.readConfig().baseUrl;
        requireConfirmedOrigin(base);
        return { ...reviewContext(p.root, account ?? (browserHost.state().account || DEFAULT_ACCOUNT)), baseUrl: base };
      },
      // 確認が流したテストは、ほかの確認にとって「別の AI・テスト」ではない（並ぶかどうかはデータの番が決める）
      busy: () => (runBlocksPeople() && !reviewTestsRunning) || jobs.busy || browserHost.waitingLogin,
      chatting: () => chats.acting,
      read: (tabId) => pageDrive.read(tabId),
      act: (step, stopped, tabId, hold) => pageDrive.act(step, 'PR review', stopped, tabId, hold),
      endPage: (tabId) => pageDrive.end(tabId),
      cancelTests: () => controller.cancel(),
      testResults: (tests, execution) => {
        const p = currentProject();
        if (!p) throw new Error(t('テスト先を開いていません'));
        return reviewTestResults(p, tests, execution);
      },
      tests: async (ids, started, run) => {
        const p = currentProject();
        if (!p) throw new Error(t('テスト先を開いていません'));
        const context = reviewContext(p.root, browserHost.state().account || DEFAULT_ACCOUNT);
        const known = context.tests.filter((test) => ids.includes(test.id));
        if (known.length !== ids.length) throw new Error(t('AI が指定したテストは見つかりません'));
        // The regular runner uses project.yaml and its account stores. Never report that
        // execution as evidence from an isolated environment selected for this review.
        if (run.environment) return known.map((test) => ({ ...test, reason: '', state: 'blocked' as const, detail: t('この実行先では既存テストは未実行です。通常のテスト実行はプロジェクトの環境を使います') }));
        const runnable = known.filter((test) => !test.problems.length);
        const cases = runnable.length ? casesFor(p, 'set', runnable.map((test) => test.id)) : [];
        const required = cases.map(({ caseId, testId }) => ({ caseId, testId }));
        let runId = '';
        if (cases.length) {
          const epoch = reviewProjectEpoch;
          await backgroundTests.yield();
          if (epoch !== reviewProjectEpoch) throw new Error(t('テスト先が変更されました'));
          const running = await untilStarted((onStarted) => startRun(p, 'set', runnable.map((test) => test.id), cases, [], 'manual', true, false, onStarted));
          // Persist the execution ID as soon as the run starts, while the tests are still running.
          try { started({ runId: running.runId, testIds: ids, cases: required }); }
          catch (e) { controller.cancel(); await running.finished.catch(() => {}); throw e; }
          runId = await running.finished;
        }
        return reviewTestResults(p, known, { runId, testIds: ids, cases: required });
      },
    },
    authorized: (event) => Boolean(win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame),
    guideChanged: (preview) => win?.webContents.send('review:guideChanged', preview),
    flowChanged: () => {
      mobileWork.changed();
      win?.webContents.send('review:flowChanged');
    },
    epoch: () => reviewProjectEpoch,
    ai: currentAi,
    lang: currentLang,
    actor: () => {
      const identity = loadOrCreateIdentity(app.getPath('userData'));
      return { id: identity.actorId, name: identity.name ?? '' };
    },
    root: () => {
      const p = currentProject();
      if (!p) throw new Error(t('テスト先を開いていません'));
      return p.root;
    },
    baseUrl: () => currentProject()?.readConfig().baseUrl ?? '',
    state: () => browserHost.state(),
    tabState: (tabId) => browserHost.tabState(tabId),
    screenshot: (tabId) => (tabId ? (browserHost.hostOfTab(tabId)?.screenshot(tabId) ?? Promise.resolve(null)) : browserHost.screenshot()),
    open: async (run, target, tabId) => {
      const epoch = reviewProjectEpoch;
      const p = currentProject();
      if (!p) throw new Error(t('テスト先を開いていません'));
      const baseUrl = run.settings.after;
      if (!baseUrl) throw new Error(t('確かめる環境が登録されていません'));
      requireConfirmedOrigin(baseUrl);
      const url = new URL(target.path, baseUrl).toString();
      panes.setSync(false);
      // AI の確認が縛ったタブ（#733）: 使えるなら見えていなくてもそのまま続ける。使えないときに開き直せるのは、人がそのタブを見ている間だけ
      if (tabId && run.automation) {
        const pinned = browserHost.tabState(tabId);
        if (!pinned) throw new Error(t('PR の確認のタブが閉じられたので、自動確認を止めました'));
        const fresh = run.environment ? reviewSessions.get(JSON.stringify([p.root, run.automation.account, new URL(baseUrl).origin])) : undefined;
        if (pinnedTabUsable(pinned, tabId, run, baseUrl, fresh)) {
          return { ...pinned, tabs: pinned.tabs.map((tab) => ({ ...tab, active: tab.id === tabId })) };
        }
        if (browserHost.activeTabId !== tabId) throw new Error(t('操作するタブが変わりました。自動確認を再開してください'));
      }
      if (run.automation && !run.environment) {
        const current = browserHost.state();
        // Continue in the application's logged-in session. Navigation is decided from the live page.
        if (current.tabs.some((tab) => tab.active && tab.account === run.automation!.account && (!tab.fresh || tab.login) && !tab.common) && current.url && new URL(current.url).origin === new URL(baseUrl).origin) {
          // 人が右の欄の「ブラウザで開く」を押した（AI の手ではない）: 選んだ画面へ移す。AI の手はページの今の状態から進むので動かさない
          if (!tabId && browserHost.activeTabId) await browserHost.goTab(browserHost.activeTabId, url);
          return markRunTab(p.root, run, '', run.automation.account);
        }
        await browserHost.open(browserArgs(p, { url, account: run.automation.account, device: 'pc' }));
        return markRunTab(p.root, run, '', run.automation.account);
      }
      const key = run.environment ? JSON.stringify([p.root, run.automation?.account, new URL(baseUrl).origin]) : `${p.root}:${run.id}:after`;
      const args = { ...browserArgs(p, { url, account: run.automation?.account, device: 'pc' }), baseUrl, storagePath: '' };
      panes.setSync(false);
      const fresh = reviewSessions.get(key);
      const current = browserHost.state();
      // PR 用のタブの印: AI の確認は実行先ごと（確認項目のタブと同じ）、手動の確認は変更後の環境のセッションごと（印の形は前と同じ after:）
      const markKey = run.environment ? run.environment.url : run.automation ? '' : `after:${baseUrl}`;
      if (run.automation && fresh && current.tabs.some((tab) => tab.active && tab.fresh === fresh && tab.root === p.root && tab.account === run.automation!.account) && current.url && new URL(current.url).origin === new URL(baseUrl).origin) return markRunTab(p.root, run, markKey, run.automation.account);
      // The review has its own empty session; a production account is never copied into a preview.
      const opened = fresh && browserHost.state().tabs.some((tab) => tab.fresh === fresh && tab.root === p.root)
        ? { state: await browserHost.open({ ...args, fresh }), fresh }
        : await browserHost.openReviewSession(args);
      const { state } = opened;
      if (epoch !== reviewProjectEpoch) throw new Error(t('テスト先が変更されました'));
      const n = state.tabs.find((tab) => tab.active)?.fresh;
      if (n !== opened.fresh) throw new Error(t('対象画面を開き直してから撮影してください'));
      if (n) reviewSessions.set(key, n);
      return markRunTab(p.root, run, markKey, run.automation?.account ?? (state.account || DEFAULT_ACCOUNT));
    },
    changes: {
      // AI のタブ（#758）。同じ変更のタブがあればそこへ。実行先はテスト先の URL（_local の上書きがあればそれ）、アカウントは見えているタブのもの
      tabAccount: (auto) => {
        try { return visibleReviewAccount(); } catch (e) {
          if (!auto) throw e;
          // きっかけが始めた確認は、人が共通のブラウザを見ているだけで断らない。開いているテスト先のタブのアカウントか、既定で
          return browserHost.state().tabs.find((tab) => !tab.common && (!tab.fresh || tab.login) && tab.account)?.account || DEFAULT_ACCOUNT;
        }
      },
      quitting: () => quitting,
      openTab: (pr, run, given) => {
        const opening = openChangeTab(pr, run, given);
        const settled = opening.then(() => undefined, () => undefined).finally(() => { if (reviewTabOpening === settled) reviewTabOpening = null; });
        reviewTabOpening = settled;
        return opening;
      },
      lookTab: async (run, target) => {
        if (runBlocksPeople() || chats.acting || jobs.busy) throw new Error(t('別の AI 操作またはテストが実行中です'));
        const epoch = reviewProjectEpoch;
        const p = currentProject();
        if (!p) throw new Error(t('テスト先を開いていません'));
        // 変更が流す確認は環境を指定しない（テスト先のログインのまま）。環境を指定した確認はログインを分けて撮ったので、
        // ふつうのセッションで開き直さない（ログイン情報を確認先へ持ち込まない）。PR の確認の画面から開く
        if (run.environment) throw new Error(t('この確認は環境を指定して撮ったので、PR の確認から開いてください'));
        const base = run.settings.after || p.readConfig().baseUrl;
        requireConfirmedOrigin(base);
        const url = new URL(target.path || '/', base).toString();
        if (new URL(url).origin !== new URL(base).origin) throw new Error(t('画面のパスは登録した環境の中を指定してください'));
        // 確認したときのアカウントで（見えているタブのアカウントではない）。並べた同期は切り、その変更のタブだけを動かす
        const account = run.automation?.account || DEFAULT_ACCOUNT;
        // 右の欄にこの確認の結果を出す（既にあるタブにも付け直す）
        const mark = reviewMark(p.root, run.pr, '', account, undefined, run.id);
        panes.setSync(false);
        const opened = await browserHost.openReviewTab(browserArgs(p, { url, account, device: 'pc' }), mark);
        if (epoch !== reviewProjectEpoch) throw new Error(t('テスト先が変更されました'));
        const id = browserHost.reviewTab(mark.key);
        // 開いた・見つけたタブが確認したアカウントのものか（共通・名前の無い新しいブラウザのタブでは動かさない）
        const tab = id ? browserHost.tabState(id)?.tabs.find((x) => x.id === id) : undefined;
        if (!id || !tab || tab.account !== account || (tab.fresh && !tab.login) || tab.common) throw new Error(t('対象画面を開けませんでした'));
        browserHost.markTab(id, mark);
        if (!opened) await browserHost.goTab(id, url);
        // ログインが切れていると、ログイン画面を開いて黙って止まる。落ち着くまで（自動ログインの終わりも）待って、まだなら理由を言う（#984）
        const verdict = await waitForLook(() => { const x = browserHost.tabState(id)?.tabs.find((y) => y.id === id); return x ? { url: x.url, loading: x.loading } : null; }, url, base);
        if (verdict === 'login') return t('確認のアカウント「{account}」のログインが切れています。開いたタブでログインし直してください', { account: accountLabel(p, account) });
      },
      showTab: (url, run) => {
        for (const h of browserHost.allHosts()) {
          const tab = h.state().tabs.find((x) => x.review?.url === url);
          if (tab) {
            // 変更の AI の確認（実行先を指定しない）を、印に確認の無いタブにも付ける（右の欄が空の確認項目にならないように）
            if (run && tab.review && !tab.review.environment && tab.review.run !== run) browserHost.markTab(tab.id, { ...tab.review, run });
            browserHost.activateTab(tab.id);
            return true;
          }
        }
        return false;
      },
      activateTab: (id) => browserHost.activateTab(id),
      beginAutoTab: (id) => browserHost.beginAutoReview(id),
      endAutoTab: (id) => void browserHost.endAutoReview(id),
      openBeside: (tab, url) => browserHost.reviewTabBeside(tab, url),
      endBeside: (id) => void browserHost.endAutoReview(id),
      changed: () => {
        mobileWork.changed();
        win?.webContents.send('change:changed');
        if (projectPath) refreshNewChanges(projectPath);
      },
      // 本人の許可はアプリの保存領域に、テスト先の鍵（ブランチをまたいで同じ）で
      auto: () => { const p = currentProject(); return p ? changeAutosOf(p.root) : { merge: false, commit: false }; },
      setAuto: (on, kind) => { const p = currentProject(); if (!p) throw new Error(t('テスト先を開いていません')); setGitTrack(p.root, { ai: on, kind }); },
      absent, meter: reviewMeter,
    },
    tabRun: (run, tabId) => {
      const p = currentProject(), id = tabId ?? browserHost.activeTabId;
      const tab = id ? browserHost.state().tabs.find((x) => x.id === id) : undefined;
      if (!p || !id || !tab?.review) return;
      if (!run) {
        const { run: _drop, ...rest } = tab.review;
        return browserHost.markTab(id, rest);
      }
      // 別の実行先・別の PR のタブには結果を付けない（その実行先のタブには AI が開いたときに付く）
      if (tab.review.url !== run.pr.url || (tab.review.environment?.url ?? '') !== (run.environment?.url ?? '')) return;
      browserHost.markTab(id, { ...tab.review, run: run.id });
    },
  });
  setUserTrackers(userTrackers());
  ipcMain.handle('settings:get', () => ({ project: projectSummary(), ...basicSettings(), uiZoom: uiZoom() }));
  // 描画の最初に要るので同期で返す（preload が読む）
  ipcMain.on('i18n:lang', (e) => {
    e.returnValue = currentLang();
  });
  ipcMain.on('settings:theme', (e) => {
    e.returnValue = themeSetting();
  });
  ipcMain.handle('settings:setTheme', (_e, value: unknown) => setThemeSetting(value));
  ipcMain.on('settings:uiZoom', (e) => {
    e.returnValue = uiZoom();
  });
  ipcMain.handle('settings:zoomUi', (_e, dir: unknown) => {
    zoomUi(dir === 1 || dir === -1 ? dir : 0);
    return uiZoom();
  });
  // OS の明暗が変わったら、窓の色も合わせる
  nativeTheme.on('updated', paintWindows);
  // 言語は起動の最初に決まる（main・ランナーの文も）ので、変えたら再起動する。実行・会話などは再起動の後も続きから出る
  ipcMain.handle('settings:setLanguage', (_e, value: unknown) => {
    const v = setLanguageSetting(value);
    if (v.relaunch) {
      app.relaunch();
      app.quit();
    }
    return v.language;
  });
  ipcMain.handle('settings:carrySites', () => carrySitesFrom(readSettings().carrySites));
  // 手元の PC で CI のジョブを回す（packages/ci-host）の様子・止める・再開する
  registerCiHost();
  // IP 制限のあるテスト先へ通す接続（VPN。#1141）。中身はこの PC の echo に暗号化して置き、画面には鍵を含まない要約だけ返す
  ipcMain.handle('vpn:list', () => listNetConnections(app.getPath('userData')));
  ipcMain.handle('vpn:add', async (_e, name: unknown, text?: unknown) => {
    if (typeof name !== 'string') throw new Error(t('接続の名前を読めませんでした'));
    // 中身を渡されたら（貼った設定）そのまま。無ければ設定ファイルを選ぶ
    if (typeof text === 'string') return saveNetConnection(app.getPath('userData'), name, text);
    const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: t('接続の設定（WireGuard・コマンドで開く中継）'), extensions: ['conf', 'json'] }, { name: '*', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    // 中身を替えたら、動いている中継口は次に使うときに開き直す（core が中身の指紋で見分ける）
    return saveNetConnection(app.getPath('userData'), name, fs.readFileSync(r.filePaths[0], 'utf8'));
  });
  ipcMain.handle('vpn:check', async (_e, name: unknown) => {
    if (typeof name !== 'string') throw new Error(t('接続の名前を読めませんでした'));
    try {
      await netRelay(name);
      return { ok: true as const };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });
  ipcMain.handle('vpn:remove', async (_e, name: unknown) => {
    if (typeof name !== 'string') throw new Error(t('接続の名前を読めませんでした'));
    await stopNetRelay(app.getPath('userData'), name).catch(() => undefined);
    return removeNetConnection(app.getPath('userData'), name);
  });
  ipcMain.handle('settings:setCarrySites', (_e, sites: unknown) => setCarrySitesSetting(sites));
  ipcMain.handle('settings:setTrackers', (_e, mode: unknown) => setTrackersSetting(mode));
  ipcMain.handle('schedules:list', () => scheduleViews());
  ipcMain.handle('schedules:save', (_e, input: ScheduleInput) => saveSchedule(input));
  ipcMain.handle('schedules:accept', (_e, id: string, testIds: string[]) => acceptScheduleTests(id, testIds));
  ipcMain.handle('schedules:remove', (_e, id: string) => removeSchedule(id));
  ipcMain.handle('settings:setTabIdleHours', (_e, n: unknown) => setTabIdleHoursSetting(n));
  ipcMain.handle('settings:setRunConcurrency', (_e, n: unknown) => setRunConcurrencySetting(n));
  ipcMain.handle('settings:setTestBrowser', (_e, value: unknown) => setTestBrowserSetting(value));

  // 同梱 CLI を端末の PATH に登録する（設定の「コマンドライン」タブ）
  ipcMain.handle('cli:status', () => cliStatus());
  ipcMain.handle('cli:install', () => installCli());
  ipcMain.handle('cli:uninstall', () => uninstallCli());
  // ---- プライバシー（利用状況の送信・診断情報）----
  ipcMain.handle('auth:status', () => auth.status());
  ipcMain.handle('auth:signIn', (_e, add: unknown) => auth.signIn({ add: add === true }));
  ipcMain.handle('auth:cancel', () => auth.cancel());
  ipcMain.handle('auth:signOut', (_e, id: unknown) => auth.signOut(typeof id === 'string' ? id : undefined));
  ipcMain.handle('auth:switch', (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('auth:switch needs an account id');
    return auth.switchTo(id);
  });
  ipcMain.handle('workspaces:status', () => workspaces.status());
  ipcMain.handle('workspaces:select', async (_e, id: unknown) => {
    const r = await workspaces.select(id);
    void refreshEchoAi();
    return r;
  });
  ipcMain.handle('workspaces:open', (_e, which: unknown) => workspaces.open(which));
  ipcMain.handle('billing:status', (_e, workspace: unknown) => billing.status(workspace));
  ipcMain.handle('billing:checkout', (_e, workspace: unknown, plan: unknown) => billing.checkout(workspace, plan));
  ipcMain.handle('billing:portal', (_e, workspace: unknown) => billing.portal(workspace));
  ipcMain.handle('sync:status', () => accountSync?.status() ?? null);
  ipcMain.handle('sync:setEnabled', (_e, on: unknown) => setSyncEnabledNow(on !== false));
  ipcMain.handle('sync:now', () => accountSync?.sync());
  // 秘密の共有: 共有する種類の入/切と、端末の承認・外す
  ipcMain.handle('sync:setSecret', (_e, kind: unknown, on: unknown) => setSyncSecretNow(kind, on === true));
  ipcMain.handle('sync:vault', async (_e, a: VaultAction) => {
    if (isVaultAction(a)) await accountSync?.vaultAction(a);
    return accountSync?.status() ?? null;
  });
  // スマホとつなぐ（#1439）: 様子・つなぐ（QR を出す）・来たスマホを認める・外す・認証アプリの鍵を送るの入/切
  const mobileAct = async (f: () => Promise<unknown>) => {
    await f();
    scheduleMobile();
    return mobileLink.status();
  };
  ipcMain.handle('mobile:status', () => mobileLink.status());
  ipcMain.handle('mobile:start', () => mobileAct(() => mobileLink.start()));
  ipcMain.handle('mobile:confirm', () => mobileAct(() => mobileLink.confirm()));
  ipcMain.handle('mobile:remove', () => mobileAct(() => mobileLink.remove()));
  ipcMain.handle('mobile:setTotp', (_e, on: unknown) => mobileAct(() => mobileLink.setTotp(on === true)));
  ipcMain.handle('mobile:setApprove', (_e, on: unknown) => mobileAct(() => mobileLink.setApprove(on === true)));
  ipcMain.handle('telemetry:get', () => telemetryView());
  ipcMain.handle('telemetry:set', (_e, optedIn: unknown, via: unknown) =>
    setTelemetryOptIn(optedIn === true, via === 'onboarding' ? 'onboarding' : 'settings'),
  );
  ipcMain.handle('telemetry:setCrash', (_e, on: unknown) => setCrashReports(on === true));
  ipcMain.handle('diagnostics:export', () => exportDiagnostics(win));
  ipcMain.handle('diagnostics:revealDumps', () => revealCrashDumps());

  // ---- 通知（対応待ち・終了・音）。この PC の設定 ----
  ipcMain.handle('notifications:get', () => presence.settings());
  ipcMain.handle('notifications:set', (_e, patch: unknown) =>
    presence.update((patch && typeof patch === 'object' ? patch : {}) as Partial<NotificationSettings>),
  );

  // ---- あなたの名前・この PC の名前（実行記録の「誰が・どこで」）。userData/identity.json ----
  ipcMain.handle('identity:get', () => loadOrCreateIdentity(app.getPath('userData')));
  ipcMain.handle('identity:set', (_e, patch: unknown) => setIdentitySetting(patch));

  // ---- 初回起動（規約と宣誓 → お試し）と URL ごとの確認 ----
  ipcMain.handle('onboarding:get', () => onboarding.view());
  ipcMain.handle('onboarding:accept', async (_e, agreed: unknown, pledge: unknown) => {
    const v = await onboarding.accept(agreed === true, pledge === true);
    startUpdates();
    if (v.step === null) openTryTargetOnce();
    return v;
  });
  ipcMain.handle('onboarding:decline', () => app.quit());
  ipcMain.handle('onboarding:about', async (_e, answers: unknown) => {
    const v = await onboarding.finishAbout(answers ?? null);
    if (v.step === null) openTryTargetOnce();
    return v;
  });
  ipcMain.handle('onboarding:privacySeen', () => onboarding.privacySeen());
  ipcMain.handle('onboarding:tutorialEnd', () => onboarding.endTutorial());
  // 本文の原本（サイト）と運営会社のサイトを既定のブラウザで開く。URL は renderer から受け取らない。開けなければ投げる（お知らせ帯は既読にしない）
  ipcMain.handle('legal:open', (_e, which: unknown) => shell.openExternal(legalUrl(which)));
  ipcMain.handle('origin:confirmed', (_e, url: unknown) => onboarding.originConfirmed(String(url ?? '')));
  ipcMain.handle('origin:confirm', (_e, url: unknown) => {
    onboarding.confirmOrigin(String(url ?? ''));
    // 開いているプロジェクトの対象を確かめたなら、開いたときに見送った探検をここで始める
    const p = currentProject();
    if (p && onboarding.allowsTarget(p.readConfig().baseUrl)) {
      try {
        maps.exploreIfMissing(p, DEFAULT_ACCOUNT, existingSession(p, DEFAULT_ACCOUNT));
      } catch {
        /* 探検できなくても確認は済み */
      }
    }
  });

  // ---- 保存容量（実行記録 runs/ の上限）。この PC の設定 ----
  ipcMain.handle('storage:get', () => storageView());
  ipcMain.handle('storage:set', (_e, quotaMB: unknown) => setRunsQuotaSetting(quotaMB));
  // 「いま整理する」。実行中は消さない（書いている最中のランを巻き込まない）
  ipcMain.handle('storage:prune', () => pruneRunsNow());

  // ---- AI の接続（キーは renderer に返さない）----
  ipcMain.handle('ai:connections', () => {
    // 設定の AI の接続を開いたら echo の AI を読み直す（契約・クレジットが変わったのをすぐ映す。結果は ai:connectionsChanged で届く）
    void refreshEchoAi(60_000);
    return connectionsView(readSettings());
  });
  ipcMain.handle('ai:models', (_e, id: string) => aiModelsFor(String(id ?? '')));
  ipcMain.handle('ai:saveConnection', (_e, draft: AiConnectionDraft) => saveAiConnectionNow(draft ?? {}));
  ipcMain.handle('ai:deleteConnection', (_e, id: string) => deleteAiConnectionNow(String(id ?? '')));
  // ChatGPT のプランでログインする。モデルの一覧も一緒に返す（ログインの直後に選べるように）
  ipcMain.handle('ai:chatgptSignIn', async (_e, opts: { credential?: string; consent?: boolean }) => {
    const credential = typeof opts?.credential === 'string' && opts.credential ? opts.credential : undefined;
    const r = await chatgptPlan.signIn({ id: credential && chatgptPlan.has(credential) ? credential : undefined, consent: opts?.consent === true });
    win?.show();
    win?.focus();
    const models = r.planAllowed ? await chatgptPlan.models(r.credentialId).catch(() => []) : [];
    return { credential: r.credentialId, email: r.email, planAllowed: r.planAllowed, models };
  });
  ipcMain.handle('ai:chatgptCancel', () => chatgptPlan.cancel());
  ipcMain.handle('ai:claudeModels', (_e, draft: { id?: string; apiKey?: string }) => claudeModelsFor(draft ?? {}));
  ipcMain.handle('ai:chatgptModels', (_e, credential: string) => chatgptPlan.models(String(credential ?? '')));
  ipcMain.handle('ai:chatgptDiscard', (_e, credential: string) => removePlanCredential(String(credential ?? '')));
  ipcMain.handle('ai:usage', () => aiUsage.summary());
  // 提供元の利用状況の画面（開くのは決まった URL だけ）
  ipcMain.handle('ai:openUsage', (_e, id: string) => {
    const conn = (readSettings().aiConnections ?? []).find((c) => c.id === id);
    const url = conn ? USAGE_PAGES[conn.kind] : undefined;
    if (url) void shell.openExternal(url);
  });
  ipcMain.handle('ai:setDefaultConnection', (_e, id: string) => setDefaultAiConnectionNow(String(id ?? '')));
  ipcMain.handle('ai:moveConnection', (_e, id: string, delta: number) => moveAiConnectionNow(String(id ?? ''), Number(delta)));
  ipcMain.handle('ai:fallback', () => readSettings().aiFallback === true);
  ipcMain.handle('ai:setFallback', (_e, on: boolean) => setAiFallbackNow(on === true));
  // 保存の前に試せるよう、下書きのまま試す（キーが空なら編集中の接続の今のキー）
  ipcMain.handle('ai:testConnection', (_e, draft: AiConnectionDraft) => testAiConnectionNow(draft ?? {}));

  // ---- システムプロンプト（見る・個人とプロジェクトの上書き）----
  ipcMain.handle('prompts:view', (_e, model?: string) => promptsFor(model));
  ipcMain.handle('prompts:save', (_e, input: { layer: PromptLayer; id: string; model: string | null; mode: string; text: string }, model?: string) => savePromptNow(input, model));
  ipcMain.handle('prompts:delete', (_e, input: { layer: PromptLayer; id: string; model: string | null }, model?: string) => deletePromptNow(input, model));
  // このプロジェクトの prompts/ を使うか（この PC の設定）
  ipcMain.handle('prompts:trust', (_e, on: boolean, model?: string) => {
    if (!projectPath) throw new Error(t('テスト先を開いていません'));
    const key = projectKeyOf(projectPath);
    const rest = (readSettings().promptProjects ?? []).filter((k) => k !== key);
    writeSettings({ promptProjects: on ? [...rest, key] : rest });
    return promptsFor(model);
  });

  // ---- プロジェクト（VS Code 流: 開く / 最近 / 新規 / 閉じる）----

  ipcMain.handle('sessions:tree', () => sessionTree());
  // いま開いているテスト先のアイコンの見た目（設定 ▸ 対象サービス）。何も変えていなければ消して自動の favicon に戻す
  ipcMain.handle('targets:look:set', (_e, raw: unknown) => {
    if (!projectPath) throw new Error(t('テスト先を開いていません'));
    const key = sessionKeys(projectPath).key;
    const { [key]: _old, ...rest } = readSettings().targetLooks ?? {};
    const look = cleanTargetLook(raw);
    writeSettings({ targetLooks: look ? { ...rest, [key]: look } : rest });
    win?.webContents.send('sessions:icons');
    return sessionTree();
  });
  // 左上の「git の追跡」
  ipcMain.handle('git:track', () => gitTrackView());
  ipcMain.handle('git:track:set', (_e, dir: string, set: { track?: boolean; ai?: boolean }) => {
    const hit = sessionTree().find((x) => x.path === dir && x.track !== undefined);
    if (hit) setGitTrack(hit.path, set ?? {});
    return gitTrackView();
  });
  ipcMain.handle('git:track:away', (_e, on: boolean) => {
    setAiWhileAway(on === true);
    return gitTrackView();
  });
  ipcMain.handle('targets:icon:reload', () => reloadTargetIcon());
  ipcMain.handle('sessions:reorder', (_e, order: string[]) => {
    if (Array.isArray(order) && order.every((x) => typeof x === 'string')) reorderWindowTargets(order);
    return sessionTree();
  });
  // テスト先の行の右クリック: 設定（そのテスト先の設定を「対象サービス」から）・一覧から外す（テスト先のフォルダ・会話は消さない。開き直せば戻る）
  ipcMain.handle('sessions:targetMenu', async (_e, dir: string, external = false) => {
    const key = targetKey(String(dir));
    const isCurrent = key === (projectPath ? sessionKeys(projectPath).key : null);
    const baseUrl = isCurrent ? withProject('', (p) => p.readConfig().baseUrl) : '';
    // 表示後にテスト先が変わる場合もある。renderer から URL を受け取らず、現在の設定を読み直す。
    if (external) {
      if (/^https?:\/\//i.test(baseUrl)) await shell.openExternal(baseUrl);
      return [];
    }
    const tree = sessionTree();
    const row = tree.find((x) => targetKey(x.path) === key);
    return targetContextRows(String(dir), { isCurrent, baseUrl, tree, app: Boolean(row?.appTarget), browsers: targetBrowserRows(String(dir)) });
  });
  // まとまりの下の「＋ タブ」で選ぶブラウザ。空なら一覧を出さずにそのまま開く
  // （人が最後のタブを閉じて開いているブラウザが無いときも、押したらすぐ開き直す #1320）
  ipcMain.handle('sessions:newTabMenu', (_e, dir: string) => {
    const path = String(dir);
    if (path === projectPath && panes.a.state().closed) return [];
    const device = panes.a.identity?.device ?? 'pc';
    const common = panes.a.sessions().some((s) => s.common && s.device === device) ? null : { account: DEFAULT_COMMON_ID, device, common: true };
    return newTabRows(path, targetBrowserRows(path), common);
  });
  ipcMain.handle('sessions:removeTarget', (_e, dir: string) => removeTargetNow(dir));
  ipcMain.handle('recents:list', () => listRecentsNow());

  ipcMain.handle('project:open', (_e, dir: string) => {
    chats.reset();
    const r = openProject(dir);
    track('project_opened', { how: 'recent' });
    return r;
  });

  /** 選んだ・取り込んだフォルダを開く。テスト先そのものならそれを、git リポジトリ（の中）なら echo-test/ のテスト先を開く */
  const openRepoDir = (dir: string, how: 'dialog' | 'import') => {
    const target = resolveOpenTarget(dir);
    if (target.kind === 'project') {
      const opened = openProject(target.dir);
      track('project_opened', { how });
      return { opened };
    }
    if (target.kind === 'repo') {
      const ok = target.projects.filter((p) => p.ok);
      if (target.projects.length === 1 && ok.length === 1) {
        const opened = openProject(ok[0]!.dir);
        track('project_opened', { how: 'repo' });
        return { opened };
      }
      if (target.projects.length > 1) return { choose: { root: target.root, projects: target.projects } };
      if (target.projects.length === 0) {
        // リポジトリの中に作る（置き場所は echo-test/ 固定。リポジトリ自身は自動の参照になる）
        const created = initRepoProject(target.root, { name: path.basename(target.root), baseUrl: '' });
        const opened = openProject(created.root);
        track('project_opened', { how: 'init' });
        return { opened };
      }
      // 1 つあるが読めない
      throw new Error(t('{dir} を開けません: {error}', { dir: target.projects[0]!.dir, error: (target.projects[0] as { error: string }).error }));
    }
    throw new Error(t('テスト先でも git のリポジトリでもありません'));
  };

  // 「この PC のフォルダから」。人が選んだフォルダだけを読む（手元の git を探しには行かない）
  // 作るときに聞くことは無い（名前はリポジトリ名、URL は空）。URL は開いた画面で入れる（モーダルで聞かない）
  ipcMain.handle('project:openDialog', async () => {
    const r = await dialog.showOpenDialog({
      title: t('テスト先にするリポジトリのフォルダを選ぶ'),
      properties: ['openDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return openRepoDir(r.filePaths[0], 'dialog');
  });

  // 「＋ 新しいテスト先」: URL だけで作る。フォルダはアプリのデータの下に自動で作り、画面にはパスを出さない
  ipcMain.handle('targets:create', async (_e, url: unknown) => {
    const baseUrl = String(url ?? '').trim();
    const origin = originOf(baseUrl);
    if (!origin) throw new Error(t('http:// か https:// で始まる URL を入れてください'));
    requireConfirmedOrigin(baseUrl);
    onboarding.confirmOrigin(baseUrl); // 人が入力して登録した localhost も、一覧の画像取得で使えるよう記録する
    const host = new URL(baseUrl).host.replace(/[^\w.-]/g, '_');
    const base = targetsBase();
    let dir = path.join(base, host);
    for (let i = 2; fs.existsSync(dir); i++) dir = path.join(base, `${host}-${i}`);
    initProject(dir, { name: new URL(baseUrl).hostname, baseUrl });
    await gitTarget(dir);
    chats.reset();
    const opened = openProject(dir);
    track('project_opened', { how: 'create' });
    return opened;
  });

  // 「リポジトリから取り込む」: GitHub・GitLab の接続で一覧し、選んだものをアプリのデータの下に clone して開く
  const reposBase = () => path.join(app.getPath('userData'), 'repos');
  ipcMain.handle('repos:list', (_e, service: unknown) =>
    listRemoteRepos(service === 'gitlab' ? 'gitlab' : 'github', repoFetch((u, init) => net.fetch(u, init))),
  );
  // 「リポジトリの紐付け」: 選んだリポジトリの echo-test/ にテスト先があればそれを開き（複数なら選ぶ）、
  // 無ければ URL だけで始めたテスト先を移して作る。url が無ければこの PC のフォルダを選ぶ（やめたら null）
  ipcMain.handle('repos:attach', async (_e, url?: unknown) => {
    const from = projectPath;
    if (!from) throw new Error(t('テスト先を開いていません'));
    if (!canAttachRepo(from)) throw new Error(t('このテスト先には既にリポジトリがあります'));
    let picked: string;
    if (url === undefined) {
      const r = await dialog.showOpenDialog({ title: t('紐付けるリポジトリのフォルダを選ぶ'), properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      picked = r.filePaths[0];
    } else {
      picked = (await importRepo(reposBase(), String(url))).dir;
    }
    const root = findRepoRoot(picked);
    if (!root) throw new Error(t('git のリポジトリではありません'));
    if (listRepoProjects(root).length === 0) return attachRepoNow(from, root);
    // 取り込みを待つ間にテスト先を替えていたら、見ている画面を奪わない
    if (projectPath !== from) throw new Error(t('テスト先が切り替わったので、リポジトリの紐付けをやめました'));
    // いまのテスト先は消さずに一覧に残す（書いたテストやログインを失わない）
    chats.reset();
    return openRepoDir(root, 'dialog');
  });
  ipcMain.handle('repos:import', async (_e, url: unknown) => {
    const { dir } = await importRepo(reposBase(), String(url ?? ''));
    chats.reset();
    return openRepoDir(dir, 'import');
  });

  // ---- アカウントとログイン状態 ----

  ipcMain.handle('session:get', () => withProject([] as AccountInfo[], (p) => listAccounts(p)));

  ipcMain.handle('session:login', (_e, accountId: string) => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    if (runBlocksPeople()) throw new Error(t('実行中はログインできません'));
    if (chats.acting) throw new Error(t('AI が考えている最中はログインできません'));
    void startLoginFor(project, Account.shape.id.parse(accountId || DEFAULT_ACCOUNT));
  });
  // ログインはアプリの中のブラウザで。「ログインできた」は見立てが外れたときの逃げ道、「やめる」は待つのを止める
  ipcMain.handle('session:save', () => browserHost.markLoginDone());
  ipcMain.handle('session:cancel', () => browserHost.cancelLogin());
  ipcMain.handle('cli:waits', () => cliWaits.list());
  ipcMain.handle('cli:wait-answer', (_e, id: string, answer: string) => cliWaits.answer(String(id), answer === 'done' ? 'done' : 'cancel'));
  // 保存したログイン（自動ログイン）: 入切・認証アプリの鍵・忘れる。ログインは人のログインが通ったときに保存する
  ipcMain.handle('login:auto', (_e, accountId: string, on: boolean) =>
    withProject(null, (p) => {
      setLoginAuto(sessionPathFor(p, Account.shape.id.parse(accountId || DEFAULT_ACCOUNT)), Boolean(on));
      return listAccounts(p);
    }),
  );
  // 認証アプリの鍵（サイト × ログイン ID で 1 か所。どのブラウザからでも使う）。値は返さない。変えたら同じアカウントの端末へも送る
  ipcMain.handle('auth:here', () => browserHost.host?.totpHere() ?? null);
  let authTyping = 0;
  ipcMain.handle('auth:cancelType', () => { authTyping++; });
  ipcMain.handle('auth:type', async (_e, id: string, next?: boolean) => {
    const request = ++authTyping;
    const host = browserHost.host;
    if (!host) throw new Error(t('ブラウザが開いていません'));
    await host.typeTotpCode(String(id ?? '') || undefined, undefined, () => request !== authTyping, next === true);
  });
  ipcMain.handle('auth:qr', () => registerTotpFromScreenNow());
  ipcMain.handle('authenticator:list', () => {
    migrateAllTotp();
    return listAuthenticators(authDir());
  });
  ipcMain.handle('authenticator:codes', (event) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return [];
    return authenticatorCodes(authDir());
  });
  ipcMain.handle('authenticator:add', (_e, site: string, text: string, user?: string) => addAuthenticatorNow(site, text, user));
  ipcMain.handle('authenticator:remove', (_e, id: string) => removeAuthenticatorNow(id));
  ipcMain.handle('login:passkeyDelete', async (_e, accountId: string, id: string) => {
    const p = currentProject();
    if (!p) return [];
    await dropPasskey(sessionPathFor(p, Account.shape.id.parse(accountId || DEFAULT_ACCOUNT)), String(id));
    return listAccounts(p);
  });
  ipcMain.handle('login:forget', (_e, accountId: string) =>
    withProject(null, (p) => {
      forgetSavedLogin(sessionPathFor(p, Account.shape.id.parse(accountId || DEFAULT_ACCOUNT)));
      return listAccounts(p);
    }),
  );
  ipcMain.handle('commonLogin:list', () => commonLoginList());
  ipcMain.handle('commonLogin:passkeyDelete', async (_e, id: string) => {
    await dropPasskey(commonSessionPath(app.getPath('userData')), String(id));
    return commonLoginList();
  });
  // 変えたら同じアカウントの端末へも送る（保存したログインを共有しているとき）
  ipcMain.handle('commonLogin:forget', (_e, origin: string) => forgetCommonLoginNow(origin));
  ipcMain.handle('session:clear', (_e, accountId: string) =>
    withProject(undefined, (p) => {
      const sp = sessionPathFor(p, Account.shape.id.parse(accountId || DEFAULT_ACCOUNT));
      if (fs.existsSync(sp)) fs.rmSync(sp);
    }),
  );

  // ---- アプリの中のブラウザ（echo-browser）----
  const paneOf = (v: unknown): PaneId => (v === 'b' ? 'b' : 'a');
  /**
   * 左の欄の ＋ タブ・右クリックのメニューでタブを開いたら、本文をブラウザにする（#1471）。
   * 遷移図・テストなどを出している間（⋯ の「閉じる」のあとは遷移図に戻る）に開くと、タブは左の欄に増えても本文が替わらず、
   * タブを作れないように見えた
   */
  const showBrowser = (): void => void win?.webContents.send('browser:mode', 'browser');
  // 前の並び（タブ）を戻すのは、起動して最初に開いたテスト先だけ（#1346）。ほかのテスト先は restoreOtherTargets が裏で戻す（#1513）
  const mayRestoreLayout = launchRestore();
  /**
   * ブラウザを開く（browser:open の中身）。opened = 前の並びも裏のものも無く、テスト先の既定のタブを今ここで 1 枚開いた
   * （テスト先を選んで開く新しいタブは、そのときもう 1 枚足さない）。
   * noDefault = 前の並びを戻すだけで、既定のタブは開かない（続けて選んだブラウザを開くとき）
   */
  const openBrowserFor = async (input: { account?: string; device?: string; url?: string } = {}, pane?: PaneId, noDefault = false): Promise<{ state: unknown; opened: boolean }> => {
    const r = await openBrowserNow(input, pane, noDefault);
    restoreOtherTargets();
    return r;
  };
  /**
   * 終了前に開いていた、ほかのテスト先のタブを裏で開き直す（#1513。どのテスト先のタブも左の欄に 1 列に並ぶので #1346）。
   * 起動して最初にブラウザを開いたあと 1 回だけ。見ているテスト先は上の前の並びから戻すので飛ばす。
   * 読むと OS の確認が出るフォルダ・消えたテスト先・アプリが対象のテスト先は戻さない
   */
  const restoreOtherTargets = (): void => {
    if (parkedRestore.started) return;
    const here = currentProject()?.root;
    if (!here) return;
    parkedRestore.started = true;
    // 起動したときはテスト先を替えていないので、ペインはいまのテスト先を知らない（知らないと戻したほかのテスト先のタブまで、いまのテスト先の並びに書く）
    panes.adoptRoot(here);
    const targets = readOtherTargetLayouts(app.getPath('userData')).filter((o) => o.root !== here);
    // 戻している途中で全部閉じた（人の「閉じる」・終了）: 残りのテスト先は開かない
    const closed = panes.a.closedTimes;
    let chain: Promise<unknown> = Promise.resolve();
    for (const o of targets) {
      chain = chain.then(async () => {
        if (panes.a.closedTimes !== closed) return;
        try {
          if (readWouldPrompt(o.root) || !fs.existsSync(o.root) || !isProjectDir(o.root)) return;
          const p = projectAt(o.root);
          if (isAppTarget(p.readConfig().target)) return;
          await panes.restoreParked(o.root, o.a, (s) => {
            try {
              return restorableArgs(p, s);
            } catch {
              return null;
            }
          });
        } catch (e) {
          win?.webContents.send('run:event', { type: 'log', message: t('前に開いていたタブを開き直せませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) });
        }
      });
      parkedRestore.pending.set(o.root, chain);
    }
    void chain.finally(() => {
      parkedRestore.pending.clear();
      parkedRestore.done = true;
      // 戻し終えたら、いまの並び（戻したほかのテスト先を含む）を書く
      panes.saveLayoutSoon();
    });
  };
  const openBrowserNow = async (input: { account?: string; device?: string; url?: string } = {}, pane?: PaneId, noDefault = false): Promise<{ state: unknown; opened: boolean }> => {
    const done = (state: unknown, opened = false) => ({ state, opened });
    // 裏で開き直している途中のテスト先へ替えた: 開き終えるのを待つ（同じセッションを 2 つ開かない）。そのあとは開いたタブを前に出すだけ
    const waitFor = parkedRestore.pending.get(currentProject()?.root ?? '');
    if (waitFor) await waitFor.catch(() => undefined);
    const p = currentProject();
    if (!p) {
      // テスト先が無い: 共通のセッションだけを、前の並びで開き直す（無ければ 1 枚目のタブを開く）
      if (paneOf(pane) === 'b') throw new Error(t('テスト先を開いていません'));
      if (browserHost.isOpen) return done(browserHost.state());
      const common = withCommonLayout(null, readCommonLayout(app.getPath('userData')));
      if (common && (await panes.restore(common, (s) => restorableArgs(null, s)))) return done(browserHost.state());
      await browserHost.open(commonArgs(null, { url: input?.url }));
      return done(browserHost.state(), true);
    }
    if (paneOf(pane) === 'b') return done(await panes.openB(browserArgs(p, input ?? {})));
    // 指定の無い「開く」（ブラウザモードに入った）で、前に開いていた並びがあればそれで開き直す（更新・終了のあと）
    // プロジェクトを替えた直後は共通のセッションだけが開いている。プロジェクトのセッションが無ければ前の並びで開き直す
    // 共通のセッションは echo 本体の並びから、どのプロジェクトでも・⋯の「閉じる」のあとも再開する
    const plain = !input?.account && !input?.device && !input?.url;
    // テスト先のセッションがもう開いている（裏から戻した等）: 開き直さず、テスト先のタブを前に出すだけ
    if (plain && browserHost.hasProjectSession && !panes.isRestoring) {
      panes.a.showProjectSession();
      return done(browserHost.state());
    }
    const layout =
      (!browserHost.hasProjectSession || panes.isRestoring) && plain
        ? withCommonLayout(mayRestoreLayout(p.root) ? readBrowserLayout(p.root) : null, readCommonLayout(app.getPath('userData')))
        : null;
    // 開き直したのが共通のセッションだけなら、プロジェクトのセッションも開く
    let restored = layout ? await panes.restore(layout, (s) => restorableArgs(p, s)) : false;
    // 重なった前の戻しが途中でやめていた（替えてすぐ戻ってきた）: 残りを戻す
    if (layout && restored && !browserHost.hasProjectSession && currentProject()?.root === p.root) restored = await panes.restore(layout, (s) => restorableArgs(p, s));
    // 戻している間にテスト先が替わった: このテスト先のものは開かない（替えた先の開く頼みが別に来る）
    if (currentProject()?.root !== p.root) return done(browserHost.state());
    if (restored && browserHost.hasProjectSession) {
      // 前の並びで最後に前に出ていたのが共通のセッションでも、テスト先を開いたらテスト先のタブを前に（共通に戻されていた）
      panes.a.showProjectSession();
      return done(browserHost.state());
    }
    // アプリが対象なら開くものが無い。切り替えの途中で画面が前のテスト先のつもりで頼んでくるので、断らず閉じたまま返す
    if (isAppTarget(p.readConfig().target)) return done(browserHost.state());
    if (noDefault) return done(browserHost.state());
    // テスト先のタブが 1 つも無い（初めて開く・前の並びが無い）: そのテスト先の既定のアカウントで対象の URL を開く
    await browserHost.open(browserArgs(p, input ?? {}));
    return done(browserHost.state(), true);
  };
  ipcMain.handle('browser:open', async (_e, input: { account?: string; device?: string; url?: string } = {}, pane?: PaneId) => {
    track('browser_opened', {});
    return (await openBrowserFor(input, pane)).state;
  });
  // テスト先を選んで新しいタブ（まとまりの下の ＋ タブ・⋯）: 新しいタブを 1 枚だけ開く。そのテスト先のブラウザが開いていればそこへ足し、無ければ既定のタブが 1 枚開く
  // ブラウザを選んでいれば（#1540）、そのブラウザにだけ 1 枚開く（既定のアカウントのタブは足さない）
  ipcMain.handle('browser:openTargetTab', async (_e, choice?: BrowserChoice) => {
    const p = currentProject();
    if (p && choice && isDevice(choice.device) && !isAppTarget(p.readConfig().target)) {
      await openBrowserFor({}, undefined, true);
      if (currentProject()?.root !== p.root) return browserHost.state();
      if (choice.isNew) await panes.a.openFresh(freshArgs(p, { device: choice.device }));
      else await openTabIn(p, panes.a, choice);
      return browserHost.state();
    }
    const r = await openBrowserFor({});
    if (p && !r.opened && currentProject()?.root === p.root && !isAppTarget(p.readConfig().target)) await panes.a.openTab(browserArgs(p, {}));
    return browserHost.state();
  });
  ipcMain.handle('browser:close', (_e, pane?: PaneId) => {
    if (paneOf(pane) === 'b') return panes.closeB();
    // 人が閉じた = テストの一覧へ（プロジェクトやブランチの切り替えで閉じたときは renderer が開き直す）
    win?.webContents.send('browser:mode', 'tests');
    return panes.closeAll({ forget: true });
  });
  ipcMain.on('browser:bounds', (_e, rect: { x: number; y: number; width: number; height: number }, pane?: PaneId) => {
    if (!rect || typeof rect.width !== 'number' || typeof rect.height !== 'number') return;
    paneRects.set(paneOf(pane), rect);
    panes.pane(paneOf(pane))?.setBounds(toWindowPx(rect));
  });
  ipcMain.on('browser:visible', (_e, visible: boolean, pane?: PaneId) => {
    if (pane === 'a' || pane === 'b') panes.pane(pane)?.setVisible(Boolean(visible));
    else panes.setVisible(Boolean(visible));
  });
  // ページの上に重ねる部品（会話の窓・ペット・実況の小窓 #1525、道具の窓 #1580、通知 #1547、☰ のメニュー #1567）の場所と焦点。focus の null は元の窓へ
  ipcMain.on('over:bounds', (_e, kind: unknown, rect: unknown) => {
    if (isOverKind(kind)) setOverRect(kind, readOverRect(rect));
  });
  ipcMain.on('over:focus', (_e, kind: unknown) => {
    if (isOverKind(kind)) focusOver(kind);
    else win?.webContents.focus();
  });
  ipcMain.on('over:front', (_e, kind: unknown) => {
    if (isOverWindow(kind)) setOverFront(kind);
  });
  ipcMain.on('devtools:bounds', (_e, rect: { x: number; y: number; width: number; height: number } | null) => {
    devtoolsRect = rect && typeof rect.width === 'number' && typeof rect.height === 'number' ? rect : null;
    devtools.setRect(devtoolsRect && toWindowPx(devtoolsRect));
  });
  ipcMain.handle('browser:nav', async (_e, action: 'back' | 'forward' | 'reload' | 'stop', pane?: PaneId) => {
    // 人が最後のタブを閉じた後の再読み込みは、ブラウザを開き直す（#1320）
    if (action === 'reload' && paneOf(pane) === 'a' && browserHost.state().closed) return void (await openBrowserFor({}));
    panes.navigate(action, paneOf(pane));
  });
  // 更新ボタンの右クリックのメニュー（#1246）: キャッシュを使わずに・Cookie とキャッシュを消して読み直す。消すのは右クリックした側のブラウザだけ
  ipcMain.handle('browser:reload', async (_e, how: 'hard' | 'clear', pane?: PaneId) => {
    const host = panes.host(paneOf(pane));
    if (!host) return;
    if (how === 'clear') await host.clearSiteAndReload();
    else host.reloadHard();
  });
  ipcMain.handle('browser:go', async (_e, url: string, pane?: PaneId) => {
    track('browser_navigated', {});
    // 人が最後のタブを閉じた後に URL 欄で開いた: その URL でブラウザを開き直す（#1320）
    if (paneOf(pane) === 'a' && browserHost.state().closed) return void (await openBrowserFor({ url: String(url) }));
    return panes.go(String(url), paneOf(pane));
  });
  ipcMain.handle('browser:find', (_e, text: string, opts?: { forward?: boolean; next?: boolean }, pane?: PaneId) => panes.pane(paneOf(pane))?.find(String(text ?? ''), opts));
  ipcMain.handle('browser:findStop', (_e, focusPage?: boolean, pane?: PaneId) => panes.pane(paneOf(pane))?.stopFind(Boolean(focusPage)));
  ipcMain.handle('browser:savedLogin', (_e, fill: boolean, pane?: PaneId) => {
    const p = panes.pane(paneOf(pane));
    if (fill) p?.fillSavedLogin();
    else p?.hideSavedLogin();
  });
  ipcMain.handle('browser:chooseLogin', (_e, account: string, pane?: PaneId) => panes.pane(paneOf(pane))?.chooseLogin(String(account)));
  // メールのコードを任せる（#845）。結びつけを作るのは画面で人が選んだときだけ（AI・CLI の口は無い）
  ipcMain.handle('browser:mailCodeChoices', (_e, pane?: PaneId) => panes.pane(paneOf(pane))?.mailCodeChoices() ?? null);
  ipcMain.handle('browser:mailCodeTry', (_e, inbox: string, pane?: PaneId) => panes.pane(paneOf(pane))?.tryMailCode(String(inbox)));
  ipcMain.handle('mailCode:remove', (_e, id: string) => removeMailCodeLink(app.getPath('userData'), String(id)));
  // 共通のセッションでログインできたあとの「保存しますか」に答える
  ipcMain.handle('browser:savePrompt', (_e, save: boolean, pane?: PaneId) => panes.pane(paneOf(pane))?.answerSavePrompt(save === true));
  ipcMain.handle('browser:zoom', (_e, dir: 1 | -1 | 0, pane?: PaneId) => panes.pane(paneOf(pane))?.zoom(dir === 1 || dir === -1 ? dir : 0));
  ipcMain.handle('browser:suggest', (_e, input: string) => urlSuggest.local(String(input)));
  ipcMain.handle('browser:suggestSearch', (_e, input: string) => urlSuggest.search(String(input)));
  ipcMain.handle('browser:cover', (_e, on: boolean, pane?: PaneId) => panes.cover(Boolean(on), paneOf(pane)));
  ipcMain.handle('browser:devtools', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.openDevTools());
  ipcMain.handle('app:windowState', () => withProject(null, (p) => appWindowState(p)));
  ipcMain.handle('app:windowPrepare', () => prepareAppWindow());
  ipcMain.handle('app:windowPrepareStop', () => {
    const p = currentProject();
    if (p) appWindows.stopPrepare(p.root);
  });
  ipcMain.handle('app:windowOpen', () => openAppWindow());
  ipcMain.handle('app:windowClose', () => {
    const p = currentProject();
    if (p && isMobileProject(p)) return androidWindows.close(p.root);
    if (p) appWindows.close(p.root);
  });
  // 本文に映している間だけ画面を受ける。page で映す窓（2 枚目の窓など）を選ぶ
  ipcMain.on('app:watch', (_e, on: boolean, page?: string) => {
    const p = currentProject();
    if (p && isMobileProject(p)) androidWindows.watch(p.root, on === true);
    else if (p) appWindows.watch(p.root, on === true, typeof page === 'string' ? page : undefined);
  });
  ipcMain.on('app:input', (_e, input: MirrorInput) => {
    const p = currentProject();
    if (p && input && typeof input === 'object') {
      if (isMobileProject(p)) androidWindows.input(p.root, input);
      else appWindows.input(p.root, input);
    }
  });
  // 窓で触る（日本語入力・メニュー・ファイルのドラッグ）か、echo の中に映すか
  ipcMain.handle('app:windowShown', (_e, shown: boolean) => {
    const p = currentProject();
    // スマホは窓を出さない（エミュレータは窓なしで起動する）
    if (p && !isMobileProject(p)) appWindows.setShown(p.root, shown === true);
  });
  ipcMain.handle('browser:state', () => browserHost.state());
  ipcMain.handle('browser:paneState', () => panes.paneState());
  // 2 つ目のペイン（B）: A と同じ対象を別のアカウント・端末で並べる。「入力の同期」で両方に同じ手が入る
  ipcMain.handle('browser:sync', (_e, on: boolean) => panes.setSync(Boolean(on)));
  // 履歴はブラウザを開いていなくても読める（遷移図の「見た画面」に使う）
  ipcMain.handle('browser:history', (_e, day?: string) => withProject([] as HistoryEntry[], (p) => readHistory(p.root, day)));
  ipcMain.handle('browser:mark', (_e, title: string) => markHistory(title));
  ipcMain.handle('browser:screenshot', () => browserHost.screenshot());
  // 実況の外の小窓に映す、テストが走っている echo のタブの写し（隠れていても撮れる。認証アプリの鍵が写っていれば null）
  ipcMain.handle('browser:tabShot', async (_e, tabId: string) => {
    if (typeof tabId !== 'string' || !tabId) return null;
    return (await browserHost.hostOfTab(tabId)?.screenshot(tabId).catch(() => null)) ?? null;
  });
  // 外の小窓から echo に戻る
  ipcMain.handle('win:unfold', () => {
    const w = win;
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    app.focus({ steal: true });
  });
  ipcMain.handle('win:folded', () => {
    const w = win;
    return Boolean(w && !w.isDestroyed() && w.isMinimized());
  });
  // 履歴の写し、お気に入りのアイコンは _local の中のファイルだけ返す（任意のパスを読ませない）
  ipcMain.handle('browser:shot', (_e, file: string) =>
    withProject(null, (p) => {
      const dirs = [historyDir(p.root), bookmarksDir(app.getPath('userData'))];
      const abs = path.resolve(String(file));
      if (!dirs.some((dir) => abs.startsWith(dir + path.sep)) || !fs.existsSync(abs)) return null;
      const ext = path.extname(abs).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.svg' ? 'image/svg+xml' : ext === '.ico' ? 'image/x-icon' : ext === '.gif' ? 'image/gif' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
    }),
  );
  // お気に入り（URL 欄の下の列）。プロジェクトをまたいで echo 本体（userData）に置く。
  // いまのページを足す・開く・外す。アイコンはそのセッションの Cookie で favicon を取って写す
  const bookmarksBase = () => app.getPath('userData');
  /** 列を読み直させる。added = いま足したもの（列の中で見えるところへ流して光らせる）・edit = 名前を打ち込ませるフォルダ */
  const bookmarksChanged = (note: { added?: string; edit?: string; error?: string } = {}) => {
    win?.webContents.send('browser:bookmarks', note);
    // 同じアカウントの端末へ送る（少し待ってまとめて）
    accountSync?.soon();
  };
  /**
   * タブ（無ければ見えているタブ）をお気に入りに足す。共通のセッションのタブなら、そのタブがそのままお気に入りの常駐タブになる
   * （Arc でタブをお気に入りへ移すのと同じ）。プロジェクトのセッションのタブなら、共通のセッションで開くお気に入りを作る
   */
  const addFavoriteFrom = async (pane: PaneId | undefined, tabId?: string) => {
    const sp = panes.pane(paneOf(pane));
    const tid = tabId ?? sp?.activeTabId;
    const info = sp && tid ? sp.tabInfo(tid) : null;
    if (!sp || !tid || !info || !/^https?:/.test(info.url)) throw new Error(t('このページはお気に入りにできません'));
    const common = info.identity.common === true;
    const bm = addBookmark(bookmarksBase(), { title: info.title, url: info.url });
    if (common && sp.favoriteUrl(bm.id) === null) sp.markFavorite(tid, bm.id);
    // アイコンを取る前に列へ出す（取るのに最大 5 秒かかる）
    bookmarksChanged({ added: bm.id });
    if (!bm.icon && info.favicon) {
      const icon = await info.fetchIcon(info.favicon);
      const dest = icon && bookmarkIconPath(bookmarksBase(), bm.id, icon.type);
      if (icon && dest) {
        fs.writeFileSync(dest.file, icon.data);
        setBookmarkIcon(bookmarksBase(), bm.id, dest.name);
        bookmarksChanged();
      }
    }
    return bm;
  };
  ipcMain.handle('browser:bookmarks', () => listBookmarks(bookmarksBase()).map((b) => ({ ...b, iconPath: b.icon ? path.join(bookmarksDir(bookmarksBase()), path.basename(b.icon)) : undefined })));
  // フォルダと、お気に入り・フォルダを混ぜた並び（列の順）
  ipcMain.handle('browser:bookmarkLayout', () => ({
    folders: listBookmarkFolders(bookmarksBase()).map((f) => ({ id: f.id, title: f.title })),
    order: bookmarkOrder(bookmarksBase()),
  }));
  /** 足せなかったわけ（画面に出す文）。書き込みの失敗などは手元のパスを含みうるので、決まった文だけにして詳しくはログへ */
  const favoriteError = (e: unknown): string => {
    const message = e instanceof Error ? e.message : String(e);
    if (message === t('このページはお気に入りにできません')) return message;
    console.warn(`お気に入りに足せませんでした: ${message}`);
    return t('お気に入りに足せませんでした');
  };
  ipcMain.handle('browser:bookmarkAdd', (_e, pane?: PaneId) =>
    addFavoriteFrom(pane).catch((e: unknown) => {
      throw new Error(favoriteError(e));
    }),
  );
  // ⌘D（メニュー・ページに焦点があるとき）。足せないページなら、そのわけを画面に出す
  addShownFavorite = (pane) => void addFavoriteFrom(pane).catch((e: unknown) => bookmarksChanged({ error: favoriteError(e) }));
  // CLI（browser bookmark）: 画面の右クリック・ドラッグ＆ドロップと同じ変更。url の無い add は ⌘D と同じく見えているタブ
  controlBookmarks = async (change) => {
    let changed: string | undefined;
    if (change) {
      if (change.kind === 'add' && !change.url) {
        const folder = change.folder === undefined ? undefined : String(change.folder);
        if (folder !== undefined && !listBookmarkFolders(bookmarksBase()).some((f) => f.id === folder)) return { ok: false, error: t('フォルダ「{id}」はありません（browser bookmark の一覧で id を確かめる）', { id: folder }) };
        let bm: Awaited<ReturnType<typeof addFavoriteFrom>>;
        try {
          bm = await addFavoriteFrom(undefined);
        } catch (e) {
          return { ok: false, error: favoriteError(e) };
        }
        if (folder !== undefined) moveBookmark(bookmarksBase(), bm.id, { folder, before: null });
        const title = String(change.title ?? '').trim();
        if (title) updateBookmark(bookmarksBase(), bm.id, { title });
        changed = bm.id;
      } else {
        // 外すお気に入りの常駐タブは閉じる（右クリックの「外す」と同じ）
        if (change.kind === 'rm') for (const id of ['a', 'b'] as const) panes.pane(id)?.unloadFavorite(String(change.id));
        const r = changeBookmarks(bookmarksBase(), change.kind === 'add' ? { ...change, url: String(change.url) } : change);
        if (!r.ok) return r;
        changed = r.id;
      }
      bookmarksChanged(change.kind === 'add' || change.kind === 'folder' ? { added: changed } : {});
    }
    return { ok: true, op: 'bookmarks', items: bookmarkTree(bookmarksBase()), ...(changed ? { changed } : {}) };
  };
  /** フォルダを列の最後に作り、名前を打ち込ませる */
  const newBookmarkFolder = () => {
    const f = addBookmarkFolder(bookmarksBase(), t('新しいフォルダ'));
    bookmarksChanged({ added: f.id, edit: f.id });
  };
  // ドラッグ＆ドロップ: folder に入れて（null は列にじかに）before の前へ（null は最後）
  ipcMain.handle('browser:bookmarkMove', (_e, id: string, to: { folder: string | null; before: string | null }) => {
    const ok = moveBookmark(bookmarksBase(), String(id), { folder: to?.folder ?? null, before: to?.before ?? null });
    if (ok) bookmarksChanged();
    return ok;
  });
  ipcMain.handle('browser:bookmarkFolderRename', (_e, id: string, title: string) => {
    const f = renameBookmarkFolder(bookmarksBase(), String(id), String(title ?? ''));
    bookmarksChanged();
    return f;
  });
  // 列の空いたところの右クリック
  ipcMain.handle('browser:bookmarkBarMenu', (_e, at: { x: number; y: number }) => {
    if (!win) return;
    Menu.buildFromTemplate([{ label: t('新しいフォルダ'), click: newBookmarkFolder }]).popup({ window: win, ...menuAt(at) });
  });
  // フォルダの右クリック: 名前を変える・消す（中のお気に入りは消さず列に戻す）
  ipcMain.handle('browser:bookmarkFolderMenu', (_e, id: string, at: { x: number; y: number }) => {
    if (!win) return;
    const f = listBookmarkFolders(bookmarksBase()).find((x) => x.id === id);
    if (!f) return;
    const items: MenuItemConstructorOptions[] = [
      { label: t('名前を変える'), click: () => bookmarksChanged({ edit: f.id }) },
      { label: t('新しいフォルダ'), click: newBookmarkFolder },
      { type: 'separator' },
      {
        label: t('フォルダだけ消す'),
        click: () => {
          if (removeBookmarkFolder(bookmarksBase(), f.id)) bookmarksChanged();
        },
      },
    ];
    Menu.buildFromTemplate(items).popup({ window: win, ...menuAt(at) });
  });
  // お気に入りを押した: その常駐タブへ切り替える（無ければ共通のセッションに元のページで作る）
  // 「タスク」のボード（#1473）: 開いている Issue・PR / MR と、project.yaml の boards に書いた Web のボード（#1535）
  let taskItems = new Map<string, TaskItem>();
  let taskRoot: string | null = null;
  ipcMain.handle('tasks:list', async () => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const list = await listProjectTasks(p.root);
    if (currentProject()?.root === p.root) { taskItems = new Map(list.items.map((x) => [x.url, x])); taskRoot = p.root; }
    return list;
  });
  // カードの操作（#1489）。一覧で返したカード（同じテスト先）にだけ書く。書いたら画面が一覧を読み直す
  ipcMain.handle('tasks:act', async (_e, url: string, action: unknown) => {
    const p = currentProject(), item = taskItems.get(String(url));
    if (!p || !item || taskRoot !== p.root) throw new Error(t('Issue / PR の一覧を読み取れませんでした'));
    await actOnProjectTask(p.root, item, parseTaskAction(action));
  });
  ipcMain.handle('tasks:create', async (_e, input: unknown) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const made = await createProjectTask(p.root, parseNewTask(input));
    if (taskRoot === p.root) taskItems.set(made.url, made);
    return made;
  });
  ipcMain.handle('tasks:boards', () => { const p = currentProject(); return p?.readProjectConfig().boards ?? []; });
  // Issue・PR もボードも echo のブラウザの共通のセッションで開く
  const openTaskTab = (url: string) => panes.a.openTab(commonArgs(currentProject(), { url }));
  ipcMain.handle('tasks:open', async (_e, url: string) => {
    // 一覧で返したリンクだけ（renderer から任意の URL を開かせない）
    if (!taskItems.has(String(url))) throw new Error(t('Issue / PR の一覧を読み取れませんでした'));
    await openTaskTab(String(url));
  });
  // project.yaml の boards に書いた Web のボード（#1535）。ふつうのサイトとして開く
  ipcMain.handle('tasks:openBoardUrl', async (_e, url: string) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    await openTaskTab(taskBoardUrl(p.readProjectConfig().boards, String(url)));
  });
  ipcMain.handle('browser:bookmarkOpen', async (_e, id: string, pane?: PaneId) => {
    const bm = listBookmarks(bookmarksBase()).find((b) => b.id === id);
    const sp = panes.pane(paneOf(pane));
    if (!bm || !sp) return;
    track('browser_tab_opened', { how: 'bookmark' });
    await sp.openFavorite(commonArgs(currentProject()), bm.id, bm.url);
  });
  // お気に入りの右クリック: 元のページに戻す・いまのページを元のページにする・閉じる・外す
  ipcMain.handle('browser:bookmarkMenu', (_e, id: string, at: { x: number; y: number }, pane?: PaneId) => {
    if (!win) return;
    const bm = listBookmarks(bookmarksBase()).find((b) => b.id === id);
    const sp = panes.pane(paneOf(pane));
    if (!bm || !sp) return;
    const now = sp.favoriteUrl(bm.id);
    const moved = now !== null && /^https?:/.test(now) && now !== bm.url;
    const items: MenuItemConstructorOptions[] = [
      { label: t('元のページに戻す'), enabled: moved, click: () => sp.resetFavorite(bm.id, bm.url) },
      {
        label: t('いまのページを元のページにする'),
        enabled: moved,
        click: () => {
          if (now && updateBookmark(bookmarksBase(), bm.id, { url: now })) bookmarksChanged();
        },
      },
      { type: 'separator' },
      { label: t('閉じる'), enabled: now !== null, click: () => sp.unloadFavorite(bm.id) },
      { type: 'separator' },
      { label: t('URL をコピー'), click: () => clipboard.writeText(now ?? bm.url) },
      ...(bm.folder
        ? [
            {
              label: t('フォルダから出す'),
              click: () => {
                if (moveBookmark(bookmarksBase(), bm.id, { folder: null, before: bm.folder ?? null })) bookmarksChanged();
              },
            } as MenuItemConstructorOptions,
          ]
        : []),
      { label: t('新しいフォルダ'), click: newBookmarkFolder },
      {
        label: t('外す'),
        click: () => {
          sp.unloadFavorite(bm.id);
          removeBookmark(bookmarksBase(), bm.id);
          bookmarksChanged();
        },
      },
    ];
    Menu.buildFromTemplate(items).popup({ window: win, ...menuAt(at) });
  });
  // ---- バグ報告 ----
  // 履歴の範囲（時刻）＋ その間の console・通信の失敗 ＋ 誰が・どこで を 1 つに。本文（Markdown）は renderer が core の reportMarkdown で作る
  ipcMain.handle('browser:report:build', async (_e, range: { from: string; to: string }): Promise<Report> => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const from = String(range?.from ?? '');
    const to = String(range?.to ?? '');
    const entries = readHistory(p.root).filter((e) => e.t >= from && e.t <= to);
    const steps = reportSteps(entries, from, to);
    const logs = panes.logs(from, to);
    const st = browserHost.state();
    const last = entries.filter((e) => e.kind !== 'mark').at(-1);
    const account = last?.account ?? st.account;
    const device = last?.device ?? st.device;
    const git = await gitStatus(p.root).catch(() => null);
    return {
      title: defaultReportTitle(steps),
      from,
      to,
      baseUrl: p.readConfig().baseUrl,
      account,
      accountLabel: accountLabel(p, account),
      device: isDevice(device) ? deviceLabel(device) : device,
      branch: git?.branch ?? null,
      head: git?.head ?? null,
      steps,
      console: logs.filter((l) => l.kind === 'console'),
      requests: logs.filter((l) => l.kind === 'request'),
      netRules: netBook.list(p.root).filter((r) => r.enabled && r.times !== 0).map(describeRule),
    };
  });
  // AI に題と再現手順（期待・実際）を書いてもらう。技術情報（console・通信）は AI を通さずそのまま付く
  ipcMain.handle('browser:report:ai', async (_e, report: Report): Promise<{ title: string; steps: string[]; expected: string; actual: string }> => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const ai = currentAi();
    if (!ai) throw new Error(t('AI の接続が未設定です'));
    const attachments: AiAttachment[] = [];
    const dir = historyDir(p.root);
    const shots = report.steps.filter((s) => s.shot).map((s) => s.shot as string);
    for (const file of [shots[0], shots.at(-1)].filter((f, i, a): f is string => Boolean(f) && a.indexOf(f) === i)) {
      const abs = path.resolve(file);
      if (abs.startsWith(dir + path.sep) && fs.existsSync(abs)) attachments.push({ kind: 'image', name: file === shots[0] ? t('最初の手の画面') : t('最後の手の画面'), mediaType: 'image/jpeg', data: fs.readFileSync(abs).toString('base64') });
    }
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'steps', 'expected', 'actual'],
      properties: {
        title: { type: 'string' },
        steps: { type: 'array', items: { type: 'string' } },
        expected: { type: 'string' },
        actual: { type: 'string' },
      },
    } as const;
    const res = await ai.structured({
      system: systemPrompt('report', ai.model, p.root),
      text: JSON.stringify({ steps: report.steps.map(({ shot: _s, id: _i, ...r }) => r), console: report.console.slice(-20), requests: report.requests.slice(-20), baseUrl: report.baseUrl, account: report.accountLabel, device: report.device }),
      attachments,
      schema,
      maxTokens: 1500,
    });
    if (res.refused) throw new Error(t('AI が報告を返しませんでした'));
    const parsed = JSON.parse(res.text) as { title?: unknown; steps?: unknown; expected?: unknown; actual?: unknown };
    return {
      title: typeof parsed.title === 'string' ? parsed.title : report.title,
      steps: Array.isArray(parsed.steps) ? parsed.steps.filter((x): x is string => typeof x === 'string') : [],
      expected: typeof parsed.expected === 'string' ? parsed.expected : '',
      actual: typeof parsed.actual === 'string' ? parsed.actual : '',
    };
  });
  // issue を書く画面を開く（GitHub / GitLab）。URL に入り切らない長さなら本文を clipboard に入れて題だけで開く。
  // その場で作らない（報告には URL・console・通信の失敗が入るので、公開する前に人が書く画面で読み直す）
  ipcMain.handle('browser:report:issue', async (_e, input: { title: string; body: string }): Promise<{ opened: boolean; copied: boolean; reason?: string }> => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const remote = await gitIssueRemoteUrl(p.root).catch(() => null);
    const title = String(input?.title ?? '').trim() || t('不具合');
    const body = String(input?.body ?? '');
    const kind = remote ? await forgeKindOf(remote) : null;
    const full = remote ? issueUrl(remote, title, body, kind) : null;
    if (!full) return { opened: false, copied: false, reason: remote ? t('GitHub / GitLab 以外のリモートです') : t('リモートがありません') };
    if (full.length <= 7000) {
      await shell.openExternal(full);
      return { opened: true, copied: false };
    }
    clipboard.writeText(body);
    const short = issueUrl(remote!, title, t('（本文はクリップボードに入っています。貼り付けてください）'), kind);
    if (short) await shell.openExternal(short);
    return { opened: Boolean(short), copied: true };
  });
  // git タブの「Issue」
  ipcMain.handle('git:issue', async (_e, input: { title: string; body: string }): Promise<IssueOpened> =>
    createIssueAndOpen(needProject(), String(input?.title ?? ''), String(input?.body ?? '')),
  );
  // 「Issue」に重ねてから写し終えるまで、焦点のあるページに焦点が外れたことを伝えない（開いていたメニューが閉じて写しに残らないため。#1664）
  const issueHold = new FocusHold();
  ipcMain.on('issue:hold', (_e, on: unknown) => {
    if (on !== true) return issueHold.stop();
    const focused = webContents.getFocusedWebContents();
    const host = (['a', 'b'] as const).map((id) => panes.host(id)).find((h) => h?.shownBounds() && focused && h.pageContents() === focused);
    // AI が動かしているタブは、動かす側が同じ設定を使っているので触らない
    issueHold.start(host && !host.drivenByAi() ? focused : null);
  });
  // 右上の「Issue」: いま見ているテスト先のページを写す（窓の写しにはページ＝native の view が写らないので、ページを別に撮る。並べ方は renderer）
  ipcMain.handle('issue:capture', async (): Promise<IssueCapture> => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const w = win;
    if (!w || w.isDestroyed()) throw new Error(t('画面を写せませんでした'));
    // スマホとつなぐ QR（箱の鍵とトークン入り）が出ていたら、写す前にそのつなぎをやめてトークンを消す（写しに残っても使えないように。#1439）
    if (mobileLink.status().state === 'pending') {
      const s = await mobileLink.remove();
      if (s.state !== 'none') throw new Error(t('スマホとつなぐ QR が出ているため、写せませんでした。設定 → スマホ で「やめる」を押してください'));
    }
    // 写すのは見えているページ（テスト先の画面）だけ。echo の窓は写さない。2 つ並べているときは並びのまま 1 枚に
    const shown: { h: BrowserHost; rect: Electron.Rectangle }[] = [];
    for (const id of ['a', 'b'] as const) {
      const h = panes.host(id);
      const rect = h?.shownBounds();
      if (h && rect) shown.push({ h, rect });
    }
    const left = Math.min(...shown.map((s) => s.rect.x));
    const top = Math.min(...shown.map((s) => s.rect.y));
    const pages: IssueCapture['pages'] = [];
    let skipped = false;
    for (const { h, rect } of shown) {
      // 認証アプリの鍵が出ているページは撮らない（そのページの所は空けたまま）
      const page = await h.screenshot().catch(() => null);
      if (page) pages.push({ shot: page, rect: { ...rect, x: rect.x - left, y: rect.y - top }, url: redactNetUrl(h.state().url) });
      else skipped = true;
    }
    let window: string | null = null;
    let width = shown.length > 0 ? Math.max(...shown.map((s) => s.rect.x + s.rect.width)) - left : 0;
    if (shown.length === 0) {
      // ページを映していないときだけ echo の窓を写す
      const shot = await w.webContents.capturePage();
      if (shot.isEmpty()) throw new Error(t('画面を写せませんでした'));
      window = shot.toDataURL();
      width = w.getContentBounds().width;
    }
    // その画面（写したタブ）で出た console のエラー・警告と失敗した通信（直近の分。多ければ新しい方から）。同じ枠の別のタブのものは混ぜない
    const now = Date.now();
    const logs = shown
      .flatMap((s) => {
        const tab = s.h.activeTabId;
        return tab ? s.h.logs(new Date(now - ISSUE_LOG_MS).toISOString(), new Date(now + 1000).toISOString()).filter((l) => l.tab === tab) : [];
      })
      .sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
    const originOf = (u: string | undefined) => {
      try {
        return u ? new URL(u).origin : '';
      } catch {
        return '';
      }
    };
    // 直前の操作（開いた URL・押したところ）。写したページと同じセッション（アカウント×端末）・同じサイト（origin）の、直近の分。
    // 同じセッションの別のサイト（別のタブで開いた共有リンクなど）は混ぜない
    const fromIso = new Date(now - ISSUE_LOG_MS).toISOString();
    const sessions = new Set(shown.map((s) => `${s.h.state().account}\u0000${s.h.state().device}`));
    const stepOrigins = new Set(shown.map((s) => originOf(s.h.state().url)).filter(Boolean));
    const history = readHistory(p.root).filter((e) => e.kind !== 'mark' && e.t >= fromIso && sessions.has(`${e.account}\u0000${e.device}`));
    const steps = reportSteps(history, fromIso, new Date(now + 1000).toISOString())
      .filter((s) => stepOrigins.has(originOf(s.url)) && (!s.moved || stepOrigins.has(originOf(s.moved))))
      .slice(-ISSUE_STEPS_MAX)
      .map((s) => ({ ...s, url: redactNetUrl(s.url), text: s.text.includes(s.url) ? s.text.replace(s.url, redactNetUrl(s.url)) : s.text, ...(s.moved ? { moved: redactNetUrl(s.moved) } : {}) }));
    const origins = new Set(shown.map((x) => originOf(x.h.state().url)).filter(Boolean));
    const remote = await gitIssueRemoteUrl(p.root).catch(() => null);
    return {
      window,
      width,
      height: shown.length > 0 ? Math.max(...shown.map((s) => s.rect.y + s.rect.height)) - top : w.getContentBounds().height,
      pages,
      skipped,
      steps,
      // console は写したページと同じ origin で出たものだけ（同じセッションの別のサイトのタブのものを混ぜない）
      console: logs.filter((l) => l.kind === 'console' && origins.has(originOf(l.url))).slice(-ISSUE_LOG_MAX),
      requests: logs.filter((l) => l.kind === 'request').slice(-ISSUE_LOG_MAX).map((l) => (l.url ? { ...l, url: redactNetUrl(l.url) } : l)),
      repo: remote ? (remoteWebUrl(remote) ?? remote) : null,
      canChooseRepo: await canChooseIssueRepo(p.root).catch(() => false),
    };
  });
  // リモートの無いテスト先で、Issue を出すリポジトリを選ぶ（#1769）
  ipcMain.handle('issue:repo:set', (_e, url: unknown): Promise<string> => chooseIssueRepo(needProject(), String(url ?? '')));
  ipcMain.handle('issue:options', async () => {
    const o = await gitIssueOptions(needProject(), undefined, forgeNetFor);
    return o && { ...o, assignees: await withAvatarData(o.assignees) };
  });
  // 書いた Issue を、テスト先の push 先のリポジトリに作る。作れなければ写しをクリップボードに入れ、題と本文の入った作成画面を開く
  ipcMain.handle('issue:submit', async (_e, input: { title: string; body: string; shorter?: string[]; png?: string | null; fields?: IssueFields }): Promise<IssueOpened> => {
    const root = needProject();
    const title = String(input?.title ?? '');
    const body = String(input?.body ?? '');
    const shorter = Array.isArray(input?.shorter) ? input.shorter.map(String) : [];
    const b64 = typeof input?.png === 'string' ? input.png.replace(/^data:image\/png;base64,/, '') : '';
    const png = b64 ? Buffer.from(b64, 'base64') : null;
    const r = await gitCreateIssue(root, { title, body, shorter, fields: input?.fields, ...(png ? { image: { png, name: t('画面の写し') } } : {}) }, undefined, undefined, forgeNetFor);
    if (r.state === 'created' && r.url) {
      await shell.openExternal(r.url);
      return { created: true, opened: true, copied: false, url: r.url, ...(r.number ? { number: r.number } : {}), masked: r.masked, ...(r.dropped ? { dropped: r.dropped } : {}) };
    }
    // 入れられたときだけ「クリップボードに入っている」と案内する
    const imageCopied = png
      ? await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]).then(() => true, () => false)
      : false;
    if (r.url) await shell.openExternal(r.url);
    return { created: false, opened: Boolean(r.url), copied: false, imageCopied, reason: r.reason, masked: r.masked, ...(r.fullBody ? { fullBody: r.fullBody } : {}) };
  });
  // 対象のページ（preload）から。送り主がこのブラウザのページのときだけ受ける
  ipcMain.on('browser:step', (e, raw: unknown, meta?: { ok?: boolean; filePath?: string; secretValue?: string; otp?: boolean; typed?: boolean; box?: { index: number; total: number }; loginScreen?: boolean; rect?: { x: number; y: number; width: number; height: number } } | null) => {
    const h = panes.ownerOf(e.sender);
    if (h) void h.recordStep(raw, e.sender, meta);
  });
  // アクセシビリティの簡易監査と、結果の要素を光らせる（右タブ「データ」）
  ipcMain.handle('browser:audit', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.audit() ?? null);
  ipcMain.handle('browser:flash', (_e, target: Record<string, unknown>, pane?: PaneId) => panes.host(paneOf(pane))?.flashTarget(target ?? {}) ?? false);
  // Cookie / ストレージを見る・書き換える（右タブ「データ」）
  ipcMain.handle('browser:storage', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.storageView() ?? null);
  ipcMain.handle('browser:cookie:set', (_e, input: { name: string; value: string | null; domain?: string; path?: string; expires?: number; httpOnly?: boolean; secure?: boolean }, pane?: PaneId) =>
    panes.host(paneOf(pane))?.setCookie({ ...input, name: String(input?.name ?? '').trim() }),
  );
  ipcMain.handle('browser:storage:set', (_e, kind: 'localStorage' | 'sessionStorage', name: string, value: string | null, pane?: PaneId) =>
    panes.host(paneOf(pane))?.setStorage(kind === 'sessionStorage' ? 'sessionStorage' : 'localStorage', String(name), value === null ? null : String(value)),
  );
  // 通信の一覧と細工（右タブ「通信」）
  ipcMain.handle('net:list', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.network() ?? []);
  ipcMain.handle('net:detail', (_e, id: string, pane?: PaneId) => panes.host(paneOf(pane))?.networkDetail(String(id)) ?? null);
  ipcMain.handle('browser:timings', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.timings() ?? []);
  ipcMain.handle('browser:memory', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.memory() ?? null);
  ipcMain.handle('net:speed', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.speed() ?? null);
  ipcMain.handle('net:clear', (_e, pane?: PaneId) => panes.host(paneOf(pane))?.clearNetwork());
  ipcMain.handle('net:release', (_e, id: string, how: 'continue' | 'fail', pane?: PaneId) => panes.host(paneOf(pane))?.releaseHeld(String(id), how === 'fail' ? 'fail' : 'continue'));
  ipcMain.handle('net:rules', () => {
    const p = currentProject();
    return p ? netBook.list(p.root) : [];
  });
  ipcMain.handle('net:rules:set', (_e, rules: unknown) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    return netBook.set(p.root, Array.isArray(rules) ? rules : []);
  });
  // 条件のふり（⋯ のメニューと同じ）
  ipcMain.handle('browser:conditions', (_e, patch: Partial<Conditions>, pane?: PaneId) => panes.host(paneOf(pane))?.setConditions(patch ?? {}));
  // テストデータ投入（⋯ のメニューと同じ。CLI・通し確認から呼べるように）
  ipcMain.handle('browser:fill', (_e, flavor: DataFlavor, onlyEmpty?: boolean, pane?: PaneId) =>
    panes.host(paneOf(pane))?.fillForm((['normal', 'edge', 'broken'] as const).includes(flavor) ? flavor : 'normal', onlyEmpty !== false) ?? 0,
  );
  // 前回の写しとの違いを見比べる（前回・いま・違う所）
  // 「要素を見る」の道具: 枠の頭から出す／しまう。ページの中で閉じたも受ける
  ipcMain.handle('browser:verify', (_e, kind: VerifyKind | null, pane?: PaneId) => panes.host(paneOf(pane))?.setVerify(VERIFY_KINDS.find((v) => v === kind) ?? null));
  // ページに焦点があるときの ⌘D（ページが使わなかったときだけ preload が送ってくる）
  // preload は本物のキー（isTrusted）だけを送る。足すのはその知らせを送ったページの枠の、見えているタブ
  ipcMain.on('browser:bookmark-key', (e) => {
    const host = panes.ownerOf(e.sender);
    const sp = host ? panes.paneOf(host) : null;
    if (sp) addShownFavorite?.(paneIdOf(sp));
  });
  // ページに焦点があるときの ⇧⌘S（⌘D と同じく、ページが使わなかった本物のキーだけ）。見えているタブからだけ受ける
  ipcMain.on('browser:issue-key', (e) => {
    const host = panes.ownerOf(e.sender);
    if (host?.shownBounds() && host.pageContents() === e.sender) sendMenuAction({ type: 'write-issue' });
  });
  ipcMain.on('browser:login-screen', (e, shown: unknown) => {
    panes.ownerOf(e.sender)?.loginScreenFromPage(e.sender, shown);
  });
  // 人が送ったログインのフォーム（ユーザー名・パスワード）。origin は送ってきたフレームの URL で見る
  ipcMain.on('browser:login-submit', (e, payload: unknown) => {
    panes.ownerOf(e.sender)?.loginSubmitFromPage(e.sender, payload, e.senderFrame?.url);
  });
  ipcMain.on('browser:verify', (e, state: { kind?: unknown }) => {
    panes.ownerOf(e.sender)?.verifyFromPage(state?.kind);
  });
  ipcMain.handle('browser:tabIcon', (_e, id: string) => {
    for (const host of panes.allHosts()) {
      const icon = host.tabIcon(String(id));
      if (icon) return icon;
    }
    return null;
  });
  ipcMain.handle('browser:tab', (_e, id: string, pane?: PaneId) => panes.pane(paneOf(pane))?.activateTab(String(id)));
  ipcMain.handle('browser:tabKey', (_e, key: { type?: unknown; n?: unknown; delta?: unknown }, pane?: PaneId) => {
    const sp = panes.pane(paneOf(pane));
    if (!sp) return;
    if (key?.type === 'nth' && Number.isInteger(key.n) && Number(key.n) >= 1 && Number(key.n) <= 9) sp.selectTab(Number(key.n));
    else if (key?.type === 'step' && (key.delta === 1 || key.delta === -1)) sp.nextTab(key.delta);
  });
  ipcMain.handle('browser:tabClose', (_e, id: string, pane?: PaneId) => panes.pane(paneOf(pane))?.closeTab(String(id)));
  ipcMain.handle('browser:sessionMove', (_e, tabId: string, target: string | null, after: boolean, pane?: PaneId) => panes.pane(paneOf(pane))?.moveSession(String(tabId), target === null ? null : String(target), Boolean(after)) ?? false);
  ipcMain.handle('browser:tabMove', (_e, id: string, target: string | null, after: boolean, pane?: PaneId) => panes.pane(paneOf(pane))?.moveTab(String(id), target === null ? null : String(target), Boolean(after)) ?? false);
  ipcMain.handle('browser:tabNew', (_e, pane?: PaneId) => {
    track('browser_tab_opened', { how: 'new' });
    return panes.pane(paneOf(pane))?.newTab();
  });
  // 左の欄の節の ＋: そのセッション（アカウント×端末、または新しいセッションの番号）に新しいタブ（無ければ作る）
  ipcMain.handle('browser:tabOpen', async (_e, input: { account?: string; device?: string; fresh?: number; common?: boolean; url?: string }, pane?: PaneId) => {
    track('browser_tab_opened', { how: 'session' });
    const p = currentProject();
    const sp = panes.pane(paneOf(pane));
    if (sp && input?.common) {
      await sp.openTab(commonArgs(p, input));
      return;
    }
    if (!p || !sp) throw new Error(t('テスト先を開いていません'));
    const fresh = Number.isInteger(input?.fresh) && (input.fresh as number) > 0 ? (input.fresh as number) : undefined;
    if (fresh) {
      await sp.openTab({ ...freshArgs(p, input ?? {}), fresh });
      return;
    }
    await sp.openTab(browserArgs(p, input ?? {}));
  });
  /** そのセッション（アカウント・新しいセッションの番号・共通）に新しいタブ（無ければ作る） */
  const openTabIn = async (p: Project, sp: SessionPane, input: { account: string; device: string; fresh?: number; common?: boolean }): Promise<void> => {
    const args = input.common ? commonArgs(p, input) : input.fresh ? { ...freshArgs(p, input), fresh: input.fresh } : browserArgs(p, input);
    await sp.openTab(args);
  };
  // 新しいセッションの節の名前を書いたとき: その名前でアカウントを足して、いまのログイン状態をそのアカウントとして保存する
  ipcMain.handle('browser:sessionRegister', async (_e, fresh: number, device: string, label: string, pane?: PaneId) => {
    const p = currentProject();
    const sp = panes.pane(paneOf(pane));
    const name = String(label ?? '').trim();
    if (!p || !sp || !Number.isInteger(fresh) || !isDevice(device) || !name) return p ? listAccounts(p) : [];
    const config = p.readProjectConfig();
    const taken = new Set([DEFAULT_ACCOUNT, ...config.accounts.map((a) => a.id)]);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    let id = slug;
    for (let n = config.accounts.length + 1; !id || taken.has(id); n++) id = `acct-${n}`;
    const account = Account.parse({ id, label: name });
    // 残した新しいアカウント（タブが無く閉じている）は、前のログイン状態で開いてからアカウントにする
    if (!sp.sessions().some((s) => s.fresh === fresh && s.device === device && s.root === p.root)) await sp.open({ ...freshArgs(p, { device }), fresh });
    p.writeConfig({ ...config, accounts: [...config.accounts, account] });
    if (!(await sp.saveAs(identityKey({ account: '', device, fresh, root: p.root }), account.id, sessionPathFor(p, account.id)))) {
      // 保存できなかった（セッションが閉じていた等）→ 足したアカウントも戻す
      const now = p.readProjectConfig();
      p.writeConfig({ ...now, accounts: now.accounts.filter((a) => a.id !== account.id) });
      throw new Error(t('ログイン状態を保存できませんでした'));
    }
    return listAccounts(p);
  });
  // 新しいセッションの節の右クリック: いまのログイン状態で、あるアカウントの保存を置き換える
  const freshItems = (p: Project, sp: SessionPane, fresh: number, device: Device): MenuItemConstructorOptions[] => {
    const report = (e: unknown) => win?.webContents.send('run:event', { type: 'log', message: String(e instanceof Error ? e.message : e) });
    const key = identityKey({ account: '', device, fresh, root: p.root });
    return listAccounts(p).map((a) => ({
      label: a.saved ? t('{account}の保存を置き換える', { account: a.label }) : t('{account}として保存', { account: a.label }),
      click: () =>
        void (async () => {
          // 残した新しいアカウント（タブが無く閉じている）は、前のログイン状態で開いてから
          if (!sp.sessions().some((s) => s.fresh === fresh && s.device === device && s.root === p.root)) await sp.open({ ...freshArgs(p, { device }), fresh });
          if (!(await sp.saveAs(key, a.id, sessionPathFor(p, a.id)))) throw new Error(t('ログイン状態を保存できませんでした'));
        })().catch(report),
    }));
  };
  // 新しいアカウントの節の右クリック: 保存したログインで自動ログインするかの入切と、アカウントごと消す（ログイン状態・保存したログイン・キーチェーンの値）
  const freshAccountItems = (sp: SessionPane, fresh: number, device: Device): MenuItemConstructorOptions[] => {
    const report = (e: unknown) => win?.webContents.send('run:event', { type: 'log', message: String(e instanceof Error ? e.message : e) });
    const stash = sp.freshStash(fresh, device);
    const has = Boolean(stash && (readSavedLogin(stash) || passkeysOf(stash).length > 0));
    const auto = stash ? loginAutoOf(stash) : false;
    return [
      ...(has && stash ? [{ label: t('保存したログインで自動ログインする'), type: 'checkbox' as const, checked: auto, click: () => setLoginAuto(stash, !auto) }] : []),
      { label: t('このブラウザを消す'), click: () => void sp.forgetFresh(fresh, device).catch(report) },
    ];
  };
  // 共通のセッションの節の右クリック: ログイン状態を消す（閉じて書き戻してから、保存ごと消す。共通のセッション自体は残る）
  const commonItems = (sp: SessionPane, device: Device): MenuItemConstructorOptions[] => {
    const report = (e: unknown) => win?.webContents.send('run:event', { type: 'log', message: String(e instanceof Error ? e.message : e) });
    return [
      {
        label: t('共通のブラウザのログイン状態を消す'),
        click: () =>
          void (async () => {
            const file = commonSessionPath(commonBase());
            await withSessionState(file, async () => {
              invalidateSessionState(file);
              for (const h of sessionHostsForSync(file, panes.everyHost())) await h.closeForSessionSync();
              fs.rmSync(file, { force: true });
              fs.rmSync(file.replace(/\.json$/, '.meta.json'), { force: true });
            });
            // 最後のセッションだった → 対象の URL で開き直す（閉じて遷移図へ戻るのは人の「閉じる」だけ）
            const p = currentProject();
            if (!sp.isOpen && p) await sp.open(browserArgs(p, {}));
          })().catch(report),
      },
    ];
  };
  // 左の欄の右クリック: そのセッション（空いた所なら見えているセッション）に新しいタブ・新しいセッション。タブならお気に入りに、共通の節ならログイン状態を消す
  ipcMain.handle('browser:sideMenu', (_e, at: { x: number; y: number }, target: { account: string; device: string; fresh?: number; common?: boolean; tabId?: string } | null, pane?: PaneId) => {
    const p = currentProject();
    const sp = panes.pane(paneOf(pane));
    if (!p || !win || !sp) return;
    const report = (e: unknown) => win?.webContents.send('run:event', { type: 'log', message: String(e instanceof Error ? e.message : e) });
    const ident = target && isDevice(target.device) ? { ...target, device: target.device } : sp.identity;
    const device = ident?.device ?? p.readConfig().devices[0] ?? 'pc';
    const items: MenuItemConstructorOptions[] = [];
    const tabId = typeof target?.tabId === 'string' ? target.tabId : undefined;
    if (tabId) {
      const info = sp.tabInfo(tabId);
      items.push({ label: t('お気に入りに'), enabled: Boolean(info && /^https?:/.test(info.url)), click: () => void addFavoriteFrom(pane, tabId).catch(report) }, { type: 'separator' });
    }
    if (ident) items.push({ label: t('新しいタブ'), click: () => (target ? void openTabIn(p, sp, ident).then(showBrowser, report) : (sp.newTab(), showBrowser())) });
    items.push({ label: t('新しいブラウザ'), click: () => void sp.openFresh(freshArgs(p, { device })).then(showBrowser, report) });
    // 消すは共通の節を右クリックしたときだけ（空いた所・タブでは出さない）
    if (target?.common && !tabId) items.push({ type: 'separator' }, ...commonItems(sp, device));
    // 節の名前を打ち込ませる（左の欄の見出しをクリックしたのと同じ）
    const askName = (fresh?: number) => win?.webContents.send('browser:sessionName', { account: fresh ? '' : target?.account ?? '', device, ...(fresh ? { fresh } : {}), pane: paneOf(pane) });
    if (target?.fresh && Number.isInteger(target.fresh) && !tabId) {
      const fresh = target.fresh;
      items.push({ type: 'separator' }, { label: t('名前を付けてアカウントとして保存'), click: () => askName(fresh) });
      const more = freshItems(p, sp, fresh, device);
      if (more.length > 0) items.push({ type: 'separator' }, ...more);
      items.push({ type: 'separator' }, ...freshAccountItems(sp, fresh, device));
    } else if (target && !target.common && !tabId && target.account && (target.account === DEFAULT_ACCOUNT || p.readConfig().accounts.some((a) => a.id === target.account))) {
      // 一度名前を付けた（アカウントの）ブラウザと既定のブラウザ: 名前を変えられる（既定の名前は defaultAccountLabel に入る）
      items.push({ type: 'separator' }, { label: t('名前を変える'), click: () => askName() });
    }
    Menu.buildFromTemplate(items).popup({ window: win, ...menuAt(at) });
  });
  // パスキーを作る・使う前の人の確認（Touch ID / Mac のパスワード）と、終わり。送り主のページのホストで rpId を確かめる
  ipcMain.handle('browser:passkeyBegin', (e, kind: string, rpId: string, allow: unknown, options: unknown) =>
    panes.ownerOf(e.sender)?.beginPasskey(e.sender, kind === 'create' ? 'create' : kind === 'offer' ? 'offer' : 'get', String(rpId), Array.isArray(allow) ? allow.map(String) : [], options) ?? {
      mode: 'error',
      error: 'NotAllowedError',
      message: t('ページが見つかりません'),
    },
  );
  ipcMain.on('browser:passkeyEnd', (e) => panes.ownerOf(e.sender)?.endPasskey(e.sender));
  // ページが頼みを取り消した（AbortSignal）
  ipcMain.on('browser:passkeyCancel', (e) => panes.ownerOf(e.sender)?.cancelPasskey(e.sender));
  // 枠の中の QR の画面の「やめる」「この PC に作る」
  ipcMain.handle('browser:passkeyChoice', (_e, choice: string, pane?: PaneId) => {
    const host = panes.host(paneOf(pane));
    if (choice === 'echo') host?.usePasskeyOnPc();
    else host?.cancelPasskey();
  });
  ipcMain.handle('browser:passkey:delete', (_e, id: string, pane?: PaneId) => panes.host(paneOf(pane))?.deletePasskey(String(id)));
  ipcMain.on('browser:seed', (e, origin: string) => {
    // 送り主のフレームの origin と同じときだけ渡す（別の origin のログイン状態を取らせない）
    if (e.senderFrame?.origin !== String(origin)) {
      e.returnValue = null;
      return;
    }
    e.returnValue = panes.ownerOf(e.sender)?.seedFor(String(origin)) ?? null;
  });
  // 左の欄のブランチと枠の頭の ⋯ は native のメニュー（ページの上に DOM を重ねられない）
  ipcMain.handle('browser:menu', async (_e, which: 'more' | 'fill' | 'panes' | 'speed' | 'memory' | 'timing', at: { x: number; y: number }, pane?: PaneId) => {
    const p = currentProject();
    const host = panes.host(paneOf(pane));
    if (!p || !win || !host) return;
    const state = host.state();
    const items: MenuItemConstructorOptions[] = [];
    const report = (e: unknown) => win?.webContents.send('run:event', { type: 'log', message: String(e instanceof Error ? e.message : e) });
    const deviceLabel = (d: string) => (d === 'pc' ? 'PC' : d);
    if (which === 'speed') {
      // 全体の回線の速さ（枠の下の速さ）。開いている全セッションに当て、後から開くセッションにも引き継ぐ。読み直さない
      const setThrottle = (id: string | undefined) => {
        throttle = id;
        for (const h of panes.allHosts()) void h.setConditions({ network: id }).catch(report);
      };
      items.push(
        { label: t('通常'), type: 'radio', checked: !throttle, click: () => setThrottle(undefined) },
        ...NETWORK_PRESETS.map((n): MenuItemConstructorOptions => ({
          label: n.offline ? n.label : t('{name}（{speed}・遅れ {latency} ms）', { name: n.label, speed: n.downKbps >= 1000 ? `${n.downKbps / 1000} Mbps` : `${n.downKbps} kbps`, latency: n.latencyMs }),
          type: 'radio',
          checked: throttle === n.id,
          click: () => setThrottle(n.id),
        })),
      );
    } else if (which === 'memory') {
      // 見えているタブのメモリ（枠の下のメモリ）
      const m = await host.memory();
      const info = (label: string): MenuItemConstructorOptions => ({ label, enabled: false });
      const num = (n: number) => n.toLocaleString(localeOf());
      if (m?.process !== undefined) items.push(info(t('このタブ {size}', { size: formatBytes(m.process) })));
      if (m?.heapUsed !== undefined) items.push(info(t('JS ヒープ {used} / {total}', { used: formatBytes(m.heapUsed), total: formatBytes(m.heapTotal ?? 0) })));
      if (m?.nodes !== undefined) items.push(info(t('DOM ノード {n}', { n: num(m.nodes) })), info(t('イベントリスナー {n}', { n: num(m.listeners ?? 0) })), info(t('文書 {n}', { n: num(m.documents ?? 0) })));
    } else if (which === 'timing') {
      // 操作の時間計測（枠の下の時間）。新しい順
      const list = host.timings();
      const now = Date.now();
      if (list[0]?.running) items.push({ label: t('止める'), click: () => host.stopTiming() }, { type: 'separator' });
      for (const tm of list) {
        const label = tm.label.length > 40 ? `${tm.label.slice(0, 40)}…` : tm.label;
        const first = tm.firstByte !== undefined ? t('最初の応答 {time}・', { time: formatDuration(tm.firstByte - tm.start) }) : '';
        items.push({ label: `${formatDuration(timingMs(tm, now))}${tm.running ? '…' : ''}  ${label}${t('（{first}通信 {n}）', { first, n: tm.requests })}`, enabled: false });
      }
      if (list.length > 0) items.push({ type: 'separator' }, { label: t('消す'), click: () => host.clearTimings() });
      else items.push({ label: t('まだ測っていません'), enabled: false });
    } else if (which === 'fill') {
      // テストデータ投入（枠の下の「入力」）
      const fill = (flavor: DataFlavor, onlyEmpty: boolean) =>
        void host
          .fillForm(flavor, onlyEmpty)
          .then((n) => win?.webContents.send('browser:notice', n > 0 ? t('{n} 個の入力欄に入れました', { n }) : t('入れられる入力欄がありません')))
          .catch(report);
      if (state.open) {
        items.push(
          { label: t('正常な値'), click: () => fill('normal', true) },
          { label: t('境界の値'), click: () => fill('edge', true) },
          { label: t('壊れた値'), click: () => fill('broken', true) },
          { type: 'separator' },
          { label: t('入っている欄も上書きする'), click: () => fill('normal', false) },
        );
      }
    } else if (which === 'panes') {
      // 並べる（枠の下の「並べる」）: 右に 2 つ目を、別のアカウント（同じ端末）か別の端末（同じアカウント）で
      if (panes.split) {
        items.push({ label: t('入力の同期'), type: 'checkbox', checked: panes.sync, click: () => panes.setSync(!panes.sync) }, { type: 'separator' }, { label: t('並べるのをやめる'), click: () => void panes.closeB() });
      } else if (panes.a.has(host)) {
        items.push({ label: t('アカウント'), enabled: false });
        for (const a of listAccounts(p)) {
          items.push({ label: a.saved || a.implicit ? a.label : t('{account}（未ログイン）', { account: a.label }), enabled: a.id !== state.account, click: () => void panes.openB(browserArgs(p, { account: a.id, device: state.device })).catch(report) });
        }
        items.push({ type: 'separator' }, { label: t('端末'), enabled: false });
        for (const d of p.readConfig().devices) {
          items.push({ label: deviceLabel(d), enabled: d !== state.device, click: () => void panes.openB(browserArgs(p, { account: state.account, device: d })).catch(report) });
        }
      }
    } else {
      // ⋯ はブラウザとしての操作だけ（検証の道具は枠の下の列）
      items.push(
        { label: t('新しいタブ'), click: () => host.newTab() },
        { label: t('お気に入りに足す'), enabled: /^https?:/.test(state.url), click: () => void addFavoriteFrom(pane).catch(report) },
        { label: t('開発者ツール'), click: () => host.openDevTools() },
        // ログイン・認証アプリのコード・アカウントは右の欄の「認証」（テスト先を開いていないときもここから開ける）
        { label: t('認証'), click: () => sendMenuAction({ type: 'open-auth' }) },
        { label: t('別のウィンドウで開く'), enabled: /^https?:/.test(state.url), click: () => void shell.openExternal(state.url) },
        { type: 'separator' },
        {
          label: panes.a.has(host) ? t('閉じる') : t('並べるのをやめる'),
          click: () => {
            // 人が閉じたときだけテストの一覧へ（プロジェクトやブランチの切り替えで閉じたときは開き直す）
            const isA = panes.a.has(host);
            if (isA) win?.webContents.send('browser:mode', 'tests');
            void (isA ? panes.closeAll({ forget: true }) : panes.closeB());
          },
        },
      );
    }
    if (items.length === 0) return;
    Menu.buildFromTemplate(items).popup({ window: win, ...menuAt(at) });
  });

  ipcMain.handle('accounts:add', (_e, input: { id: string; label: string; note?: string }) =>
    withProject(null, (p) => {
      addAccount(p, input);
      return listAccounts(p);
    }),
  );
  ipcMain.handle('accounts:update', (_e, input: { id: string; label: string; note?: string }) =>
    withProject(null, (p) => {
      updateAccount(p, input);
      return listAccounts(p);
    }),
  );
  ipcMain.handle('accounts:remove', (_e, accountId: string) =>
    withProject(null, (p) => {
      removeAccount(p, accountId, sessionPathFor(p, accountId));
      return listAccounts(p);
    }),
  );

  // Windows / Linux はヘッダー左端の ☰ から、アプリメニューを renderer が自前で描いて開く（Zed と同じ）。
  // ネイティブの popup は Windows で開かなかったので使わない。押された項目は id（並びの番号の列）で戻ってくる
  ipcMain.handle('menu:get', () => {
    const menu = Menu.getApplicationMenu();
    return menu ? serializeMenu(menu, '') : [];
  });
  ipcMain.handle('menu:click', (_e, id: string) => {
    let item: MenuItem | undefined;
    let items = Menu.getApplicationMenu()?.items;
    for (const i of id.split('.').map(Number)) {
      item = items?.[i];
      items = item?.submenu?.items;
    }
    if (item && item.enabled && win) item.click(undefined, win, win.webContents);
  });

  // 対象 URL をこの PC の既定のブラウザで開く。URL は renderer から受け取らず、設定から読む
  ipcMain.handle('project:openTarget', () =>
    withProject(undefined, (p) => {
      const url = p.readConfig().baseUrl;
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }),
  );

  // ---- ファイル（右タブ「ファイル」）----
  // files/ = upload が上げる資産（git で持ち運ぶ）。受け取ったファイル = アプリの中のブラウザでダウンロードしたもの（この PC だけ）。
  // どちらも置き場の外は指させない。受け取ったファイルは対象サービスが返したものなので、開かずに echo の中で見せる
  type FileArea = 'files' | 'received';
  const areaDir = (p: Project, area: FileArea) => (area === 'files' ? p.filesDir : receivedDir(p));
  const areaFile = (p: Project, area: FileArea, rel: string) => {
    const abs = fileIn(areaDir(p, area), rel);
    if (!abs) throw new Error(t('ファイルが見つかりません（消されたか、名前が変わりました）'));
    return abs;
  };
  ipcMain.handle('files:list', () =>
    withProject({ files: [], received: [], missing: [], notPulled: [] }, (p) => {
      const uses = fileUses(p);
      const files = listFilesIn(p.filesDir, { hideTags: true });
      return {
        files: files.map((f) => ({ ...f, uses: uses.get(f.rel) ?? [] })),
        // 名札（files/*.dvc）だけで、本体をまだ置き場から取っていないもの（実行の前に取る）
        notPulled: listFileTags(p.filesDir)
          .filter((tag) => !files.some((f) => f.rel === tag.rel))
          .map((tag) => ({ rel: tag.rel, bytes: tag.size, uses: uses.get(tag.rel) ?? [] })),
        received: listFilesIn(receivedDir(p)),
        missing: [...uses.keys()].filter((rel) => !fileOrTagIn(p.filesDir, rel)).map((rel) => ({ rel, uses: uses.get(rel) ?? [] })),
      };
    }),
  );
  ipcMain.handle('files:view', (_e, area: FileArea, rel: string) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    return viewFile(areaFile(p, area, rel));
  });
  // 足す: paths（画面に落としたファイル）か、無ければ選ぶダイアログ。足した rel を返す
  ipcMain.handle('files:add', async (_e, paths?: string[]) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    let picked = Array.isArray(paths) ? paths.filter((x) => typeof x === 'string' && x) : [];
    if (picked.length === 0) {
      const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
      if (r.canceled) return [];
      picked = r.filePaths;
    }
    return picked.map((src) => importFileInto(p.filesDir, src));
  });
  // テストが使っているのに files/ に無いファイルを、選んだファイルで置く（その名前で写す）
  ipcMain.handle('files:place', async (_e, rel: string) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const base = path.resolve(p.filesDir);
    if (!path.resolve(base, rel).startsWith(base + path.sep)) throw new Error(t('files/ の外は指せません: {path}', { path: rel }));
    const r = await dialog.showOpenDialog({ properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return false;
    // CLI の files place と同じ。リンクをたどって files/ の外を上書きしない
    placeFileInto(p.filesDir, rel, r.filePaths[0]);
    return true;
  });
  ipcMain.handle('files:rename', (_e, rel: string, name: string) =>
    withProject(null, (p) => renameProjectFile(p, rel, name)),
  );
  // 消すはゴミ箱へ（戻せる）
  ipcMain.handle('files:trash', async (_e, area: FileArea, rel: string) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    // 名札つきなら名札も外す（本体だけ消すと、次の実行で置き場から取り直されて戻る）
    if (area === 'files' && readFileTag(p.filesDir, rel)) return untrackFile(p, rel, (abs) => shell.trashItem(abs));
    await shell.trashItem(areaFile(p, area, rel));
  });
  // 受け取ったファイルを files/ へ移す（テストで上げられるように）。files/ での rel を返す
  ipcMain.handle('files:keep', (_e, rel: string) =>
    withProject(null, (p) => {
      const abs = areaFile(p, 'received', rel);
      const kept = importFileInto(p.filesDir, abs);
      fs.rmSync(abs);
      return kept;
    }),
  );
  // 一覧の行をつかんだ: OS のファイルのドラッグにする（隣のページのアップロード欄・Finder へ落とせる。#1119）
  ipcMain.on('files:drag', (e, area: FileArea, rel: string) => {
    const p = currentProject();
    if (!p || (area !== 'files' && area !== 'received') || typeof rel !== 'string') return;
    try {
      e.sender.startDrag({ file: areaFile(p, area, rel), icon: nativeImage.createFromPath(appIcon).resize({ width: 32, height: 32 }) });
    } catch (err) {
      console.error('files:drag', err);
    }
  });
  ipcMain.handle('files:reveal', (_e, area?: FileArea, rel?: string) =>
    withProject(undefined, (p) => {
      if (area && rel) return shell.showItemInFolder(areaFile(p, area, rel));
      const dir = areaDir(p, area ?? 'files');
      fs.mkdirSync(dir, { recursive: true });
      openFolderSafely(dir, shell);
    }),
  );

  // ---- ブランチ（git worktree）----
  // プロジェクトが対象サービスのリポジトリの中にあるとき、他の worktree の同じ場所を
  // 「同じプロジェクトのブランチ」として並べ、切り替えられるようにする。
  // 切り替えは内部的にはそのフォルダを開くのと同じ（真実はファイル、は変わらない）
  // ---- git（右の「git」タブ）----
  // テストは対象リポジトリの中で PR で育てるので、差分の確認・ステージ・コミット・取り込み・送り出し・
  // ブランチ・履歴・PR までアプリで済ませる（core の git-sync。扱いは VS Code のソース管理と同じ）。
  // 読むだけの操作はいつでも、書き換える操作は 1 つずつ。作業ツリーを書き換える操作（pull・切り替え・
  // 捨てる・stash）は実行・記録中は断る（走っているテストのファイルが入れ替わる）
  let gitBusy = false;
  const needProject = (): string => {
    if (!projectPath) throw new Error(t('テスト先を開いていません'));
    return projectPath;
  };
  const withGit = async <T>(fn: (dir: string) => Promise<T>, opts: { touchesFiles?: boolean } = {}): Promise<T> => {
    const dir = needProject();
    if (opts.touchesFiles) {
      const refusal = fileSwapRefusal(appBusyOf({ running: controller.busy, building: jobs.busy }));
      if (refusal) throw new Error(refusal);
    }
    if (gitBusy) throw new Error(t('git の操作が終わるまで待ってください'));
    gitBusy = true;
    try {
      return await fn(dir);
    } finally {
      gitBusy = false;
    }
  };
  const rewrites = { touchesFiles: true };
  ipcMain.handle('git:status', () => (projectPath ? gitStatus(projectPath) : null));
  ipcMain.handle('git:diff', (_e, file: string, staged: boolean, context?: number) =>
    gitDiffFile(needProject(), file, { staged, context }),
  );
  ipcMain.handle('git:log', (_e, onlyProject: boolean) => gitLog(needProject(), { onlyProject, limit: 200 }));
  ipcMain.handle('git:show', (_e, sha: string) => gitShowCommit(needProject(), sha));
  ipcMain.handle('git:commitDiff', (_e, sha: string, file: string, context?: number) =>
    gitCommitFileDiff(needProject(), sha, file, { context }),
  );

  ipcMain.handle('git:stage', (_e, paths: string[]) => withGit((d) => gitStage(d, paths)));
  ipcMain.handle('git:unstage', (_e, paths: string[]) => withGit((d) => gitUnstage(d, paths)));
  ipcMain.handle('git:discard', (_e, paths: string[]) => withGit((d) => gitDiscard(d, paths), rewrites));
  ipcMain.handle('git:commit', (_e, message: string, amend: boolean) => withGit((d) => gitCommit(d, message, { amend })));
  ipcMain.handle('git:undoCommit', () => withGit(gitUndoCommit));
  // fetch のボタン・「もう一度」: 裏の取得と同じ守りつきの取得（認証の休みを解く）
  ipcMain.handle('git:fetch', async () => {
    needProject();
    // 人の「もう一度」: 前に断られた追いつきも試し直す
    autoCatchUp?.forget();
    const o = await remoteWatch.fetch({ manual: true });
    if (o?.ok === false) throw new Error(o.failure?.message ?? t('取得できませんでした'));
    return { output: '' };
  });
  ipcMain.handle('git:catchUpState', async (): Promise<CatchUpView | null> => {
    if (!projectPath) return null;
    const w = remoteWatch.current;
    const s = await catchUpState(projectPath, { fetch: w.last });
    if (!s) return null;
    return { ...s, fetchedAt: s.fetchedAt ?? w.lastOkAt, fetching: w.fetching, paused: w.paused };
  });
  // 追いつく: 早送りだけ。直前にもう一度確かめ、重なれば何もしない。実行中・組み立て中は入れ替えない
  ipcMain.handle('git:catchUp', () => withGit((d) => catchUp(d), rewrites));
  autoCatchUp = new AutoCatchUp({
    state: async () => (projectPath && tracked(projectPath) ? catchUpState(projectPath, { fetch: remoteWatch.current.last }) : null),
    busy: () => fileSwapRefusal(appBusyOf({ running: controller.busy, building: jobs.busy })) ?? (gitBusy ? 'git' : null),
    catchUp: () =>
      withGit((d) => catchUp(d, { beforeSwap: () => fileSwapRefusal(appBusyOf({ running: controller.busy, building: jobs.busy })) }), rewrites),
    onCaughtUp: () => win?.webContents.send('git:remote'),
  });
  ipcMain.handle('git:pull', (_e, rebase: boolean) => withGit((d) => gitPull(d, { rebase }), rewrites));
  ipcMain.handle('git:push', () => withGit(gitPush));
  ipcMain.handle('git:sync', () => withGit(gitSync, rewrites));
  ipcMain.handle('git:abort', () => withGit(gitAbort, rewrites));
  ipcMain.handle('git:continue', () => withGit(gitContinue, rewrites));
  // 会話のカードの「PR」: エージェントが積んだブランチの PR を作る画面を開く
  ipcMain.handle('git:openPullRequest', async (_e, branch: string) => {
    const url = await gitPullRequestUrl(needProject(), String(branch));
    if (!url) throw new Error(t('PR を作る画面が分かりません（GitHub・GitLab 以外のリモート）'));
    void shell.openExternal(url);
  });
  ipcMain.handle('git:pullRequest', (_e, message: string, branchName?: string) =>
    withGit(async (dir) => {
      const r = await gitPullRequest(dir, message, branchName);
      if (r.url) void shell.openExternal(r.url);
      return r;
    }),
  );

  ipcMain.handle('project:close', () => closeProject());
  ipcMain.handle('project:closeTarget', (_e, dir: string) => closeTargetNow(String(dir)));

  // ---- プロジェクト設定: 参照（対象サービスのソース・ドキュメント）----
  // 参照はテスト設計の根拠を「宣言された範囲だけ読む」ための読み取り専用ポインタ。
  // path は PC ごとに違い得るので、UI には解決済みパスと利用可否も返す。

  // 宣言した参照に加えて、プロジェクトが git リポジトリの中なら「このリポジトリ（自動）」が付く（core の listReferences）
  const refEntries = (p: Project) =>
    listReferences(p).map((e) => ({ ...e.ref, service: e.service, resolved: e.resolved, available: e.available, implicit: e.implicit, blocked: e.blocked }));

  ipcMain.handle('refs:list', () => withProject([] as ReturnType<typeof refEntries>, refEntries));

  // git 参照（GitHub / GitLab 等）を clone / pull する。認証はこの PC の git 設定に乗る
  ipcMain.handle('refs:sync', async (_e, refId: string) => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    const ref = project.readConfig().references.find((r) => r.id === refId);
    if (!ref) throw new Error(t('参照 "{id}" がありません', { id: refId }));
    await syncReference(ref, project.root);
    return refEntries(project);
  });

  // web 参照（Notion 等）やローカル参照を開く（ブラウザ / Finder）。参照は project.yaml に書かれた
  // 信頼できない入力なので、OS に開かせるのはただのフォルダと http(s) の URL だけ。ファイル・アプリ・
  // それらへのリンクは Finder で場所を見せるだけにする（#1367）
  ipcMain.handle('refs:open', (_e, refId: string) =>
    withProject(undefined, (p) => {
      const entry = refEntries(p).find((r) => r.id === refId);
      if (!entry) throw new Error(t('参照 "{id}" がありません', { id: refId }));
      if (entry.resolved && openFolderSafely(entry.resolved, shell)) return;
      if (!entry.url) return;
      if (!isWebUrl(entry.url)) throw new Error(t('http / https の URL だけ開けます'));
      void shell.openExternal(entry.url);
    }),
  );

  ipcMain.handle('refs:save', (_e, references: unknown) =>
    withProject(null, (p) => {
      const config = p.readProjectConfig();
      p.writeConfig({ ...config, references: Reference.array().parse(references) });
      return refEntries(p);
    }),
  );

  // フォルダ選択ダイアログ。プロジェクトからの相対パスを返す
  // （資産をフォルダごと渡しても、隣に対象リポジトリを置けば相対関係が保てる）。
  ipcMain.handle('refs:pickDir', async () => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    const r = await dialog.showOpenDialog({
      title: t('参照するフォルダを選ぶ（対象サービスのソースやドキュメント）'),
      properties: ['openDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    // 人が OS のダイアログで選んだフォルダは、リポジトリの外でも参照として読んでよい（#1368）
    allowRefDir(r.filePaths[0]);
    return path.relative(project.root, r.filePaths[0]);
  });

  // project.yaml に書かれただけのリポジトリの外のフォルダを、人が設定の「許可」で読めるようにする（#1368）。
  // 会話の AI の道具からは呼べない（許可は人だけ）
  ipcMain.handle('refs:allow', (_e, refId: string) =>
    withProject(null, (p) => {
      const entry = listReferences(p).find((e) => e.ref.id === refId);
      if (!entry) throw new Error(t('参照 "{id}" がありません', { id: refId }));
      if (entry.blocked !== 'needs-allow' || !entry.resolved) throw new Error(t('参照 "{id}" は許可できません', { id: refId }));
      if (!allowRefDir(entry.resolved)) throw new Error(t('参照 "{id}" は許可できません', { id: refId }));
      return refEntries(p);
    }),
  );

  // ---- 接続（private なサービスへの認証）----
  /** 接続の一覧。変えたあとにも読み直すので、開いているはじめるページにもここで知らせる */
  const connectionStatuses = async () => {
    const list = await allConnectionStatuses();
    tellSetupPages(list);
    return list;
  };
  // トークンは OS キーチェーン。renderer には状態と結果の文字列だけを返し、値は渡さない。
  ipcMain.handle('connections:status', () => connectionStatuses());
  ipcMain.handle('connections:set', (_e, service: ConnectionService, value: string) => {
    setConnectionToken(service, String(value ?? '').trim());
    return connectionStatuses();
  });
  ipcMain.handle('connections:test', (_e, service: ConnectionService) => testConnection(service));
  ipcMain.handle('connections:rm', (_e, service: ConnectionService) => {
    clearConnectionToken(service);
    return connectionStatuses();
  });

  ipcMain.handle('connections:googleSignIn', async () => {
    await signInGoogleDrive({ openExternal: (url) => shell.openExternal(url) });
    // ブラウザの裏に隠れたままにしない
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    return connectionStatuses();
  });
  // コードは画面に出し、入れるページは既定のブラウザで開く
  ipcMain.handle('connections:githubSignIn', async (e) => {
    const token = await signInGithub({
      show: async (code) => {
        if (!e.sender.isDestroyed()) e.sender.send('connections:githubCode', code);
        await shell.openExternal(GITHUB_DEVICE_PAGE);
      },
    });
    setConnectionToken('github', token);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    return connectionStatuses();
  });
  ipcMain.handle('connections:githubCancel', () => cancelGithubSignIn());
  ipcMain.handle('connections:googleCancel', () => cancelGoogleSignIn());
  ipcMain.handle('connections:googleSignOut', async () => {
    const { revoked } = await signOutGoogleDrive();
    if (!revoked) throw new Error(t('この PC からはログアウトしましたが、Google 側の取り消しに失敗しました。Google アカウントの設定から echo のアクセスを外してください'));
    return connectionStatuses();
  });

  // ---- プロジェクト設定: シークレットの登録状況 ----
  // テスト資産の valueFrom に出てくる参照名を集め、それぞれがこの PC の
  // キーチェーン（または環境変数）に登録済みかを返す。**値は決して返さない。**
  ipcMain.handle('secrets:status', () =>
    withProject({ keyring: keyringAvailable(), secrets: [] as SecretRow[] }, (p) => ({ keyring: keyringAvailable(), secrets: listSecrets(p) })),
  );
  // 右タブ「テストの材料」のシークレット。値は renderer から受け取ってキーチェーンに入れるだけで、返さない
  ipcMain.handle('secrets:set', (_e, name: string, value: string, pages?: string[]) =>
    withProject(undefined, (p) => {
      registerSecret(p, name, value);
      if (Array.isArray(pages)) setSecretPages(name, pages.map(String));
    }),
  );
  // 使えるページ（origin）を置き換える。秘密はここに無いページには入らない
  ipcMain.handle('secrets:pages', (_e, name: string, pages: string[]) => setSecretPages(String(name), Array.isArray(pages) ? pages.map(String) : []));
  ipcMain.handle('secrets:rename', (_e, from: string, to: string) => withProject(undefined, (p) => renameSecret(p, from, to)));
  ipcMain.handle('secrets:forget', (_e, name: string) => withProject(undefined, (p) => forgetSecret(p, name)));
  // 結果の保存先（project.yaml の results と、この PC の鍵）。鍵は画面へ返さない。つなぐのは人が見ている場所だけ（connectResults が照合する）
  const resultsView = async (): Promise<ResultsView> => {
    const s = withProject({ state: 'none', photos: true } as ResultsStatus, (p) => resultsStatus(p));
    const w = await workspaces.status();
    return { ...s, ...(s.place ? { where: resultPlaceText(s.place) } : {}), signedIn: w.signedIn, workspaces: w.items.map(({ id, name }) => ({ id, name })) };
  };
  ipcMain.handle('results:status', resultsView);
  ipcMain.handle('results:connect', async (_e, rawPlace: unknown, rawKey: unknown, photos: unknown) => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    const key = parseResultKey(rawKey);
    await connectResults(p, parseResultPlace(rawPlace), key, {
      photos: photos !== false,
      echo: { server: process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL, token: () => auth.accessToken() },
      fetch: (url, init) => net.fetch(url, init as RequestInit),
    });
    return resultsView();
  });
  ipcMain.handle('results:photos', (_e, on: unknown) => {
    withProject(undefined, (p) => setResultPhotos(p, on === true, { byPerson: true }));
    return resultsView();
  });
  ipcMain.handle('results:disconnect', () => {
    withProject(undefined, (p) => disconnectResults(p));
    return resultsView();
  });
  ipcMain.handle('results:clear', () => {
    withProject(undefined, (p) => clearResultPlace(p));
    return resultsView();
  });
  // 受信口（project.yaml の inboxes。expectMessage が読む）。パスワード・トークンはシークレットの参照名だけを書く
  ipcMain.handle('inboxes:list', () =>
    withProject([] as Array<Inbox & { secret?: { name: string; source: string | null }; connection?: ReturnType<typeof mailConnection> }>, (p) =>
      (p.readConfig().inboxes ?? []).map((b) => {
        const name = inboxSecretName(b);
        return { ...b, ...(name ? { secret: { name, source: hasSecret(name) } } : {}), ...(connectableInbox(b) ? { connection: mailConnection(b, p.root) } : {}) };
      }),
    ),
  );
  // Saving shared/project settings never grants permission to send a secret.
  // The existing secret permission UI displays the secret name and destination explicitly.
  ipcMain.handle('inboxes:save', (_e, raw: unknown, was?: string) => withProject(undefined, (p) => saveInbox(p, raw, was)));
  ipcMain.handle('inboxes:remove', (_e, id: string) => withProject(undefined, (p) => removeInbox(p, id)));
  // 試す: つながるかと、この 1 日に届いた新しいもの 5 件（件名・宛先・時刻だけ。本文は返さない。有料のメールは件名も伏せる）
  // 有料のメールで使えない理由（未接続・契約・準備中・サインイン）は reason で返し、空の受信箱と見分けられるようにする
  ipcMain.handle('inboxes:try', async (_e, id: string) => {
    const p = currentProject();
    const inbox = p?.readConfig().inboxes?.find((b) => b.id === id);
    if (!inbox) throw new Error(t('受信口「{id}」がありません', { id }));
    if (connectableInbox(inbox) && mailConnection(inbox, p!.root).status !== 'connected') return { ok: false as const, reason: 'not_connected' as const, message: '' };
    try {
      const got = await readInbox(inbox, new Date(Date.now() - 24 * 3600_000), 20, { projectRoot: p!.root });
      return { ok: true as const, items: got.slice(0, 5).map((m) => { const { excerpt: _excerpt, ...preview } = inboxPreview(m, inbox); return preview; }), more: got.length > 5 };
    } catch (e) {
      if (connectableInbox(inbox)) return mailFailure(e);
      throw e;
    }
  });
  // 有料のメール（Gmail / Microsoft）を画面だけで接続する。許可するのは人がこの画面で確かめたサイトだけ
  // 理由（reason）を返して画面が状態として出す。メールの中身・サーバーの文は返さない
  ipcMain.handle('mail:workspaces', async () => {
    try {
      return { ok: true as const, items: await listMailWorkspaces() };
    } catch (e) {
      return mailFailure(e);
    }
  });
  ipcMain.handle('mail:check', async (_e, workspace: string, provider: string) => {
    try {
      if (provider !== 'google' && provider !== 'microsoft') throw new Error('Invalid mail provider');
      await authorizeMailAccess({ workspace: String(workspace), provider });
      return { ok: true as const };
    } catch (e) {
      return mailFailure(e);
    }
  });
  ipcMain.handle('mail:echo-inbox', async (_e, workspace: string) => {
    try {
      const b = await echoMailInbox(String(workspace));
      return { ok: true as const, inbox: { address: b.address, code: b.code, domain: b.domain, retentionDays: b.retentionDays, usage: { messages: b.usage.messages, dropped: b.usage.dropped } } };
    } catch (e) {
      return mailFailure(e);
    }
  });
  const oauthInboxOf = (id: string) => {
    const p = currentProject();
    const inbox = p?.readConfig().inboxes?.find((b) => b.id === id);
    if (!p || !inbox || !connectableInbox(inbox)) throw new Error(t('受信口「{id}」がありません', { id }));
    return { p, inbox };
  };
  // 画面から受け取るのは受信口の id と、人が確かめたサイトだけ。受信口の中身は project.yaml から、
  // アプリの登録値はサーバーの照合（connect の中の authorize）から引く
  ipcMain.handle('inboxes:connect', async (_e, id: string, origin: string) => {
    let stop: (() => void) | undefined;
    try {
      const { p, inbox } = oauthInboxOf(String(id));
      const destination = mailDestination(String(origin ?? ''));
      if (inbox.kind === 'echo-mail') {
        // echo-mail は外のブラウザの同意が無い。サーバーで読めること（所属・契約）を確かめてから、人が確かめたサイトで許可する
        await echoMailInbox(inbox.workspace);
        echoMailGrants.connect(inbox, p.root, [destination]);
        return { ok: true as const };
      }
      stop = () => mailOAuth.cancel(inbox, p.root);
      mailConnecting.add(stop);
      await mailOAuth.connect(inbox, p.root, { clientId: '' }, (url) => shell.openExternal(consentUrl(url)), 600_000, [destination]);
      return { ok: true as const };
    } catch (e) {
      return mailFailure(e);
    } finally {
      if (stop) mailConnecting.delete(stop);
    }
  });
  ipcMain.handle('inboxes:connect-cancel', (_e, id: string) => {
    const { p, inbox } = oauthInboxOf(String(id));
    if (inbox.kind !== 'echo-mail') mailOAuth.cancel(inbox, p.root);
  });
  ipcMain.handle('inboxes:disconnect', (_e, id: string) => {
    const { p, inbox } = oauthInboxOf(String(id));
    if (inbox.kind === 'echo-mail') echoMailGrants.disconnect(inbox, p.root);
    else mailOAuth.disconnect(inbox, p.root);
  });

  // 設定画面は project.yaml の値そのものを見せて書く（手元の上書きは別の行）
  ipcMain.handle('config:get', () => configNow());
  // URL を入れる代わりに、リポジトリの Electron のアプリを試すテスト先にする（人が選んだときだけ。起動は初めて実行するときに確かめる）
  ipcMain.handle('config:useElectronApp', () => useElectronAppNow());

  // このブランチだけの URL を消す（置くのは CLI の changes start --url だけ。別の URL を試すなら別のテスト先にする）
  ipcMain.handle('config:clearLocalUrl', async () => {
    const p = currentProject();
    if (!p) throw new Error(t('テスト先を開いていません'));
    writeLocalTarget(p.root, null);
    // 開いているブラウザは前の URL で開いているので閉じる（次に開くとき新しい URL。前の並びも前の URL なので消す）。共通のセッションは対象と関係ないので残す
    await panes.closeAll({ forget: true, keepCommon: true });
    win?.webContents.send('project:changed', { path: '_local/targets.json' });
  });
  ipcMain.handle('config:set', (_e, config: unknown) => setConfigNow(config));

  // ---- 古い形の操作（cases/）。実行結果のステップ編集・直した案を採るところだけが使う（移し替えまで） ----

  // ステップ編集用: ノードの生の定義（自分のステップだけ）を返す。
  ipcMain.handle('node:get', (_e, nodeId: string) => withProject(null, (p) => p.readNode(nodeId)));

  ipcMain.handle(
    'node:update',
    (
      _e,
      nodeId: string,
      patch: {
        title?: string;
        test?: boolean;
        pos?: { x: number; y: number };
        as?: string | null;
        steps?: unknown[];
        finally?: unknown[];
      },
    ) => withProject(null, (p) => p.updateNode(nodeId, patch)),
  );

  // ---- 実行と結果 ----

  // 実行履歴は記録 DB から（誰が・どこで・どの定義で つき）。runs/ の manifest はもう読まない
  // テストの結果を引くための一覧なので、agent send の確かめは入れない（会話のカードで見る）
  ipcMain.handle('runs:list', () => withProject([], (p) => runRecords.listRunViews(p).filter((r) => !isAgentCheckRun(r))));
  ipcMain.handle('runs:stats', () => withProject(null, (p) => runRecords.stats(p)));

  ipcMain.handle('result:load', (_e, runId: string, caseId: string) =>
    withProject({ result: null, steps: [], video: null }, (p) => {
      const result = p.readCaseResult(runId, caseId);
      const steps = p.readStepRecords(runId, caseId);
      // 動画はバイト列で渡し、描画側で Blob URL にする。
      // 独自プロトコルやローカルHTTPサーバを立てずに済み、シークも正しく動く。
      let video: Uint8Array | null = null;
      if (result?.video) {
        const vp = path.join(p.caseResultDir(runId, caseId), result.video);
        if (fs.existsSync(vp)) video = new Uint8Array(fs.readFileSync(vp));
      }
      return { result, steps, video };
    }),
  );

  ipcMain.handle('result:steps', (_e, runId: string, caseId: string) =>
    withProject([], (p) => p.readStepRecords(runId, caseId)),
  );

  ipcMain.handle('result:diagnose', async (_e, runId: string, caseId: string) => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    if (runBlocksPeople()) throw new Error(t('実行中の判定が終わってから頼んでください'));
    await diagnoseFailure(project, runId, caseId, currentAi());
    return project.readCaseResult(runId, caseId);
  });
  ipcMain.handle('result:resolveDiagnosis', (_e, runId: string, caseId: string, action: 'apply' | 'reject') => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    if (runBlocksPeople() || jobs.busy || chats.acting) throw new Error(t('実行・作成が終わってから修正案に対応してください'));
    const diagnosis = resolveDiagnosis(project, runId, caseId, action);
    if (action === 'apply') win?.webContents.send('project:changed', { path: 'model' });
    return diagnosis;
  });

  ipcMain.handle('result:screenshot', (_e, runId: string, caseId: string, rel: string) =>
    withProject(null, (p) => {
      const sp = path.join(p.caseResultDir(runId, caseId), rel);
      if (!fs.existsSync(sp)) return null;
      const buf = fs.readFileSync(sp);
      return `data:${imageType(buf) ?? 'image/png'};base64,${buf.toString('base64')}`;
    }),
  );

  /** ファイルの中身を echo の中で見せる形に（画像は data URL、ほかは確認 expectDownload が比べる文字）。sidecar はランナーが読んだ結果 */
  const viewFile = async (abs: string, sidecar?: string) => {
    const MAX_VIEW_CHARS = 500_000;
    const buf = fs.readFileSync(abs);
    const image = imageType(buf);
    if (image) {
      return {
        name: path.basename(abs),
        bytes: buf.length,
        kindLabel: t('画像'),
        image: buf.length <= 15 * 1024 * 1024 ? `data:${image};base64,${buf.toString('base64')}` : undefined,
      };
    }
    let saved: { name?: string; kind?: FileKind; text?: string; error?: string };
    try {
      if (!sidecar) throw new Error('no sidecar');
      saved = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
    } catch {
      saved = await extractFileText(new Uint8Array(buf), { name: abs }).catch((e: unknown) => ({
        error: e instanceof Error ? e.message : String(e),
      }));
    }
    const text = saved.text;
    return {
      name: saved.name ?? path.basename(abs),
      bytes: buf.length,
      kindLabel: saved.kind ? FILE_KIND_LABEL[saved.kind] : undefined,
      text: text !== undefined && text.length > MAX_VIEW_CHARS ? text.slice(0, MAX_VIEW_CHARS) : text,
      truncated: text !== undefined && text.length > MAX_VIEW_CHARS,
      error: saved.error,
    };
  };

  // 受け取ったファイルは対象サービスが返したもの。開く（＝既定のアプリで実行される）のではなく、
  // echo の中で中身を見せるか、フォルダで見せるだけにする。downloads/ の外は指させない
  const downloadPath = (p: Project, runId: string, caseId: string, rel: string): string | null => {
    const base = path.join(p.caseResultDir(runId, caseId), 'downloads');
    const abs = path.resolve(p.caseResultDir(runId, caseId), rel);
    return abs.startsWith(base + path.sep) && fs.existsSync(abs) ? abs : null;
  };
  ipcMain.handle('result:reveal-file', (_e, runId: string, caseId: string, rel: string) =>
    withProject(undefined, (p) => {
      const abs = downloadPath(p, runId, caseId, rel);
      if (abs) shell.showItemInFolder(abs);
    }),
  );
  // 中身は、ランナーが確認に使ったもの（downloads-text/<名前>.json。PDF を読めるのはランナーだけ）を見せる。
  // 無ければ（古い実行など）ここで読み直す
  ipcMain.handle('result:download-view', async (_e, runId: string, caseId: string, rel: string) => {
    const project = currentProject();
    const abs = project ? downloadPath(project, runId, caseId, rel) : null;
    if (!project || !abs) throw new Error(t('ファイルが見つかりません（消されたか、古い実行の記録です）'));
    return viewFile(abs, path.join(project.caseResultDir(runId, caseId), 'downloads-text', `${path.basename(abs)}.json`));
  });

  ipcMain.handle('run:start', async (_e, mode: RunMode, caseId?: string | string[]) => startRunByPerson(mode, caseId));

  // ほかのブランチで足されたテスト（#1468）。一覧の下に薄く出すだけで走らせない。追うブランチは除く（追いつけば入る）。
  // 枝ごとに git を呼ぶので、同じテスト先・同じ取得の間は前の結果を使う（取得が済むと git:remote で読み直される）
  ipcMain.handle('tests:otherBranches', async (): Promise<BranchTest[]> => {
    const root = projectPath;
    if (!root) return [];
    const key = `${root}\0${remoteWatch.current.lastOkAt ?? ''}`;
    if (otherBranchCache?.key !== key) {
      const run = (async () => {
        const s = await catchUpState(root, { fetch: remoteWatch.current.last }).catch(() => null);
        return otherBranchTests(root, { exclude: [s?.target] });
      })();
      otherBranchCache = { key, run };
      run.catch(() => {
        if (otherBranchCache?.run === run) otherBranchCache = null;
      });
    }
    return otherBranchCache.run.catch(() => []);
  });

  ipcMain.handle('tests:list', (): TestSummary[] =>
    withProject([] as TestSummary[], (p) => {
      const { devices } = p.readConfig();
      return listTestGraphs(p).map((e) => {
        if (!e.ok) {
          const id = e.file.replace(/\.ya?ml$/, '');
          return { id, title: e.title ?? e.file, purpose: '', features: [], accounts: [], units: 0, problems: [t('読み込めません — {error}', { error: e.error })], warnings: [], tags: [], items: [{ key: id }] };
        }
        const { plan, problems, warnings } = planTest(p, e.graph.id);
        const items = (plan ? runDevices(plan, devices) : [undefined]).map((device) => {
          const key = runItemKey(e.graph.id, device);
          const hit = latestResult(p, key);
          return { key, ...(device ? { device } : {}), ...(hit ? { last: { runId: hit.runId, status: hit.result.status } } : {}) };
        });
        const last = latestResult(p, items[0].key);
        const failedAt = last?.result.status === 'failed' ? failedAtOf(p, plan, last.result) : undefined;
        return {
          id: e.graph.id,
          title: e.graph.title,
          purpose: e.graph.purpose,
          features: plan?.features ?? e.graph.features,
          ...(e.graph.tags?.length ? { tags: e.graph.tags } : {}),
          accounts: [...new Set(plan?.units.map((u) => accountLabel(p, u.account)) ?? [])],
          units: plan?.units.length ?? 0,
          problems,
          warnings,
          tags: plan?.tags ?? [],
          ...(graphHasTask(p, e.graph) ? { hasTask: true } : {}),
          items,
          ...(plan && plan.units.some((u) => !u.device)
            ? { devices: { options: DEVICE_IDS.filter((d) => devices.includes(d) || plan.devices?.includes(d)), main: devices[0] ?? 'pc', ...(plan.devices ? { picked: plan.devices } : {}) } }
            : {}),
          ...(last ? { last: { runId: last.runId, status: last.result.status, features: last.result.features } } : {}),
          ...(taskMarks(last?.result) ? { tasks: taskMarks(last?.result) } : {}),
          ...(failedAt ? { failedAt } : {}),
        };
      });
    }),
  );
  // タグの付け外し（本文のテストの詳細で、その場で）。決まりの形にそろえた結果を返す（合わなければ断る）
  ipcMain.handle('tests:setTags', (_e, id: string, tags: string[]): string[] => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    return setTestTags(project, String(id), Array.isArray(tags) ? tags.map(String) : []);
  });
  // タスクの節 1 つだけのテストを足す（テスト画面の「タスクで作る」。会話の AI の task_test_add と同じ addTaskTest）
  ipcMain.handle('tests:addTask', (_e, input: unknown): { id: string; title: string } => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    const v = (input ?? {}) as Record<string, unknown>;
    const limits = (v.limits ?? {}) as Record<string, unknown>;
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
    const lim = { minutes: num(limits.minutes), actions: num(limits.actions), tokens: num(limits.tokens) };
    return addTaskTest(project, {
      goal: String(v.goal ?? ''),
      persona: String(v.persona ?? ''),
      ...(typeof v.start === 'string' ? { start: v.start } : {}),
      ...(typeof v.title === 'string' ? { title: v.title } : {}),
      limits: Object.fromEntries(Object.entries(lim).filter(([, x]) => x !== undefined)),
    });
  });
  // 流す端末の付け外し（本文のテストの詳細で、その場で。#981）。そろえた結果を返す（空 = 主の端末だけ）
  ipcMain.handle('tests:setDevices', (_e, id: string, devices: string[]): Device[] => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    return setTestDevices(project, String(id), Array.isArray(devices) ? devices.map(String) : [], project.readConfig().devices[0] ?? 'pc');
  });
  // テストを消す（右の一覧のメニューから。選んだものをまとめて）。実行中は消さない
  ipcMain.handle('tests:remove', (_e, ids: string[]): number => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    if (runBlocksPeople()) throw new Error(t('実行中はテストを消せません'));
    const known = new Set(listTestGraphs(project).flatMap((e) => (e.ok ? [e.graph.id] : [e.file.replace(/\.ya?ml$/, '')])));
    let n = 0;
    for (const id of ids) {
      if (!known.has(id)) continue;
      deleteTestGraph(project, id);
      n++;
    }
    return n;
  });

  ipcMain.handle('tests:plan', (_e, id: string): { plan: TestPlan | null; problems: string[]; accounts: Record<string, string>; last: { runId: string; result: CaseResult } | null } =>
    withProject({ plan: null, problems: [t('テスト先を開いていません')], warnings: [], accounts: {}, last: null }, (p) => {
      // 「テスト@端末」ならその端末の結果を、テストの id なら主の端末の結果を添える
      const { test, device } = parseRunItemKey(String(id));
      const r = planTest(p, test);
      const accounts = Object.fromEntries([...new Set(r.plan?.units.map((u) => u.account) ?? [])].map((a) => [a, accountLabel(p, a)]));
      const key = runItemKey(test, device ?? (r.plan ? runDevices(r.plan, p.readConfig().devices)[0] : undefined));
      return { ...r, accounts, last: latestResult(p, key) };
    }),
  );

  ipcMain.handle('run:continue', () => controller.continueUser());
  ipcMain.handle('run:input', (_e, value: string) => controller.sendInput(String(value ?? '')));
  ipcMain.on('run:screen', (_e, input: LoginInput) => controller.screenInput(input));
  ipcMain.handle('run:cancel', () => controller.cancel());

  // ---- 記録モード ----

  // ---- AI生成 ----

  // attachments は利用者が依頼に添えた資料（renderer が text / image / pdf に直して送る）。
  // 画面を読む・ログインを頼む・git は会話の AI が道具で決める（chat-agent）。ここで前もって求めない
  // ---- 会話（AI と話しながら確認項目を作る）----
  // 以前の一度きりの「AI で作成」はここに置き換わった。計画の往復・作る段は chat-controller
  ipcMain.handle('chat:list', () => chats.list());
  ipcMain.handle('chat:open', (_e, id: string) => chats.open(String(id)));
  ipcMain.handle('chat:create', (_e, input: { from?: string; account?: string; connection?: string; model?: string }) => {
    const created = chats.create({
      from: input?.from || undefined,
      account: input?.account || undefined,
      connection: typeof input?.connection === 'string' ? input.connection : undefined,
      model: typeof input?.model === 'string' ? input.model : undefined,
    });
    track('chat_created', {});
    return created;
  });
  ipcMain.handle('chat:setConnection', (_e, id: string, connectionId: string, model?: string) =>
    chats.setConnection(String(id ?? ''), String(connectionId ?? ''), typeof model === 'string' ? model : undefined),
  );
  ipcMain.handle('chat:send', (_e, input: { id: string; text: string; attachments?: unknown; consult?: { jobId: string; consultationId: string }; seeing?: unknown }) =>
    trackChatMessage(input.attachments, () => {
      sealPlainAiKeys();
      return chats.send(
        String(input.id),
        String(input.text ?? ''),
        input.attachments,
        input.consult && typeof input.consult.jobId === 'string' && typeof input.consult.consultationId === 'string'
          ? { jobId: input.consult.jobId, consultationId: input.consult.consultationId }
          : undefined,
        undefined,
        undefined,
        parseSeeing(input.seeing),
      );
    }),
  );
  ipcMain.handle('chat:openUrl', (_e, id: string, url: string) => {
    void shell.openExternal(chats.pullRequestUrl(String(id), String(url)));
  });
  ipcMain.handle('chat:continue', (_e, id: string) => chats.continueAfterLogin(String(id)));
  ipcMain.handle('chat:answer', (_e, id: string, answer: ChatAnswer) =>
    chats.answer(String(id), { messageId: String(answer.messageId), choice: String(answer.choice) }),
  );
  ipcMain.handle('chat:setPush', (_e, input: { id: string; messageId: string; push: boolean }) =>
    chats.setPush(String(input.id), String(input.messageId), Boolean(input.push)),
  );
  ipcMain.handle(
    'chat:setPlanItem',
    (_e, input: { id: string; messageId: string; side: 'tests' | 'skipped'; index: number; selected: boolean }) =>
      chats.setPlanItem(String(input.id), String(input.messageId), input.side === 'skipped' ? 'skipped' : 'tests', Number(input.index), Boolean(input.selected)),
  );
  ipcMain.handle('chat:start', (_e, id: string) => withOutcome('ai_generate', () => chats.startBuild(String(id))));
  ipcMain.handle('chat:stop', (_e, id: string) => chats.stopBuild(String(id)));
  // 左の欄「AI」の「止める」: 会話の返事も CLI の操作も止める
  ipcMain.handle('browser:aiStop', (_e, key?: unknown) => pageDrive.stop(typeof key === 'string' ? key : undefined));
  ipcMain.handle('chat:delete', (_e, id: string) => {
    chats.delete(String(id));
    mobileAsks.delete(String(id));
  });
  // 払い出した仕事（項目ごとの設計）と相談。一覧は job:update でも届く
  ipcMain.handle('job:list', () => jobs.list());
  ipcMain.handle('job:answer', (_e, a: JobAnswer) =>
    jobs.answer(String(a.jobId), String(a.consultationId), String(a.choice), typeof a.note === 'string' ? a.note : undefined),
  );
  ipcMain.handle('job:stop', (_e, id: string) => jobs.stop(String(id)));
  ipcMain.handle('job:retry', (_e, id: string) => jobs.retry(String(id)));
  // 相談の画面を本文に出した・閉じた（その間だけ仕事のブラウザを映す）。映せなければ false（ブラウザは閉じられた）
  ipcMain.handle('job:watch', (_e, input: { jobId: string; on: boolean }) => liveConsults.watch(String(input?.jobId), Boolean(input?.on)));
  // 映している画面での利用者の操作をそのまま伝える（ログインと同じ形）
  ipcMain.on('job:input', (_e, input: { jobId: string; input: LoginInput }) => {
    if (input && typeof input.jobId === 'string') liveConsults.input(input.jobId, input.input);
  });
  // 仕事の記録（どういう入力で、どういう往復があったか）
  ipcMain.handle('job:trace', (_e, id: string) => withProject([], (p) => readTrace(chatsDirFor(p), String(id))));
  ipcMain.handle('job:traceImage', (_e, input: { jobId: string; file: string }) =>
    withProject(null, (p) => readTraceImage(chatsDirFor(p), String(input?.jobId), String(input?.file))),
  );

  // ---- 遷移図（対象の探検）----
  ipcMain.handle('map:cancel', () => maps.cancel());
  // AI が裏で動かしているブラウザ（echo-browser の左の欄「AI」）。見ている行だけ画面を映す
  ipcMain.handle('ai:list', () => aiBrowsers.list());
  ipcMain.handle('ai:watch', (_e, id: string, on: boolean) => aiBrowsers.watch(String(id), on === true));
  ipcMain.handle('ai:clear', (_e, id: string) => aiBrowsers.clear(String(id)));
  // AI のタブグループを解く（見出しの ×。その枠のその節だけ。タブは閉じない）
  ipcMain.handle('browser:ungroup', (_e, group: string, pane: PaneId, session: string) => panes.pane(paneOf(pane))?.ungroup(String(group), String(session)));
  // 今ある操作（cases/）を遷移図の手に移す。全アカウントの保存済みログイン状態を渡す（数分かかる）
  // 記録した手を、開始画面から始まる遷移図の操作にする（開始画面が無ければ作る）
  // 遷移図の手を書き換える・消す（直した案を採る、操作の行から消す）
  ipcMain.handle('model:updateHand', (_e, handId: string, patch: { title?: string; steps?: unknown[]; cleanup?: unknown[] }) =>
    withProject(null, (p) => {
      const r = updateHand(p, String(handId), {
        ...(patch?.title !== undefined ? { title: String(patch.title) } : {}),
        ...(patch?.steps !== undefined ? { steps: patch.steps as Step[] } : {}),
        ...(patch?.cleanup !== undefined ? { cleanup: patch.cleanup as Step[] } : {}),
      });
      win?.webContents.send('project:changed', { path: 'model' });
      return r.hand;
    }),
  );
  // 遷移図の気づきを確かめる（許可を効かせる・古い印を外す）
  ipcMain.handle('model:confirmInsight', (_e, id: string) =>
    withProject(null, (p) => {
      confirmInsight(p, String(id));
      win?.webContents.send('project:changed', { path: 'model' });
    }),
  );
  ipcMain.handle('model:importCases', async () => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    if (runBlocksPeople() || browserHost.waitingLogin) throw new Error(t('実行・ログイン中は移せません'));
    if (casesToImport(project).length === 0) throw new Error(t('移す操作（cases/）がありません'));
    const storages: Record<string, string> = {};
    for (const a of listAccounts(project)) {
      const p = existingSession(project, a.id);
      if (p) storages[a.id] = p;
    }
    const summary = await maps.importCases(project, storages);
    win?.webContents.send('project:changed', { path: 'cases' });
    return summary;
  });
  // note（全エージェント共通のメモリ）。左ドックの「note」パネルから一覧・確かめる・共有・消す・書き足す
  ipcMain.handle('notes:list', () => withProject([], (p) => listNotes(p.root).map(({ file: _f, ...n }) => n)));
  ipcMain.handle('notes:add', (_e, input: { kind: string; body: string }) =>
    withProject(null, (p) => {
      const kind = (['danger', 'design', 'run'] as const).find((k) => k === input?.kind) ?? 'design';
      const body = String(input?.body ?? '').trim();
      if (!body) throw new Error(t('本文を書いてください'));
      // 人が書く note。危険操作は「制限」、それ以外は「情報」
      const { file: _f, ...n } = addNote(p.root, {
        kind,
        effect: kind === 'danger' ? 'restrict' : 'info',
        title: body.slice(0, 80),
        body,
        source: { by: 'human', from: 'app' },
      });
      return n;
    }),
  );
  ipcMain.handle('notes:confirm', (_e, id: string) => withProject(null, (p) => void confirmNote(p.root, String(id))));
  ipcMain.handle('notes:share', (_e, id: string) => withProject(null, (p) => void shareNote(p.root, String(id))));
  ipcMain.handle('notes:delete', (_e, id: string) => withProject(null, (p) => void deleteNote(p.root, String(id))));
  // note の手元のフォルダを開く（ファイルで見たい人向け）
  ipcMain.handle('notes:reveal', () => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    const dir = localNotesDir(project.root);
    fs.mkdirSync(dir, { recursive: true });
    openFolderSafely(dir, shell);
  });
  // 遷移図のフォルダ（model/screens/*.yaml）を開く。写し・クッキーは _local/model/
  ipcMain.handle('map:reveal', () => {
    const project = currentProject();
    if (!project) throw new Error(t('テスト先を開いていません'));
    const dir = modelDir(project);
    if (!fs.existsSync(dir)) throw new Error(t('遷移図はまだありません。探検してから開いてください'));
    openFolderSafely(dir, shell);
  });

  // 依頼に添える資料を URL / Google ドライブから取る。URL は利用者がその場で貼ったもの
  //（プロジェクトのファイルに書かれた URL を勝手に取りに行く口ではない）。認証は「接続」のトークン。
  ipcMain.handle('attach:fetchUrl', (_e, url: string) => fetchRemoteDoc(String(url ?? '')));
  ipcMain.handle('attach:driveList', (_e, opts?: { folderId?: unknown; query?: unknown }) =>
    listDriveFiles({
      folderId: typeof opts?.folderId === 'string' ? opts.folderId : undefined,
      query: typeof opts?.query === 'string' ? opts.query : undefined,
    }),
  );
  // ログインしていれば Google の画面で選ぶ。サービスアカウントなら 'list'（echo の一覧で選ぶ）
  ipcMain.handle('attach:drivePick', async () => {
    if (!googleOAuthConfig() || !googleLogin()) return 'list';
    // 選ぶ画面は共通のセッションのタブに出す（echo のブラウザでの Google のログインをそのまま使う）
    const ids = await pickDriveFiles({
      open: async (url) => {
        // 端末は PC に固定する（Google の画面は PC 向けに出す）
        if (!(await browserHost.openTab(commonArgs(currentProject(), { url, device: 'pc' })))) return null;
        win?.webContents.send('browser:mode', 'browser');
        return browserHost.activeTabId;
      },
      has: (id) => browserHost.hasTab(id),
      url: (id) => browserHost.tabUrl(id),
      show: (id) => {
        browserHost.activateTab(id);
        win?.webContents.send('browser:mode', 'browser');
      },
      close: (id) => browserHost.closeTab(id),
    });
    return ids ? driveFileNames(ids) : null;
  });
  ipcMain.handle('attach:driveFile', (_e, id: string) => fetchDriveFile(String(id ?? '')));

  // 失敗したテストを直す。「直す仕事」として仕事の一覧に入り、作る仕事と同じループで画面を見ながら直す
  //（相談が出たら会話で返事する）。通し再生で通った案だけが返り、ノードを書き換えるかは利用者が決める。
  // note は利用者からの見立て（「結果が出る前に押している。待ちを入れて」など）。
  ipcMain.handle('ai:fix', (_e, input: { runId: string; caseId: string; note?: string }) =>
    withOutcome('ai_fix', async () => {
      const project = currentProject();
      if (!project) throw new Error(t('テスト先を開いていません'));
      if (!currentAi()) throw new Error(NO_AI_CONNECTION);
      requireBaseUrl(project.readConfig());
      const records = project.readStepRecords(input.runId, input.caseId);
      let isTest = Boolean(findHand(loadModel(project).model, input.caseId));
      if (!isTest) {
        try {
          readTestGraph(project, input.caseId);
          isTest = true;
        } catch {
          /* 古い形の操作（cases/）の実行 */
        }
      }
      if (isTest) {
        // テストの実行: 止まった手が属する遷移図の手を直す。案は手に書く（利用者が採るかを決める）
        const job = newJob({ chatId: 'fix', chatTitle: '', item: { no: '', title: '', request: '' }, accountId: DEFAULT_ACCOUNT });
        const seed = fixSeedForTest(project, input.caseId, records, job.token);
        job.chatTitle = t('「{title}」を直す', { title: seed.handTitle });
        job.item = { no: '', title: seed.handTitle, request: t('テスト「{test}」の操作「{action}」の {n} 手目の失敗を直す', { test: input.caseId, action: seed.handTitle, n: seed.failedIndex + 1 }) };
        job.accountId = seed.accountId;
        job.exclusive = seed.exclusive;
        job.kind = 'fix';
        job.fix = {
          runId: input.runId,
          caseId: input.caseId,
          handId: seed.handId,
          nodeTitle: seed.handTitle,
          prefix: seed.prefix,
          oldSteps: seed.oldSteps,
          oldFinally: seed.oldFinally,
          failedIndex: seed.failedIndex,
          error: seed.error,
          records: records.map((r) => ({ describe: r.describe, status: r.status, tStartMs: r.tStartMs, tEndMs: r.tEndMs })),
          note: input.note?.trim() || undefined,
        };
        jobs.enqueue([job]);
        const done = await jobs.wait(job.id);
        if (done.status === 'stopped') throw new Error(t('直す仕事を止めました'));
        if (!done.proposal) throw new Error(done.note ?? t('直した案を作れませんでした'));
        return {
          handId: seed.handId,
          nodeTitle: seed.handTitle,
          oldSteps: seed.oldSteps,
          steps: detemplate(done.proposal.steps, seed.values),
          finallySteps: detemplate(done.proposal.finallySteps, seed.values),
          reason: done.proposal.reason,
        };
      }
      const failed = records.find((r) => r.status === 'failed');
      if (!failed) throw new Error(t('失敗したステップが見つかりません'));
      const flat = project.flattenTest(input.caseId);
      const flatStep = flat.steps[failed.index];
      if (!flatStep || flatStep.step.describe !== failed.describe) {
        throw new Error(t('テスト定義が実行時から変わっているため、対応するステップを特定できません。再実行してから試してください'));
      }
      const firstOfNode = flat.steps.findIndex((s) => s.sourceNode === flatStep.sourceNode);
      const node = project.readNode(flatStep.sourceNode);
      const job = newJob({
        chatId: 'fix',
        chatTitle: t('「{title}」を直す', { title: node.title }),
        item: { no: '', title: node.title, request: t('テスト「{test}」の {n} 手目の失敗を直す', { test: node.title, n: failed.index - firstOfNode + 1 }) },
        from: node.from,
        accountId: sessionForNode(project, input.caseId).accountId,
        exclusive: node.exclusive === true,
      });
      job.kind = 'fix';
      job.fix = {
        runId: input.runId,
        caseId: input.caseId,
        nodeId: node.id,
        nodeTitle: node.title,
        oldSteps: node.steps,
        oldFinally: node.finally ?? [],
        failedIndex: failed.index - firstOfNode,
        error: failed.error ?? t('(エラーメッセージなし)'),
        records: records.map((r) => ({ describe: r.describe, status: r.status, tStartMs: r.tStartMs, tEndMs: r.tEndMs })),
        note: input.note?.trim() || undefined,
      };
      jobs.enqueue([job]);
      const done = await jobs.wait(job.id);
      if (done.status === 'stopped') throw new Error(t('直す仕事を止めました'));
      if (!done.proposal) throw new Error(done.note ?? t('直した案を作れませんでした'));
      return {
        nodeId: node.id,
        nodeTitle: node.title,
        oldSteps: node.steps,
        steps: done.proposal.steps,
        finallySteps: done.proposal.finallySteps,
        reason: done.proposal.reason,
      };
    }),
  );


  // Trace Viewer は Playwright 同梱のHTMLアプリ。まずは別ウィンドウで開くだけにする。
  ipcMain.handle('trace:open', (_e, runId: string, caseId: string) =>
    withProject(undefined, (p) => {
      const tracePath = path.join(p.caseResultDir(runId, caseId), 'trace.zip');
      if (!fs.existsSync(tracePath)) throw new Error(t('trace.zip が見つかりません'));
      const cli = resolvePlaywrightCli();
      if (!cli) throw new Error(t('Playwright CLI が見つかりません'));
      spawn(process.execPath, [cli, 'show-trace', tracePath], {
        env: { ...process.env, ...runnerEnv(), ELECTRON_RUN_AS_NODE: '1' },
        detached: true,
        stdio: 'ignore',
        // Windows: 子プロセス(Electron as node)のコンソール窓が一瞬出るのを防ぐ。
        // 他OSでは無害に無視される。
        windowsHide: true,
      }).unref();
    }),
  );

  // ---- 自動更新 ----
  ipcMain.handle('update:status', () => updater?.snapshot ?? null);
  ipcMain.handle('update:check', () => updater?.check(true));
  ipcMain.handle('update:download', () => updater?.download());
  ipcMain.handle('update:install', () => updater?.install());
  ipcMain.handle('update:cancel', () => updater?.cancel());
  ipcMain.handle('update:open-log', () => updater?.openLog());

  ipcMain.handle('workspace:reveal', () => {
    const project = currentProject();
    if (project) openFolderSafely(project.root, shell);
  });
}

/** 今のウィンドウの位置・大きさを控える。最大化・全画面のときは戻した後の大きさを控える */
function saveWindowState(w: BrowserWindow): void {
  if (w.isDestroyed() || w.isMinimized()) return;
  const bounds = w.getNormalBounds();
  writeSettings({ windowState: { ...bounds, maximized: w.isMaximized(), fullScreen: w.isFullScreen() } });
}

function createWindow(): void {
  const saved = restorableState(
    readSettings().windowState,
    screen.getAllDisplays().map((d) => d.workArea),
  );
  const colors = themeColors();
  win = new BrowserWindow({
    show: !backgroundWindow,
    // キー入力の行き先にならない窓にする（人が別のアプリへ打っている文字を受け取らない）
    focusable: !backgroundWindow,
    ...(saved
      ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
      : { width: 1440, height: 900 }),
    backgroundColor: colors.bg,
    title: appDisplayName(app),
    icon: appIcon,
    // ネイティブの白いタイトルバーを隠し、信号機ボタンをアプリのヘッダーに重ねる。
    // Windows / Linux は Zed と同じく、最小化・最大化・閉じるをヘッダーの右端に重ね、メニューは左端の ☰ から出す。
    // ドラッグ領域は renderer 側の -webkit-app-region で指定する
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const }
      : {
          titleBarStyle: 'hidden' as const,
          // 色と高さは styles.css の header（--panel / --fg、.os-win header の height）と揃える
          titleBarOverlay: { color: colors.panel, symbolColor: colors.fg, height: 32 },
        }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 画面は OS の砂場で動かす（preload が使うのは contextBridge・ipcRenderer・webUtils だけで、砂場でも動く）
      sandbox: true,
      // 最初の描画から、開くディスプレイで覚えている大きさにする
      zoomFactor: zoomFor(readSettings().uiZooms, displayKey(saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay())),
      additionalArguments: windowMenuArg ? ['--window-menu'] : [],
      // 他の窓の裏にあっても描画を止めない（測定やテストが待ち続けないように）
      backgroundThrottling: !backgroundWindow,
    },
  });
  if (backgroundWindow) {
    // 見えず触れない窓にする。描画と CDP の操作はそのまま動く
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.showInactive();
  }

  // 受け手のない場所にファイルやリンクを落とすと、ウィンドウがそれを開いて画面が入れ替わってしまう。
  // この窓は renderer 以外へ遷移しない
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 開いてよい窓は右の欄の別窓（renderer の PopoutWindow。about:blank に同じ JS から描く）だけ。守り方は side-popout.ts
  const main = win;
  win.webContents.setWindowOpenHandler(({ url, frameName, features }) => {
    // ページの上に重ねる部品（会話の窓・ペット・通知・実況の小窓・☰ のメニュー）: 窓は作らず、この窓の中の view に入れる
    if (overKindOf(url)) {
      return {
        action: 'allow',
        createWindow: (options) => openOverView(main, url, (options as { webContents: WebContents }).webContents, options.webPreferences),
      };
    }
    // 実況の外の小窓: 他のアプリより手前に浮かべる。最小化はさせない（畳んだ echo の代わりに出ているので）
    if (isPipPopout(url, frameName)) {
      const asked = popoutRect(features);
      const shown = asked && restorableState(asked, screen.getAllDisplays().map((d) => d.workArea)) ? asked : null;
      const area = screen.getPrimaryDisplay().workArea;
      const place = shown ?? { width: 340, height: 300, x: area.x + area.width - 340 - 16, y: area.y + area.height - 300 - 16 };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...place,
          title: appDisplayName(app),
          icon: appIcon,
          backgroundColor: themeColors().panel,
          minWidth: 240,
          minHeight: 200,
          autoHideMenuBar: true,
          alwaysOnTop: true,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          // 人がいま打っている他のアプリから焦点を奪わない（出したあと showInactive で見せる）
          show: false,
        },
      };
    }
    if (!isSidePopout(url, frameName)) return { action: 'deny' };
    // 覚えていた場所が今の画面のどれにも見えなければ（外したモニタ）、元の窓の右端に開く
    const asked = popoutRect(features);
    const shown = asked && restorableState(asked, screen.getAllDisplays().map((d) => d.workArea)) ? asked : null;
    const place = (() => {
      if (shown || !win) return {};
      const b = win.getBounds();
      const width = asked?.width ?? 380;
      return { x: b.x + Math.max(0, b.width - width), y: b.y, width, height: b.height };
    })();
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { ...place, title: appDisplayName(app), icon: appIcon, backgroundColor: themeColors().panel, minWidth: 280, minHeight: 240, autoHideMenuBar: true, ...(backgroundWindow ? { show: false, opacity: 0 } : {}) },
    };
  });
  win.webContents.on('did-create-window', (child, details) => {
    if (isPipPopout(details.url, details.frameName)) {
      // 全画面のアプリの上・どのデスクトップでも見えるように
      child.setAlwaysOnTop(true, 'floating');
      child.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      child.showInactive();
    } else {
      sidePopouts.add(child);
      child.webContents.setZoomFactor(uiZoom());
      child.once('closed', () => sidePopouts.delete(child));
      if (backgroundWindow) {
        // 元の窓と同じ扱い。間引かれた別窓が描くのをやめると、元の窓の撮影まで返ってこなくなる
        child.webContents.setBackgroundThrottling(false);
        child.setOpacity(0);
        child.setIgnoreMouseEvents(true);
        child.showInactive();
      }
    }
    // 別窓も遷移させない（ファイルを落としても中身が入れ替わらない）・そこからさらに窓を開かせない
    child.webContents.on('will-navigate', (e) => e.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    if (!app.isPackaged) child.on('page-title-updated', (e) => e.preventDefault());
    // 元の窓を閉じたら別窓も閉じる
    const closeChild = () => {
      if (!child.isDestroyed()) child.close();
    };
    win?.once('closed', closeChild);
    child.once('closed', () => win?.removeListener('closed', closeChild));
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  // 読み込むと拡大率は 1 に戻ることがあるので、読み終えるたびに当てる
  win.webContents.on('did-finish-load', applyUiZoom);
  // 別のディスプレイへ移したら、そこで覚えている大きさにする（ドラッグの途中で何度も変えないよう少し待つ）
  let zoomTimer: ReturnType<typeof setTimeout> | null = null;
  let zoomDisplay = windowDisplay(win);
  const followDisplay = () => {
    if (zoomTimer) clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => {
      zoomTimer = null;
      if (!win || win.isDestroyed() || windowDisplay(win) === zoomDisplay) return;
      zoomDisplay = windowDisplay(win);
      applyUiZoom();
    }, 200);
  };
  for (const ev of ['move', 'resize'] as const) win.on(ev as 'move', followDisplay);
  screen.on('display-metrics-changed', followDisplay);
  win.once('closed', () => screen.removeListener('display-metrics-changed', followDisplay));

  if (saved?.maximized) win.maximize();
  if (saved?.fullScreen) win.setFullScreen(true);
  // 動かす・大きさを変えるたびに控える（落ちたときも残るように）。ドラッグ中に何度も書かないよう少し待つ
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    const w = win;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (w) saveWindowState(w);
    }, 500);
  };
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) {
    win.on(ev as 'move', scheduleSave);
  }
  // ページの <title> で窓の名前が gnosis-echo に戻らないようにする（開発起動の名前を残す）
  if (!app.isPackaged) win.on('page-title-updated', (e) => e.preventDefault());

  // 窓を閉じる前に、アプリの中のブラウザのログイン状態を書き戻す
  win.on('close', () => {
    if (saveTimer) clearTimeout(saveTimer);
    if (win) saveWindowState(win);
    devtools.dispose();
    void panes.closeAll();
  });
  win.on('closed', () => {
    dropOverViews();
    win = null;
  });
  // 最小化したかを renderer に伝える。最小化している間だけ実況を外の小窓に出す
  // （macOS の「隠す」はアプリの窓を全部隠すので、外の小窓も一緒に隠れる。だから隠したときは出さない）
  const sendFolded = () => {
    const w = win;
    if (w && !w.isDestroyed()) w.webContents.send('win:folded', w.isMinimized());
  };
  for (const ev of ['minimize', 'restore'] as const) win.on(ev as 'minimize', sendFolded);
}

// Windows の通知はアプリの識別子（AppUserModelID）が無いと出ない
if (process.platform === 'win32') app.setAppUserModelId(devEdition ? `${WINDOWS_APP_ID}.dev` : WINDOWS_APP_ID);

// ---- gnosis-echo へのサインイン（Clerk。設計: Notion「サインインと課金の設計」） ----

/**
 * サインインの発行元（OAuth の public client。値は公開してよいもの）。環境変数で差し替えられる
 * （開発中の Clerk のインスタンス・セルフホストの OIDC）。どちらも無ければサインインは出さない
 */
const BUILTIN_AUTH: AuthConfig = { issuer: 'https://clerk.gnosis-echo.com', clientId: 'WaR1SyaL8zamQJBX' };
const authConfig = (): AuthConfig | null => {
  const issuer = process.env.ECHO_AUTH_ISSUER?.trim() || BUILTIN_AUTH.issuer;
  const clientId = process.env.ECHO_AUTH_CLIENT_ID?.trim() || BUILTIN_AUTH.clientId;
  return issuer && clientId ? { issuer, clientId } : null;
};
const auth = new AuthService({
  config: authConfig,
  file: path.join(app.getPath('userData'), 'auth.json'),
  encrypt: (plain) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain) : null),
  decrypt: (data) => {
    try {
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(data) : null;
    } catch {
      return null;
    }
  },
  ready: () => app.isReady(),
  openExternal: (url) => {
    // 配布版と開発版は同じ gnosis-echo:// を使う。戻りを、サインインを始めた方で受け取る
    claimAuthScheme();
    return shell.openExternal(url);
  },
  // 会社のプロキシ（PAC）を通すため Node の fetch ではなく Electron の net を使う
  fetch: (url, init) => net.fetch(url, init),
  onChange: (status) => {
    win?.webContents.send('auth:changed', status);
    tellSetupPages();
    // サインイン・サインアウトしたら共有を始める・止める。echo の AI も読み直す（サインアウトなら外す）
    if (!status.pending) {
      void forgetIfOwnerSignedOut(status.accounts.map((a) => a.id)).finally(() => void accountSync?.sync());
      void refreshEchoAi();
    }
  },
});
/** 前に見たサインインの一覧（共有の持ち主が外れたかを、目で見た変化だけで決める。起動直後は null） */
let seenAccounts: string[] | null = null;
let forgetting: Promise<void> = Promise.resolve();
/**
 * 共有の持ち主がこの PC からサインアウトしたら、共有で運ぶログイン情報（入にしている種類だけ）をこの PC から消す。
 * 共通のブラウザは閉じて書き戻してから消す。消した種類の「前回の記録」も忘れる（ほかの端末から消さない・サインインし直せば戻る）
 */
function forgetIfOwnerSignedOut(next: string[]): Promise<void> {
  const prev = seenAccounts;
  seenAccounts = next;
  forgetting = forgetting.then(async () => {
    if (!accountSync || readSettings().sync === false || !ownerSignedOut(accountSync.owner(), prev, next)) return;
    await accountSync.idle();
    // まだ送っていない変更がある種類は消さない（サーバーに無いので戻らない）
    const want = kindsToForget(secretSelection(readSettings().syncSecrets));
    const keep = vault.unsent(want);
    const kinds = want.filter((k) => !keep.includes(k));
    if (keep.length) console.warn('[sync] kept after sign-out (not sent yet):', keep.join(', '));
    if (!kinds.length) return;
    const userData = app.getPath('userData');
    const file = commonSessionPath(userData);
    if (kinds.includes('sessions') || kinds.includes('passkeys')) {
      await withSessionState(file, async () => {
        invalidateSessionState(file);
        for (const h of sessionHostsForSync(file, panes.everyHost())) await h.closeForSessionSync();
        if (kinds.includes('sessions')) {
          fs.rmSync(file, { force: true });
          fs.rmSync(file.replace(/\.json$/, '.meta.json'), { force: true });
        }
        if (kinds.includes('passkeys')) fs.rmSync(passkeysPath(file), { force: true });
      });
    }
    if (kinds.includes('logins')) {
      const dir = commonLoginsDir(file);
      for (const l of listCommonLogins(dir)) {
        const sp = commonLoginPath(dir, l.origin);
        if (sp) forgetSavedLogin(sp, loginKeychain);
      }
      win?.webContents.send('commonLogin:changed');
    }
    if (kinds.includes('totp')) {
      for (const a of listAuthenticators(userData)) removeAuthenticator(userData, a.id, loginKeychain);
      clearTotpCache();
      win?.webContents.send('authenticator:changed');
    }
    vault.forgetBases(kinds);
    secretSources = undefined;
  }).catch((e: unknown) => console.error('[sync] forget after sign-out:', e));
  return forgetting;
}
/**
 * 設定とお気に入りを共有するサーバー（gnosis-echo-server）。本番（https://api.gnosis-echo.com）。
 * 環境変数 ECHO_SERVER_URL で差し替えられる（手元で動かすサーバー・dev・セルフホスト）。CLI と同じ値を core から使う
 */
const BUILTIN_SERVER_URL = DEFAULT_ECHO_SERVER;
function echoServerUrl(): string {
  return process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL;
}
type OAuthInbox = Extract<Inbox, { kind: 'imap' | 'gmail' }>;
const oauthInbox = (b: Inbox): b is OAuthInbox => (b.kind === 'gmail' || b.kind === 'imap') && Boolean(b.oauth);
/** この端末で人が「接続する」を押してから読む受信口（有料の Gmail・Microsoft・echo-mail） */
type ConnectableInbox = OAuthInbox | Extract<Inbox, { kind: 'echo-mail' }>;
const connectableInbox = (b: Inbox): b is ConnectableInbox => b.kind === 'echo-mail' || oauthInbox(b);
/** 画面に出す接続の状態（stale = project.yaml の受信口が外で書き換わった、つなぎ直しが要る）。キーチェーンは 1 回だけ読む */
function mailConnection(b: ConnectableInbox, root: string): { status: 'connected' | 'stale' | 'none'; origins: string[] } {
  try {
    if (b.kind === 'echo-mail') return echoMailGrants.status(b, root);
    return mailOAuth.status(b, root);
  } catch {
    return { status: 'none', origins: [] };
  }
}
/** 画面には理由だけを返す（core の英語の文・手元のパスを画面に出さない）。入れてよいサイトの断りだけは訳した文を添える */
const mailFailure = (e: unknown) =>
  e instanceof MailDestinationError
    ? { ok: false as const, reason: 'destination' as const, message: e.code === 'blocked' ? t('このサイトには入れられません') : t('サイトの URL を読めません') }
    : { ok: false as const, reason: mailAccessReason(e), message: '' };
/** 外のブラウザで開くのは、決まった許可のページだけ */
function consentUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !['accounts.google.com', 'login.microsoftonline.com'].includes(url.hostname)) throw new Error('Unexpected mail consent page');
  return url.href;
}
/** ワークスペース（チーム）。所属はサーバーで引き、作る・管理するは Clerk の Account Portal（#577） */
const workspaces = new WorkspaceService({
  server: () => process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL,
  token: () => auth.accessToken(),
  issuer: () => authConfig()?.issuer ?? null,
  fetch: (url, init) => net.fetch(url, init),
  selected: () => readSettings().workspace,
  setSelected: (id) => writeSettingsFile({ workspace: id }),
  openExternal: (url) => shell.openExternal(url),
});
/** 設定 → プラン（#1191）。支払いの画面は Stripe のページなので既定のブラウザで開く（echo のブラウザに例外を足さない） */
const billing = new BillingService({
  server: () => process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL,
  token: () => auth.accessToken(),
  workspaces: () => workspaces.status(),
  fetch: (url, init) => net.fetch(url, init),
  openExternal: (url) => shell.openExternal(url),
});
setMailWorkspaceLister(async () => fetchMailWorkspaces(process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL, await auth.accessToken(), (url, init) => net.fetch(url instanceof URL ? url.href : url, init)));
setEchoMailReader(async (request) => fetchEchoMail(request, process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL, await auth.accessToken(), (url, init) => net.fetch(url instanceof URL ? url.href : url, init)));
setMailAuthorizer(async (request) => fetchMailAccess(request, process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL, await auth.accessToken(), (url, init) => net.fetch(url instanceof URL ? url.href : url, init)));
// ---- echo のサーバーの AI（#1397、Notion のタスクのページ）----
// サーバーの一覧（GET /v1/workspaces/:id/ai）がモデルを返すワークスペースでだけ、AI の接続「echo」を出す。料金プランはアプリで判断しない。
// 決める処理は @gnosis-echo/ai の reconcileEcho。ここは読む・書く・聞く・知らせるだけ。同時には 1 回しか走らせない
let echoAiRun: Promise<void> | null = null;
let echoAiAgain = false;
let echoAiLast = 0;
/** minGapMs: 前回からこれより短ければ読まない（設定を開くたびに読むため） */
function refreshEchoAi(minGapMs = 0): Promise<void> {
  if (echoAiRun) {
    if (!minGapMs) echoAiAgain = true;
    return echoAiRun;
  }
  if (minGapMs && Date.now() - echoAiLast < minGapMs) return Promise.resolve();
  echoAiRun = (async () => {
    try {
      do {
        echoAiAgain = false;
        echoAiLast = Date.now();
        await refreshEchoAiOnce();
      } while (echoAiAgain);
    } catch {
      // 読めなかった回は何も変えない（次の機会に読み直す）
    } finally {
      echoAiRun = null;
    }
  })();
  return echoAiRun;
}
async function refreshEchoAiOnce(): Promise<void> {
  // 通信できずにトークンを更新できないときは投げる（= 分からない。接続は変えない）
  const token = await auth.accessToken();
  let workspace: string | null = null;
  if (token) {
    const ws = await workspaces.status();
    if (ws.error) return;
    workspace = ws.current;
  }
  const result = await readEchoAi({ server: echoServerUrl(), token, workspace, fetch: (url, init) => net.fetch(url, init) });
  const r = reconcileEcho(readSettings(), workspace, result);
  if (r.patch) {
    writeSettings(r.patch);
    aiConnectionsChanged();
  }
  if (r.ask) await askEchoAi(r.ask);
  // サインアウトは自分の操作なので知らせない（既定を戻すだけ。サインインし直せば echo を選んでいた人は echo に戻る）
  if (r.reverted !== null && token) await tellEchoAiGone(r.reverted);
}
async function echoAiBox(options: Electron.MessageBoxOptions): Promise<number> {
  const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  return response;
}
/** ほかの接続があるときに、echo に切り替えるかを聞く（ワークスペースごとに 1 回） */
async function askEchoAi(workspace: string): Promise<void> {
  const conn = readSettings().aiConnections?.find((c) => c.kind === 'echo' && c.workspace === workspace);
  if (!conn) return;
  const models = (conn.models ?? []).map((m) => m.label).join('・');
  const response = await echoAiBox({
    type: 'question',
    message: t('echo の AI に切り替えますか？'),
    detail: t('このワークスペースでは、API キーなしで echo の AI（{models}）を使えます。使った分はワークスペースのクレジットから引かれます。送った内容は echo のサーバーと提供元（Google Cloud）を通ります。あとで 設定 → AI の接続 から切り替えられます。', { models }),
    buttons: [t('echo の AI に切り替える'), t('今のままにする')],
    defaultId: 0,
    cancelId: 1,
  });
  // 聞いている間にワークスペースが替わっていても、答えはこのワークスペースに残す
  writeSettings(answerEcho(readSettings(), workspace, response === 0));
  aiConnectionsChanged();
}
/** echo の AI が使えなくなり、既定を戻したことを知らせる */
async function tellEchoAiGone(back: string): Promise<void> {
  await echoAiBox({
    type: 'info',
    message: t('echo の AI が使えなくなりました'),
    detail: back
      ? t('ワークスペースで echo の AI を使えなくなったため、既定の AI の接続を「{label}」に戻しました。', { label: back })
      : t('ワークスペースで echo の AI を使えなくなりました。設定 → AI の接続 で接続を追加してください。'),
    buttons: [t('OK')],
  });
}
/**
 * CI の鍵の箱の中身（アプリ無しで回す。設計: Notion「アプリ無しで回す」）。テスト先 target のフォルダと、選んだ種類から作る。
 * テスト先が無い・キーを読めないなら throw（箱の前の中身を消さない）。ChatGPT プランの接続はこの端末のログインを指すので入れない
 */
function ciBoxContent(target: string, kinds: CiKinds): CiBox {
  if (!fs.existsSync(path.join(target, 'project.yaml'))) throw new Error(t('テスト先が見つかりません'));
  const project = new Project(target);
  const out: CiBox = { v: 1, target: project.readConfig().name, at: new Date().toISOString() };
  if (kinds.ai.length) {
    out.ai = (readSettings().aiConnections ?? [])
      .filter((c) => kinds.ai.includes(c.id) && c.kind !== 'chatgpt' && c.kind !== 'echo')
      .map((c) => ({ id: c.id, label: c.label, kind: c.kind as Exclude<typeof c.kind, 'chatgpt' | 'echo'>, apiKey: isSealedKey(c.apiKey) ? openAiKey(c.apiKey, osCrypt, c.label) : c.apiKey, model: c.model, ...(c.endpoint ? { endpoint: c.endpoint } : {}) }));
  }
  if (kinds.secrets) {
    const secrets: NonNullable<CiBox['secrets']> = {};
    // この PC でこのテスト先に登録した名前だけ（テストや project.yaml の参照名は受け取ったものなので、別の秘密を引き込ませない）
    for (const name of registeredSecretNames(project)) {
      if (!keychainStore.source(name)) continue;
      const value = keychainStore.get(name);
      if (value !== null) secrets[name] = { value, origins: keychainStore.origins(name) };
    }
    out.secrets = secrets;
  }
  return out;
}

/** 共有すると選んだ秘密の種類（vault の sources） */
let secretSources: { key: string; list: SecretSource[] } | undefined;
function makeSecretSources(sel: NonNullable<Settings['syncSecrets']>): SecretSource[] {
  return [
    ...(sel.ai
      ? [
          aiSecretSource({
            read: () => readSettings(),
            write: (patch) => {
              writeSettingsFile(patch);
              win?.webContents.send('ai:connectionsChanged');
            },
            open: (stored) => {
              if (!isSealedKey(stored)) return stored;
              try {
                return openAiKey(stored, osCrypt, '');
              } catch {
                return null;
              }
            },
            seal: storedAiKey,
          }),
        ]
      : []),
    ...(sel.logins || sel.totp
      ? loginSecretSources({
          dir: () => commonLoginsDir(commonSessionPath(app.getPath('userData'))),
          authDir: () => app.getPath('userData'),
          store: loginKeychain,
          logins: sel.logins === true,
          totp: sel.totp === true,
          onChange: () => {
            win?.webContents.send('commonLogin:changed');
            clearTotpCache();
            win?.webContents.send('authenticator:changed');
          },
        })
      : []),
    ...(sel.sessions
      ? [
          sessionSecretSource({
            read: () => {
              const file = commonSessionPath(app.getPath('userData'));
              if (!fs.existsSync(file)) return emptyStorageState();
              const st = readStorageState(file);
              // 開けない保存を「ログインしていない」として送ると、ほかの端末のログインを消してしまう
              if (!st) throw new Error(t('共通のセッションの保存を開けないため、共有できませんでした'));
              return st;
            },
            apply: (byHost, expected) => {
              const file = commonSessionPath(app.getPath('userData'));
              return applySessionState({
                file,
                read: () => {
                  const cur = fs.existsSync(file) ? readStorageState(file) : emptyStorageState();
                  if (!cur) throw new Error(t('共通のセッションの保存を開けないため、共有できませんでした'));
                  return cur;
                },
                write: (state) => writeStorageState(file, state),
                hosts: () => sessionHostsForSync(file, panes.everyHost()),
              }, byHost, expected);
            },
          }),
        ]
      : []),
    ...(sel.passkeys
      ? [
          passkeySecretSource({
            file: () => passkeysPath(commonSessionPath(app.getPath('userData'))),
            codec: passkeyCodec,
            applied: async (removed) => {
              // 開いている共通のセッションのタブにも入れる・消す（終わってから次へ進む）
              const file = commonSessionPath(app.getPath('userData'));
              await Promise.all(sessionHostsForSync(file, panes.everyHost()).map((h) => h.syncPasskeys(removed).catch(() => undefined)));
            },
          }),
        ]
      : []),
  ];
}
/** 秘密の共有（AI の接続など）。端末の鍵とデータ鍵は OS の鍵（safeStorage）で暗号化して置く */
const vault = new Vault({
  dir: app.getPath('userData'),
  crypt: osCrypt,
  deviceName: () => loadOrCreateIdentity(app.getPath('userData')).hostLabel ?? '',
  // キーチェーンの確認で本体を止めないよう、人が見ているとき（またはもう開いたあと）だけ動かす
  mayOpen: () => osCryptOpened || !!win?.isFocused(),
  sources: () => {
    // 選んだ種類が変わったときだけ作り直す（保存したログインはキーチェーンを読んだ結果を覚えておくので）
    const sel = secretSelection(readSettings().syncSecrets);
    const key = JSON.stringify([!!sel.ai, !!sel.logins, !!sel.totp, !!sel.sessions, !!sel.passkeys]);
    if (secretSources?.key !== key) secretSources = { key, list: makeSecretSources(sel) };
    return secretSources.list;
  },
  ciContent: ciBoxContent,
});
function sharingAccount(): string | null {
  const st = auth.status();
  return syncAccount(accountSync?.owner(), st.user?.id ?? null, st.accounts.map((a) => a.id));
}
accountSync = new AccountSync({
  vault,
  serverUrl: () => process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL,
  // 同期は共有の持ち主で続ける（持ち主がこの PC でサインインしていれば、使用中を替えても止めない）
  user: () => sharingAccount(),
  token: () => {
    const u = sharingAccount();
    return u ? auth.accessToken(u) : Promise.resolve(null);
  },
  fetch: (url, init) => net.fetch(url, { ...init, body: init?.body ? new Uint8Array(init.body) : undefined }),
  enabled: () => readSettings().sync !== false,
  dir: app.getPath('userData'),
  // あなたの名前は settings.json ではなく identity.json（CLI と共有）にあるので、共有のときだけ設定の鍵 name として出し入れする
  readSettings: () => ({ ...readSettings(), name: loadOrCreateIdentity(app.getPath('userData')).name }),
  writeSettings: (all) => {
    const { name, ...patch } = all;
    if ('name' in all) {
      saveIdentity(app.getPath('userData'), { name: typeof name === 'string' ? name : '' });
      win?.webContents.send('identity:changed');
    }
    if (Object.keys(patch).length) writeSettingsFile(patch as Settings);
    // 届いた送信のブロックは、開いているブラウザとランナーにもその場で効かせる（画面から変えたときと同じ）
    if ('trackers' in patch) applyTrackers();
  },
  onBookmarks: (removed) => {
    // 別の端末で外されたお気に入りは、その常駐タブも閉じる（手元で外したときと同じ）
    for (const id of removed) for (const p of ['a', 'b'] as const) panes.pane(p)?.unloadFavorite(id);
    win?.webContents.send('browser:bookmarks');
  },
  onChange: (status) => win?.webContents.send('sync:changed', status),
});
// 今のサインインの一覧を覚える（ここからの変化で、共有の持ち主が外れたかを決める）。保存を開く鍵は ready のあとでしか使えない
void app.whenReady().then(() => {
  seenAccounts = auth.status().accounts.map((a) => a.id);
});
/** スマホとつなぐ（#1439）。サインインしたサーバーにスマホの箱を作り、認証アプリの鍵を置く。サーバーの申告は 10 分覚える */
/**
 * スマホへの呼び出し（#1439 の ②）: いま人を待っているもの。見回りのたびに数え直す（mobile-calls.ts）。答えは PC の画面・CLI と
 * 同じ受け口へ流す。会話の質問は会話が変わったときの知らせで覚える（見回りのたびに全部の会話を読まない）
 */
const mobileAsks = new Map<string, { messageId: string; title: string; text: string; choices: string[]; at: number }>();
function noteChatForMobile(view: ChatView): void {
  let open: (typeof view.messages)[number] | undefined;
  for (let i = view.messages.length - 1; i >= 0; i--) {
    const m = view.messages[i]!;
    if (m.role === 'user') break;
    if (m.card?.kind === 'question') {
      if (!m.card.answered) open = m;
      break;
    }
  }
  if (open?.card?.kind === 'question' && view.phase === 'idle') {
    mobileAsks.set(view.id, { messageId: open.id, title: view.title, text: open.card.text, choices: open.card.choices, at: Date.parse(open.at) || Date.now() });
  } else mobileAsks.delete(view.id);
}
/** 実行の終わりの知らせ（1 時間で片付ける） */
let mobileRunEnd: { runId: string; passed: number; failed: number; at: number } | null = null;
const mobileFail = (what: string) => (e: unknown) => sessionLog(`mobile answer (${what}) failed: ${e instanceof Error ? e.message : String(e)}`);
/** 最後の実行で落ちたテスト（5 件まで。次の実行が終わると替わる） */
let mobileFailed: FailedTests | null = null;
function noteFailedForMobile(runId: string): void {
  const p = currentProject();
  const failed = runStat?.failed ?? [];
  mobileFailed = p && failed.length
    ? {
        root: p.root, runId, at: Date.now(),
        items: failed.slice(0, 5).map((caseId) => {
          let reason = '';
          try {
            const step = p.readStepRecords(runId, caseId).find((r) => r.status === 'failed');
            if (step) reason = [step.describe, step.error].filter(Boolean).join('\n').slice(0, 2000);
          } catch {
            // 記録が無い（始まる前に落ちた）
          }
          return { caseId, title: runStat?.titles.get(caseId) ?? caseId, reason };
        }),
      }
    : null;
}
/** 変更の判断・落ちたテスト・CI の承認（#1440） */
const mobileWork = new MobileWork({
  root: () => currentProject()?.root ?? null,
  verdicts: (root, past) => observeReviewStep?.phone.verdicts(root, past) ?? [],
  record: (root, p, verdict, note) => {
    if (!observeReviewStep) throw new Error(t('テスト先を開いていません'));
    observeReviewStep.phone.record(root, p, verdict, note);
  },
  summary: (id) => observeReviewStep?.changes.summary(id) ?? Promise.resolve(null),
  shrink: (image) => {
    const img = nativeImage.createFromDataURL(image);
    if (img.isEmpty()) return null;
    const small = img.getSize().width > 800 ? img.resize({ width: 800, quality: 'good' }) : img;
    return `data:image/jpeg;base64,${small.toJPEG(70).toString('base64')}`;
  },
  failed: () => mobileFailed,
  fix: async (root, runId, item) => {
    if (currentProject()?.root !== root) throw new Error(t('テスト先が変更されました'));
    if (!currentAi()) throw new Error(NO_AI_CONNECTION);
    // 固定の文と id だけにする。テストの名前（取り込んだリポジトリの作者が書ける）と止まった理由（ページの文が混ざる）は、AI が道具で記録として読む
    const id = chats.create({}).id;
    await chats.send(id, t('テスト {id} が落ちました。実行 {run} の記録を見て原因を調べ、直してください。', { id: item.caseId, run: runId }), []);
  },
  approvals: (root) => observeReviewStep?.phone.approvals(root) ?? Promise.resolve([]),
  approve: async (root, id, allowDestroy) => {
    if (!observeReviewStep) throw new Error(t('テスト先を開いていません'));
    await observeReviewStep.phone.approve(root, id, allowDestroy);
  },
  log: (what, e) => mobileFail(what)(e),
});
function mobileCallSources(ctx: MobileCallContext): MobileCallSource[] {
  const out: MobileCallSource[] = [];
  const now = Date.now();
  for (const [chatId, q] of mobileAsks) {
    out.push({
      call: { id: mobileCallId('q', chatId, q.messageId), kind: 'question', title: q.title, text: q.text, ...(q.choices.length ? { choices: q.choices } : {}), at: q.at },
      answer: (a) => {
        if (mobileAsks.get(chatId)?.messageId !== q.messageId) return;
        if (a.choice !== undefined) void chats.answer(chatId, { messageId: q.messageId, choice: a.choice }).catch(mobileFail('question'));
        else void chats.send(chatId, a.text ?? '', []).catch(mobileFail('question'));
      },
    });
  }
  for (const job of jobs.list()) {
    if (job.status !== 'consulting') continue;
    for (const c of job.consultations) {
      if (c.answered) continue;
      out.push({
        call: { id: mobileCallId('c', job.id, c.id), kind: 'consult', title: job.chatTitle ? `${job.chatTitle}: ${c.title}` : c.title, text: c.text, at: Date.parse(c.askedAt) || now },
        answer: (a) => void chats.send(job.chatId, a.text ?? '', [], { jobId: job.id, consultationId: c.id }).catch(mobileFail('consult')),
      });
    }
  }
  const w = controller.busy ? controller.waiting : null;
  const runId = controller.runId ?? '';
  if (w?.kind === 'login') {
    out.push({ call: { id: mobileCallId('l', runId), kind: 'notice', title: t('ログインが要ります'), text: t('PC の echo でログインすると、実行が続きます'), at: now } });
  } else if (w && w.seq !== undefined) {
    const seq = w.seq;
    const title = (w.caseId && runStat?.titles.get(w.caseId)) || w.caseId || '';
    const at = w.at ?? now;
    out.push({
      call: { id: mobileCallId('r', runId, seq), kind: w.kind, title, text: w.text, at, ...(w.kind === 'input' && w.timeoutMs ? { until: at + w.timeoutMs } : {}) },
      answer: (a) => {
        if (controller.waiting?.seq !== seq) return;
        if (a.value !== undefined) controller.sendInput(a.value);
        else if (a.action === 'continue') controller.continueUser();
        else if (a.action === 'stop') controller.cancel();
      },
    });
  }
  if (mobileRunEnd && now - mobileRunEnd.at < 60 * 60_000) {
    const r = mobileRunEnd;
    out.push({ call: { id: mobileCallId('e', r.runId), kind: 'notice', title: t('実行が終わりました'), text: t('成功 {passed}・失敗 {failed}', { passed: r.passed, failed: r.failed }), at: r.at } });
  }
  // 写真の付くものは後に置く（すぐ答えたい質問・入力を先に届ける）
  return [...out, ...mobileWork.sources(ctx)];
}
let mobileDiscovery: { at: number; ok: Promise<boolean> } | undefined;
const mobileServer = () => process.env.ECHO_SERVER_URL?.trim() || BUILTIN_SERVER_URL;
/** 認証アプリの鍵（一覧のファイルが変わったときだけキーチェーンを読み直す） */
let mobileTotps: { stamp: string; items: MobileTotp[] } | undefined;
const mobileLink = new MobileLink({
  dir: app.getPath('userData'),
  crypt: osCrypt,
  user: () => auth.status().user?.id ?? null,
  client: async () => {
    if (!auth.status().user) throw new Error(t('スマホとつなぐには echo アカウントにサインインしてください'));
    const client = new SyncClient({
      serverUrl: mobileServer(),
      token: () => auth.accessToken(),
      fetch: (url, init) => net.fetch(url, { ...init, body: init?.body ? new Uint8Array(init.body) : undefined }),
    });
    if (!mobileDiscovery || Date.now() - mobileDiscovery.at > 10 * 60_000) {
      const ok = client.discover().then((d) => d.features.includes('mobile'));
      mobileDiscovery = { at: Date.now(), ok };
      ok.catch(() => (mobileDiscovery = undefined));
    }
    if (!(await mobileDiscovery.ok)) throw new Error(t('このサーバーはスマホに対応していません'));
    return client;
  },
  pcName: () => loadOrCreateIdentity(app.getPath('userData')).hostLabel ?? '',
  totps: () => {
    const dir = app.getPath('userData');
    let stamp = '';
    try {
      const st = fs.statSync(authenticatorsFile(dir));
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      // 鍵が無い
    }
    if (mobileTotps?.stamp === stamp) return mobileTotps.items;
    const items = listAuthenticators(dir).map((entry): MobileTotp => {
      const r = readAuthenticator(dir, entry.id, loginKeychain, true);
      if (!r) throw new Error(`authenticator ${entry.id} is unreadable`);
      return { id: entry.id, site: entry.label?.split(':')[0]?.trim() || new URL(entry.origin).host, ...(entry.user ? { user: entry.user } : {}), totp: r.totp };
    });
    mobileTotps = { stamp, items };
    return items;
  },
  calls: mobileCallSources,
  onChange: (status) => win?.webContents.send('mobile:changed', status),
});
/** つないでいる間だけ見回る（キーチェーンの確認で本体を止めないよう、人が見ているとき・もう開いたあとだけ） */
let mobileTimer: NodeJS.Timeout | undefined;
const scheduleMobile = (): void => {
  clearTimeout(mobileTimer);
  const ms = mobileLink.interval();
  if (ms === null) return;
  mobileTimer = setTimeout(() => {
    if (!osCryptOpened && !win?.isFocused()) return scheduleMobile();
    void mobileLink.tick().finally(scheduleMobile);
  }, ms);
  mobileTimer.unref();
};
void app.whenReady().then(() => {
  // 起動したとき開いている会話の質問を覚える（以降は会話が変わったときの知らせで）
  try {
    for (const c of chats.list()) if (c.asking) noteChatForMobile(chats.open(c.id));
  } catch (e) {
    sessionLog(`mobile: reading chats failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  scheduleMobile();
});
// タブの通信を接続の中継口に通したとき、その合言葉をプロキシの認証で返す（#1141）
installNetProxyLogin();
void app.whenReady().then(() => accountSync?.start());
// echo のサーバーの AI: 起動の少しあとと、30 分ごとに読み直す
void app.whenReady().then(() => {
  setTimeout(() => void refreshEchoAi(), 4_000);
  setInterval(() => void refreshEchoAi(), 30 * 60_000).unref();
});
// 前の版で各ブラウザに置いた認証アプリの鍵を、起動したら中央へ移す（別のブラウザのコードの画面でもすぐ使えるように）
void app.whenReady().then(() => setTimeout(migrateAllTotp, 2_000));
// 会話の AI が作ったファイル（code-runs/）の期限切れを起動のときに消す（動かすたびにも消す）
void app.whenReady().then(() => setTimeout(() => sweepCodeRuns(app.getPath('userData')), 5_000));
/** サインイン以外のディープリンク（サイトの「echo を開く」など）。画面がまだ無ければ画面が app:takeLink で取りに来る */
const appLinks = new AppLinkInbox((link) => {
  if (!win || win.isDestroyed() || win.webContents.isLoading()) return false;
  win.webContents.send('app:link', link);
  return true;
});
ipcMain.handle('app:takeLink', () => appLinks.take());
/** ディープリンク（gnosis-echo://…）を受け取った。サインインの戻り・サイトからの呼び出しなら窓を前に出す */
const onDeepLink = (url: string): void => {
  if (!url.startsWith(`${AUTH_SCHEME}://`)) return;
  const link = parseAppLink(url);
  if (link) {
    if (win?.isMinimized()) win.restore();
    win?.focus();
    appLinks.push(link);
    return;
  }
  auth
    .handleCallback(url)
    .then((ok) => {
      if (!ok) return;
      if (win?.isMinimized()) win.restore();
      win?.focus();
    })
    .catch((e: unknown) => win?.webContents.send('auth:error', e instanceof Error ? e.message : String(e)));
};
// 配布版は electron-builder の protocols で OS に登録される。ソースから動かす Windows はここで登録する
// （mac の開発起動は Info.plist に無いので受け取れない。手元の配布版の登録を奪わないよう、ほかでは登録しない）
// echo に試されているとき（GNOSIS_ECHO_UNDER_TEST）は配布版でも登録しない。レジストリは使い捨ての HOME の外にあり、試し終えても消えた起動を指し続ける。
// この印は誰でも付けられるので、登録を止める以外（鍵・確認・契約）には使わない
function claimAuthScheme(): void {
  if (process.env.GNOSIS_ECHO_UNDER_TEST === '1') return;
  if (app.isPackaged) app.setAsDefaultProtocolClient(AUTH_SCHEME);
  else if (process.platform === 'win32' && process.argv[1]) app.setAsDefaultProtocolClient(AUTH_SCHEME, process.execPath, [path.resolve(process.argv[1])]);
}
// 開発版は、受け取る echo がほかに居るなら起動しただけでは奪わない（サインインを始めたときにだけ受け取り役になる）
if (!devEdition || !app.getApplicationNameForProtocol(`${AUTH_SCHEME}://`)) claimAuthScheme();
// mac はディープリンクが open-url で届く（起動前に届くこともあるので ready を待たずに受ける）
app.on('open-url', (e, url) => {
  e.preventDefault();
  if (app.isReady()) onDeepLink(url);
  else void app.whenReady().then(() => onDeepLink(url));
});
// Windows・Linux で閉じていた echo がリンクから起動したときは、この起動の引数にリンクが入っている
if (process.platform !== 'darwin') {
  const first = process.argv.find((a) => a.startsWith(`${AUTH_SCHEME}://`));
  if (first) void app.whenReady().then(() => onDeepLink(first));
}
// Windows・Linux はディープリンクが新しいプロセスの引数で届く。同じ userData の echo は 1 つにして、先にいる方へ渡す
const holdsInstance = app.requestSingleInstanceLock();
// ログイン状態の暗号の鍵を作るのは、この権利を取った配布版の本体だけ（同時に起動した 2 つが別々の鍵を作って上書きしないように）
prepareSessionKey(app.isPackaged && holdsInstance);
if (!holdsInstance) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const url = argv.find((a) => a.startsWith(`${AUTH_SCHEME}://`));
    if (url) onDeepLink(url);
    else if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

void app.whenReady().then(() => {
  initSessionLog(app.getPath('userData'));
  // 旧形式の Claude のキーを「AI の接続」に移す（一度だけ）
  const aiMigration = migrateAiSettings(readSettings());
  if (aiMigration) writeSettings(aiMigration);
  // 前の版が 0644 で作った設定（平文のキーが入っていることがある）を、書き込みを待たずにほかのユーザーから読めなくする
  try {
    fs.chmodSync(settingsPath(), 0o600);
  } catch {
    // まだ無い・権限を変えられないファイルシステム
  }
  // 前の版が権限の指定なしで書いた会話（添付の中身が平文で入る）と仕事の記録を、本人だけが読めるようにする
  tightenPrivateTree(chatsDirAll());
  tightenPrivateTree(path.join(app.getPath('userData'), 'chats'));
  // テスト先ごとに置いていた会話を、全部のテスト先で共通の置き場へ移す（何度走っても、移すものが無ければ何もしない）
  try {
    migrateChatsToCommon(path.join(app.getPath('userData'), 'chats'), chatsDirAll());
  } catch (e) {
    console.error('会話を共通の置き場へ移せませんでした', e);
  }
  configureSystemPrompts({
    personalDir: path.join(app.getPath('userData'), 'prompts'),
    trusted: (root) => (readSettings().promptProjects ?? []).includes(projectKeyOf(root)),
    lang: currentLang,
  });
  // 配布版は ICNS を使う。開発時の Electron の Dock アイコンは白黒の開発用にする。
  if (process.platform === 'darwin' && !app.isPackaged) {
    app.dock?.setIcon(macIcon);
    // Dock・Cmd+Tab の名前は Electron.app の Info.plist から出る。npm run dev を通さず electron . で
    // 直接起動されたときも、次の起動から gnosis-echo-dev になるよう、ここでも書き換えておく
    spawn(process.execPath, [path.join(app.getAppPath(), 'scripts', 'dev-app-name.mjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore',
    }).on('error', () => {});
  }
  initTelemetry({
    read: () => readSettings().telemetry,
    write: (telemetry) => writeSettings({ telemetry }),
  });
  track('app_opened', {});
  // 前に送れなかったクラッシュの要約（「クラッシュの要約を送る」が on のときだけ）
  void sendCrashReports();
  // 開発起動ではブラウザ本体が無いことがある（ソースを取ってきただけの PC）。待たずに裏で揃える
  ensureDevBrowsers();
  updater = createUpdater({
    send: (status) => win?.webContents.send('update:status', status),
    getAutoCheck: () => readSettings().autoUpdateCheck !== false,
    setAutoCheck: (on) => writeSettings({ autoUpdateCheck: on }),
    getLastCheckAt: () => readSettings().lastUpdateCheckAt,
    setLastCheckAt: (at) => writeSettings({ lastUpdateCheckAt: at }),
    getChannel: () => updateChannel(readSettings().updateChannel, app.getVersion()),
  });
  onboarding.migrate();
  // 規約の同意と推奨設定（更新の自動確認を切る人がいる）が済むまで、更新の確認で外へ出ない
  startUpdates();
  // マージしてからアプリに戻ってきたときに気づけるよう、前面に来たときにも確認する（間隔は updater が見る）
  app.on('browser-window-focus', () => {
    if (updatesStarted) updater?.poke();
    win?.webContents.send('app:active', true);
  });
  // 会話の画面が「見ている間に来た返事か」を知るため（ページや別窓に焦点があると、描画側の document.hasFocus では分からない）。
  // echo の窓どうしの移動では一瞬どこにも焦点が無くなるので、少し待ってから見る
  app.on('browser-window-blur', () => {
    setTimeout(() => {
      if (!BrowserWindow.getFocusedWindow() && win && !win.isDestroyed()) win.webContents.send('app:active', false);
    }, 100);
  });
  // 閉じている間に CLI で流したテスト先を左の一覧に足す（#1339）
  dropTempTargets();
  addCliTargetsNow();
  resolveInitialProject();
  openTryTargetOnce();
  // 開き直されないまま残った新しいセッションの一時の置き場を消す。共通のセッションを何個も持てた頃の置き場は 1 つにまとめる。
  // 前の版が平文で書いたログイン状態の保存は暗号化し直す
  try {
    // 前の版で残した名前の無いブラウザは左の欄から外す（#1346。掃除より先に印を外し、置き場は日数で消える）
    unkeepAllAccounts(app.getPath('userData'));
    pruneFreshSessions(app.getPath('userData'), FRESH_SESSION_KEEP_DAYS, new Date(), keptStashIds(app.getPath('userData')));
    tidyKeptAccounts(app.getPath('userData'));
    migrateCommonSessions(app.getPath('userData'));
    // 開発起動はしない（作業フォルダごとに別のアプリ扱いで、起動のたびにキーチェーンの確認が出る。保存を開くときにだけ読む）
    if (app.isPackaged) sealStoredSessions(['sessions', 'fresh-sessions', 'common-sessions'].map((d) => path.join(app.getPath('userData'), d)));
  } catch {
    // 消せなくても起動する
  }
  const keyState = app.isPackaged ? sessionKeyState() : 'env';
  if (keyState !== 'keychain' && keyState !== 'env') {
    // 黙って平文で書き続けないよう、少なくとも記録に残す（鍵があるのに読めない = 別のアプリが作った鍵。キーチェーンアクセスで消すと作り直す）
    console.warn(`ログイン状態の保存を暗号化できません（鍵: ${keyState}）。平文で書きます`);
    sessionLog(`session-key state=${keyState} (not encrypting)`);
  }
  // 前回払い出してあった仕事を読み、途中だったものを再開する
  jobs.open();
  if (projectPath) track('project_opened', { how: 'startup' });
  registerIpc();
  // CLI を使うエージェント（Claude Code・Codex 等）が、人の見ているタブを読む・操作する口
  void serveControl({ app: controlAppName(), userData: app.getPath('userData'), handle: handleControl, link: (req, conn) => void (req.op === 'login-link' ? linkCliLogin(req, conn) : linkCliRun(req, conn)) })
    .then((c) => (closeControl = c.close))
    .catch((e) => console.error(`CLI からの口を開けませんでした: ${e instanceof Error ? e.message : String(e)}`));
  scheduler.startTimer();
  buildMenu();
  // 窓を出す前に直す（タスクバーのアイコンはショートカットから出る）。試されている起動は消えるので向け先にしない。
  // portable 版の execPath は終わると消える展開先なので、元の exe に向ける
  if (process.platform === 'win32' && app.isPackaged && !devEdition && holdsInstance && process.env.GNOSIS_ECHO_UNDER_TEST !== '1') {
    repairShortcuts(shell, shortcutPaths(app.getPath('appData'), app.getPath('desktop')), process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
  }
  createWindow();
  // 前回の途中で止まった（更新・終了）会話の返事と実行は、画面が受け取れるようになってから続きを始める
  win?.webContents.once('did-finish-load', () =>
    setTimeout(() => {
      void chats.resumeInterrupted();
      resumeInterruptedRun();
      resumeInterruptedExplore();
      scheduler.tick();
      if (projectPath) void observeReviewStep?.changes.opened(projectPath);
      awayWatch.start();
      backgroundReview.start();
      watchPresence();
    }, 1500),
  );
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// 終わる途中でランナーが落ちても「そのテストは終わった」と控えない（次に開いたとき続きから流す分を残す）
app.on('before-quit', () => {
  quitting = true;
});
let closeControl: (() => void) | null = null;
app.on('will-quit', () => {
  closeControl?.();
  awayWatch.stop();
  backgroundReview.stop();
  // 人が閉じた名前の無いブラウザ（⌘⇧T のために残していた置き場）を消す
  panes.forgetClosed();
  appWindows.closeAll();
  void androidWindows.closeAll();
  runRecords.close();
  urlSuggest.flush();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

type IssueOpened = { created: boolean; opened: boolean; copied: boolean; imageCopied?: boolean; url?: string; number?: number; reason?: string; /** 出す前に伏せた秘密らしい値の数 */ masked?: number; /** 作成画面に本文が入り切らず一部を省いたときの全文 */ fullBody?: string };
/** Issue の写し: 窓（PNG の data URL、ページの所は空）と、見えているページの写しと枠（CSS px）。width は窓の中の幅（CSS px） */
type IssueCapture = {
  /** ページを映していないときだけ echo の窓の写し */
  window: string | null;
  /** 写し全体の大きさ（DIP） */
  width: number;
  height: number;
  /** 見えているページの写しと、写し全体の中での位置（DIP） */
  pages: { shot: string; rect: { x: number; y: number; width: number; height: number }; url: string }[];
  skipped: boolean;
  /** 直前の操作（開いた URL・押したところ。同じセッションの直近 ISSUE_LOG_MS の分） */
  steps: ReportStep[];
  /** その画面の console のエラー・警告と失敗した通信（直近 ISSUE_LOG_MS の分） */
  console: BrowserLog[];
  requests: BrowserLog[];
  repo: string | null;
  /** 出す先を人が選べる（テスト先にリモートが無い） */
  canChooseRepo: boolean;
};
/** Issue に添える console・通信の失敗をさかのぼる長さと、種類ごとの上限 */
const ISSUE_LOG_MS = 15 * 60_000;
const ISSUE_LOG_MAX = 50;
/** Issue に添える直前の操作の上限（新しい方から） */
const ISSUE_STEPS_MAX = 30;

/**
 * push 先のリポジトリに Issue を作り、できた Issue をブラウザで開く。
 * 作れない（ログイン・権限が無い・GitHub/GitLab 以外）ときは、題と本文を入れた書く画面を開く。
 * URL に入り切らない長さなら本文を clipboard に入れて題だけで開く
 */
async function createIssueAndOpen(root: string, rawTitle: string, rawBody: string): Promise<IssueOpened> {
  // 作成画面の URL・クリップボードにも伏せた方を使う（gitCreateIssue も伏せるが、ここでは生の文から URL を作るので先に）
  const title = maskSecrets(rawTitle).text;
  const body = maskSecrets(rawBody).text;
  const r = await gitCreateIssue(root, { title, body }, undefined, undefined, forgeNetFor);
  if (r.state === 'created' && r.url) {
    await shell.openExternal(r.url);
    return { created: true, opened: true, copied: false, url: r.url, ...(r.number ? { number: r.number } : {}) };
  }
  const remote = await gitIssueRemoteUrl(root).catch(() => null);
  const kind = remote ? await forgeKindOf(remote) : null;
  const full = remote ? issueUrl(remote, title.trim(), body, kind) : null;
  if (!full) return { created: false, opened: false, copied: false, reason: r.reason ?? t('GitHub / GitLab 以外のリモートです') };
  if (full.length <= 7000) {
    await shell.openExternal(full);
    return { created: false, opened: true, copied: false, url: full, reason: r.reason };
  }
  clipboard.writeText(body);
  const short = issueUrl(remote!, title.trim(), t('（本文はクリップボードに入っています。貼り付けてください）'), kind);
  if (short) await shell.openExternal(short);
  return { created: false, opened: Boolean(short), copied: true, reason: r.reason };
}
