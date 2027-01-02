#!/usr/bin/env node
/**
 * gnosis-echo CLI。
 *
 * 何のためにあるか: このサービスは非エンジニア向けのデスクトップアプリだが、
 * CLI があれば **LLM がテストを作って実行し、結果を読んで直す** ことができる。
 * そのため出力は「人が読める形」と「機械が読める形(--json)」の両方を用意し、
 * 失敗時は必ず「何が起きたか・どのファイルを見ればいいか」を書く。
 */
// node:sqlite の実験的機能の警告を出さない（ほかの import より先）
import './quiet-warnings';
// 言語を先に決める（core の文は読み込んだときの言語で決まる）
import './lang-boot';
import { currentAppRuntime, relaunchIn } from './app-runtime';
// ログイン状態の保存は OS のキーチェーンの鍵（配布版のアプリが作る）で暗号化されている。CLI は読むだけで作らない
// （node が作った鍵はアプリから読めない）。子のランナーも受け継ぐ
process.env.GNOSIS_ECHO_SESSION_KEYCHAIN ??= 'read';
import fs from 'node:fs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { checkBase, kindOf, labelOf, matchExpect, NAME_OK, parsePlan, recordedSteps, resolveSteps, resultDir, resultLine, type SmokePlan, type SmokeResult, type SmokeSummary } from './browser-smoke';
import {
  CLERK_ENV,
  accountEnvName,
  prepareClerkTesting,
  PRIVACY_URL,
  PRIVACY_VERSION,
  TERMS_URL,
  TERMS_VERSION,
  acceptTerms,
  readOnboarding,
  termsAccepted,
  insightForAgents,
  FAILURE_CATEGORY_LABEL,
  CONNECTION_LABELS,
  DEFAULT_ACCOUNT,
  FlowNode,
  Project,
  casesToImport,
  loadModel,
  checkLinkItems,
  screensOfItem,
  testRouteScreens,
  securityStatus,
  readResets,
  removeReset,
  setReset,
  modelSummary,
  screenDepths,
  REPO_PROJECTS_DIR,
  findRepoRoot,
  initProject,
  initRepoProject,
  listRepoProjects,
  Step,
  allConnectionStatuses,
  clearConnectionToken,
  deleteSecret,
  hasSecret,
  keyringAvailable,
  secretNameProblem,
  secretOrigins,
  setConnectionToken,
  signInGithub,
  GITHUB_DEVICE_PAGE,
  signOutGoogleDrive,
  setSecret,
  setSecretOrigins,
  toOrigin,
  ORIGINS_ENV_PREFIX,
  stepJsonSchema,
  inboxJsonSchema,
  testConnection,
  type ConnectionService,
  type StepRecord,
  type NetRelay,
  type NetSummary,
  NetError,
  listNetConnections,
  readNetConnection,
  openNetRelay,
  removeNetConnection,
  resolveNetBin,
  saveNetConnection,
  stopNetRelay,
  openProjectWithEvidence,
  appsSharingUserData,
  appUserDataDir,
  RecordStore,
  sendResults,
  unsentResults,
  projectKeyOf,
  recordStats,
  RunTrigger,
  CHECK_EXIT_CODE,
  isAgentCheckRun,
  latestTestRun,
  overallCheck,
  type AgentCheckResult,
  formatSuccessRate,
  DEFAULT_STATS_DAYS,
  type StatRow,
  callApp,
  linkApp,
  type ControlLink,
  ensureLocalIgnored,
  projectLocalDir,
  findApp,
  listRunningApps,
  writeLocalTarget,
  type AppControlInfo,
  type ControlAiDraft,
  type ControlAsk,
  type ControlRunSummary,
  type ControlJudgeQuestion,
  type ControlJudgeVerdict,
  type TaskReply,
  type TaskTurn,
  type ControlChange,
  type ControlGuide,
  type ControlGuideAction,
  type ControlGuideCheck,
  type ControlReply,
  type ControlPage,
  type ReleaseFlow,
  type ReleaseFlowState,
  type ControlTab,
  type ControlTask,
  toA2aTask,
  isNetApi,
  isNetFailed,
  newRuleId,
  describeRule,
  describeConditions,
  GEO_PRESETS,
  NETWORK_PRESETS,
  CLOCK_SHIFTS,
  NET_ERROR_REASONS,
  readHistory,
  historyForAiText,
  type Conditions,
  type ControlStorage,
  type NetRule,
  type BookmarkTreeItem,
  addAccount,
  updateAccount,
  removeAccount,
  forgetSavedLogin,
  renameSecret,
  saveInbox,
  removeInbox,
  inboxSecretName,
  readInbox,
  probeInbox,
  mailOAuth,
  authorizeMailAccess,
  listMailWorkspaces,
  mailAccessReason,
  Reference,
  echoMailInbox,
  echoMailWhy,
  echoMailGrants,
  MailAccessError,
  waitMessage,
  inboxPreview,
  listFilesIn,
  fileUses,
  fileIn,
  fileOrTagIn,
  fileStoreOf,
  listFileTags,
  pullFiles,
  readFileTag,
  setLocalFileStore,
  clearResultPlace,
  connectResults,
  disconnectResults,
  resultKeyFrom,
  resultPlaceText,
  resultsStatus,
  setResultPhotos,
  setResultPlace,
  trackFile,
  untrackFile,
  importFileInto,
  placeFileInto,
  receivedDir,
  renameProjectFile,
  type ControlSchedule,
  type NetDetail,
  type NetEntry,
  NOTE_KIND_LABEL,
  INSIGHT_KIND_LABEL,
  addInsight,
  confirmInsight,
  deleteInsight,
  listInsights,
  insightLine,
  addNote,
  confirmNote,
  deleteNote,
  listNotes,
  notesForAgents,
  notesToText,
  shareNote,
  type NoteKind,
  type NoteEffect,
  TestGraph,
  type TestPlan,
  deleteTestGraph,
  hasAllTags,
  graphHasTask,
  listTestGraphs,
  normalizeTag,
  normalizeTags,
  planHand,
  planTest,
  testGraphJsonSchema,
  tagRule,
  tagsOf,
  tagRunLabel,
  testGraphPath,
  writeTestGraph,
  GitError,
  describeProjectGit,
  describeCatchUp,
  fileSwapRefusal,
  catchUp,
  catchUpState,
  fetchForCatchUp,
  lastFetch,
  type FetchOutcome,
  gitBranches,
  gitCommitProject,
  gitCreateBranch,
  gitLog,
  gitDiffFile,
  gitShowCommit,
  gitCommitFileDiff,
  gitStage,
  gitUnstage,
  gitDiscard,
  gitUndoCommit,
  gitFetch,
  gitPull,
  gitSync,
  gitStash,
  gitStashPop,
  gitAbort,
  gitContinue,
  type FileDiff,
  gitOpenPullRequest,
  gitCreateIssue,
  gitIssueOptions,
  chooseIssueRepo,
  gitPushWithPr,
  projectGitStatus,
  type CaseResult,
  type PlanUnit,
  DEVICE_IDS,
  addScreen,
  updateScreen,
  removeScreen,
  connectScreens,
  updateMove,
  updateHand,
  removeHand,
  setTestTags,
  setTestDevices,
  ScreenKind,
  isDevice,
  deviceLabel,
  runDevices,
  openLandedWrong,
  callerLabel,
  setControlCaller,
  type Device,
  checkMobileEnv,
  CONTROL_MEASURES,
  CONTROL_UPDATE_ACTIONS,
  CONTROL_SYNC_SECRETS,
  CONTROL_VAULT_STEPS,
  type ControlVaultStep,
  CONTROL_ACCOUNT_ACTIONS,
  type ControlUpdateAction,
  type ControlAccountAction,
  type ControlSettingsPatch,
  type ControlMeasure,
  type NetSpeed,
  type TabMemory,
  type ActionTiming,
  formatRate,
  formatBytes,
  formatDuration,
  timingMs,
  requireBaseUrl,
} from '@gnosis-echo/core';
import { resolveCaller } from './caller';
import { flagBool, flagList, flagString, parseArgv } from './args';
import { reportCliUsage } from './telemetry';
import { JOB_ANSWERED, JOB_HOLD, slimJobs } from './jobs';
import { serveMcp } from './mcp';
import { taskLabel, taskReport } from './task-report';
import { envLoginKind, envLoginProblem, parseStorageFlags } from './ci-login';
import { TASK_ENGINES, taskOnCli, type TaskEngine } from './task-ai';
import { junitXml, summaryMarkdown } from './ci-report';
import { exitCodeOf, importCasesViaRunner, openRunNet, runCases, sessionPathFor, type RunSummary, type RunTarget } from './run';
import { echoKeyRun } from './echo-key-ai';
import { allowRefDir, listReferences, searchReferences, showReference, syncRefs } from './ref';
import { HELP, helpFor, STEP_REFERENCE, TEST_REFERENCE } from './help';
import { buildAgentContext } from './agent-context';
import { SHORT_REQUEST, workContext } from './agent-request';
import { lookScreen, waitForAppLogin } from './browser';
import { yamlHint } from './yaml-hint';
import { APPIUM_VERSION, UIAUTOMATOR2_VERSION, appiumStatus, installAppium, type AppiumDeps } from './mobile-appium';
import { HOOK_COMMAND, hookEntry, hookInstalled, installHook, removeHook, userSettingsPath } from './changes-hook';
import { t, tc } from './i18n';
import { sameProject } from './same-project';
import { cmdCi } from './ci';
import { cmdWatch } from './watch-cmd';

// `gnosis-echo list | head -3` のように出力先が先に閉じられると EPIPE が飛ぶ。
// CLI としては正常な使い方なので、落ちずに静かに終わる。
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EPIPE') process.exit(0);
    throw e;
  });
}

function out(s: string): void {
  process.stdout.write(s + '\n');
}
function fail(message: string, code = 2): never {
  process.stderr.write(t('エラー: {message}', { message }) + '\n');
  process.exit(code);
}
function json(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

/**
 * --project 未指定なら、カレントディレクトリを遡ってプロジェクトを探す。
 * 各階層で project.yaml を見るほか、リポジトリのルートに着いたら echo-test/ の下も見る
 * （対象サービスが複数あるモノレポでは 1 つに決められないので --project を求める）。
 */
function resolveProject(explicit?: string): Project {
  const project = findProject(explicit);
  project.checkFormat();
  return project;
}

function findProject(explicit?: string): Project {
  if (explicit) {
    const root = path.resolve(explicit);
    if (!fs.existsSync(path.join(root, 'project.yaml'))) {
      fail(t('{root} に project.yaml がありません。`gnosis-echo init` で作成できます', { root }));
    }
    return openProjectWithEvidence(root, appUserDataDir()).project;
  }
  let dir = process.cwd();
  for (;;) {
    // 証拠（録画・trace）はアプリと同じ userData/evidence/<鍵>/ に置く（リポジトリの中に runs/ を作らない）
    if (fs.existsSync(path.join(dir, 'project.yaml'))) return openProjectWithEvidence(dir, appUserDataDir()).project;
    const found = listRepoProjects(dir);
    if (found.length === 1) return openProjectWithEvidence(found[0]!.dir, appUserDataDir()).project;
    if (found.length > 1) {
      fail(
        t('{dir} にプロジェクトが {n} つあります。--project で選んでください:', { dir: path.join(dir, REPO_PROJECTS_DIR), n: found.length }) + '\n' +
          found.map((f) => `  --project ${f.dir}`).join('\n'),
      );
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  fail(
    t('プロジェクトが見つかりません。--project <ディレクトリ> を指定するか、project.yaml のあるディレクトリ（またはリポジトリの中）で実行してください'),
  );
}

function statusMark(status: string): string {
  if (status === 'passed') return '✓';
  if (status === 'failed') return '✗';
  if (status === 'skipped') return '−';
  return '!';
}

// ---- init ----------------------------------------------------------------
const PLEDGE = t('検証するのは、自分が管理しているか、検証する権限を持っているサービスだけです');

function cmdAcceptTerms(flags: Record<string, string | true>): void {
  const dir = appUserDataDir();
  if (termsAccepted(readOnboarding(dir)) && !flagBool(flags, 'yes')) {
    out(t('同意済みです（利用規約 {version}）', { version: TERMS_VERSION }));
    return;
  }
  if (!flagBool(flags, 'yes')) {
    out(t('利用規約（{version}）: {url}', { version: TERMS_VERSION, url: TERMS_URL }));
    out(t('プライバシーポリシー（{version}）: {url}', { version: PRIVACY_VERSION, url: PRIVACY_URL }));
    out('');
    out(t('読んだうえで、次の 2 つに同意する場合は gnosis-echo accept-terms --yes を実行してください。'));
    out(`  - ${t('利用規約とプライバシーポリシーに同意します')}`);
    out(`  - ${PLEDGE}`);
    return;
  }
  acceptTerms(dir, 'cli');
  out(t('利用規約（{version}）への同意と宣誓を記録しました', { version: TERMS_VERSION }));
}

function requireTerms(): void {
  if (termsAccepted(readOnboarding(appUserDataDir()))) return;
  fail(
    t('利用規約への同意がまだです。アプリを開いて同意するか、本文（{url}）を読んだうえで gnosis-echo accept-terms --yes を実行してください', { url: TERMS_URL }),
  );
}

function cmdInit(positional: string[], flags: Record<string, string | true>): void {
  const url = flagString(flags, 'url');
  if (!url) {
    fail(t('usage: gnosis-echo init [ディレクトリ] --url <対象サービスのURL> [--name <名前>]'));
  }
  let project: Project;
  if (positional[0]) {
    // 置き場所を明示されたらそこに作る（従来どおり。git 管理外のフォルダもこれ）
    const root = path.resolve(positional[0]);
    project = initProject(root, { name: flagString(flags, 'name') ?? path.basename(root), baseUrl: url });
  } else {
    // 省略時: カレントがリポジトリの中なら、そのルートの echo-test/ に作る。
    // リポジトリでなければカレントそのものをプロジェクトにする
    const cwd = process.cwd();
    const repo = findRepoRoot(cwd);
    if (repo) {
      project = initRepoProject(repo, { name: flagString(flags, 'name') ?? path.basename(repo), baseUrl: url });
    } else {
      project = initProject(cwd, { name: flagString(flags, 'name') ?? path.basename(cwd), baseUrl: url });
    }
  }
  out(t('プロジェクトを作成しました: {root}', { root: project.root }));
  out(t('  設定: {path}', { path: project.configPath }));
  out(t('  テストの置き場: {path}', { path: path.join(project.root, 'tests') }));
  out(t('  .gitignore: _local/（この PC だけの設定）を git に入れない'));
  out(t('  AGENTS.md / CLAUDE.md: エージェント向けの入口（最初に gnosis-echo agent-context を読む）'));
  out('');
  out(t('次にやること:'));
  out(t('  1) gnosis-echo agent-context    … コマンド・テストの形・注意を読む（人なら gnosis-echo schema --test）'));
  out(t('  2) gnosis-echo test add --file test.yaml   … 操作と確認をつないだテストを書く'));
  out(t('  3) gnosis-echo run --all          … 実行する'));
}

// ---- テスト（tests/）の読み方 -----------------------------------------------
/** アカウントの表示名（project.yaml の accounts。無ければ id） */
function accountLabelOf(project: Project, id: string): string {
  const config = project.readConfig();
  return config.accounts.find((a) => a.id === id)?.label ?? (id === DEFAULT_ACCOUNT ? config.defaultAccountLabel : undefined) ?? id;
}

/** そのテスト（または操作）の最新の実行結果。runs は新しい順 */
function latestResultOf(project: Project, id: string): { runId: string; result: CaseResult } | null {
  for (const run of project.listRuns()) {
    if (!run.cases.some((c) => c.caseId === id)) continue;
    const result = project.readCaseResult(run.runId, id);
    if (result) return { runId: run.runId, result };
  }
  return null;
}

/** テスト 1 本の一覧の行（アプリの一覧と同じ内容） */
type TestRow = {
  id: string;
  title: string;
  purpose: string;
  features: string[];
  /** 使うアカウント（表示名、実行順） */
  accounts: string[];
  units: number;
  /** 整えたタグ（形に合わないものは落として problems に出る） */
  tags: string[];
  /** 直すところ（空なら走らせられる） */
  problems: string[];
  /** 注意（走らせられるが直したほうがよいもの） */
  warnings: string[];
  last: { runId: string; status: 'passed' | 'failed'; features: CaseResult['features'] } | null;
};

function testRows(project: Project): TestRow[] {
  return listTestGraphs(project).map((e) => {
    if (!e.ok) {
      return { id: e.file.replace(/\.ya?ml$/, ''), title: e.title ?? e.file, purpose: '', features: [], accounts: [], units: 0, tags: [], problems: [t('読み込めません — {error}', { error: e.error })], warnings: [], last: null };
    }
    const { plan, problems, warnings } = planTest(project, e.graph.id);
    const last = latestResultOf(project, e.graph.id);
    return {
      id: e.graph.id,
      title: e.graph.title,
      purpose: e.graph.purpose,
      features: plan?.features ?? e.graph.features,
      accounts: [...new Set(plan?.units.map((u) => accountLabelOf(project, u.account)) ?? [])],
      units: plan?.units.length ?? 0,
      tags: plan?.tags ?? tagsOf(e.graph),
      problems,
      warnings,
      last: last ? { runId: last.runId, status: last.result.status, features: last.result.features } : null,
    };
  });
}

const FEATURE_LABEL: Record<string, string> = { confirmed: tc('feature', '確かめた'), failed: tc('feature', '落ちた'), unverified: tc('feature', '確かめられなかった') };
const UNIT_LABEL: Record<string, string> = { passed: tc('unit', '通った'), failed: tc('unit', '落ちた'), notRun: tc('unit', 'やっていない') };

const CHECK_LABEL: Record<AgentCheckResult, string> = { passed: tc('check', '通った'), failed: tc('check', '違った'), unverified: tc('check', '確かめられなかった') };
const CHECK_MARK: Record<AgentCheckResult, string> = { passed: '✓', failed: '✗', unverified: '−' };
function featureMark(status: string | undefined): string {
  return status === 'confirmed' ? '✓' : status === 'failed' ? '✗' : status === 'unverified' ? '−' : '·';
}

/** タグを 1 行に（「#smoke #nightly」。記録の label にも同じ形で入れる。形は core の tagRunLabel でアプリと同じ） */
const tagsLine = tagRunLabel;

/** 機能ごとの結果を 1 行に（「✓ フィルター  ✗ 通知」） */
function featuresLine(features: string[], results: CaseResult['features'] | undefined): string {
  return features
    .map((f) => {
      const st = results?.find((x) => x.feature === f)?.status;
      return `${featureMark(st)} ${f}`;
    })
    .join('  ');
}

// ---- list ----------------------------------------------------------------
/**
 * cases/ の test: true（木の葉をテストにする印）は今の形ではテストにならない。LLM が古いファイルを手本に
 * 書き足して「一覧に出ない」となった（2026-10-21）ので、見つけたら直すところとして言う
 */
const LEGACY_TEST_PROBLEM = t(
  '古い形のテスト（cases/ の test: true）。テスト一覧にも run にも出ない。tests/<id>.yaml に gnosis-echo test add で書き直す（書き方: gnosis-echo schema --test）',
);

/** tests/ に無い id が古い形のテスト（cases/ の test: true）なら、そう言う */
function testNotFound(project: Project, id: string): never {
  const legacy = project.listNodes().find((e) => e.ok && e.node.id === id && e.node.test);
  if (legacy) fail(t('テスト "{id}" は tests/ にありません。cases/{id}.yaml は古い形のテスト（test: true）で、テスト一覧にも run にも出ない。tests/{id}.yaml に gnosis-echo test add で書き直す（書き方: gnosis-echo schema --test）', { id }));
  fail(t('テスト "{id}" が見つかりません（gnosis-echo list で確認）', { id }));
}


function cmdList(project: Project, flags: Record<string, string | true>): void {
  const entries = project.listNodes();
  const config = project.readConfig();
  const tests = testRows(project);
  const rows = entries.map((e) =>
    e.ok
      ? {
          id: e.node.id,
          title: e.node.title,
          test: e.node.test,
          from: e.node.from ?? null,
          steps: e.node.steps.length,
          error: null as string | null,
          problem: e.node.test ? LEGACY_TEST_PROBLEM : (null as string | null),
        }
      : // 読めなかったファイルは、id の代わりにファイル名を出す（どれを直せばいいか分かるように）
        { id: e.file, title: null, test: null, from: null, steps: null, error: e.error, problem: null },
  );
  const loaded = loadModel(project);
  if (flagBool(flags, 'json')) {
    const sum = modelSummary(loaded.model, null);
    json({
      project: config.name,
      baseUrl: config.baseUrl,
      tests,
      model: {
        ...sum,
        operations: loaded.model.screens.flatMap((scr) => scr.hands.filter((h) => h.kind === 'op').map((h) => ({ id: h.id, title: h.title, screen: scr.id, screenTitle: scr.title, accounts: h.accounts ?? [], makes: Object.keys(h.makes ?? {}), stale: !!h.stale }))),
        problems: loaded.problems,
      },
      nodes: rows,
    });
    return;
  }
  out(t('{name}  対象: {url}', { name: config.name, url: config.baseUrl || config.target.kind }));
  out('');
  // テスト = 操作と確認を順序つきでつないだもの（tests/）。run --all はこちらを優先する
  out(t('テスト（tests/）: {n} 本', { n: tests.length }));
  if (tests.length === 0) {
    out(t('  まだありません。gnosis-echo test add --file <yaml> で書く（書き方: gnosis-echo schema --test）'));
  }
  for (const tr of tests) {
    const mark = tr.problems.length ? '!' : tr.last ? statusMark(tr.last.status) : '·';
    const lastRun = tr.last ? t(' / 最後の実行: {runId}', { runId: tr.last.runId }) : t(' / 未実行');
    out(`  ${mark} ${tr.id}  ${tr.title}  [${tr.accounts.join(' → ') || '-'} / ${t('{n} 節', { n: tr.units })}${lastRun}]${tr.tags.length ? `  ${tagsLine(tr.tags)}` : ''}`);
    if (tr.features.length > 0) out(t('      機能: {line}', { line: featuresLine(tr.features, tr.last?.features) }));
    for (const m of tr.problems) out(t('      直すところ: {m}', { m }));
    for (const m of tr.warnings) out(t('      注意: {m}', { m }));
  }
  out('');
  // 遷移図 = 対象の画面と、画面のあいだの手（移動・操作）。操作はテストの節から use: <id> で使う
  const sum = modelSummary(loaded.model, null);
  out(t('遷移図（model/）: 画面 {screens}・移動 {moves}・操作 {ops}', { screens: sum.screens, moves: sum.moves, ops: sum.ops }) + (sum.stale ? t('・古い手 {n}', { n: sum.stale }) : ''));
  if (sum.screens === 0) out(t('  まだありません。アプリで対象を探検するか、操作（cases/）があれば gnosis-echo model import で移す'));
  for (const scr of loaded.model.screens) {
    for (const h of scr.hands) {
      if (h.kind !== 'op') continue;
      const tags = [
        t('画面: {title}', { title: scr.title }),
        ...(h.accounts?.length ? [h.accounts.join(LIST_SEP)] : []),
        ...(h.makes ? [t('作る: {names}', { names: Object.keys(h.makes).join(LIST_SEP) })] : []),
        ...(h.stale ? [tc('cli', '古い')] : []),
      ];
      out(t('  操作 {id}  {title}  [{tags}]', { id: h.id, title: h.title, tags: tags.join(' / ') }));
    }
  }
  for (const m of loaded.problems) out(t('  直すところ: {m}', { m }));
  if (rows.length > 0) {
    out('');
    // 操作（cases/ の木）= まだ遷移図に移していない古い形。model import で遷移図の手にする
    out(t('まだ遷移図に移していない操作（cases/）: {n} 件（gnosis-echo model import で移す）', { n: rows.length }));
  }
  for (const r of rows) {
    if (r.error) {
      out(t('  !  {id}  読み込めません: {error}', { id: r.id, error: r.error }));
      continue;
    }
    const kind = r.test ? t('印あり') : t('状態  ');
    out(
      `  ${kind} ${r.id}  ${r.title}` +
        `  [${t('{n}ステップ', { n: r.steps ?? 0 })}${r.from ? t(' / 親: {from}', { from: r.from }) : ''}]`,
    );
    if (r.problem) out(t('      直すところ: {m}', { m: r.problem }));
  }
  out('');
  out(t('run --all が走らせるもの: テスト {n} 本', { n: tests.filter((tr) => tr.problems.length === 0).length }));
}

/** 名前を並べる区切り（日本語は「・」） */
const LIST_SEP = tc('sep', '・');

// ---- checks screens（テスト ↔ 画面）--------------------------
/** テストが通る画面。遷移図の上で通る画面（route）を、テストごとに出す */
async function cmdCheckScreens(project: Project, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const sub = positional[0];
  const asJson = flagBool(flags, 'json');
  const usage = 'usage: gnosis-echo checks screens [--screen <id>] [--json]';
  // 行 = tests/ のテスト（守りを通した読み取り結果だけ。ここで tests/ を読み直さない）
  const items = checkLinkItems(project);
  if (items.length === 0) fail(t('テストがありません（tests/ が空です。gnosis-echo test add で足す）'));
  const { model } = loadModel(project);
  const titleOf = (id: string) => model.screens.find((s) => s.id === id)?.title ?? id;
  if (sub !== 'screens') fail(usage);
  const routes = testRouteScreens(project, model);
  const onlyScreen = flagString(flags, 'screen');
  if (onlyScreen && !model.screens.some((sc) => sc.id === onlyScreen)) fail(t('画面 "{id}" が遷移図にありません（gnosis-echo model show で確認）', { id: onlyScreen }));
  const rows = items
    .map((i) => ({
      id: i.id,
      number: i.number ?? null,
      feature: i.feature ?? null,
      content: i.content,
      tests: i.tests ?? [],
      screens: screensOfItem(i, routes).map((sc) => ({ id: sc.id, title: titleOf(sc.id), by: sc.by, tests: sc.tests })),
    }))
    // --screen はその画面を通る行だけ（右の欄「この画面」と同じ見え方）
    .filter((r) => !onlyScreen || r.screens.some((sc) => sc.id === onlyScreen));
  if (asJson) {
    json({ items: rows });
    return;
  }
  for (const r of rows) {
    out(`${r.screens.length > 0 ? '·' : '!'} ${r.number ? `${r.number}. ` : ''}${r.id}  ${r.content}`);
    if (r.screens.length) out(t('      通る画面: {list}', { list: r.screens.map((sc) => `${sc.title}${sc.by === 'human' ? tc('by', '（確定）') : ''}`).join(LIST_SEP) }));
    else out(t('      遷移図を通りません（節が遷移図の手を使っていない）'));
  }
}

// ---- model（対象の画面と手）-------------------------------------------------
async function cmdModel(project: Project, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const sub = positional[0];
  const asJson = flagBool(flags, 'json');
  const usage = 'usage: gnosis-echo model show [--json] | model import [--json] [--keep-cases]';
  if (sub === 'show' || sub === undefined) {
    const loaded = loadModel(project);
    const { model: rawModel, problems } = loaded;
    const visible = (i: Parameters<typeof insightForAgents>[0]) => flagBool(flags, 'all') || insightForAgents(i, flagString(flags, 'account'));
    const model = { screens: rawModel.screens.map((s) => ({ ...s, insights: s.insights?.filter(visible), hands: s.hands.map((h) => ({ ...h, insights: h.insights?.filter(visible) })) })) };
    const depths = screenDepths(model, null);
    const screens = [...model.screens].sort((a, b) => (depths.get(a.id) ?? 99) - (depths.get(b.id) ?? 99) || a.id.localeCompare(b.id));
    if (asJson) {
      // --all のときだけ、画面ごとのこの PC の受動の確認（security: 件数・確かめた時刻・記録を読めない）も出す
      const security = flagBool(flags, 'all') ? securityStatus(project, loaded) : null;
      json({ ...modelSummary(model, null), screens: screens.map((s) => ({ ...s, depth: depths.get(s.id) ?? null, ...(security?.[s.id] ? { security: security[s.id] } : {}) })), problems });
      return;
    }
    const sum = modelSummary(model, null);
    out(t('遷移図: 画面 {screens}・移動 {moves}・操作 {ops}', { screens: sum.screens, moves: sum.moves, ops: sum.ops }) + (sum.stale ? t('・古い手 {n}', { n: sum.stale }) : ''));
    if (sum.screens === 0) out(t('  まだありません。アプリで対象を探検するか、操作（cases/）があれば gnosis-echo model import で移す'));
    // 「開始 」と同じ幅の空白（全角は 2 桁）
    const startMark = `${tc('screen', '開始')} `;
    const pad = ' '.repeat([...startMark].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0));
    for (const s of screens) {
      const d = depths.get(s.id) ?? 99;
      const kindLabel = s.kind === 'menu' ? tc('screenKind', 'メニュー') : s.kind === 'dialog' ? tc('screenKind', 'ダイアログ') : tc('screenKind', '画面');
      const tags = [kindLabel, t('深さ {d}', { d: d >= 99 ? '?' : d }), ...(s.accounts?.length ? [s.accounts.join(LIST_SEP)] : [])];
      out(`${s.start ? startMark : pad}${s.id}  ${s.title}  ${s.path}  [${tags.join(' / ')}]`);
      for (const i of s.insights ?? []) out(t('        気づき {line}', { line: insightLine(i).slice(2) }));
      for (const h of s.hands) {
        const kind = h.kind === 'move' ? tc('hand', '移動') : tc('hand', '操作');
        const extra = [
          h.to ? `→ ${model.screens.find((x) => x.id === h.to)?.title ?? h.to}` : '',
          h.makes ? t('作る: {names}', { names: Object.keys(h.makes).join(LIST_SEP) }) : '',
          h.cleanup?.length ? t('後始末 {n} 手', { n: h.cleanup.length }) : '',
          h.accounts?.length ? h.accounts.join(LIST_SEP) : '',
          h.stale ? tc('cli', '古い') : '',
          h.changes?.length ? t('変える状態: {names}', { names: h.changes.join(LIST_SEP) }) : '',
          h.origin?.note ?? '',
        ].filter(Boolean);
        out(`        ${kind} ${h.id}  ${h.title}${extra.length ? `  [${extra.join(' / ')}]` : ''}`);
        for (const i of h.insights ?? []) out(t('            気づき {line}', { line: insightLine(i).slice(2) }));
      }
    }
    for (const m of problems) out(t('直すところ: {m}', { m }));
    if (problems.length > 0) process.exit(1);
    return;
  }
  if (sub === 'reset') {
    // 戻せない状態の戻し方: model reset <状態> (--goto <パス> | --file <手の YAML>) [--to <画面 id>] [--account <id>] | --remove | 引数なしで一覧
    const state = positional[1]?.trim();
    if (!state) {
      const { resets, problems } = readResets(project);
      if (asJson) return json({ resets, problems });
      for (const r of resets) out(`${r.state}  ${r.steps.map((s) => s.describe).join(' → ')}${r.to ? `  → ${r.to}` : ''}`);
      for (const p of problems) out(`! ${p}`);
      return;
    }
    const done = (message: string, ok = true) => (asJson ? json({ ok, state, message }) : out(message));
    if (flagBool(flags, 'remove')) {
      const removed = removeReset(project, state);
      return done(removed ? t('戻し方「{state}」を消しました', { state }) : t('戻し方「{state}」はありません', { state }), removed);
    }
    const goto = flagString(flags, 'goto');
    const file = flagString(flags, 'file');
    if (!goto === !file) throw new Error('usage: gnosis-echo model reset [<state> (--goto <path> | --file <steps.yaml>) [--to <screen>] [--account <id>] [--replace] | <state> --remove]');
    const to = flagString(flags, 'to');
    const account = flagString(flags, 'account');
    const { model: current } = loadModel(project);
    if (to && !current.screens.some((s) => s.id === to)) throw new Error(t('戻し方「{state}」: 画面 {to} が遷移図にありません', { state, to }));
    if (current.resets?.some((r) => r.state === state) && !flagBool(flags, 'replace')) throw new Error(t('戻し方「{state}」は既にあります。置き換えるなら --replace を付けてください', { state }));
    const steps = goto ? [{ action: 'goto', path: goto, describe: t('{path} を開く', { path: goto }) }] : YAML.parse(fs.readFileSync(file as string, 'utf8'));
    setReset(project, { state, steps, ...(to ? { to } : {}), ...(account ? { accounts: [account] } : {}) });
    return done(t('戻し方「{state}」を残しました', { state }));
  }
  if (sub === 'import') {
    const ids = casesToImport(project);
    if (ids.length === 0) {
      if (asJson) json({ placed: [], unplaced: [], screensAdded: [], retargeted: [], problems: [] });
      else out(t('移す操作（cases/）がありません'));
      return;
    }
    const accountIds = [DEFAULT_ACCOUNT, ...project.readConfig().accounts.map((a) => a.id)];
    const storages: Record<string, string> = {};
    for (const a of accountIds) {
      const p = sessionPathFor(project, a);
      if (fs.existsSync(p)) storages[a] = p;
    }
    const missing = missingLogins(project, accountIds);
    if (!asJson) {
      out(t('操作 {n} 件を遷移図に移します（木を根から再生するので数分かかります）', { n: ids.length }));
      if (missing.length) out(t('  ログインの保存が無いアカウント: {accounts}（その道の操作はログイン画面で止まり、開始画面からの操作として残ります）', { accounts: missing.join(tc('sep', '、')) }));
    }
    const summary = await importCasesViaRunner(project, storages, {
      keepCases: flagBool(flags, 'keep-cases'),
      onEvent: (e) => {
        if (asJson || e.type !== 'import:node') return;
        out(`  ${e.status === 'placed' ? (e.error ? '!' : '✓') : '×'} ${e.id}${e.error ? `  ${e.error}` : ''}`);
      },
    });
    if (asJson) {
      json(summary);
    } else {
      out('');
      out(t('載せた操作 {placed} 件、載せられなかった操作 {unplaced} 件（開始画面からの操作として残した）、足した画面 {screens}', { placed: summary.placed.length, unplaced: summary.unplaced.length, screens: summary.screensAdded.length }));
      for (const u of summary.unplaced) out(`  × ${u.id}: ${u.reason}`);
      for (const r of summary.retargeted) out(t('  テスト {test} の use を {from} → {to} に付け替えた', { test: r.test, from: r.from, to: r.to }));
      for (const m of summary.problems) out(t('  直すところ: {m}', { m }));
      out(t('中身は gnosis-echo model show'));
    }
    if (summary.problems.length > 0) process.exit(1);
    return;
  }
  if (await modelEdit(project, positional, flags)) return;
  fail(usage);
}

/** 画面の遷移図で人が直す操作（画面の追加・直す・消す、つなぐ、移動の行き先・押すもの、手の中身・消す）。扱ったら true */
async function modelEdit(project: Project, positional: string[], flags: Record<string, string | true>): Promise<boolean> {
  const [sub, verb] = positional;
  const asJson = flagBool(flags, 'json');
  const show = (v: unknown, line: string) => (asJson ? json(v) : out(line));
  const kind = () => (flagString(flags, 'kind') === undefined ? undefined : ScreenKind.parse(flagString(flags, 'kind')));
  try {
    if (sub === 'screen' && verb === 'add') {
      const s = addScreen(project, { title: flagString(flags, 'title') ?? '', path: flagString(flags, 'path') ?? '', kind: kind() });
      show(s, t('画面を足しました: {id}（{path}）', { id: s.id, path: s.path }));
      return true;
    }
    if (sub === 'screen' && (verb === 'edit' || verb === 'rm')) {
      const id = positional[2];
      if (!id) fail(t('画面の id を渡してください（gnosis-echo model show で見える）'));
      if (verb === 'rm') {
        const r = removeScreen(project, id);
        show(r, t('画面を消しました: {id}（消した手 {n}・行き先を外した手 {m}）', { id, n: r.removedHands.length, m: r.detachedHands.length }));
        return true;
      }
      const s = updateScreen(project, id, { title: flagString(flags, 'title'), path: flagString(flags, 'path'), kind: kind(), ...(flagBool(flags, 'start') ? { start: true as const } : {}) });
      show(s, t('画面を直しました: {id}', { id: s.id }));
      return true;
    }
    if (sub === 'connect') {
      const [from, to] = positional.slice(1);
      if (!from || !to) fail(t('つなぐ画面の id を 2 つ渡してください（元 → 先）'));
      const { hand } = connectScreens(project, from, to);
      show(hand, t('移動の手を足しました: {id}（{from} → {to}）', { id: hand.id, from, to }));
      return true;
    }
    if (sub === 'move') {
      const id = positional[1];
      if (!id) fail(t('移動の手の id を渡してください'));
      const control = flagString(flags, 'control');
      const sep = control?.indexOf(':') ?? -1;
      if (control !== undefined && sep <= 0) fail(t('--control は <role>:<name> の形で渡してください（例: link:設定）'));
      const via = flagBool(flags, 'goto') ? ('goto' as const) : control ? { control: { role: control.slice(0, sep), name: control.slice(sep + 1), ...(flagString(flags, 'selector') ? { selector: flagString(flags, 'selector')! } : {}) } } : undefined;
      const { hand } = updateMove(project, id, { ...(flagString(flags, 'to') ? { to: flagString(flags, 'to')! } : {}), ...(via ? { via } : {}) });
      show(hand, t('移動の手を直しました: {id}', { id: hand.id }));
      return true;
    }
    if (sub === 'hand' && (verb === 'edit' || verb === 'rm')) {
      const id = positional[2];
      if (!id) fail(t('手の id を渡してください（gnosis-echo model show で見える）'));
      if (verb === 'rm') {
        const r = removeHand(project, id);
        if (!r) fail(t('手「{id}」が遷移図にありません', { id }), 1);
        show({ removed: id }, t('手を消しました: {id}', { id }));
        return true;
      }
      // --file / --stdin は { steps?, cleanup? } の YAML（画面の「直した案を採る」と同じ中身）
      const body = flagString(flags, 'file') || flagBool(flags, 'stdin') ? ((YAML.parse(flagString(flags, 'file') ? fs.readFileSync(flagString(flags, 'file')!, 'utf8') : fs.readFileSync(0, 'utf8')) ?? {}) as Record<string, unknown>) : {};
      const patch = {
        ...(flagString(flags, 'title') !== undefined ? { title: flagString(flags, 'title')! } : {}),
        ...(body.steps !== undefined ? { steps: body.steps as Step[] } : {}),
        ...(body.cleanup !== undefined ? { cleanup: body.cleanup as Step[] } : {}),
      };
      if (Object.keys(patch).length === 0) fail(t('--title か、steps / cleanup を書いた YAML（--file / --stdin）を渡してください'));
      const { hand } = updateHand(project, id, patch);
      show(hand, t('手を直しました: {id}', { id: hand.id }));
      return true;
    }
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e), 1);
  }
  return false;
}

// ---- test（tests/ の読み書き・検査）----------------------------------------
function readYamlInput(flags: Record<string, string | true>): unknown {
  const file = flagString(flags, 'file');
  const raw = file ? fs.readFileSync(file, 'utf8') : flagBool(flags, 'stdin') ? fs.readFileSync(0, 'utf8') : '';
  if (!raw.trim()) fail(t('テストの YAML を --file <yaml> か --stdin で渡してください（書き方: gnosis-echo schema --test）'));
  try {
    return YAML.parse(raw);
  } catch (e) {
    fail(t('YAML を読めません: {error}', { error: e instanceof Error ? e.message : String(e) }) + `\n${yamlHint(raw, e)}`);
  }
}

/** 展開した節を 1 行に（test show の人向け） */
function unitLine(project: Project, u: PlanUnit, i: number): string {
  const who = accountLabelOf(project, u.account);
  const after = u.after.length ? t('（{ids} の後）', { ids: u.after.join(', ') }) : '';
  const as = t('{who} として', { who });
  if (u.kind === 'task') {
    const k = u.task!;
    const limits = t('上限 {m} 分・{a} 手', { m: k.limits.minutes, a: k.limits.actions });
    return `  ${i + 1}. [${t('タスク')}] ${k.goal}  ${as}${after}  ${t('役柄: {persona}', { persona: k.persona })}${t('／')}${limits}${k.confirms ? `${t('／')}${t('確かめる: {feature}', { feature: k.confirms })}` : ''}`;
  }
  if (u.kind === 'check') {
    const c = u.check!;
    const rel = c.causedBy ? t('原因: {id}', { id: c.causedBy }) : c.pairOf ? t('対: {id}', { id: c.pairOf }) : c.waiver ? t('効き目は見ない: {reason}', { reason: c.waiver }) : '';
    const tag = c.negative ? t('確認・無い') : t('確認・有る');
    return `  ${i + 1}. [${tag}] ${u.title}  ${as}${after}  ${t('確かめる: {feature}', { feature: c.confirms })}${rel ? `${t('／')}${rel}` : ''}`;
  }
  const makes = Object.keys(u.makes);
  const tail = [
    t('{n} 手', { n: u.steps.length }),
    ...(u.cleanup.length ? [t('後始末 {n}', { n: u.cleanup.length })] : []),
    ...(makes.length ? [t('作る: {names}', { names: makes.join(', ') })] : []),
    ...(u.source.op ? [t('操作 {id}', { id: u.source.op })] : []),
  ].join(LIST_SEP);
  return `  ${i + 1}. [${tc('unitKind', '操作')}] ${u.title}  ${as}${after}  ${tail}`;
}

/** --tag <名>（繰り返し可）を整えて返す。形に合わなければ使い方の誤り */
function parseTagFlags(argv: string[]): string[] {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--tag' && (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))) {
      fail(t('--tag にはタグ名が必要です（例: --tag smoke）'));
    }
  }
  const tags: string[] = [];
  for (const raw of flagList(argv, 'tag')) {
    const tag = normalizeTag(raw);
    if (tag === null) fail(t('タグ "{tag}" は形に合いません（{rule}）', { tag: raw, rule: tagRule() }));
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/** テストのタグに --tag の分を足す。全部が形に合うなら整えた形（小文字・重複なし）で書き、合わないものがあればそのまま残して注意に出す（人が直せるように） */
function withTags(graph: TestGraph, extra: string[]): TestGraph {
  const raw = [...(graph.tags ?? []), ...extra];
  if (raw.length === 0) return graph;
  const { tags, issues } = normalizeTags(raw);
  return { ...graph, tags: issues.length === 0 ? tags : raw };
}

async function cmdTest(project: Project, argv: string[], positional: string[], flags: Record<string, string | true>): Promise<void> {
  const sub = positional[0];
  const asJson = flagBool(flags, 'json');
  const usage =
    'usage: gnosis-echo test add (--file <yaml> | --stdin) [--tag <name>] | test check <id> | test show <id> | test rm <id>';
  if (sub === 'add') {
    // --tag は YAML の tags に足す（形は core で検査。合わなければ書かずに使い方の誤り）
    const extraTags = parseTagFlags(argv);
    const parsed = TestGraph.safeParse(readYamlInput(flags));
    if (!parsed.success) {
      const detail = parsed.error.issues.map((iss) => `      ${iss.path.join('.') || '(root)'}: ${iss.message}`).join('\n');
      fail(`${t('テストの形が不正です:')}\n${detail}\n${t('書ける形は gnosis-echo schema --test（--json で JSON Schema）')}`);
    }
    const graph = withTags(parsed.data, extraTags);
    const file = testGraphPath(project, graph.id);
    const existed = fs.existsSync(file);
    writeTestGraph(project, graph);
    const { plan, problems, warnings } = planTest(project, graph.id);
    if (asJson) {
      json({ id: graph.id, path: file, updated: existed, units: plan?.units.length ?? 0, problems, warnings });
    } else {
      out(existed ? t('更新しました: {file}', { file }) : t('作成しました: {file}', { file }));
      if (plan) out(`  ${graph.title} / ${t('{n} 節', { n: plan.units.length })} / ${t('機能: {names}', { names: plan.features.join(', ') })}${plan.tags.length ? ` / ${t('タグ: {tags}', { tags: tagsLine(plan.tags) })}` : ''}`);
      for (const m of problems) out(t('  直すところ: {m}', { m }));
      for (const m of warnings) out(t('  注意: {m}', { m }));
      if (problems.length === 0) out(t('  走らせる: gnosis-echo run --test {id}', { id: graph.id }));
    }
    // 書けたが走らせられない。LLM が気づけるよう非 0 で返す
    process.exit(problems.length > 0 ? 1 : 0);
  }
  const id = positional[1];
  if (!sub || !id) fail(usage);
  if (sub === 'tags' || sub === 'devices') {
    // 画面のテストの詳細のタグ・端末の付け替えと同じ（並べたものに置き換える。何も並べなければ外す）
    if (!fs.existsSync(testGraphPath(project, id))) testNotFound(project, id);
    const items = positional.slice(2);
    try {
      const next = sub === 'tags' ? setTestTags(project, id, items) : setTestDevices(project, id, items, project.readConfig().devices[0] ?? 'pc');
      if (asJson) json({ id, [sub]: next });
      else out(sub === 'tags' ? t('{id} のタグ: {list}', { id, list: next.join(LIST_SEP) || t('なし') }) : t('{id} を流す端末: {list}', { id, list: next.join(LIST_SEP) || t('主の端末だけ') }));
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e), 1);
    }
    return;
  }
  if (sub === 'rm') {
    if (!fs.existsSync(testGraphPath(project, id))) testNotFound(project, id);
    deleteTestGraph(project, id);
    out(t('削除しました: {name}', { name: testGraphPath(project, id) }));
    return;
  }
  if (sub !== 'check' && sub !== 'show') fail(usage);
  if (!fs.existsSync(testGraphPath(project, id))) testNotFound(project, id);
  const { plan, problems, warnings } = planTest(project, id);
  if (sub === 'check') {
    if (asJson) json({ id, ok: problems.length === 0, problems, warnings });
    else {
      if (problems.length === 0) out(`✓ ${id}: ${warnings.length ? t('走らせられます（{n} 節・注意 {w}）', { n: plan?.units.length ?? 0, w: warnings.length }) : t('走らせられます（{n} 節）', { n: plan?.units.length ?? 0 })}`);
      else out(`! ${id}: ${t('直すところ {n}', { n: problems.length })}`);
      for (const m of problems) out(`  - ${m}`);
      for (const m of warnings) out(t('  注意: {m}', { m }));
    }
    process.exit(problems.length > 0 ? 1 : 0);
  }
  // show: 展開した実行順（入れ子の use は開いてある）
  const last = latestResultOf(project, id);
  if (asJson) {
    json({ id, plan, problems, warnings, last: last ? { runId: last.runId, status: last.result.status, units: last.result.units, features: last.result.features, values: last.result.values } : null });
    return;
  }
  if (!plan) {
    for (const m of problems) out(t('  直すところ: {m}', { m }));
    process.exit(1);
  }
  out(`${plan.id}  ${plan.title}`);
  out(`  ${plan.purpose}`);
  out(`  ${t('機能: {names}', { names: featuresLine(plan.features, last?.result.features) })}${last ? t('（最後の実行: {runId}）', { runId: last.runId }) : t('（未実行）')}`);
  if (plan.tags.length) out(`  ${t('タグ: {tags}', { tags: tagsLine(plan.tags) })}`);
  if (plan.exclusive) out(t('  共有の状態を変えるので、他と同時には走らせない'));
  out('');
  const unitResult = new Map((last?.result.units ?? []).map((u) => [u.key, u]));
  plan.units.forEach((u, i) => {
    const r = unitResult.get(u.key);
    out(`${r ? statusMark(r.status === 'notRun' ? 'skipped' : r.status) : ' '}${unitLine(project, u, i)}`);
    if (r?.error) out(`       ${r.error.split('\n')[0]}`);
  });
  if (problems.length > 0 || warnings.length > 0) out('');
  for (const m of warnings) out(t('  注意: {m}', { m }));
  if (problems.length > 0) {
    for (const m of problems) out(t('  直すところ: {m}', { m }));
    process.exit(1);
  }
}

// ---- run -----------------------------------------------------------------
/**
 * 環境変数でログインするアカウントのログイン状態の置き場（この実行だけ。1 回の run の中のテストで使い回し、終わったら消す）。
 * Cookie が入るので、ほかの人に読めないフォルダに作る
 */
let envLoginDirPath: string | null = null;
function envLoginDir(): string {
  if (envLoginDirPath) return envLoginDirPath;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-ci-login-'));
  fs.chmodSync(dir, 0o700);
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  envLoginDirPath = dir;
  return dir;
}

/** 名前付きのアカウントで、ログイン状態の保存が無いもの（既定アカウントはログイン不要かもしれないので見ない） */
function missingLogins(project: Project, accountIds: string[]): string[] {
  return accountIds.filter((id) => id !== DEFAULT_ACCOUNT && !fs.existsSync(sessionPathFor(project, id)));
}

async function cmdRun(
  project: Project,
  argv: string[],
  flags: Record<string, string | true>,
): Promise<void> {
  if (flagBool(flags, 'headed')) fail(t('--headed は無くなりました。動いているところを見るなら、echo のアプリでこのテスト先を開いてから --headed なしで流してください（echo のタブで走ります）'));
  const asJson = flagBool(flags, 'json');
  const warn = (m: string) => {
    if (!asJson) out(`⚠ ${m}`);
  };
  const explicitTests = flagList(argv, 'test');
  const explicitOps = flagList(argv, 'op');
  const explicit = explicitTests.length > 0 || explicitOps.length > 0;
  // --tag <名>（繰り返し可、AND）: そのタグを全部持つテストだけ。--test / --op とは一緒に使わない（どちらで選んだか曖昧になる）
  const wantTags = parseTagFlags(argv);
  if (wantTags.length > 0 && explicit) fail(t('--tag は --test / --op と一緒には使えません（タグで選ぶか、id で選ぶか）'));
  /**
   * 走らせなかったものと理由（--json にも載せる）。kind は機械が読む種類（理由の文は言語で変わる）:
   * unreadable = 読み込めない、problems = 直すところがある、task = タスクの節があるので全部実行では流さない、login = ログインしていない
   */
  const skipped: Array<{ id: string; reason: string; kind: 'unreadable' | 'problems' | 'task' | 'login' }> = [];

  // 何を走らせるか。明示が無ければアプリの「ぜんぶ実行」と同じ: テスト（tests/）全部。--tag ならタグに合うものだけ
  const testIds = explicitTests;
  if (!explicit) {
    const graphs = listTestGraphs(project);
    let matched = 0;
    for (const e of graphs) {
      if (!e.ok) {
        // 読めないファイルはタグが分からない。--tag のときも飛ばした理由として出す（黙って無かったことにしない）
        skipped.push({ id: e.file, reason: t('読み込めません — {error}', { error: e.error }), kind: 'unreadable' });
        continue;
      }
      if (!hasAllTags(tagsOf(e.graph), wantTags)) continue;
      matched++;
      const { plan, problems } = planTest(project, e.graph.id);
      if (problems.length > 0) skipped.push({ id: e.graph.id, reason: t('直すところがあります（gnosis-echo test check {id}）', { id: e.graph.id }), kind: 'problems' });
      // タスクの節のあるテストは、選んだとき（--test・--tag）だけ流す。--skip-tasks なら AI を使わないので入れてよい
      else if (wantTags.length === 0 && !flagBool(flags, 'skip-tasks') && graphHasTask(project, e.graph))
        skipped.push({ id: e.graph.id, reason: t('タスクの節があるので、ぜんぶ実行では流しません（--test か --tag で選ぶ。--skip-tasks ならタスクの節を飛ばして流す）'), kind: 'task' });
      else testIds.push(e.graph.id);
    }
    // 0 件は失敗（「ぜんぶ」や成功に化けさせない）。CI が気づけるよう終了コード 1 で、要約にタグ名を出す
    if (wantTags.length > 0 && matched === 0) {
      const message = t('タグ {tags} に合うテストがありません（gnosis-echo list でタグを確かめる）', { tags: tagsLine(wantTags) });
      if (asJson) json({ tags: wantTags, matched: 0, cases: [], passed: 0, failed: 0, errored: 0, skipped, error: message });
      else process.stderr.write(t('エラー: {message}', { message }) + '\n');
      process.exit(1);
    }
  }

  if (flagBool(flags, 'own-browser')) process.stderr.write(`${t('--own-browser は無くなりました。付けなくても同じように走らせます')}\n`);
  // どの端末で走らせるか: 既定はテストの devices（無ければ主の端末だけ）。--device でその端末にする（devices に無い端末でもよい）
  const deviceFlag = flagString(flags, 'device');
  if (deviceFlag !== undefined && !isDevice(deviceFlag)) fail(t('端末 "{device}" はありません。使えるのは {list}', { device: deviceFlag, list: DEVICE_IDS.join(', ') }));
  const devices: Device[] = project.readConfig().devices;
  const onlyDevice: Device | undefined = deviceFlag !== undefined && isDevice(deviceFlag) ? deviceFlag : undefined;

  // 保存済みログイン状態: --storage <file> で直接（1 アカウントのときだけ）、--storage <アカウント>=<file> でアカウントごと、
  // 無ければ節のアカウントからデスクトップアプリの保存先を引く。--no-login で明示的に未ログインで走らせる。
  const storageFlags = parseStorageFlags(flagList(argv, 'storage'));
  if ('error' in storageFlags) fail(storageFlags.error);
  const storageFlag = storageFlags.single;
  for (const [a, f] of Object.entries(storageFlags.byAccount)) if (!fs.existsSync(f)) fail(t('--storage のファイルがありません（{account}）: {file}', { account: a, file: f }));
  const noLogin = flagBool(flags, 'no-login');
  // --clerk: Clerk の Testing Token を付け、アカウントのブラウザを開くたびに sign-in ticket でサインインする（CI 用、#1073）
  const clerk = flagBool(flags, 'clerk');
  // 環境変数（GNOSIS_ECHO_ACCOUNT_<アカウント>_*）でログインするアカウント。保存が無くても走らせる
  const viaEnv = (a: string) => (noLogin ? null : envLoginKind(a, clerk));

  // テスト・操作は中で使うアカウント全部のログイン状態を渡す。CLI は人に頼めないので、名前付きのアカウントの保存が
  // 無ければ走らせない（明示されたものなら使い方の誤りとして止める。--all なら飛ばして続ける）
  const targets: RunTarget[] = [];
  const planned: Array<{ id: string; hand: boolean; plan: TestPlan }> = [];
  for (const id of testIds) {
    if (!fs.existsSync(testGraphPath(project, id))) testNotFound(project, id);
    const { plan, problems } = planTest(project, id);
    if (!plan || problems.length > 0) fail(`${t('テスト "{id}" は直すところがあります:', { id })}\n${problems.map((m) => `  - ${m}`).join('\n')}`);
    planned.push({ id, hand: false, plan });
  }
  for (const id of explicitOps) {
    const { plan, problems } = planHand(project, id);
    if (!plan || problems.length > 0) fail(`${t('操作 "{id}" は走らせられません:', { id })}\n${problems.map((m) => `  - ${m}`).join('\n')}${t('（gnosis-echo model show で確認）')}`);
    planned.push({ id, hand: true, plan });
  }
  // プロジェクトに端末が 2 つ以上あるのに、流す端末を書いていないテストは主の端末だけで流れる（#981）。
  // 黙ってスマホの分が減らないよう、本数を 1 行で出す（--json は mainDeviceOnly）
  const mainDeviceOnly =
    devices.length > 1 && !onlyDevice ? planned.filter(({ plan }) => !plan.devices && plan.units.some((u) => !u.device)).map(({ id }) => id) : [];
  if (mainDeviceOnly.length > 0) {
    warn(t('流す端末（devices）を書いていないテスト {n} 本は、主の端末（{device}）だけで流します（project.yaml の端末: {list}）', { n: mainDeviceOnly.length, device: deviceLabel(devices[0]), list: devices.map(deviceLabel).join(', ') }));
  }
  for (const { id, hand, plan } of planned) {
    const accountIds = [...new Set(plan.units.map((u) => u.account))];
    for (const a of noLogin ? [] : accountIds) {
      // 明示したログイン状態のファイルと、環境変数のパスワードは一緒に使えない（ログインし直しでファイルを別の人の状態に上書きしうる）
      if (Object.hasOwn(storageFlags.byAccount, a) && viaEnv(a) === 'password') {
        fail(t('アカウント "{account}" に --storage と {name} の両方があります。どちらか一方にする', { account: a, name: accountEnvName(a, 'PASSWORD') }));
      }
      const problem = storageFlags.byAccount[a] ? null : envLoginProblem(a, clerk);
      if (problem) fail(problem);
    }
    const missing = noLogin ? [] : missingLogins(project, accountIds).filter((a) => !storageFlags.byAccount[a] && !viaEnv(a));
    if (missing.length > 0) {
      const names = missing.map((a) => accountLabelOf(project, a)).join(t('」「'));
      const reason = t('「{names}」としてログインしていません（アプリの「アカウント」からログインして保存するか、GNOSIS_ECHO_SESSIONS_DIR で保存先を指す。--no-login なら未ログインで走る）', { names });
      if (explicit) fail(hand ? t('操作 "{id}": {reason}', { id, reason }) : t('テスト "{id}": {reason}', { id, reason }));
      skipped.push({ id, reason, kind: 'login' });
      continue;
    }
    const storages: Record<string, string> = Object.create(null); // __proto__ のようなアカウント名も自身のキーとして渡す
    for (const a of accountIds) {
      // 環境変数の ID・パスワードでログインするアカウントは、アプリの保存を使わず、この実行だけの置き場で走らせる前にログインする。
      // ログインできなければ保存が無いままなので、前の保存の別の人として走らない（アプリの保存も書き換えない）
      if (!noLogin && !storageFlags.byAccount[a] && viaEnv(a) === 'password') {
        storages[a] = path.join(envLoginDir(), `${a.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
        continue;
      }
      // --storage <file> は 1 アカウントのテストにだけ効く（複数アカウントに同じ状態を渡しても意味がない）
      const p = noLogin ? undefined : (storageFlags.byAccount[a] ?? (storageFlag && accountIds.length === 1 ? storageFlag : sessionPathFor(project, a)));
      if (p && fs.existsSync(p)) storages[a] = p;
    }
    // 端末を決めていない節があればテストの端末ごとに 1 件（無ければ主の端末だけ）、全部決めていれば 1 件だけ
    for (const device of runDevices(plan, devices, onlyDevice)) {
      targets.push({ id, graph: { storages, account: accountIds[0] ?? DEFAULT_ACCOUNT }, ...(hand ? { hand: true } : {}), ...(device ? { device } : {}) });
    }
  }
  for (const sk of skipped) warn(t('{id}: 走らせません — {reason}', { id: sk.id, reason: sk.reason }));
  if (targets.length === 0) {
    const message = skipped.length > 0 ? t('走らせられるものがありません（上の理由を直してください）') : t('実行できるものがありません（gnosis-echo test add でテストを書く）');
    if (!asJson) fail(message);
    // --json では warn を出さないので、飛ばした理由は skipped で返す（選び直し方が分かるように）
    json({ ...(wantTags.length ? { tags: wantTags } : {}), cases: [], passed: 0, failed: 0, errored: 0, skipped, error: message });
    process.exit(2);
  }

  if (clerk) {
    try {
      // ランナー（子）に渡す。Testing Token は 1 回だけもらう。秘密の鍵は子にも環境変数のまま渡る（sign-in ticket を作るため）
      // --no-login なら Testing Token だけ付けて、その場でのサインインはしない
      process.env[CLERK_ENV] = JSON.stringify({ ...(await prepareClerkTesting()), ...(noLogin ? { signIn: false } : {}) });
    } catch (e) {
      fail(t('--clerk: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  // やり直し: --retries が project.yaml の retries より優先
  const retriesText = flagString(flags, 'retries');
  const retriesGiven = flags.retries !== undefined;
  const retries = !retriesGiven ? (project.readConfig().retries ?? 0) : retriesText?.trim() ? Number(retriesText) : NaN;
  if (!Number.isInteger(retries) || retries < 0 || retries > 10) {
    fail(t('--retries は 0〜10 の整数で指定してください'));
  }
  const aiFlag = flagString(flags, 'ai');
  if (aiFlag !== undefined && !TASK_ENGINES.includes(aiFlag as TaskEngine)) fail(t('--ai は claude、codex、claude,codex のいずれかです'), 2);
  const taskEngine = aiFlag as TaskEngine | undefined;
  // IP 制限のあるテスト先へ通す接続（project.yaml の net）。無い・つながらないならテストを始めずに理由を言って止まる（#1141）
  let net: NetRelay | undefined;
  try {
    net = await openRunNet(project);
  } catch (e) {
    fail(t('接続を使えないので、テストを始めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
  }
  const unitTitles = new Map<string, string>();
  // GNOSIS_ECHO_KEY があれば、その鍵の箱（テスト先 1 つ分）の AI とテストの秘密で回す（アプリ無しで回す）。無ければ動いているアプリに頼む
  const local = await echoKeyRun({ root: project.root, name: project.readConfig().name });
  if (local && 'error' in local) fail(local.error);
  if (local && !asJson) out(t('echo の鍵の箱（{target}）を使います: AI {ai}・テストの秘密 {n} 件', { target: local.target, ai: local.ai ?? t('なし'), n: local.secrets }));
  const summary = await runCases({
    project,
    targets,
    ...(net ? { net } : {}),
    runId: flagString(flags, 'run'),
    // どのタグで回したかを記録の名前に残す（記録は追記だけなので列は足さない）
    ...(wantTags.length ? { label: tagsLine(wantTags) } : {}),
    retries,
    autoContinue: flagBool(flags, 'auto-continue'),
    inputValue: flagString(flags, 'input'),
    inputFile: flagString(flags, 'input-file'),
    // expectAi は、動いているアプリ（このプロジェクトを開いているもの）の AI に判断を頼む。アプリが無ければ理由つきで失敗
    judgeCheck: local ? local.judgeCheck : (question) => judgeOnApp(project, flagString(flags, 'app'), question),
    // タスクの節も、動いているアプリの AI に次の手を聞く。--skip-tasks なら走らせない
    // --ai claude,codex は Claude が使えないときだけ Codex に切り替える。--ai claude|codex ならアプリに聞かず、手元のその CLI に聞く（画面での確かめがアプリなしで回す）
    // GNOSIS_ECHO_KEY があれば、その鍵の箱の AI に聞く（--ai の指定が先）
    taskTurn: taskEngine ? taskOnCli(taskEngine) : local ? local.taskTurn : taskOnApp(project, flagString(flags, 'app')),
    ...(local ? { runnerEnv: local.env } : {}),
    // 動いている echo のアプリの一覧にこのテスト先があれば、そのタブで走らせる（窓を出さず、人は echo の中で見られる）。
    // CI・鍵の箱・Chromium 以外・Electron のアプリは自前のブラウザ。
    // ログインを自分で決めた（--no-login・--storage・--clerk・環境変数 GNOSIS_ECHO_ACCOUNT_<アカウント>_*）ときも自前のブラウザ
    // （アプリのタブは人のログイン状態なので、決めたとおりに走らない）
    ...(!local && !process.env.CI && !noLogin && !clerk && !storageFlag && Object.keys(storageFlags.byAccount).length === 0 &&
    ![DEFAULT_ACCOUNT, ...project.readConfig().accounts.map((a) => a.id)].some((a) => viaEnv(a)) && project.readConfig().browser === 'chromium' && project.readConfig().target?.kind !== 'electron'
      ? { linkTabs: tabsOnApp(project, flagString(flags, 'app'), asJson) }
      : {}),
    skipTasks: flagBool(flags, 'skip-tasks'),
    onEvent: asJson
      ? undefined
      : (caseId, event) => {
          // caseId が空のログはケースの外側（ウォームアップ等）からのもの。
          if (event.type === 'log' && !caseId) out(event.message);
          if (event.type === 'run:start') out(`\n▶ ${caseId}  ${event.title}${t('（{n}ステップ）', { n: event.totalSteps })}`);
          if (event.type === 'unit:start') {
            unitTitles.set(event.key, event.title);
            out(`   ▷ ${event.title}${t('（{who} として）', { who: accountLabelOf(project, event.account) })}`);
          }
          if (event.type === 'unit:end') {
            out(`   ${statusMark(event.status === 'notRun' ? 'skipped' : event.status)} ${unitTitles.get(event.key) ?? event.key}: ${event.task ? taskLabel(event.task.result) : (UNIT_LABEL[event.status] ?? event.status)}`);
            if (event.error && !event.task) out(`       ${event.error.split('\n')[0]}`);
          }
          if (event.type === 'step:end') {
            const r = event.record;
            out(`     ${statusMark(r.status)} ${r.index + 1}. ${r.describe}  [${r.action}]`);
            if (r.error) out(`         ${r.error.split('\n')[0]}`);
          }
          if (event.type === 'await:user') out(t('   … ユーザー操作待ち: {message}', { message: event.message }));
          if (event.type === 'await:input') out(t('   … 値の入力待ち: {prompt}', { prompt: event.prompt }));
        },
  });

  if (asJson) {
    json({ ...summary, ...(wantTags.length ? { tags: wantTags } : {}), skipped, ...(mainDeviceOnly.length ? { mainDeviceOnly } : {}) });
  } else {
    out('');
    out(t('実行ID: {runId}', { runId: summary.runId }));
    if (wantTags.length) out(t('タグ: {tags}', { tags: tagsLine(wantTags) }));
    out(
      t('結果: 成功 {passed} / 失敗 {failed}', { passed: summary.passed, failed: summary.failed }) +
        (summary.errored ? t(' / 異常 {n}', { n: summary.errored }) : '') +
        (summary.flaky ? t(' / うち flaky（やり直して通った）{n}', { n: summary.flaky }) : '') +
        (skipped.length ? t(' / 走らせなかった {n}', { n: skipped.length }) : ''),
    );
    for (const c of summary.cases) {
      out(`  ${statusMark(c.status)} ${c.caseId}  ${c.title}` + (c.flaky ? t('  [flaky: {n} 回目で通った]', { n: c.attempts ?? 2 }) : c.attempts ? t('  [{n} 回やって落ちた]', { n: c.attempts }) : ''));
      if (c.features && c.features.length > 0) {
        out(t('      機能: {line}', { line: c.features.map((f) => `${featureMark(f.status)} ${f.feature}${t('（{label}）', { label: FEATURE_LABEL[f.status] ?? f.status })}`).join('  ') }));
      }
      for (const u of c.units ?? []) {
        if (u.task) {
          // タスクの節は、できた回も要約（手数・時間・前との差・感想）を出す
          const [head, ...rest] = taskReport(u.task);
          out(`      ${statusMark(u.status)} ${u.title}: ${head}`);
          for (const line of rest) out(`          ${line}`);
        } else if (u.status === 'failed') out(`      ✗ ${u.title}: ${(u.error ?? '').split('\n')[0]}`);
      }
      if (c.dir) out(t('      証跡: {dir}', { dir: c.dir }));
      for (const log of c.logs.slice(0, 3)) out(`      ${log.split('\n')[0]}`);
    }
    out('');
    out(t('詳細: gnosis-echo show --run {runId} --json', { runId: summary.runId }));
  }
  writeCiOutputs(project, summary, flags, (m) => (asJson ? process.stderr.write(`${m}\n`) : out(m)));
  // 失敗があれば非0で返す。CI や LLM が成否を判定できるようにする。
  // 失敗がタスクの節の「判断できなかった」（AI につながらない・ログインの壁）だけなら 3（対象が壊れたのではない。#1002）
  process.exit(exitCodeOf(summary));
}

/** CI 向けの出力（#1075）: --out 証拠のコピー、--junit XML、--summary（か GITHUB_STEP_SUMMARY への追記）。書けなくても run の結果は変えない */
function writeCiOutputs(project: Project, summary: RunSummary, flags: Record<string, string | true>, log: (m: string) => void): void {
  const outDir = flagString(flags, 'out');
  const junit = flagString(flags, 'junit');
  const summaryFile = flagString(flags, 'summary');
  const stepSummary = process.env.GITHUB_STEP_SUMMARY;
  let evidenceDir: string | undefined;
  /** 出力ごとに失敗を分ける（一つ書けなくても残りは書く） */
  const attempt = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      log(t('CI 向けの出力を書けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  };
  if (outDir) {
    attempt(() => {
      const dest = path.resolve(outDir);
      fs.mkdirSync(dest, { recursive: true });
      const src = project.runDir(summary.runId);
      // accounts.json は実行の内部受け渡し用（保存済みログイン状態の絶対パスが入る）なので共有物に入れない
      if (fs.existsSync(src)) fs.cpSync(src, dest, { recursive: true, filter: (f) => path.basename(f) !== 'accounts.json' });
      // 結果表には手元の絶対パスを出さず、フォルダの名前だけ載せる
      evidenceDir = path.basename(dest);
      log(t('証拠を {dir} にコピーしました', { dir: dest }));
    });
  }
  if (junit) {
    attempt(() => {
      fs.mkdirSync(path.dirname(path.resolve(junit)), { recursive: true });
      fs.writeFileSync(junit, junitXml(summary), 'utf8');
      log(t('JUnit XML を {file} に書きました', { file: junit }));
    });
  }
  attempt(() => {
    const md = summaryMarkdown(summary, { evidenceDir });
    if (summaryFile) {
      fs.mkdirSync(path.dirname(path.resolve(summaryFile)), { recursive: true });
      fs.writeFileSync(summaryFile, md, 'utf8');
      log(t('サマリーを {file} に書きました', { file: summaryFile }));
    } else if (stepSummary) {
      fs.appendFileSync(stepSummary, md + '\n', 'utf8');
    }
  });
}

// ---- runs / show ---------------------------------------------------------
function cmdRuns(project: Project, flags: Record<string, string | true>): void {
  const runs = project.listRuns();
  if (flagBool(flags, 'json')) {
    json({ runs: runs.map((r) => (isAgentCheckRun(r) ? { ...r, kind: 'agent-check' } : r)) });
    return;
  }
  if (runs.length === 0) {
    out(t('実行履歴がありません'));
    return;
  }
  for (const r of runs) {
    if (isAgentCheckRun(r)) {
      const items = r.cases.flatMap((c) => project.readCaseResult(r.runId, c.caseId)?.checks ?? []);
      const result = overallCheck(items);
      out(`  ${CHECK_MARK[result]} ${r.runId}  ${r.startedAt}  ` + t('agent send の確かめ: {result}（{passed}/{n} 件）', { result: CHECK_LABEL[result], passed: items.filter((i) => i.result === 'passed').length, n: items.length }));
      continue;
    }
    const failed = r.cases.filter((c) => c.status === 'failed').length;
    out(
      `  ${failed === 0 ? '✓' : '✗'} ${r.runId}  ${r.startedAt}  ` +
        t('テスト{n}件（失敗 {failed}）', { n: r.cases.length, failed }),
    );
  }
}

/** 期間（既定 30 日）の成功率と落ちた理由（全体・テスト別・端末別）。理由は result.json から機械的に分類する（#985） */
function cmdRunsStats(project: Project, flags: Record<string, string | true>): void {
  const rawDays = flagString(flags, 'days');
  const days = rawDays === undefined ? DEFAULT_STATS_DAYS : Number(rawDays);
  if (!Number.isFinite(days) || days <= 0) fail(t('--days には 1 以上の日数を書いてください: {days}', { days: String(rawDays) }));
  const rawTrigger = flagString(flags, 'trigger');
  const trigger = rawTrigger === undefined ? undefined : RunTrigger.safeParse(rawTrigger).data;
  if (rawTrigger !== undefined && !trigger) fail(t('--trigger には {list} のどれかを書いてください: {value}', { list: RunTrigger.options.join(' / '), value: rawTrigger }));
  const store = RecordStore.open(appUserDataDir());
  let stats;
  try {
    stats = recordStats(store, projectKeyOf(project.root), { days, ...(trigger ? { trigger } : {}), readResult: (runId, caseId) => project.readCaseResult(runId, caseId) });
  } finally {
    store.close();
  }
  if (flagBool(flags, 'json')) {
    json(stats);
    return;
  }
  // 節の前提（#986）は、目印を見た節があるときだけ行の後ろに出す
  const line = (r: StatRow) =>
    `${formatSuccessRate(r.rate).padStart(4)}  ` +
    t('成功 {passed} / 失敗 {failed}', { passed: r.passed, failed: r.failed }) +
    (r.stopped ? t(' / 止めた {n}', { n: r.stopped }) : '') +
    (r.reasons.length ? `  ${r.reasons.map((x) => `${x.label} ${x.count}`).join(' · ')}` : '') +
    (r.needs.checked ? `  ${t('前提の欠け {missed}/{checked} 節（うち通った {passed}）', { missed: r.needs.missed, checked: r.needs.checked, passed: r.needs.missedPassed })}` : '');
  out(t('{days} 日の成功率（実行 {runs} 回）', { days, runs: stats.runs }) + (trigger ? `  trigger: ${trigger}` : ''));
  out(`  ${line(stats.total)}`);
  if (stats.byTest.length === 0) return;
  out('');
  out(t('テスト別'));
  for (const r of stats.byTest) out(`  ${line(r)}  ${r.label}  (${r.key})`);
  out('');
  out(t('端末別'));
  for (const r of stats.byDevice) out(`  ${line(r)}  ${r.label}`);
}

function stepRows(steps: StepRecord[]): unknown[] {
  return steps.map((s) => ({
    index: s.index,
    action: s.action,
    describe: s.describe,
    status: s.status,
    sourceNode: s.sourceNode,
    /** テストの実行: どのアカウントとして。後始末の手は phase: finally */
    account: s.account,
    phase: s.phase,
    /** human = テストの途中で人がアプリのタブで挟んだ手（index はその前に挟まったテストの手） */
    by: s.by,
    /** ai の手: AI が書いた「なぜこの手」 */
    ...(s.why ? { why: s.why } : {}),
    screenshot: s.screenshot,
    aria: s.aria,
    url: s.url,
    handId: s.handId,
    /** download で受け取ったファイル（ケースのフォルダからの相対パス）。中身は自分で開いて読める */
    file: s.file,
    /** expectAi: 読んだ文字・比べた実行・判断した AI・見ることごとの判断・いつもと違う点・判断できなかった理由 */
    ...(s.observed ? { observed: s.observed } : {}),
    error: s.error,
  }));
}

/** CLI の実行の expectAi を、動いているアプリの AI に判断させる（#961）。頼めなければ判断できなかった理由を返す（失敗になる） */
async function judgeOnApp(project: Project, explicitApp: string | undefined, question: ControlJudgeQuestion): Promise<ControlJudgeVerdict> {
  const found = await appForProject(project, explicitApp);
  if (found === 'none') return { points: [], error: t('echo のアプリが動いていません。expectAi はアプリの AI で確かめるので、アプリを開いたまま実行してください') };
  if (found === 'prompts-differ') return { points: [], error: PROMPTS_DIFFER() };
  if (found === 'other') return { points: [], error: t('このプロジェクトを開いている echo のアプリがありません。expectAi はアプリの AI で確かめるので、アプリでこのプロジェクトを開いたまま実行してください（別のテスト先を開いたアプリの AI に頼むなら --app any）') };
  const r = await callApp(found, { op: 'judge-check', question }, 170_000);
  if (!r.ok) return { points: [], error: r.error };
  return r.op === 'judge-check' ? r.verdict : { points: [], error: t('アプリの答えの形が正しくありません') };
}

/**
 * CLI の実行のタスクの節の次の手を、動いているアプリの AI に聞く（#1002）。節の流れはアプリが session ごとに持つ。
 * 頼めなければ app-not-running（判断できなかった。終了コード 3）
 */
function taskOnApp(project: Project, explicitApp: string | undefined): (turn: TaskTurn) => Promise<TaskReply> {
  // 1 手ごとに探し直さない（毎回 status を聞くと遅い）。見つからなかったときは次の手でまた探す
  let app: AppControlInfo | undefined;
  return async (turn) => {
    if (!app) {
      const found = await appForProject(project, explicitApp);
      if (found === 'prompts-differ') return { error: PROMPTS_DIFFER(), reason: 'app-not-running' };
      if (found === 'none' || found === 'other') {
        return { error: t('このプロジェクトを開いている echo のアプリがありません。タスクの節はアプリの AI が動かすので、アプリでこのプロジェクトを開いたまま実行してください（別のテスト先を開いたアプリの AI に頼むなら --app any）'), reason: 'app-not-running' };
      }
      app = found;
    }
    const r = await callApp(app, { op: 'task-turn', turn }, 230_000).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (!r.ok) {
      app = undefined;
      return { error: r.error, reason: 'app-not-running' };
    }
    return r.op === 'task-turn' ? r.reply : { error: t('アプリの答えの形が正しくありません'), reason: 'app-not-running' };
  };
}

/**
 * CLI の実行を echo のアプリのタブで走らせる口（runner --attach）。このテスト先を開いているアプリ → 一覧に持っているアプリの順に頼み、
 * どれも貸さなければ null（自前のブラウザ。窓は出さない）。
 * どのアプリのタブで走るかは最初に 1 回だけ言う
 */
function tabsOnApp(project: Project, explicitApp: string | undefined, quiet: boolean): (title: string, accounts: string[]) => Promise<ControlLink | null> {
  /** 頼む先。貸してくれたらそれだけにし、誰も貸さなければ空にする（次のテストで聞き直さない） */
  let asking: AppControlInfo[] | undefined;
  let told = false;
  return async (title, accounts) => {
    if (!asking) {
      const explicit = explicitApp === 'any' ? undefined : explicitApp;
      const found = await appForProject(project, explicit).catch(() => 'none' as const);
      // 前に出ているのが別のテスト先でも、一覧にあれば裏のタブを貸してくれる（#1551）。
      // ログイン状態の置き場がずれないよう、同じ userData のアプリにだけ頼む
      const others = () => {
        const apps = listRunningApps();
        const one = explicit ? findApp(apps, explicit) : undefined;
        return appsSharingUserData(explicit ? (one ? [one] : []) : apps, appUserDataDir(), Boolean(process.env.GNOSIS_ECHO_USER_DATA));
      };
      asking = typeof found === 'string' ? others() : [found];
    }
    let refused: string | undefined;
    for (const app of asking) {
      const link = await linkApp(app, { projectRoot: project.root, title, accounts }).catch((e: unknown) => {
        refused = e instanceof Error ? e.message : String(e);
        return null;
      });
      if (!link) continue;
      asking = [app];
      if (!told && !quiet) out(t('echo のアプリ（{app}）のタブで走らせます', { app: `${app.app} ${app.pid}` }));
      told = true;
      return link;
    }
    asking = [];
    if (refused && !quiet) out(t('echo のアプリのタブを借りられなかったので、自前のブラウザで走らせます: {error}', { error: refused }));
    return null;
  };
}

const PROMPTS_DIFFER = () =>
  t('アプリが開いているのは同じリポジトリの別の worktree のこのテスト先ですが、判断の決まり（prompts/）の中身が違うので頼みません。アプリでこの worktree を開くか、アプリの側の決まりで判断してよいなら --app any を付けてください');

/**
 * このプロジェクトを開いている動いているアプリ。none = アプリが動いていない、other = 別のプロジェクトだけ、
 * prompts-differ = 同じリポジトリの別の worktree のこのテスト先だけで、prompts/ の中身が違う
 */
async function appForProject(project: Project, explicitApp: string | undefined): Promise<AppControlInfo | 'none' | 'other' | 'prompts-differ'> {
  const apps = listRunningApps();
  if (apps.length === 0) return 'none';
  // --app any: プロジェクトを問わず、動いているアプリの AI に頼む（画面での確かめは PR の手元のプロジェクトを回すので、
  // アプリが開いているプロジェクトと場所が違う。プロジェクトの prompts/ の上書きは効かない）
  if (explicitApp === 'any') {
    for (const a of apps) {
      const st = await callApp(a, { op: 'status' }, 5_000).catch(() => null);
      if (st?.ok) return a;
    }
    return 'none';
  }
  // 判断の決まり（プロジェクトの prompts/ の上書き）がずれないよう、このプロジェクトを開いているアプリにだけ頼む。
  // 同じリポジトリの別の worktree の同じテスト先も同じとみなす（#1105。置き場が同じアプリがあればそちらを先に）
  let worktreeApp: AppControlInfo | undefined;
  let promptsDiffer = false;
  for (const a of explicitApp ? [findApp(apps, explicitApp)].filter((x): x is AppControlInfo => Boolean(x)) : apps) {
    const st = await callApp(a, { op: 'status' }, 5_000).catch(() => null);
    if (!st?.ok || st.op !== 'status' || !st.projectRoot) continue;
    const same = sameProject(st.projectRoot, project.root);
    if (same === 'same') return a;
    if (same === 'worktree') worktreeApp ??= a;
    if (same === 'prompts-differ') promptsDiffer = true;
  }
  return worktreeApp ?? (promptsDiffer ? 'prompts-differ' : 'other');
}

/**
 * 失敗した実行を、動いているアプリの AI に判定させる（分類・根拠・修正案）。結果は show と同じ形で出す。
 * 修正案を遷移図に当てるのは人（アプリの結果の画面）
 */
async function cmdDiagnose(project: Project, flags: Record<string, string | true>): Promise<void> {
  const runs = project.listRuns();
  const runId = flagString(flags, 'run') ?? latestTestRun(runs)?.runId;
  if (!runId) fail(t('実行履歴がありません'));
  const manifest = runs.find((r) => r.runId === runId);
  if (!manifest) fail(t('実行 "{runId}" が見つかりません（gnosis-echo runs で一覧）', { runId }));
  if (isAgentCheckRun(manifest)) fail(t('これは agent send の確かめの記録で、テストの失敗ではありません（gnosis-echo show --run {runId} で見る）', { runId }));
  const wanted = flagString(flags, 'case');
  const caseIds = wanted ? [wanted] : manifest.cases.filter((c) => c.status === 'failed').map((c) => c.caseId);
  if (caseIds.length === 0) fail(t('この実行に失敗はありません'));
  const appInfo = await pickApp(project.root, flagString(flags, 'app'));
  const st = await askApp(appInfo, { op: 'status' });
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  if (st.op !== 'status' || !st.projectRoot || real(st.projectRoot) !== real(project.root)) {
    fail(t('アプリでこのプロジェクトを開いてから頼む（判定はアプリの AI の接続を使う）'), 2);
  }
  for (const caseId of caseIds) {
    process.stderr.write(t('{id} を判定しています…', { id: caseId }) + '\n');
    await askApp(appInfo, { op: 'diagnose', runId, caseId }, 1_200_000); // 最悪は 1 回 300 秒 × 通信の再試行 2 × 出力切れの頼み直し 2
  }
  cmdShow(project, { ...flags, run: runId, ...(wanted ? { case: wanted } : {}) });
}

/** extra = --json の答えに足すもの（app run --wait の飛ばしたテストなど） */
function cmdShow(project: Project, flags: Record<string, string | true>, extra: Record<string, unknown> = {}): void {
  const runs = project.listRuns();
  const runId = flagString(flags, 'run') ?? latestTestRun(runs)?.runId;
  if (!runId) fail(t('実行履歴がありません'));
  const manifest = runs.find((r) => r.runId === runId);
  if (!manifest) fail(t('実行 "{runId}" が見つかりません（gnosis-echo runs で一覧）', { runId }));

  const wanted = flagString(flags, 'case');
  const caseIds = wanted ? [wanted] : manifest.cases.map((c) => c.caseId);
  const details = caseIds.map((caseId) => {
    const result = project.readCaseResult(runId, caseId);
    const dir = project.caseResultDir(runId, caseId);
    const steps = result?.steps ?? project.readStepRecords(runId, caseId);
    return {
      caseId,
      title: result?.title ?? caseId,
      status: result?.status ?? manifest.cases.find((c) => c.caseId === caseId)?.status ?? 'failed',
      dir: path.resolve(dir),
      video: result?.video ? path.resolve(dir, result.video) : null,
      trace: result?.trace ? path.resolve(dir, result.trace) : null,
      // テスト（操作と確認の DAG）の実行だけにあるもの。操作の実行では省かれる
      ...(result?.units ? { units: result.units } : {}),
      ...(result?.features ? { features: result.features } : {}),
      ...(result?.values ? { values: result.values } : {}),
      ...(result?.checks ? { result: overallCheck(result.checks), checks: result.checks.map((c) => ({ ...c, ...(c.shot ? { shot: path.resolve(dir, c.shot) } : {}) })) } : {}),
      ...(result?.diagnosis ? { diagnosis: result.diagnosis } : {}),
      ...(result?.diagnosisError ? { diagnosisError: result.diagnosisError } : {}),
      ...(result?.videos ? { videos: Object.fromEntries(Object.entries(result.videos).map(([a, v]) => [a, path.resolve(dir, v)])) } : {}),
      steps: stepRows(steps),
    };
  });

  if (flagBool(flags, 'json')) {
    json({ runId, baseUrl: manifest.baseUrl, startedAt: manifest.startedAt, cases: details, ...extra });
    return;
  }
  out(t('実行ID: {runId}  対象: {url}  開始: {startedAt}', { runId, url: manifest.baseUrl, startedAt: manifest.startedAt }));
  for (const d of details) {
    out('');
    // agent send の確かめは 3 通りの結果で出す（status は確かめられなかったも failed になる）
    out(`${d.result ? CHECK_MARK[d.result] : statusMark(d.status)} ${d.caseId}  ${d.title}${d.result ? `  ${CHECK_LABEL[d.result]}` : ''}`);
    if (d.checks && !manifest.finishedAt) out(t('   まだ終わっていません（結果の無い項目は確かめられなかったものとして出しています）'));
    for (const c of d.checks ?? []) {
      out(`   ${CHECK_MARK[c.result]} ${c.title}: ${CHECK_LABEL[c.result]}`);
      out(t('       期待: {expected}', { expected: c.expected }));
      if (c.observed) out(t('       見たもの: {observed}', { observed: c.observed }));
      if (c.url) out(`       URL: ${c.url}`);
      if (c.shot) out(t('       写真: {path}', { path: c.shot }));
      else if (c.noShot) out(t('       写真なし: {reason}', { reason: c.noShot }));
    }
    if (d.diagnosis) {
      out(
        t('   失敗の判定: {category}', { category: FAILURE_CATEGORY_LABEL[d.diagnosis.category] }) +
          (d.diagnosis.fixes.length ? t('（修正案あり）') : '') +
          ` — ${d.diagnosis.summary}`,
      );
      out(t('   根拠: {evidence}', { evidence: d.diagnosis.evidence }));
    }
    if (d.diagnosisError) out(`   ${d.diagnosisError}`);
    if (d.features) {
      out(t('   機能: {line}', { line: d.features.map((f) => `${featureMark(f.status)} ${f.feature}${t('（{label}）', { label: FEATURE_LABEL[f.status] ?? f.status })}`).join('  ') }));
    }
    for (const u of d.units ?? []) {
      out(`   ${statusMark(u.status === 'notRun' ? 'skipped' : u.status)} ${u.kind === 'check' ? tc('unitKind', '確認') : u.kind === 'task' ? tc('unitKind', 'タスク') : tc('unitKind', '操作')} ${u.title}${t('（{who} として）', { who: accountLabelOf(project, u.account) })}: ${u.task ? taskLabel(u.task.result) : (UNIT_LABEL[u.status] ?? u.status)}`);
      if (u.task) for (const line of taskReport(u.task)) out(`       ${line}`);
      else if (u.error) out(`       ${u.error.split('\n')[0]}`);
    }
    if (d.values && Object.keys(d.values).length > 0) {
      out(t('   値: {values}', { values: Object.entries(d.values).map(([k, v]) => `${k} = ${v}`).join(tc('sep', '、')) }));
    }
    for (const s of d.steps as Array<Record<string, unknown>>) {
      if (s.by === 'human') {
        out(t('      人: {describe}  [{action}]', { describe: String(s.describe), action: String(s.action) }));
        continue;
      }
      out(`   ${statusMark(String(s.status))} ${Number(s.index) + 1}. ${s.describe}  [${s.action}]`);
      if (s.by === 'ai' && s.why) out(t('       AI の理由: {why}', { why: String(s.why).split('\n')[0]! }));
      if (s.file) out(t('       受け取ったファイル: {path}', { path: path.join(d.dir, String(s.file)) }));
      if (s.error) {
        for (const line of String(s.error).split('\n').slice(0, 4)) out(`       ${line}`);
      }
    }
    out(t('   証跡: {dir}', { dir: d.dir }));
    if (d.videos) {
      for (const [a, v] of Object.entries(d.videos)) out(t('   録画（{who}）: {path}', { who: accountLabelOf(project, a), path: v }));
    } else if (d.video) out(t('   録画: {path}', { path: d.video }));
    // trace は Playwright の Trace Viewer で開く。CLI にラッパを持たせず素のコマンドを案内するのは、
    // 環境ごとに playwright の場所が違うため（アプリ側は同梱の cli.js を使う）。
    if (d.trace) out(`   trace: ${d.trace}`);
    if (d.trace) {
      // アプリ同梱の CLI では npx が無い前提なので、アプリ側の Trace Viewer を案内する
      out(
        process.env.GNOSIS_ECHO_BUNDLED === '1'
          ? t('          開く: アプリの実行履歴から「trace を開く」')
          : t('          開く: npx playwright show-trace "{path}"', { path: d.trace }),
      );
    }
  }
}


// ---- secret ---------------------------------------------------------------
/**
 * 秘密の登録・確認・削除。値は **OS キーチェーン**（Windows 資格情報マネージャー /
 * macOS キーチェーン / Linux Secret Service）に入り、テスト資産にも証跡にも残らない。
 * 表示系のコマンドは値を絶対に出力しない（登録の有無だけを返す）。
 * 秘密は「使えるページ」（origin）にだけ入る。set の --origin か allow で決める。
 */
/**
 * ref — 対象サービスのソース・ドキュメントを、宣言された範囲だけ読む。
 * テスト設計の根拠（実装・仕様）をツールの中から確認するための読み取り専用コマンド。
 */
/**
 * note（全エージェント共通のメモリ）。テストを書く前に `notes` を読み、気づいたことは `notes add` で残す。
 * AI（--by 省略時）が書いた「許可」の note は、人が `notes confirm` するまでエージェントに渡らない。
 */
function cmdNotes(project: Project, positional: string[], flags: Record<string, string | true>): void {
  const sub = positional[0];
  const asJson = flagBool(flags, 'json');
  if (sub === undefined || sub === 'show') {
    // エージェントが読む形（渡してよいものだけ）
    const notes = notesForAgents(project.root, { account: flagString(flags, 'account') });
    if (asJson) return json(notes.map(({ file: _f, ...n }) => n));
    out(notesToText(notes) || t('note はまだありません'));
    return;
  }
  if (sub === 'list') {
    const notes = listNotes(project.root);
    // セキュリティの気づきはこの PC だけのもの。AI が読む出力に混ぜないよう、--all のときだけ並べる
    const insights = listInsights(loadModel(project).model).filter((x) => x.insight.kind !== 'security' || flagBool(flags, 'all'));
    if (asJson)
      return json({
        notes: notes.map(({ file: _f, ...n }) => n),
        insights: insights.map((x) => ({ ...x.insight, screen: x.screen.id, ...(x.hand ? { hand: x.hand.id } : {}) })),
      });
    if (notes.length === 0 && insights.length === 0) return out(t('note も気づきもまだありません'));
    for (const n of notes) {
      out(`${n.id}  ${n.layer === 'shared' ? tc('layer', '共有') : tc('layer', '手元')}  ${NOTE_KIND_LABEL[n.kind]} / ${n.effect} / ${n.status}${n.account ? ` / ${n.account}` : ''}  ${n.title}`);
    }
    // 遷移図の画面・手に付いた気づき
    for (const { insight: i, screen, hand } of insights) {
      out(`${i.id}  ${hand ? t('手 {id}', { id: hand.id }) : t('画面 {id}', { id: screen.id })}  ${INSIGHT_KIND_LABEL[i.kind]} / ${i.effect} / ${i.status}${i.account ? ` / ${i.account}` : ''}  ${i.target ? `${i.target.role}${i.target.name ? tc('cli', '「{name}」', { name: i.target.name }) : ` (${i.target.selector})`}: ` : ''}${i.title}`);
    }
    return;
  }
  if (sub === 'add') {
    const kind = (flagString(flags, 'kind') ?? 'design') as NoteKind;
    const effect = (flagString(flags, 'effect') ?? 'info') as NoteEffect;
    if (!['danger', 'map', 'design', 'run'].includes(kind)) fail(t('--kind は danger / design / run のどれか'));
    if (!['restrict', 'allow', 'info'].includes(effect)) fail(t('--effect は restrict / allow / info のどれか'));
    const body = positional.slice(1).join(' ').trim();
    if (!body) fail(t('本文を書いてください（例: gnosis-echo notes add "歯車は右上の名前の無いボタン" --kind design）'));
    const on = flagString(flags, 'on');
    if (on) {
      // 遷移図の画面か手に付ける気づき。--target role:名前 または --target role --selector CSS で画面の要素
      if (kind === 'map') fail(t('気づきの --kind は danger / design / run のどれか'));
      const tg = flagString(flags, 'target');
      const selector = flagString(flags, 'selector');
      const colon = tg ? tg.indexOf(':') : -1;
      if (tg && (colon === 0 || (colon < 0 && !selector))) fail(t('--target は 役割:名前（例: button:設定）。名前が無い要素は --target button --selector "button.gear"'));
      if (selector && !tg) fail(t('--selector を使うときは --target で要素の役割も指定してください'));
      const title = flagString(flags, 'title');
      const r = addInsight(project, {
        on,
        kind: kind as 'danger' | 'design' | 'run',
        effect,
        title: title ?? body.split('\n')[0].slice(0, 80),
        ...(title ? { body } : {}),
        ...(tg ? { target: { role: colon < 0 ? tg : tg.slice(0, colon), ...(colon >= 0 && tg.slice(colon + 1) ? { name: tg.slice(colon + 1) } : {}), ...(selector ? { selector } : {}) } } : {}),
        account: flagString(flags, 'account'),
        source: { by: flagString(flags, 'by') === 'human' ? 'human' : 'ai', from: 'cli' },
        replaces: flagString(flags, 'replaces'),
      });
      if (asJson) return json({ id: r.insight.id, status: r.insight.status, screen: r.screen.id, ...(r.hand ? { hand: r.hand.id } : {}) });
      const where = r.hand ? t('手 {id}', { id: r.hand.id }) : t('画面 {id}', { id: r.screen.id });
      return out(
        r.insight.status === 'unconfirmed'
          ? t('{id} を{where}に付けました（許可なので、人が確かめるまで効きません）', { id: r.insight.id, where })
          : t('{id} を{where}に付けました（効きます）', { id: r.insight.id, where }),
      );
    }
    const n = addNote(project.root, {
      kind,
      effect,
      title: flagString(flags, 'title') ?? body.slice(0, 80),
      body,
      source: { by: flagString(flags, 'by') === 'human' ? 'human' : 'ai', from: 'cli' },
      account: flagString(flags, 'account'),
    });
    if (asJson) return json({ id: n.id, status: n.status });
    out(
      n.status === 'unconfirmed'
        ? t('{id} を手元に書きました（許可の note なので、人が確かめるまで効きません）', { id: n.id })
        : t('{id} を手元に書きました（効きます）', { id: n.id }),
    );
    return;
  }
  const id = positional[1];
  if (!id) fail(t('note の id を指定してください（gnosis-echo notes {sub} <id>）', { sub }));
  if (id.startsWith('i-') && (sub === 'confirm' || sub === 'delete')) {
    if (sub === 'confirm') confirmInsight(project, id);
    else deleteInsight(project, id);
    return out(sub === 'confirm' ? t('気づき {id} を確かめた扱いにしました', { id }) : t('気づき {id} を消しました', { id }));
  }
  if (sub === 'confirm') {
    confirmNote(project.root, id);
    return out(t('{id} を確かめた扱いにしました', { id }));
  }
  if (sub === 'share') {
    const n = shareNote(project.root, id);
    return out(t('{id} を共有（{path}）へ移しました。git でコミットしてください', { id, path: path.relative(project.root, n.file) }));
  }
  if (sub === 'delete') {
    deleteNote(project.root, id);
    return out(t('{id} を消しました', { id }));
  }
  fail(t('未知のサブコマンド: {cmd}', { cmd: `notes ${sub}` }));
}

async function cmdRef(
  project: Project,
  positional: string[],
  flags: Record<string, string | true>,
): Promise<void> {
  const sub = positional[0];
  const asJson = flagBool(flags, 'json');

  if (sub === 'list' || sub === undefined) {
    const refs = listReferences(project);
    if (asJson) {
      json(
        refs.map((e) => ({
          id: e.ref.id,
          service: e.service,
          url: e.ref.url,
          path: e.resolved,
          note: e.ref.note,
          available: e.available,
          ...(e.blocked ? { blocked: e.blocked } : {}),
        })),
      );
      return;
    }
    if (refs.length === 0) {
      out(t('参照は未登録です。project.yaml の references に対象サービスのソース・ドキュメントの場所（ローカルパスか GitHub 等の URL）を追加すると、`ref search` / `ref show` で読めるようになります。'));
      return;
    }
    const label: Record<string, string> = {
      local: tc('ref', 'ローカル'),
      github: 'GitHub',
      gitlab: 'GitLab',
      git: 'Git',
      notion: 'Notion',
      web: 'Web',
    };
    for (const e of refs) {
      const where = e.resolved ?? e.ref.url ?? '';
      const status = e.available
        ? ''
        : e.blocked === 'needs-allow'
          ? t('  （リポジトリの外。`ref allow {id}` で許可すると読める）', { id: e.ref.id })
          : e.blocked
            ? t('  （鍵の置き場・ホーム全体などは読まない）')
            : e.resolved && e.ref.url
          ? t('  （未取得。`ref sync` で clone する）')
          : t('  （この PC には無い）');
      out(
        `${e.available ? '✓' : '✗'} ${e.ref.id}  [${label[e.service]}]  ${where}${e.ref.note ? `  — ${e.ref.note}` : ''}${status}`,
      );
    }
    return;
  }

  if (sub === 'sync') {
    const results = await syncRefs(project, positional[1]);
    if (asJson) {
      json(results);
      return;
    }
    if (results.length === 0) {
      out(t('git 参照は登録されていません（sync の対象は GitHub / GitLab 等の url 参照だけです）'));
      return;
    }
    for (const r of results) out(`${r.action}: ${r.id}`);
    return;
  }

  if (sub === 'allow') {
    // リポジトリの外のフォルダを、この PC で参照として読めるようにする（人が手で使う口。会話の AI の道具には無い）
    const id = positional[1];
    if (!id) fail(t('参照 id を指定してください: ref allow <id>'));
    const e = listReferences(project).find((x) => x.ref.id === id);
    if (!e) fail(t('参照 "{id}" は登録されていません', { id }));
    if (!e.ref.path || !e.resolved) fail(t('参照 "{id}" はローカルのフォルダではありません（許可が要るのはリポジトリの外のフォルダだけです）', { id }));
    if (e.blocked && e.blocked !== 'needs-allow') fail(t('参照 "{id}" は鍵の置き場やホーム全体を含むので、許可しても読めません', { id }));
    if (!e.blocked) {
      if (asJson) return json({ ok: true, id, allowed: e.resolved, already: true });
      return out(t('参照 "{id}" は許可なしで読めます', { id }));
    }
    const dir = allowRefDir(e.resolved);
    if (!dir) fail(t('参照 "{id}" は鍵の置き場やホーム全体を含むので、許可しても読めません', { id }));
    if (asJson) return json({ ok: true, id, allowed: dir });
    return out(t('参照 "{id}" を読めるようにしました: {path}', { id, path: dir }));
  }

  if (sub === 'search') {
    const query = positional[1];
    if (!query) fail(t('検索語を指定してください: ref search <query> [--ref <id>] [--path <相対パス>]'));
    const { matches, truncated, unavailable } = searchReferences(
      project,
      query,
      flagString(flags, 'ref'),
      flagString(flags, 'path'),
    );
    if (asJson) {
      json({ matches, truncated, unavailable });
      return;
    }
    for (const m of matches) out(`${m.ref}:${m.file}:${m.line}: ${m.text}`);
    if (matches.length === 0) out(t('一致なし'));
    if (truncated) out(t('（{n} 件で打ち切り。検索語を絞ってください）', { n: matches.length }));
    for (const u of unavailable) out(t('（参照 "{id}" は検索対象外: {reason}）', { id: u.id, reason: u.reason }));
    return;
  }

  if (sub === 'show') {
    const id = positional[1];
    if (!id) fail(t('参照 id を指定してください: ref show <id> [<パス>] [--lines a-b]'));
    const rangeRaw = flagString(flags, 'lines');
    let range: { from: number; to: number } | undefined;
    if (rangeRaw) {
      const m = rangeRaw.match(/^(\d+)-(\d+)$/);
      if (!m) fail(t('--lines は a-b 形式で指定してください（例: --lines 1-120）'));
      range = { from: Number(m[1]), to: Number(m[2]) };
    }
    const shown = showReference(project, id, positional[2], range);
    if (shown.kind === 'dir') {
      if (asJson) json(shown.entries);
      else for (const e of shown.entries) out(`${e.dir ? 'd ' : '  '}${e.name}`);
      return;
    }
    if (asJson) {
      json({ from: shown.from, to: shown.to, totalLines: shown.totalLines, content: shown.content });
      return;
    }
    out(shown.content);
    if (shown.to < shown.totalLines) {
      out(t('（{from}-{to} 行目 / 全 {total} 行。続きは --lines {next}）', { from: shown.from, to: shown.to, total: shown.totalLines, next: `${shown.to + 1}-${Math.min(shown.totalLines, shown.to + 400)}` }));
    }
    return;
  }

  if (sub === 'save') {
    // 画面の「対象サービス」の参照の一覧の保存と同じ。references を丸ごと置き換える（形は project.yaml の references）
    const file = flagString(flags, 'file');
    const raw = flagString(flags, 'value') ?? (file ? fs.readFileSync(file === '-' ? 0 : file, 'utf8') : '');
    if (!raw.trim()) fail(t('参照の一覧を --value \'[{"id":"frontend","path":"../app"}]\' か --file <path>（- で標準入力）の JSON で渡してください（今の一覧は ref list --json）'));
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      fail(t('JSON として読めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
    const refs = Reference.array().safeParse(parsed);
    if (!refs.success) fail(t('参照の一覧の形が違います: {error}', { error: refs.error.issues.map((i) => `${i.path.join('.') || '-'}: ${i.message}`).join('; ') }));
    project.writeConfig({ ...project.readProjectConfig(), references: refs.data });
    if (asJson) return json({ ok: true, references: refs.data.length });
    return out(t('参照を {n} 件保存しました', { n: refs.data.length }));
  }

  fail(t('未知のサブコマンド: {cmd}', { cmd: `ref ${sub}` }) + t('（{list}）', { list: 'list / sync / search / show / save' }));
}

/**
 * connect — private なサービス（GitHub / GitLab / Notion / Google Drive）への接続。
 * トークンは OS キーチェーンに入り、資産・設定ファイルには残らない。
 */
async function cmdConnect(
  positional: string[],
  flags: Record<string, string | true>,
): Promise<void> {
  const sub = positional[0] ?? 'status';
  const service = positional[1] as ConnectionService | undefined;
  const services = Object.keys(CONNECTION_LABELS) as ConnectionService[];
  const requireService = (): ConnectionService => {
    if (!service || !services.includes(service)) {
      fail(t('サービスを指定してください: {list}', { list: services.join(' / ') }));
    }
    return service;
  };

  if (sub === 'status') {
    const statuses = await allConnectionStatuses();
    if (flagBool(flags, 'json')) {
      json(statuses);
      return;
    }
    for (const s of statuses) {
      out(
        s.connected
          ? `✓ ${CONNECTION_LABELS[s.service]}  ${t('接続済み（{via}）', { via: s.via === 'gh-cli' ? 'gh CLI' : s.via === 'glab-cli' ? 'glab CLI' : s.via === 'keychain' ? t('キーチェーン') : t('環境変数') })}`
          : `✗ ${CONNECTION_LABELS[s.service]}  ${t('未接続 — {hint}', { hint: s.hint })}`,
      );
    }
    return;
  }

  if (sub === 'set') {
    const svc = requireService();
    const file = flagString(flags, 'file');
    const value = file
      ? fs.readFileSync(file, 'utf8').trim()
      : flagBool(flags, 'stdin')
        ? fs.readFileSync(0, 'utf8').trim()
        : '';
    if (!value) {
      fail(
        t('値が空です。--stdin で標準入力から渡すか、--file <パス>（Google Drive の JSON キー等）を指定してください。') +
          '\n' +
          t('例: {example}', { example: 'printf %s "ghp_..." | gnosis-echo connect set github --stdin' }),
      );
    }
    setConnectionToken(svc, value);
    out(t('保存しました: {name}（OS キーチェーン）。`connect test {svc}` で確認できます', { name: CONNECTION_LABELS[svc], svc }));
    return;
  }

  if (sub === 'login') {
    if (requireService() !== 'github') fail(t('ログインでつなげるのは github だけです'));
    try {
      const token = await signInGithub({
        show: (code) => out(t('{url} を開いて、このコードを入れてください: {code}', { url: GITHUB_DEVICE_PAGE, code })),
      });
      setConnectionToken('github', token);
      out(await testConnection('github'));
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e), 1);
    }
    return;
  }

  if (sub === 'test') {
    const svc = requireService();
    try {
      out(await testConnection(svc));
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e), 1);
    }
    return;
  }

  if (sub === 'rm') {
    const svc = requireService();
    const google = svc === 'gdrive' ? await signOutGoogleDrive() : null;
    out(clearConnectionToken(svc) || google?.removed ? t('削除しました: {name}', { name: CONNECTION_LABELS[svc] }) : t('保存されていません'));
    if (google?.removed && !google.revoked) {
      fail(t('この PC からはログアウトしましたが、Google 側の取り消しに失敗しました。Google アカウントの設定から echo のアクセスを外してください'), 1);
    }
    return;
  }

  fail(t('未知のサブコマンド: {cmd}', { cmd: `connect ${sub}` }) + t('（{list}）', { list: 'status / login / set / test / rm' }));
}

/** 外のコマンドを流して標準出力を返す（失敗は null）。Windows の .cmd（npm.cmd）は shell を通す（引数は引用で包む） */
function runOutside(file: string, args: string[], opts: { cwd?: string; env?: Record<string, string>; timeout?: number; inherit?: boolean } = {}): string | null {
  const viaShell = process.platform === 'win32' && /\.cmd$/i.test(file);
  const quote = (a: string) => (viaShell ? `"${a.replace(/"/g, '""')}"` : a);
  try {
    return execFileSync(viaShell ? quote(file) : file, args.map(quote), {
      encoding: 'utf8',
      timeout: opts.timeout ?? 15_000,
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      shell: viaShell,
      stdio: ['ignore', 'pipe', opts.inherit ? 'inherit' : 'ignore'],
    });
  } catch {
    return null;
  }
}

/** mobile doctor / setup: この PC で Android のアプリを試せるか（doctor は何も入れない）・Appium を echo の置き場に入れる（setup） */
function cmdMobile(positional: string[], flags: Record<string, string | true>): void {
  const sub = positional[0];
  if (sub !== 'doctor' && sub !== 'setup') fail(t('mobile の後ろに書けるのは doctor / setup だけです'));
  const appiumDeps: AppiumDeps = {
    home: os.homedir(),
    platform: process.platform,
    exists: (file) => fs.existsSync(file),
    readText: (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
    writeText: (file, text) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    },
    // 入れるのは数分かかる。npm の進み具合は標準エラーへそのまま流す（--json の標準出力を汚さない）
    run: (file, args, opts) => runOutside(file, args, { ...opts, timeout: 20 * 60_000, inherit: true }),
  };
  if (sub === 'setup') {
    const asJson = flagBool(flags, 'json');
    const result = installAppium(appiumDeps, (line) => process.stderr.write(`${line}\n`));
    if (asJson) json(result);
    else if (result.ok) out(result.changed ? t('Appium {appium} と Android 用のドライバ {driver} を入れました', { appium: APPIUM_VERSION, driver: UIAUTOMATOR2_VERSION }) : t('Appium {appium} と Android 用のドライバ {driver} は入っています', { appium: APPIUM_VERSION, driver: UIAUTOMATOR2_VERSION }));
    else out(result.error);
    if (!result.ok) process.exit(1);
    return;
  }
  // Appium を動かすのは PC の node（CLI はアプリ本体の中で動くことがあり、process.versions.node は PC の node ではない）
  const pcNode = runOutside('node', ['--version'])?.trim().replace(/^v/, '') ?? '';
  const report = checkMobileEnv({
    env: process.env,
    home: os.homedir(),
    platform: process.platform,
    nodeVersion: pcNode,
    exists: (file) => fs.existsSync(file),
    run: (file, args) => runOutside(file, args),
  });
  const appium = appiumStatus(appiumDeps);
  if (flagBool(flags, 'json')) json({ ...report, appium });
  else {
    const label: Record<string, string> = {
      node: 'Node.js',
      sdk: 'Android SDK',
      adb: 'adb',
      emulator: t('エミュレータ'),
      avd: t('仮想の端末'),
      device: t('つながっている端末'),
    };
    for (const i of report.items) {
      out(`${i.ok ? '✔' : i.optional ? '-' : '✖'} ${label[i.id]}: ${i.detail}${i.fix ? `\n    → ${i.fix}` : ''}`);
    }
    // Appium は mobile setup で入れる（無くても試せない理由にはしない。テストの実行ができたら初回に echo が入れる予定）
    out(
      appium.installed
        ? `✔ Appium: ${appium.appium} / UiAutomator2 ${appium.uiautomator2}`
        : `- Appium: ${t('まだ入っていません')}\n    → ${t('gnosis-echo mobile setup で入れる')}`,
    );
    out(report.ready ? t('この PC で Android のアプリを試せます') : t('このままでは Android のアプリを試せません'));
  }
  if (!report.ready) process.exit(1);
}

/**
 * IP 制限のあるテスト先へ通す接続（#1141。WireGuard か、コマンドで開く中継）。中身はこの PC の echo の置き場に暗号化して置き、
 * テスト先の project.yaml には net: <名前> だけを書く。鍵・コマンドの全文は出力しない
 */
async function cmdNet(positional: string[], flags: Record<string, string | true>): Promise<void> {
  const sub = positional[0];
  const name = positional[1];
  const asJson = flagBool(flags, 'json');
  const userData = appUserDataDir();
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

  if (sub === 'add') {
    if (!name) fail(t('usage: gnosis-echo net add <名前> (--file <設定ファイル（WireGuard の .conf かコマンドで開く中継の JSON）> | --stdin)'));
    const file = flagString(flags, 'file');
    let text = '';
    try {
      text = file ? fs.readFileSync(file, 'utf8') : flagBool(flags, 'stdin') ? fs.readFileSync(0, 'utf8') : '';
    } catch (e) {
      fail(why(e));
    }
    if (!text.trim()) fail(t('設定ファイル（WireGuard の .conf かコマンドで開く中継の JSON）を --file で指定するか、--stdin で渡してください'));
    let summary: NetSummary;
    try {
      summary = saveNetConnection(userData, name, text);
      // 中身を替えたら、動いている中継口は次に使うときに開き直す（net-relay が中身の指紋で見分ける）
    } catch (e) {
      fail(why(e));
    }
    if (asJson) return json(summary);
    out(t('取り込みました: {name}（この PC の echo に暗号化して置きました）', { name }));
    if (summary.kind === 'command') {
      out(`  ${t('コマンドで開く中継: {program}', { program: summary.program })}`);
      out(`  ${t('直接つなぐ例外（HTTPS の 443 だけ）: {list}', { list: summary.direct.join(', ') || t('なし') })}`);
    } else {
      out(`  ${t('相手: {list}', { list: summary.endpoints.join(', ') })}`);
      out(`  ${t('VPN に流す宛先: {list}', { list: summary.allowedIPs.join(', ') })}`);
    }
    out(t('テスト先の project.yaml に次の 1 行を書くと、タブ・実行・起動の確認がこの接続を通ります:'));
    out(`  net: ${name}`);
    return;
  }

  if (sub === 'list') {
    const list = listNetConnections(userData);
    if (asJson) return json({ connections: list });
    if (list.length === 0) return out(t('接続はまだありません（gnosis-echo net add <名前> --file <設定ファイル>）'));
    for (const c of list) {
      if ('error' in c) out(`${c.name}  ${t('読めません: {error}', { error: c.error })}`);
      else if (c.kind === 'command') out(`${c.name}  ${t('コマンド')}  ${c.program}${c.direct.length ? `  direct: ${c.direct.join(', ')}` : ''}`);
      else out(`${c.name}  WireGuard  ${c.endpoints.join(', ')}  ${c.allowedIPs.join(', ')}`);
    }
    return;
  }

  if (sub === 'check') {
    // 名前が無ければ、このテスト先の project.yaml の net
    const target = name ?? (() => {
      try {
        return resolveProject(flagString(flags, 'project')).readConfig().net;
      } catch {
        return undefined;
      }
    })();
    if (!target) fail(t('usage: gnosis-echo net check <名前>（名前を省くと、テスト先の project.yaml の net）'));
    try {
      const relay = await openNetRelay(userData, target, { bin: resolveNetBin(process.argv[1] ? [path.join(path.dirname(process.argv[1]), '..', 'net')] : []) });
      if (asJson) return json({ name: target, ok: true, relay: relay.server });
      const kind = readNetConnection(userData, target)?.config.kind;
      out(kind === 'command' ? t('{name}: つながっています（中継のコマンドの SOCKS につながりました）', { name: target }) : t('{name}: つながっています（相手と握手しました）', { name: target }));
    } catch (e) {
      if (asJson) {
        json({ name: target, ok: false, code: e instanceof NetError ? e.code : 'error', error: why(e) });
        process.exit(1);
      }
      fail(t('{name}: つながりません: {error}', { name: target, error: why(e) }), 1);
    }
    return;
  }

  if (sub === 'rm') {
    if (!name) fail(t('usage: gnosis-echo net rm <名前>'));
    await stopNetRelay(userData, name).catch(() => undefined);
    const removed = removeNetConnection(userData, name);
    if (asJson) return json({ name, removed });
    if (!removed) fail(t('{name}: この PC にありません', { name }), 1);
    out(t('外しました: {name}', { name }));
    return;
  }

  fail(t('usage: gnosis-echo net <add|list|check|rm> [名前]'));
}

function cmdSecret(positional: string[], flags: Record<string, string | true>): void {
  const sub = positional[0];
  const name = positional[1];
  // 予約名（接続トークン等）や不正な名前は、どのサブコマンドでも先に弾く
  const nameProblem = name ? secretNameProblem(name) : null;
  if (nameProblem) fail(nameProblem);

  /** URL / origin の並びを origin にする。読めないものがあれば止める */
  const originsFrom = (items: string[]): string[] => {
    const list = items.flatMap((x) => x.split(/[\s,]+/)).filter(Boolean);
    const bad = list.filter((x) => !toOrigin(x));
    if (bad.length) fail(t('ページとして読めません（http / https の URL を指定してください）: {list}', { list: bad.join(', ') }));
    return [...new Set(list.map((x) => toOrigin(x)!))];
  };

  if (sub === 'set') {
    if (!name) fail(t('usage: gnosis-echo secret set <名前> --origin <使えるページの URL> [--value <値> | --stdin]'));
    const originFlag = flagString(flags, 'origin');
    const origins = originFlag ? originsFrom([originFlag]) : [];
    if (origins.length === 0 && secretOrigins(name, 'keyring').length === 0) {
      fail(
        t('使えるページを --origin で指定してください（秘密はそのページにだけ入ります）。') +
          '\n' +
          t('例: printf %s "パスワード" | gnosis-echo secret set {name} --origin https://app.example.com --stdin', { name }),
      );
    }
    const inline = flagString(flags, 'value');
    // 既定は標準入力から読む。コマンド履歴やプロセス一覧に値が残らないため。
    const value = inline ?? (flagBool(flags, 'stdin') ? fs.readFileSync(0, 'utf8').trim() : '');
    if (!value) {
      fail(
        t('値が空です。--stdin で標準入力から渡すか（推奨）、--value <値> を指定してください。') +
          '\n' +
          t('例: printf %s "パスワード" | gnosis-echo secret set MY_PASSWORD --origin https://app.example.com --stdin'),
      );
    }
    try {
      setSecret(name, value);
      if (origins.length) setSecretOrigins(name, origins);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    out(t('保存しました: {name}（OS キーチェーン）', { name }));
    out(t('使えるページ: {origins}', { origins: secretOrigins(name, 'keyring').join(', ') }));
    out(t('テスト側からは valueFrom で参照します:'));
    out('  - action: fill');
    out(t('    describe: パスワードを入力する'));
    out('    role: textbox');
    out(t('    name: パスワード'));
    out(`    valueFrom: ${name}`);
    return;
  }

  if (sub === 'check') {
    if (!name) fail(t('usage: gnosis-echo secret check <名前>'));
    const src = hasSecret(name);
    const origins = src ? secretOrigins(name, src) : [];
    if (flagBool(flags, 'json')) {
      json({ name, stored: src !== null, source: src, origins });
      return;
    }
    out(
      src
        ? t('{name}: 登録あり（{where}）', { name, where: src === 'keyring' ? t('OS キーチェーン') : t('環境変数') })
        : t('{name}: 未登録', { name }),
    );
    if (src) out(`  ${t('使えるページ: {origins}', { origins: origins.length ? origins.join(', ') : t('なし（どのページにも入りません）') })}`);
    if (!src) process.exit(1);
    return;
  }

  if (sub === 'allow') {
    if (!name || positional.length < 3) fail(t('usage: gnosis-echo secret allow <名前> <使えるページの URL>... [--replace]'));
    const src = hasSecret(name);
    if (src === 'env') fail(t('環境変数の秘密は {env} で使えるページを渡してください', { env: `${ORIGINS_ENV_PREFIX}${name}` }));
    if (!src) fail(t('未登録です: {name}', { name }));
    const add = originsFrom(positional.slice(2));
    const next = flagBool(flags, 'replace') ? add : [...new Set([...secretOrigins(name, 'keyring'), ...add])];
    setSecretOrigins(name, next);
    out(t('使えるページ: {origins}', { origins: next.join(', ') }));
    return;
  }

  if (sub === 'rm') {
    if (!name) fail(t('usage: gnosis-echo secret rm <名前>'));
    out(deleteSecret(name) ? t('削除しました: {name}', { name }) : t('見つかりませんでした: {name}', { name }));
    return;
  }

  if (sub === 'mv') {
    // 画面のシークレットの名前変更と同じ。値と使えるページを移し、テストの valueFrom も書き換える
    const to = positional[2];
    if (!name || !to) fail(t('usage: gnosis-echo secret mv <名前> <新しい名前>'));
    try {
      renameSecret(resolveProject(flagString(flags, 'project')), name, to);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    out(t('名前を変えました: {from} → {to}', { from: name, to }));
    return;
  }

  if (sub === 'status') {
    const ok = keyringAvailable();
    if (flagBool(flags, 'json')) {
      json({ keyring: ok });
      return;
    }
    out(
      ok
        ? t('OS キーチェーンが使えます（値はここに保存されます）')
        : t('OS キーチェーンが使えません。環境変数で渡してください（値がプロセス環境に載ります）'),
    );
    return;
  }

  fail(t('usage: gnosis-echo secret <set|allow|check|rm|mv|status> [名前]'));
}


// ---- 画面を読む・ログイン・git（アプリの会話の AI が道具で使うのと同じこと） ----

/** --account（省略なら最初のアカウント・無ければ既定）と、そのログイン状態の置き場 */
function accountOf(project: Project, flags: Record<string, string | true>): { id: string; storage: string } {
  const listed = project.readConfig().accounts.map((a) => a.id);
  const id = flagString(flags, 'account') ?? listed[0] ?? DEFAULT_ACCOUNT;
  if (listed.length > 0 && !listed.includes(id)) fail(t('アカウント "{id}" は project.yaml にありません（{list}）', { id, list: listed.join(', ') }));
  if (listed.length === 0 && id !== DEFAULT_ACCOUNT) fail(t('アカウント "{id}" は project.yaml にありません', { id }));
  return { id, storage: sessionPathFor(project, id) };
}

async function cmdLook(project: Project, flags: Record<string, string | true>): Promise<void> {
  const { id, storage } = accountOf(project, flags);
  const saved = fs.existsSync(storage);
  const view = await lookScreen(project, { storage: saved ? storage : undefined, path: flagString(flags, 'path') });
  if (flagBool(flags, 'json')) return json({ account: id, loggedIn: saved, url: view.url, title: view.title, login: view.login, notes: view.notes, aria: view.aria });
  for (const note of view.notes) out(note);
  out(`URL: ${view.url}`);
  out(t('タイトル: {title}', { title: view.title }));
  out(t('誰として: {who}', { who: accountLabelOf(project, id) }) + (saved ? '' : t('（ログインの保存なし）')));
  if (view.login) out(t('ログイン画面です。{cmd} でログインを保存してから読み直す', { cmd: `gnosis-echo login${id !== DEFAULT_ACCOUNT ? ` --account ${id}` : ''}` }));
  out('');
  out(view.aria);
}

// ---- browser（動いているアプリの、人の見ているタブ） ------------------------
/** 近くのプロジェクトの場所（見つからなければ null。fail しない） */
function projectRootNear(explicit?: string): string | null {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  if (explicit) return real(path.resolve(explicit));
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'project.yaml'))) return real(dir);
    const found = listRepoProjects(dir);
    if (found.length === 1) return real(found[0]!.dir);
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * つなぐアプリ。--app（pid か名前）があればそれ。無ければ、いくつも動いていれば近くのプロジェクトを開いているもの →
 * いちばん新しく起動したもの
 */
async function pickApp(explicitProject?: string, explicitApp?: string): Promise<AppControlInfo> {
  const apps = listRunningApps();
  // アプリの会話の AI が動かす CLI は、頼んだアプリ自身につなぐ（いくつ動いていても）
  explicitApp ??= process.env.GNOSIS_ECHO_APP || undefined;
  if (apps.length === 0) fail(t('echo のアプリが動いていません。アプリを開いてから頼んでください（CLI はアプリの中のブラウザを操作します）'));
  if (explicitApp) {
    const found = findApp(apps, explicitApp);
    if (!found) fail(t('--app {app} に合うアプリが動いていません（browser apps で pid と名前を確かめる）', { app: explicitApp }), 2);
    return found;
  }
  if (apps.length === 1) return apps[0]!;
  const near = projectRootNear(explicitProject);
  if (near) {
    for (const a of apps) {
      const r = await callApp(a, { op: 'status' }, 5_000).catch(() => null);
      if (r?.ok && r.op === 'status' && r.projectRoot) {
        let root = r.projectRoot;
        try {
          root = fs.realpathSync(root);
        } catch {
          // 消えたフォルダならそのまま比べる
        }
        if (root === near) return a;
      }
    }
  }
  return apps[0]!;
}

/** --steps '<JSON>' / --file / --stdin。配列・1 つの手・{ steps: [...] } のどれでもよい */
function readSteps(flags: Record<string, string | true>): unknown[] {
  const file = flagString(flags, 'file');
  const raw = flagString(flags, 'steps') ?? (file ? fs.readFileSync(file, 'utf8') : flagBool(flags, 'stdin') ? fs.readFileSync(0, 'utf8') : '');
  if (!raw.trim()) fail(t('手がありません。--steps \'[{"action":"click","describe":"「保存」を押す","role":"button","name":"保存"}]\' か --file / --stdin で渡す'));
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    fail(t('手を JSON として読めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
  }
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object' && Array.isArray((v as { steps?: unknown }).steps)) return (v as { steps: unknown[] }).steps;
  return [v];
}

const pageOut = (p: ControlPage | null) => (p ? `URL: ${p.url}\n${t('タイトル: {title}', { title: p.title })}\n\n${p.outline}` : t('ブラウザが開いていません（act の goto で開けます）'));

/**
 * タブを操作先にしている CLI（#1438）。自分のものには「（自分）」。名乗りを返さない前の版のアプリは cli だけを見る
 */
const tabCallers = (tb: ControlTab) => {
  const names = tb.callers ?? (tb.cli ? [''] : []);
  if (names.length === 0) return '';
  // 前の版のアプリは callers を返さないので、自分のタブ（cli）は「CLI」だけ
  const label = (c: string) => (tb.callers && tb.cli && c === currentCaller ? t('{label}（自分）', { label: callerLabel(c) }) : callerLabel(c));
  return `  ← ${names.map(label).join(', ')}`;
};
let currentCaller = '';

const tabsOut = (tabs: ControlTab[]) =>
  tabs.length === 0 ? t('タブがありません（browser open --common <URL> で共通のセッションに開けます）') : tabs.map((tb) => `${tb.active ? '▶' : ' '} ${tb.id}  [${tb.session}]${tb.group ? ` {${tb.group}}` : ''}${tb.review ? ` <${tb.review}>` : ''} ${tb.title || t('（無題）')}  ${tb.url}${tabCallers(tb)}`).join('\n');

const NET_ONLY = ['failed', 'api', 'doc'];

/** 一覧の絞り込み（--only・--url・--limit。新しいものから --limit 件を古い順に） */
function netShown(entries: NetEntry[], flags: Record<string, string | true>): NetEntry[] {
  const only = flagString(flags, 'only');
  const q = flagString(flags, 'url')?.toLowerCase();
  const limit = Math.max(1, Number(flagString(flags, 'limit') ?? 50) || 50);
  const rows = entries.filter((e) => {
    if (e.nav) return !only && !q;
    if (only === 'failed' && !isNetFailed(e)) return false;
    if (only === 'api' && !isNetApi(e)) return false;
    if (only === 'doc' && e.type !== 'Document') return false;
    return !q || e.url.toLowerCase().includes(q);
  });
  return rows.slice(-limit);
}

const netStatus = (e: NetEntry) => (e.held ? t('止め中') : e.tracker ? t('止めた') : e.error ? t('失敗') : e.status !== undefined ? String(e.status) : '…');

const netOut = (entries: NetEntry[], tabs: ControlTab[]) => {
  if (entries.length === 0) return t('通信はありません');
  const known = new Set(tabs.map((tb) => tb.id));
  return entries
    .map((e) => {
      if (e.nav) return `── ${e.url}`;
      const extra = [e.ms !== undefined ? `${e.ms}ms` : '', e.error ?? '', e.tracker ?? '', e.rule ? t('細工') : ''].filter(Boolean).join(' · ');
      return `${e.id}  ${known.has(e.tabId) ? e.tabId : '?'}  ${netStatus(e)}  ${e.method} ${e.url}  ${e.type}${extra ? `  ${extra}` : ''}`;
    })
    .join('\n');
};

const netDetailOut = (d: NetDetail) => {
  const e = d.entry;
  const lines = [`${e.method} ${e.url}`, `${netStatus(e)}  ${e.type}${e.ms !== undefined ? `  ${e.ms}ms` : ''}${e.error ? `  ${e.error}` : ''}`, '', t('# 要求')];
  for (const h of d.requestHeaders) lines.push(`${h.name}: ${h.value}`);
  if (d.requestBody !== undefined) lines.push('', d.requestBody);
  lines.push('', t('# 応答'));
  for (const h of d.responseHeaders) lines.push(`${h.name}: ${h.value}`);
  if (d.responseBody !== undefined) lines.push('', d.responseBody);
  if (d.bodyNote) lines.push('', t('（{note}）', { note: d.bodyNote }));
  return lines.join('\n');
};

// ---- accounts / inbox / files（project.yaml とプロジェクトのファイル。アプリ無しで扱える） ----

/** accounts [list|add|update|rm] */
function cmdAccounts(project: Project, positional: string[], flags: Record<string, string | true>): void {
  const action = positional[0] ?? 'list';
  const id = positional[1];
  const label = flagString(flags, 'label');
  const note = flagString(flags, 'note');
  if (action === 'add' || action === 'update') {
    if (!id) fail(t('accounts {action} <id> --label <名前> [--note <説明>]', { action }));
    const current = project.readConfig().accounts.find((a) => a.id === id);
    const input = { id, label: label ?? current?.label ?? '', note: note ?? current?.note };
    if (!input.label) fail(t('--label で人が読む名前を渡す（例: 一般のメンバー）'));
    if (action === 'add') addAccount(project, input);
    else updateAccount(project, input);
  } else if (action === 'rm') {
    if (!id) fail(t('accounts rm <id>'));
    removeAccount(project, id, sessionPathFor(project, id));
  } else if (action === 'forget' || action === 'logout') {
    // 画面の「覚えたログインを忘れる」「ログイン状態を消す」と同じ。アカウント自体は残す
    if (!id) fail(`accounts ${action} <id>`);
    if (id !== DEFAULT_ACCOUNT && !project.readConfig().accounts.some((a) => a.id === id)) fail(t('アカウント "{id}" は project.yaml にありません', { id }));
    const sp = sessionPathFor(project, id);
    if (action === 'forget') forgetSavedLogin(sp);
    else fs.rmSync(sp, { force: true });
  } else if (action !== 'list') fail(t('{cmd} はありません（{list}）', { cmd: `accounts ${action}`, list: 'list / add / update / rm / forget / logout' }));
  const rows = project.readConfig().accounts.map((a) => ({ ...a, saved: fs.existsSync(sessionPathFor(project, a.id)) }));
  if (flagBool(flags, 'json')) return json({ accounts: rows });
  if (rows.length === 0) return out(t('アカウントはありません（as を書かないテストは既定のアカウント「{id}」で走る）', { id: DEFAULT_ACCOUNT }));
  for (const a of rows) out(`${a.id}  ${a.label}  ${a.saved ? t('ログイン保存あり') : t('ログイン未保存')}${a.note ? `  — ${a.note}` : ''}`);
}

/** 受信口の JSON（--json-value '<JSON>' か --file） */
function readInboxInput(flags: Record<string, string | true>): unknown {
  const file = flagString(flags, 'file');
  const raw = flagString(flags, 'value') ?? (file ? fs.readFileSync(file, 'utf8') : '');
  if (!raw.trim()) fail(t('受信口を --value \'{"id":"alerts","kind":"slack","channel":"C0123456789","tokenFrom":"SLACK_TOKEN"}\' か --file で渡す（slack は channel / tokenFrom、gmail は user / workspace。形は schema --inbox）'));
  try {
    return JSON.parse(raw);
  } catch (e) {
    fail(t('受信口を JSON として読めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
  }
}

/** inbox [list|add|rm|try|probe|wait|connect|disconnect|status|workspaces|check] */
async function cmdInbox(project: Project, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const action = positional[0] ?? 'list';
  if (action === 'check') {
    // 画面の受信口の「このワークスペースで Gmail / Microsoft のメールを使えるか」と同じ確かめ（有料の契約・管理者の設定）
    const workspace = positional[1];
    const provider = positional[2];
    if (!workspace || (provider !== 'google' && provider !== 'microsoft')) fail('inbox check <workspace> google|microsoft');
    try {
      await authorizeMailAccess({ workspace, provider });
    } catch (e) {
      const result = { ok: false, reason: mailAccessReason(e), error: e instanceof Error ? e.message : String(e) };
      if (flagBool(flags, 'json')) json(result);
      else process.stderr.write(t('使えません（{reason}）: {error}', { reason: result.reason, error: result.error }) + '\n');
      process.exit(1);
    }
    if (flagBool(flags, 'json')) return json({ ok: true });
    return out(t('使えます'));
  }
  if (action === 'workspaces') {
    const items = await listMailWorkspaces();
    if (flagBool(flags, 'json')) return json({ items });
    for (const item of items) out(`${item.id}  ${item.name}  ${item.role}`);
    return;
  }
  if (action === 'connect' || action === 'disconnect' || action === 'status') {
    const inbox = project.readConfig().inboxes?.find((b) => b.id === positional[1]);
    if (inbox?.kind === 'echo-mail') {
      // echo-mail の許可は人がアプリの画面で出す（project.yaml・AI・CLI からは作れない。echo-mail-grant.ts）
      if (action === 'connect') fail('Connect echo-mail in the echo app (Test materials → Inboxes → Connect); a person confirms the application origin there');
      if (action === 'disconnect') echoMailGrants.disconnect(inbox, project.root);
      const state = echoMailGrants.status(inbox, project.root);
      const result = { inbox: inbox.id, connected: state.status === 'connected', status: state.status, origins: state.origins };
      if (flagBool(flags, 'json')) return json(result);
      out(`${result.inbox}: ${state.status === 'connected' ? `connected (${state.origins.join(', ')})` : state.status === 'stale' ? 'reconnect needed' : 'not connected'}`);
      return;
    }
    if (!inbox || (inbox.kind !== 'imap' && inbox.kind !== 'gmail') || !inbox.oauth) fail('Choose a Gmail inbox or a Microsoft OAuth IMAP inbox with a paid workspace');
    if (action === 'disconnect') mailOAuth.disconnect(inbox, project.root);
    if (action === 'connect') {
      const origin = flagString(flags, 'origin');
      if (!origin) fail('A person must specify --origin https://your-test-app.example when connecting mail. Extracted mail values may be used only there.');
      const config = await authorizeMailAccess({ workspace: inbox.workspace ?? '', provider: inbox.oauth });
      await mailOAuth.connect(inbox, project.root, config, (url) => new Promise<void>((resolve, reject) => {
        // Fixed executable, separate arguments; never interpolate an authorization URL into a shell.
        const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
        const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
        execFile(command, args, (error) => error ? reject(new Error('Cannot open the system browser')) : resolve());
      }), 600_000, [origin]);
    }
    // 画面と同じ状態: connected / stale（project.yaml の受信口が書き換わった・入れてよいサイトが無い → つなぎ直す）/ none
    const state = mailOAuth.status(inbox, project.root);
    const result = { inbox: inbox.id, connected: state.status === 'connected', status: state.status, origins: state.origins };
    if (flagBool(flags, 'json')) return json(result);
    out(`${result.inbox}: ${state.status === 'connected' ? `connected (${state.origins.join(', ')})` : state.status === 'stale' ? 'reconnect needed' : 'not connected'}`);
    return;
  }
  if (action === 'address') {
    // echo-mail のアドレス（テスト先のアカウントに登録する）。+ の後ろは自由に付けられる
    const inbox = project.readConfig().inboxes?.find((b) => b.id === positional[1]);
    if (!inbox || inbox.kind !== 'echo-mail') fail('Choose an echo-mail inbox (inbox list)');
    try {
      const box = await echoMailInbox(inbox.workspace);
      const result = { inbox: inbox.id, address: box.address, example: `${box.code}+signup@${box.domain}`, retentionDays: box.retentionDays, limits: box.limits, usage: box.usage };
      if (flagBool(flags, 'json')) return json(result);
      out(`${result.address}  (${result.example})`);
      return;
    } catch (error) {
      process.exitCode = 1;
      const reason = error instanceof MailAccessError ? error.reason : 'unreachable';
      if (flagBool(flags, 'json')) return json({ ok: false, inbox: inbox.id, code: reason });
      out(echoMailWhy(error) ?? 'echo-mail could not be read');
      return;
    }
  }
  if (action === 'probe' || action === 'wait') {
    const inbox = project.readConfig().inboxes?.find((b) => b.id === positional[1]);
    if (!inbox) fail('Unknown inbox; use inbox list');
    if (action === 'probe') {
      const result = await probeInbox(inbox, { projectRoot: project.root });
      if (!result.ok) process.exitCode = 1;
      if (flagBool(flags, 'json')) return json(result);
      out(`${result.code}: ${result.next}`);
      return;
    }
    const since = new Date(flagString(flags, 'since') ?? Date.now());
    const timeoutMs = Number(flagString(flags, 'timeout-ms') ?? 120_000);
    if (!Number.isFinite(since.getTime()) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) fail('Use an ISO --since and --timeout-ms between 1 and 300000');
    try {
      const message = await waitMessage(inbox, Object.fromEntries(['to', 'from', 'subject', 'contains'].map((k) => [k, flagString(flags, k)])), since, timeoutMs, undefined, { projectRoot: project.root });
      const { excerpt: _excerpt, ...preview } = inboxPreview(message, inbox);
      const result = { ok: true, inbox: inbox.id, ...preview };
      if (flagBool(flags, 'json')) return json(result);
      out(`${result.at} ${result.subject}`);
      return;
    } catch (error) {
      process.exitCode = 1;
      const result = { ok: false, inbox: inbox.id, code: 'wait_failed', error: error instanceof Error ? error.message : 'Inbox wait failed' };
      if (flagBool(flags, 'json')) return json(result);
      out(result.error);
      return;
    }
  }
  if (action === 'try') {
    const id = positional[1];
    const inbox = project.readConfig().inboxes?.find((b) => b.id === id);
    if (!inbox) fail(t('受信口「{id}」がありません', { id: id ?? '' }));
    // つながるかと、この 1 日に届いた新しいもの 5 件（件名・宛先・時刻だけ。本文は出さない）
    const got = (await readInbox(inbox, new Date(Date.now() - 24 * 3600_000), 20, { projectRoot: project.root })).slice(0, 5).map((m) => { const { excerpt: _excerpt, ...preview } = inboxPreview(m, inbox); return preview; });
    if (flagBool(flags, 'json')) return json({ messages: got });
    out(t('つながりました（この 1 日の新しいもの {n} 件）', { n: got.length }));
    for (const m of got) out(`  ${m.at}  ${m.from} → ${m.to}  ${m.subject}`);
    return;
  }
  if (action === 'add') {
    const raw = readInboxInput(flags);
    const replace = flagString(flags, 'replace');
    // 足すときに同じ id があれば断る（黙って書き換えない。書き換えは --replace <id>）
    const id = raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : undefined;
    if (!replace && (project.readConfig().inboxes ?? []).some((b) => b.id === id)) fail(t('受信口「{id}」はすでにあります（書き換えるなら --replace {id}）', { id: String(id) }));
    const inbox = saveInbox(project, raw, replace);
    // パスワード・トークンを使えるページ（送り先）には足さない。送り先を確かめるのは人（secret allow）
    const name = inboxSecretName(inbox);
    if (name && !hasSecret(name)) process.stderr.write(t('シークレット「{name}」がまだありません（gnosis-echo secret set {name}）', { name }) + '\n');
  } else if (action === 'rm') {
    if (!positional[1]) fail(t('inbox rm <id>'));
    removeInbox(project, positional[1]);
  } else if (action !== 'list') fail(t('{cmd} はありません（{list}）', { cmd: `inbox ${action}`, list: 'list / add / rm / try / probe / wait / connect / disconnect / status / workspaces / check' }));
  const list = project.readConfig().inboxes ?? [];
  if (flagBool(flags, 'json')) return json({ inboxes: list });
  if (list.length === 0) return out(t('受信口はありません'));
  for (const b of list) {
    const where = b.kind === 'mailpit' ? b.url : b.kind === 'imap' ? `${b.user}@${b.host}${b.port ? `:${b.port}` : ''}` : b.kind === 'gmail' ? b.user : b.kind === 'echo-mail' ? `echo-mail · ${b.workspace}` : `#${b.channel}`;
    const name = inboxSecretName(b);
    out(`${b.id}  ${b.kind}  ${where}${name ? `  ${t('秘密: {name}', { name })}${hasSecret(name) ? '' : t('（未設定）')}` : ''}`);
  }
}

/** 結果の保存先（設定 → 結果の保存先と同じ）。場所は project.yaml、鍵はこの PC。つなぐ（送り先を決める）のは人 */
async function cmdResults(project: Project, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const action = positional[0] ?? 'status';
  if (action === 'set') {
    const kind = positional[1];
    const fields = Object.fromEntries(['workspace', 'bucket', 'region', 'endpoint', 'container', 'folder'].flatMap((k) => (flagString(flags, k) ? [[k, flagString(flags, k)!]] : [])));
    const photos = flagBool(flags, 'no-photos') ? false : flagBool(flags, 'photos') ? true : undefined;
    if (!kind && photos !== undefined) setResultPhotos(project, photos);
    else if (!kind) fail(t('results set echo --workspace <id> | gcs --bucket <名前> | s3 --bucket <名前> --region <リージョン> | azure --container <URL>（--folder・--no-photos は任意）'));
    else setResultPlace(project, { kind, ...fields }, photos === undefined ? {} : { photos });
  } else if (action === 'connect') {
    const now = resultsStatus(project);
    if (!now.place) fail(t('結果の保存先が決まっていません（gnosis-echo results set）'));
    if (now.place.kind === 'echo') fail(t('echo の公式の保存先は、サインインした echo のアプリでつないでください'));
    const raw = flagBool(flags, 'stdin') ? fs.readFileSync(0, 'utf8').trim() : '';
    if (!raw) fail(t('鍵を --stdin で渡してください（gcs: 鍵の JSON・s3: {"accessKeyId":"…","secretAccessKey":"…"}・azure: SAS）。送り先: {where}', { where: resultPlaceText(now.place) }));
    await connectResults(project, now.place, resultKeyFrom(now.place.kind, raw));
  } else if (action === 'disconnect') disconnectResults(project);
  else if (action === 'clear') clearResultPlace(project);
  else if (action !== 'status' && action !== 'send') fail(t('{cmd} はありません（{list}）', { cmd: `results ${action}`, list: 'status / set / connect / send / disconnect / clear' }));
  const s = resultsStatus(project);
  const store = RecordStore.open(appUserDataDir());
  let unsent: ReturnType<typeof unsentResults>;
  try {
    if (action === 'send') {
      if (s.place?.kind === 'echo') fail(t('echo の公式の保存先へは、サインインした echo のアプリが送ります'));
      if (s.state !== 'ready') fail(t('結果の保存先につないでいません（gnosis-echo results）'));
      await sendResults(project, store);
    }
    unsent = unsentResults(project, store);
  } finally {
    store.close();
  }
  if (action === 'send' && unsent.count) process.exitCode = 1;
  if (flagBool(flags, 'json')) return json({ ...s, unsent });
  if (!s.place) return out(t('結果の保存先は決まっていません'));
  const state = s.state === 'ready' ? t('接続済み') : s.state === 'moved' ? t('保存先が変わりました（人が results connect でつなぎ直す）') : t('この PC では未接続（人が results connect でつなぐ）');
  out(`${resultPlaceText(s.place)}  ${state}${s.photos ? '' : `  ${t('写真は送らない')}`}`);
  if (unsent.count) out(`${t('未送信 {n} 件', { n: unsent.count })}${unsent.error ? `  ${unsent.error}` : ''}`);
}

/** files [list|add|keep|rename|rm|track|pull|store] */
async function cmdFiles(project: Project, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const action = positional[0] ?? 'list';
  const received = flagBool(flags, 'received');
  const area = received ? receivedDir(project) : project.filesDir;
  const need = (rel: string | undefined, dir: string) => {
    if (!rel) fail(t('files {action} <files/ の中の名前>', { action }));
    const abs = fileIn(dir, rel);
    if (!abs) fail(t('ファイルが見つかりません: {path}', { path: rel }));
    return abs;
  };
  if (action === 'add') {
    const srcs = positional.slice(1);
    if (srcs.length === 0) fail(t('files add <ファイル> …'));
    for (const src of srcs) out(t('足しました: files/{rel}', { rel: importFileInto(project.filesDir, path.resolve(src)) }));
    return;
  }
  if (action === 'place') {
    // 画面の「使っているのに無いファイル」の「置く」と同じ。テストが使う名前（files/ の中の場所）にそのまま置く（あれば上書き）
    const rel = positional[1];
    const src = positional[2];
    if (!rel || !src) fail(t('files place <files/ の中の名前> <置くファイル>'));
    let placed = '';
    try {
      placed = placeFileInto(project.filesDir, rel, src);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    if (flagBool(flags, 'json')) return json({ ok: true, path: `files/${placed}` });
    return out(t('置きました: files/{rel}', { rel: placed }));
  }
  if (action === 'keep') {
    // 受け取ったファイル（_local/downloads）を files/ へ移す（テストで上げられるように）
    const abs = need(positional[1], receivedDir(project));
    const kept = importFileInto(project.filesDir, abs);
    fs.rmSync(abs);
    return out(t('足しました: files/{rel}', { rel: kept }));
  }
  if (action === 'rename') {
    if (!positional[2]) fail(t('files rename <名前> <新しい名前>'));
    return out(t('名前を変えました: files/{rel}（使っているテスト・手も書き換えた）', { rel: renameProjectFile(project, positional[1] ?? '', positional[2]) }));
  }
  if (action === 'rm') {
    // 名札つきなら名札も消す（置き場の本体は残す）
    if (!received && readFileTag(project.filesDir, positional[1] ?? '')) await untrackFile(project, positional[1]!);
    else fs.rmSync(need(positional[1], area));
    return out(t('消しました'));
  }
  if (action === 'store') {
    if (flagBool(flags, 'clear')) setLocalFileStore(project, null);
    else if (positional[1]) setLocalFileStore(project, positional[1]);
    const store = fileStoreOf(project);
    if (flagBool(flags, 'json')) return json({ store });
    return out(store ? t('ファイルの置き場: {where}', { where: store }) : t('ファイルの置き場は決まっていません'));
  }
  if (action === 'track') {
    const rels = positional.slice(1);
    if (rels.length === 0) fail(t('files track <files/ の中の名前> …'));
    const tags = [];
    for (const rel of rels) tags.push(await trackFile(project, rel));
    if (flagBool(flags, 'json')) return json({ tags });
    for (const tag of tags) out(t('名札にしました: files/{rel}（本体は {where} へ写した。git には files/{rel}.dvc）', { rel: tag.rel, where: tag.store }));
    return;
  }
  if (action === 'pull') {
    const r = await pullFiles(project, positional.length > 1 ? positional.slice(1) : undefined);
    if (r.failed.length > 0) process.exitCode = 1;
    if (flagBool(flags, 'json')) return json(r);
    for (const rel of r.pulled) out(t('取りました: files/{rel}', { rel }));
    for (const f of r.failed) out(t('取れませんでした: files/{rel}（{reason}）', { rel: f.rel, reason: f.reason }));
    if (r.pulled.length + r.failed.length === 0) out(t('取るものはありません'));
    return;
  }
  if (action !== 'list') fail(t('{cmd} はありません（{list}）', { cmd: `files ${action}`, list: 'list / add / place / keep / rename / rm / track / pull / store' }));
  const uses = fileUses(project);
  const tags = listFileTags(project.filesDir);
  const tagged = new Set(tags.map((tag) => tag.rel));
  const files = listFilesIn(project.filesDir, { hideTags: true }).map((f) => ({ ...f, uses: uses.get(f.rel) ?? [], ...(tagged.has(f.rel) ? { tagged: true } : {}) }));
  // 名札だけで、本体をまだ置き場から取っていないもの
  const notPulled = tags.filter((tag) => !files.some((f) => f.rel === tag.rel)).map((tag) => ({ rel: tag.rel, bytes: tag.size, uses: uses.get(tag.rel) ?? [] }));
  const got = listFilesIn(receivedDir(project));
  const missing = [...uses.keys()].filter((rel) => !fileOrTagIn(project.filesDir, rel)).map((rel) => ({ rel, uses: uses.get(rel) ?? [] }));
  if (flagBool(flags, 'json')) return json({ files, notPulled, received: got, missing });
  out(t('# files/（テストの upload が上げる。git で持ち運ぶ）'));
  if (files.length === 0) out(t('  （なし）'));
  for (const f of files) out(`  ${f.rel}  ${f.bytes} B${f.tagged ? t('  （名札）') : ''}${f.uses.length ? `  ← ${f.uses.map((u) => u.id).join(', ')}` : ''}`);
  if (notPulled.length > 0) {
    out(t('# 名札だけのファイル（実行の前に置き場から取る。files pull でも取れる）'));
    for (const f of notPulled) out(`  ${f.rel}  ${f.bytes} B${f.uses.length ? `  ← ${f.uses.map((u) => u.id).join(', ')}` : ''}`);
  }
  if (missing.length > 0) {
    out(t('# 使っているのに無いファイル'));
    for (const m of missing) out(`  ${m.rel}  ← ${m.uses.map((u) => u.id).join(', ')}`);
  }
  out(t('# 受け取ったファイル（_local/downloads。--received で rm、keep で files/ へ）'));
  if (got.length === 0) out(t('  （なし）'));
  for (const f of got) out(`  ${f.rel}  ${f.bytes} B  ${f.mtime}`);
}

// ---- app（動いているアプリに頼む: 実行・探検・切り替え・定期実行） ----

/** 1 行 1 件: id・on/off・cron・どれで選んだか（tag:… / test:… / テスト全部）と件数・保留・エラーか次回 */
const schedulesOut = (list: ControlSchedule[]) =>
  list.length === 0
    ? t('定期実行はありません')
    : list
        .map((x) => {
          const by = x.by === 'tags' ? `tag:${(x.tags ?? []).join(',')}` : (x.by === 'tests' || x.tests?.length) ? `test:${(x.tests ?? []).join(',')}` : t('テスト全部');
          const held = x.held?.length ? `  ${t('保留 {n} 件: {names}', { n: x.held.length, names: x.held.map((h) => h.id).join(',') })}` : '';
          return `${x.id}  ${x.enabled ? 'on ' : 'off'}  ${x.cron}  ${by}${x.count === undefined ? '' : ` (${x.count})`}${held}  ${x.error ? `⚠ ${x.error}` : t('次: {at}', { at: x.next ?? '—' })}`;
        })
        .join('\n');

const APP_SUBS = ['status', 'run', 'continue', 'input', 'cancel', 'explore', 'open', 'schedule', 'telemetry', 'side', 'prepare', 'jobs', 'job', 'settings', 'update', 'account', 'prompts', 'recents', 'diagnostics', 'logins', 'targets', 'config', 'sync', 'authenticators', 'ai'];

/** シンボリックリンクを辿った本当の場所（辿れなければそのまま） */
function realDir(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
}

/**
 * app run の頼み（--test / --op / --tag）を組み立てる。アプリに頼む前に確かめ、おかしければ何も頼まずに使い方の誤り（終了コード 2）。
 * --tag の読み方と形は CLI の run と同じ parseTagFlags（値の無い --tag・形に合わないタグを無指定＝「ぜんぶ」に化けさせない）
 */
function appRunRequest(flags: Record<string, string | true>, argv: string[]): ControlAsk {
  const tests = flagList(argv, 'test');
  const tags = parseTagFlags(argv);
  const op = flagString(flags, 'op');
  // タグで選ぶか id で選ぶかのどちらか。両方あると、どちらで絞ったのか読めない
  if (tags.length > 0 && (tests.length > 0 || op)) fail(t('--tag は --test / --op と一緒には使えません（タグで選ぶか、id で選ぶか）'));
  // タグに合うテストが 0 件なら、アプリが始める前に断る（終了コード 1、タグ名つき）
  // --project を付けたら、そのテスト先で走らせるようアプリに渡す（開いているのと違えば裏で走る。#1196）
  const dir = flagString(flags, 'project');
  // 本当の場所で渡す（アプリが開いているテスト先と比べる・実行の記録の置き場の鍵が、通った道で変わらないように）
  const project = dir ? { project: realDir(findProject(dir).root) } : {};
  if (op) return { op: 'run', mode: 'one', ids: [op], ...project };
  if (tags.length > 0) return { op: 'run', mode: 'set', tags, ...project };
  return tests.length > 0 ? { op: 'run', mode: 'set', ids: tests, ...project } : { op: 'run', mode: 'all', ...project };
}

/** app settings の鍵（CLI の名前 → 画面の設定の欄） */
const SETTING_KEYS = ['language', 'theme', 'tab-idle-hours', 'run-concurrency', 'test-browser', 'trackers', 'carry-sites', 'notify-waiting', 'notify-finished', 'notify-sound', 'name', 'host-label', 'runs-quota-mb'] as const;

/** app settings [set <鍵> <値> …] [prune] を頼みに直す。値の形は CLI で確かめ、範囲はアプリが確かめる */
function settingsAsk(args: string[]): ControlAsk {
  if (args.length === 0) return { op: 'settings' };
  if (args[0] === 'prune' && args.length === 1) return { op: 'settings', prune: true };
  if (args[0] !== 'set' || args.length < 3 || (args.length - 1) % 2 !== 0) fail(t('app settings [set <鍵> <値> …] [prune]（鍵: {keys}）', { keys: SETTING_KEYS.join(' / ') }));
  const set: ControlSettingsPatch = {};
  const onOff = (key: string, v: string) => {
    if (v !== 'on' && v !== 'off') fail(t('{key} は on か off', { key }));
    return v === 'on';
  };
  const num = (key: string, v: string) => {
    const n = Number(v);
    if (!Number.isFinite(n)) fail(t('{key} は数', { key }));
    return n;
  };
  for (let i = 1; i < args.length; i += 2) {
    const [key, v] = [args[i], args[i + 1]];
    if (key === 'language') {
      if (!['system', 'ja', 'en'].includes(v)) fail(t('{key} は {list}', { key, list: 'system / ja / en' }));
      set.language = v as 'system' | 'ja' | 'en';
    } else if (key === 'theme') {
      if (!['system', 'light', 'dark'].includes(v)) fail(t('{key} は {list}', { key, list: 'system / light / dark' }));
      set.theme = v as 'system' | 'light' | 'dark';
    } else if (key === 'trackers') {
      if (!['block', 'mark', 'send'].includes(v)) fail(t('{key} は {list}', { key, list: 'block / mark / send' }));
      set.trackers = v as 'block' | 'mark' | 'send';
    } else if (key === 'test-browser') {
      if (!['account', 'fresh'].includes(v)) fail(t('{key} は {list}', { key, list: 'account / fresh' }));
      set.testBrowser = v as 'account' | 'fresh';
    } else if (key === 'tab-idle-hours') set.tabIdleHours = num(key, v);
    else if (key === 'run-concurrency') set.runConcurrency = num(key, v);
    else if (key === 'runs-quota-mb') set.runsQuotaMB = num(key, v);
    else if (key === 'carry-sites') set.carrySites = v.split(',').map((x) => x.trim()).filter(Boolean);
    else if (key === 'notify-waiting' || key === 'notify-finished' || key === 'notify-sound') set.notifications = { ...set.notifications, [key.slice('notify-'.length)]: onOff(key, v) };
    else if (key === 'name') set.identity = { ...set.identity, name: v };
    else if (key === 'host-label') set.identity = { ...set.identity, hostLabel: v };
    else fail(t('鍵「{key}」はありません（{keys}）', { key, keys: SETTING_KEYS.join(' / ') }));
  }
  return { op: 'settings', set };
}

type SettingsView = {
  language: string;
  /** 配色の設定が無い版のアプリは返さない */
  theme?: string;
  tabIdleHours: number;
  runConcurrency: number;
  /** テストのブラウザの設定が無い版のアプリは返さない */
  testBrowser?: string;
  trackers: string;
  carrySites: string[];
  notifications: { waiting?: boolean; finished?: boolean; sound?: boolean };
  identity: { name?: string; hostLabel?: string };
  storage: { quotaMB: number; usage: { bytes: number; runs: number } | null };
};

const settingsOut = (v: SettingsView): string => {
  const onOff = (b: boolean | undefined) => (b ? 'on' : 'off');
  return [
    `language         ${v.language}`,
    ...(v.theme ? [`theme            ${v.theme}`] : []),
    `tab-idle-hours   ${v.tabIdleHours}`,
    `run-concurrency  ${v.runConcurrency}`,
    ...(v.testBrowser ? [`test-browser     ${v.testBrowser}`] : []),
    `trackers         ${v.trackers}`,
    `carry-sites      ${v.carrySites.join(', ') || '-'}`,
    `notify-waiting   ${onOff(v.notifications.waiting)}`,
    `notify-finished  ${onOff(v.notifications.finished)}`,
    `notify-sound     ${onOff(v.notifications.sound)}`,
    `name             ${v.identity.name ?? ''}`,
    `host-label       ${v.identity.hostLabel ?? ''}`,
    `runs-quota-mb    ${v.storage.quotaMB}${v.storage.usage ? t('（いま {size}・実行 {n} 件）', { size: formatBytes(v.storage.usage.bytes), n: v.storage.usage.runs }) : ''}`,
  ].join('\n');
};

async function cmdApp(positional: string[], flags: Record<string, string | true>, argv: string[]): Promise<void> {
  const sub = positional[0] ?? 'status';
  const asJson = flagBool(flags, 'json');
  if (!APP_SUBS.includes(sub)) fail(t('{cmd} はありません（{list}）', { cmd: `app ${sub}`, list: APP_SUBS.join(' / ') }));
  // 頼みの形はアプリを探す前に確かめる（書き損じで全テストを回さない）
  const runReq = sub === 'run' ? appRunRequest(flags, argv) : null;
  const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
  const done = () => (asJson ? json({ ok: true }) : out(t('済みました')));
  if (sub === 'jobs' || sub === 'job') return cmdAppJobs(appInfo, positional, flags);
  if (sub === 'sync') return cmdAppSync(appInfo, positional.slice(1), asJson);
  if (sub === 'authenticators') return cmdAppAuthenticators(appInfo, positional.slice(1), flags);
  if (sub === 'prompts') return cmdAppPrompts(appInfo, positional.slice(1), flags);
  if (sub === 'recents' || sub === 'diagnostics') return cmdAppRecents(appInfo, sub, flags);
  if (sub === 'logins') return cmdAppLogins(appInfo, positional.slice(1), asJson);
  if (sub === 'targets') return cmdAppTargets(appInfo, positional.slice(1), asJson);
  if (sub === 'config') return cmdAppConfig(appInfo, positional.slice(1), flags);
  if (sub === 'update') return cmdAppUpdate(appInfo, positional[1] ?? 'status', asJson);
  if (sub === 'account') return cmdAppAccount(appInfo, positional.slice(1), flags);
  if (sub === 'ai') return cmdAppAi(appInfo, positional.slice(1), flags);
  if (sub === 'status') {
    const r = await askApp(appInfo, { op: 'app' });
    if (r.op !== 'app') return;
    if (asJson) return json(r.state);
    const s = r.state;
    out(t('プロジェクト: {name}', { name: s.projectRoot ?? t('開いていません') }));
    out(
      s.run?.background && s.run.projectRoot
        ? t('実行: 裏で実行中（{id}）: {dir}', { id: s.run.runId ?? '…', dir: s.run.projectRoot })
        : s.run
          ? t('実行: 実行中（{id}）', { id: s.run.runId ?? '…' })
          : t('実行: していません'),
    );
    if (s.run?.waiting) {
      const w = s.run.waiting;
      out(t('  人の手を待っています: {text}{case}', { text: w.text, case: w.caseId ? t('（{note}）', { note: w.caseId }) : '' }));
      out(w.kind === 'continue' ? t('  → 人が済ませたら gnosis-echo app continue') : w.kind === 'input' ? t('  → 値は人に聞いて gnosis-echo app input <値>') : t('  → アプリの画面で人がログインする'));
    }
    out(s.exploring ? t('探検: 探検中（{account}）', { account: s.exploring }) : t('探検: していません'));
    return;
  }
  if (sub === 'run' && runReq) {
    if (runReq.op === 'run' && runReq.project) {
      // 古いアプリは project を見ずに、開いているテスト先を走らせてしまう。別のテスト先を頼むなら、対応しているかを先に確かめる
      const st = await askApp(appInfo, { op: 'app' });
      if (st.op === 'app' && st.state.finished === undefined && (!st.state.projectRoot || realDir(st.state.projectRoot) !== runReq.project)) {
        fail(t('このアプリは、開いているのと別のテスト先の実行に対応していません。アプリを新しくするか、app open でそのテスト先を開いてから頼んでください'), 1);
      }
    }
    const r = await askApp(appInfo, runReq);
    // 古いアプリは始めた回を返さない（done）。そのときは今までどおり、走っている回が終わるのを待つ
    const started = r.op === 'run' ? r : null;
    if (!flagBool(flags, 'wait')) {
      if (asJson) return json({ ok: true, ...(started ? { runId: started.runId, projectRoot: started.projectRoot, background: started.background } : {}) });
      return out(started?.background ? t('アプリの画面は切り替えずに、裏で実行を始めました（様子は app status、結果は show --project {dir}）', { dir: started.projectRoot }) : t('アプリで実行を始めました（様子は app status、結果は show）'));
    }
    if (started?.background && !asJson) process.stderr.write(t('アプリの画面は切り替えずに、裏で実行しています: {dir}', { dir: started.projectRoot }) + '\n');
    // 終わるまで待つ。人の手待ちになったら知らせて待ち続ける（CLI は人の代わりに続行しない）
    let told = '';
    let summary: ControlRunSummary | null = null;
    for (;;) {
      await new Promise((res) => setTimeout(res, 2000));
      const st = await askApp(appInfo, { op: 'app' });
      if (st.op !== 'app') break;
      const run = st.state.run;
      // 始めた回が終わった（次の回が始まっていても、始めた回の結果を出す）
      if (!run || (started?.runId && run.runId && run.runId !== started.runId)) {
        // 間に別の回が終わっていても、始めた回の要約を引く
        summary = st.state.finished?.find((x) => x.runId === started?.runId) ?? null;
        break;
      }
      const w = run.waiting;
      const now = w ? `${w.kind}:${w.text}` : '';
      if (now && now !== told) process.stderr.write(t('人の手を待っています: {text}', { text: w!.text }) + '\n');
      told = now;
    }
    const project = resolveProject(started?.projectRoot ?? flagString(flags, 'project'));
    const runId = started?.runId ?? undefined;
    const skipped = summary?.skipped ?? [];
    cmdShow(project, { ...(asJson ? { json: true } : {}), ...(runId ? { run: runId } : {}) }, { skipped, ...(summary?.cancelled ? { cancelled: true } : {}) });
    if (!asJson) for (const x of skipped) out(t('{mark} {caseId}  飛ばしました: {reason}', { mark: statusMark('skipped'), caseId: x.caseId, reason: x.reason }));
    // 全部成功でなければ終了コード 1（失敗・飛ばした・中止・1 件も走らなかった）
    const manifest = project.listRuns().find((m) => m.runId === (runId ?? latestTestRun(project.listRuns())?.runId));
    const cases = manifest?.cases ?? [];
    if (cases.length === 0 || cases.some((c) => c.status !== 'passed') || skipped.length > 0 || summary?.cancelled) process.exitCode = 1;
    return;
  }
  if (sub === 'continue') return void (await askApp(appInfo, { op: 'run-continue' }), done());
  if (sub === 'input') {
    if (positional[1] === undefined) fail(t('app input <値>（2 段階認証のコードなど。人に聞いた値を渡す）'));
    return void (await askApp(appInfo, { op: 'run-input', value: positional[1] }), done());
  }
  if (sub === 'cancel') {
    const st = await askApp(appInfo, { op: 'app' });
    if (st.op === 'app' && st.state.exploring && !st.state.run) await askApp(appInfo, { op: 'explore-cancel' });
    else await askApp(appInfo, { op: 'run-cancel' });
    return done();
  }
  if (sub === 'prepare') {
    // Electron のテスト先のリポジトリを準備する（project.yaml の target.prepare）。確かめはアプリが人に聞く
    const word = positional[1] ?? 'start';
    if (word !== 'start' && word !== 'status' && word !== 'stop') fail(t('app prepare [status|stop] [--wait]'));
    const ask = (action: 'start' | 'status' | 'stop') => askApp(appInfo, { op: 'app-prepare', action });
    let r = await ask(word);
    if (word === 'start' && flagBool(flags, 'wait')) {
      while (r.op === 'app-prepare' && r.state.preparing) {
        await new Promise((res) => setTimeout(res, 2000));
        r = await ask('status');
      }
    }
    if (r.op !== 'app-prepare') return;
    const s = r.state;
    // 待って終わった準備が失敗・中止なら、つないだ後続（テストの実行など）が進まないよう終了コード 1
    if (word === 'start' && flagBool(flags, 'wait') && s.error) process.exitCode = 1;
    if (asJson) return json(s);
    if (!s.canPrepare) out(t('project.yaml の target に prepare がありません'));
    out(s.preparing ? t('準備: 準備中') : s.error ? t('準備: 失敗・中止') : t('準備: していません（終わったか、まだ）'));
    for (const line of s.log) out(`  ${line}`);
    if (!s.preparing && s.error) out(s.error);
    return;
  }
  if (sub === 'explore') {
    await askApp(appInfo, { op: 'explore', account: flagString(flags, 'account') ?? '' });
    if (!flagBool(flags, 'wait')) return asJson ? json({ ok: true }) : out(t('アプリで探検を始めました（様子は app status、結果は model show）'));
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const st = await askApp(appInfo, { op: 'app' });
      if (st.op !== 'app' || !st.state.exploring) break;
    }
    return done();
  }
  if (sub === 'open') {
    if (!positional[1]) fail(t('app open <プロジェクトのフォルダ>'));
    await askApp(appInfo, { op: 'open-project', dir: path.resolve(positional[1]) });
    return done();
  }
  if (sub === 'telemetry' && positional[1] === 'crash') {
    // クラッシュの要約を送るか（公開の Issue になる。利用状況とは別。答えは本人に聞く）
    const answer = positional[2];
    if (answer !== undefined && answer !== 'on' && answer !== 'off') fail(t('app telemetry crash [on|off]'));
    const r = await askApp(appInfo, { op: 'telemetry', ...(answer ? { crashReports: answer === 'on' } : {}) });
    if (r.op !== 'telemetry') return;
    if (asJson) return json({ crashReports: r.crashReports === true });
    return out(r.crashReports ? t('クラッシュの要約を送ります') : t('クラッシュの要約を送りません'));
  }
  if (sub === 'side') {
    const want = positional[1];
    if (want !== undefined && want !== 'popout' && want !== 'dock') fail(t('app side [popout|dock]'));
    const r = await askApp(appInfo, { op: 'side', ...(want ? { popout: want === 'popout' } : {}) });
    if (r.op !== 'side') return;
    return asJson ? json({ popout: r.popout }) : out(r.popout ? t('道具の窓: 別窓') : t('道具の窓: 元の窓'));
  }
  if (sub === 'settings') {
    const r = await askApp(appInfo, settingsAsk(positional.slice(1)));
    if (r.op !== 'settings') return;
    if (asJson) return json({ settings: r.settings, ...(r.pruned !== undefined ? { pruned: r.pruned } : {}), ...(r.relaunch ? { relaunch: true } : {}) });
    out(settingsOut(r.settings as SettingsView));
    if (r.pruned !== undefined) out(t('実行記録を整理しました（消した実行 {n} 件）', { n: (r.pruned as { deleted?: unknown[] } | null)?.deleted?.length ?? 0 }));
    if (r.relaunch) out(t('表示の言語が変わるので、アプリを再起動します'));
    return;
  }
  if (sub === 'telemetry') {
    const answer = positional[1];
    if (answer !== undefined && answer !== 'on' && answer !== 'off') fail(t('app telemetry [on|off]'));
    const r = await askApp(appInfo, { op: 'telemetry', ...(answer ? { optedIn: answer === 'on' } : {}) });
    if (r.op !== 'telemetry') return;
    if (asJson) return json({ consent: r.consent, ...(r.reason ? { reason: r.reason } : {}), ask: r.ask, crashReports: r.crashReports === true });
    return out(r.consent === 'enabled' ? t('利用状況を送ります') : r.consent === 'disabled' ? t('利用状況を送りません') : t('利用状況の送信: 未回答（送りません）'));
  }
  // schedule [list|add|on|off|rm]
  const action = positional[1] ?? 'list';
  let req: ControlAsk = { op: 'schedules' };
  if (action === 'add') {
    const cron = flagString(flags, 'cron');
    if (!cron) fail(t('--cron で「分 時 日 月 曜日」を渡す（例: "0 9 * * 1-5" = 平日 9 時）'));
    const tests = flagList(argv, 'test');
    // --tag の読み方と形は app run --tag・CLI の run と同じ parseTagFlags（値の無い・形に合わないタグを「ぜんぶ」に化けさせない）
    const tags = parseTagFlags(argv);
    if ('tag' in flags && tags.length === 0) fail(t('タグを指定してください'));
    if (tests.length && tags.length) fail(t('テストの id とタグは同時に指定できません。どちらか一方にしてください'));
    if (tags.length) {
      const support = await askApp(appInfo, { op: 'schedules' });
      if (support.op !== 'schedules' || !support.tagSelection) fail(t('このアプリはタグで選ぶ定期実行に対応していません。アプリを更新してください'));
    }
    req = { op: 'schedules', save: { cron, enabled: true, ...(tests.length ? { tests } : {}), ...(tags.length ? { tags } : {}) } };
  } else if (action === 'on' || action === 'off' || action === 'rm') {
    const id = positional[2];
    if (!id) fail(t('app schedule {action} <id>（id は app schedule の一覧）', { action }));
    if (action === 'rm') req = { op: 'schedules', remove: id };
    else {
      const cur = await askApp(appInfo, { op: 'schedules' });
      const hit = cur.op === 'schedules' ? cur.schedules.find((x) => x.id === id) : undefined;
      if (!hit) fail(t('定期実行「{id}」はありません（app schedule で id を確かめる）', { id }));
      // 入/切だけを送る（対象や保留の状態は触らない）
      req = { op: 'schedules', save: { id, enabled: action === 'on', ...(cur.op !== 'schedules' || !cur.tagSelection ? { cron: hit.cron, ...(hit.tests ? { tests: hit.tests } : {}) } : {}) } };
    }
  } else if (action !== 'list') fail(t('{cmd} はありません（{list}）', { cmd: `app schedule ${action}`, list: 'list / add / on / off / rm' }));
  const r = await askApp(appInfo, req);
  if (r.op !== 'schedules') return;
  if (asJson) return json({ schedules: r.schedules });
  out(schedulesOut(r.schedules));
  // タグで足したものは、人がアプリの画面で確かめて入れるまで走らない
  if (action === 'add' && req.save?.tags?.length) out(t('タグで足した定期実行は、合うテストが全部「保留」から始まります。アプリの「設定 → 自動で確かめる」で確かめて入れるまで走りません'));
}

/**
 * review checks|add|edit|rm|prepare <PR / MR の URL>: 確認画面と同じ確認項目を、動いているアプリを通して読み書きする。
 * 保存ファイルは直接触らない（保存キー・検証・ほかの書き手との合わせはアプリが持つ）。AI を使うのは prepare だけ
 */
const REVIEW_SUBS = ['checks', 'add', 'edit', 'rm', 'prepare', 'flow'];
async function cmdReview(positional: string[], flags: Record<string, string | true>): Promise<void> {
  const [sub, url, id] = positional;
  if (!sub || !REVIEW_SUBS.includes(sub)) fail(t('{cmd} はありません（{list}）', { cmd: `review ${sub ?? ''}`.trim(), list: REVIEW_SUBS.join(' / ') }));
  if (sub === 'flow') {
    // 左の欄の「変更の流れ」をそのまま。select <id> / clear はリリース候補を選ぶ・外す（画面と同じ保存処理。画面も読み直す）
    const [action, rangeId] = [url, id];
    if (action !== undefined && action !== 'select' && action !== 'clear') fail(t('review flow [select <比較範囲の id> | clear] で渡す'));
    if (action === 'select' && !/^[a-f0-9-]{36}$/.test(rangeId ?? '')) fail(t('review flow select には review flow --json の candidates の id を渡す'));
    const select = action === 'select' ? { select: rangeId! } : action === 'clear' ? { select: null } : {};
    const r = await askApp(await pickApp(flagString(flags, 'project'), flagString(flags, 'app')), { op: 'review-flow', ...select }, 120_000);
    if (r.op !== 'review-flow') return;
    if (flagBool(flags, 'json')) return json(r.flow);
    return out(flowOut(r.flow));
  }
  if (!url) fail(t('review {sub} <PR / MR の URL> で対象を渡す', { sub }));
  if ((sub === 'edit' || sub === 'rm') && !id) fail(t('review {sub} <URL> <id> で、review checks の項目の id を渡す', { sub }));
  const lang = flagString(flags, 'lang');
  if (lang !== undefined && lang !== 'ja' && lang !== 'en') fail(t('--lang は ja / en のどれか'));
  const check: ControlGuideCheck = {};
  for (const [flag, key] of [['kind', 'kind'], ['title', 'title'], ['steps', 'steps'], ['expected', 'expected'], ['prerequisites', 'prerequisites'], ['page', 'pageId']] as const) {
    const v = flagString(flags, flag);
    if (v !== undefined) (check as Record<string, string>)[key] = v;
  }
  if (check.kind !== undefined && check.kind !== 'change' && check.kind !== 'preserve') fail(t('--kind は change（変わる動作）/ preserve（維持する動作）のどれか'));
  if (sub === 'add' && (!check.kind || !check.title || !check.steps || !check.expected)) fail(t('review add には --kind --title --steps --expected が要る（--prerequisites --page は任意）'));
  if (sub === 'edit' && Object.keys(check).length === 0) fail(t('review edit には変える欄（--kind --title --steps --expected --prerequisites --page）を渡す'));
  const action: ControlGuideAction =
    sub === 'checks' ? { kind: 'read' } : sub === 'prepare' ? { kind: 'prepare' } : sub === 'add' ? { kind: 'add', check } : sub === 'edit' ? { kind: 'edit', id: id!, check } : { kind: 'rm', id: id! };
  const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
  const account = flagString(flags, 'account');
  // 候補の整理は AI の答えを待つ（画面と同じく数分かかることがある）
  const r = await askApp(appInfo, { op: 'review-guide', url, ...(account ? { account } : {}), ...(lang ? { lang } : {}), action }, sub === 'prepare' ? 600_000 : 120_000);
  if (r.op !== 'review-guide') return;
  if (flagBool(flags, 'json')) return json(r.guide);
  out(guideOut(r.guide));
}

const guideOut = (g: ControlGuide) => {
  const lines = [`${g.pr.repo}#${g.pr.number}  ${g.pr.title}`, t('アカウント: {account}  言語: {lang}  版: {head}', { account: g.account, lang: g.lang, head: g.pr.head.slice(0, 7) })];
  if (g.unsaved) lines.push(t('画面で保存できなかった項目があります（アプリの「保存を再試行」）'));
  if (g.instructions) lines.push('', t('# 作成者の確認手順'), g.instructions);
  lines.push('', t('# 確認項目（{n} 件・どれも未確認）', { n: g.checks.length }));
  if (g.checks.length === 0) lines.push(t('まだありません（review add で書く・review prepare で AI に候補を頼む）'));
  for (const c of g.checks) {
    lines.push(`${c.id}  [${c.kind === 'change' ? t('変わる') : t('維持')}${c.source === 'ai' ? ` · ${t('AI の候補')}` : ''}]  ${c.title}`);
    if (c.prerequisites) lines.push(`  ${t('前提')}: ${c.prerequisites}`);
    lines.push(`  ${t('操作')}: ${c.steps}`, `  ${t('期待')}: ${c.expected}`);
    if (c.page) lines.push(`  ${t('画面')}: ${c.page.name} ${c.page.path}`);
    if (c.file) lines.push(`  ${t('根拠')}: ${c.file}`);
  }
  if (g.unknowns) lines.push('', t('# まだ分からないこと'), g.unknowns);
  if (g.pages.length) lines.push('', t('# --page に渡せる画面'), ...g.pages.map((p) => `${p.id}  ${p.name}  ${p.path}`));
  return lines.join('\n');
};

/**
 * agent send|get|cancel: 動いているアプリの会話の AI に、タスクとして頼む（A2A の message/send・tasks/get・tasks/cancel）。
 * 1 つのタスク = アプリの会話 1 本で、人も画面で見て答えられる。--json は A2A の Task の形。
 * 待った send の終了コードは completed だけ 0（質問している・止めた・失敗・待ちきれなかったは 1）
 */
const AGENT_SUBS = ['send', 'get', 'cancel', 'list', 'delete', 'start', 'connection'];
type ChatRow = { id: string; title: string; phase: string; updatedAt: string; messageCount: number; asking: boolean };

/** 会話の一覧・消す・作り始める・AI の接続を替える（画面の左の欄・会話の計画と同じ） */
async function cmdAgentChats(sub: string, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  const id = positional[1];
  if (sub !== 'list' && !id) fail(t('agent {sub} <会話の id>（agent list で見える）', { sub }));
  let req: ControlAsk = { op: 'chats' };
  if (sub === 'delete') req = { op: 'chats', remove: id };
  else if (sub === 'start') req = { op: 'chats', start: id };
  else if (sub === 'connection') {
    const connectionId = positional[2];
    if (!connectionId) fail(t('agent connection <会話の id> <接続の id> [--model <モデル>]'));
    req = { op: 'chats', connection: { id, connectionId, ...(flagString(flags, 'model') ? { model: flagString(flags, 'model') } : {}) } };
  }
  const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
  const r = await askApp(appInfo, req, sub === 'start' ? 10 * 60_000 : 60_000);
  if (r.op !== 'chats') return;
  if (asJson) return json({ chats: r.chats, ...(r.started !== undefined ? { started: r.started } : {}) });
  if (sub === 'delete') return out(t('会話を消しました: {id}', { id }));
  if (sub === 'start') return out(t('作り始めました: {id}（様子は app jobs）', { id }));
  if (sub === 'connection') return out(t('AI の接続を替えました: {id}', { id }));
  const rows = r.chats as ChatRow[];
  if (rows.length === 0) return out(t('会話はまだありません'));
  for (const c of rows) out(`${c.id}  ${c.updatedAt.slice(0, 16).replace('T', ' ')}  ${c.phase}${c.asking ? t('（質問中）') : ''}  ${c.title || t('（題なし）')}`);
}

/** 払い出した仕事の一覧・止める・やり直す・相談に答える・記録（画面の仕事の一覧と同じ） */
type SyncView = {
  enabled: boolean;
  state: string;
  lastSyncAt?: number;
  error?: string;
  otherAccount?: boolean;
  vault?: { state: string; code?: string; from?: string; secrets?: Record<string, true>; devices?: Array<{ id: string; name: string; me?: true; state: string; code?: string }>; error?: string };
};

/** app sync: 画面の「同期」と同じ。端末の承認は CLI からは端末の id だけを渡す（鍵と約束はアプリが補う） */
async function cmdAppSync(appInfo: AppControlInfo, positional: string[], asJson: boolean): Promise<void> {
  const [action = 'status', a1, a2] = positional;
  let req: ControlAsk;
  if (action === 'status' || action === 'on' || action === 'off' || action === 'now') req = { op: 'sync', action };
  else if (action === 'secret') {
    if (!(CONTROL_SYNC_SECRETS as readonly string[]).includes(a1 ?? '') || (a2 !== 'on' && a2 !== 'off')) fail(t('app sync secret <{kinds}> on|off', { kinds: CONTROL_SYNC_SECRETS.join('|') }));
    req = { op: 'sync', action, kind: a1, on: a2 === 'on' };
  } else if (action === 'vault') {
    const type = a1 as ControlVaultStep['type'];
    if (!(CONTROL_VAULT_STEPS as readonly string[]).includes(a1 ?? '')) fail(t('app sync vault <{steps}> …', { steps: CONTROL_VAULT_STEPS.join('|') }));
    let step: ControlVaultStep = { type };
    if (type === 'confirm') {
      if (a2 !== 'yes' && a2 !== 'no') fail(t('app sync vault confirm yes|no（番号が同じなら yes）'));
      step = { type, ok: a2 === 'yes' };
    } else if (type !== 'reset' && type !== 'rebuild') {
      if (!a2) fail(t('app sync vault {step} <端末の id>（app sync で見える）', { step: type }));
      step = { type, id: a2 };
    }
    req = { op: 'sync', action, vault: step };
  } else return fail(t('app sync [status|on|off|now|secret|vault] …'));
  const r = await askApp(appInfo, req, 120_000);
  if (r.op !== 'sync') return;
  if (r.waiting) waitingForPerson(r.waiting);
  if (asJson) return json({ status: r.status, ...(r.waiting ? { waiting: r.waiting } : {}) });
  const v = r.status as SyncView | null;
  if (!v) return out(t('同期は使えません（サインインしていない・サーバーが無い）'));
  out(t('同期: {state}{when}', { state: v.enabled ? v.state : 'off', when: v.lastSyncAt ? t('（前回 {at}）', { at: new Date(v.lastSyncAt).toISOString().slice(0, 16).replace('T', ' ') }) : '' }));
  if (v.error) out(t('  エラー: {error}', { error: v.error }));
  if (v.otherAccount) out(t('  別のアカウントで入れた共有なので止まっています'));
  const vault = v.vault;
  if (!vault) return;
  out(t('秘密の共有: {state}{secrets}', { state: vault.state, secrets: vault.secrets ? ` (${Object.keys(vault.secrets).join(', ')})` : '' }));
  if (vault.code) out(t('  番号: {code}{from}', { code: vault.code, from: vault.from ? t('（{from} と見比べる）', { from: vault.from }) : '' }));
  if (vault.error) out(t('  エラー: {error}', { error: vault.error }));
  for (const d of vault.devices ?? []) out(`  ${d.me ? '▶' : ' '} ${d.id}  ${d.name}  ${d.state}${d.code ? `  ${d.code}` : ''}`);
}

/** 画面のダイアログで人の確かめを待っている: 理由を出して終了コード 1（CLI は人の代わりに押さない。押されたらアプリが続ける） */
function waitingForPerson(message: string): void {
  process.stderr.write(t('アプリの画面で人の確かめを待っています: {message}（押されたら app sync / app authenticators で結果を見る）', { message }) + '\n');
  process.exitCode = 1;
}

type AuthenticatorRow = { id: string; origin: string; user?: string; label?: string };

/** app authenticators: 画面の「認証」と同じ。鍵とコードの値は出さない。鍵はコマンドの行に書かせない */
async function cmdAppAuthenticators(appInfo: AppControlInfo, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  const [action = 'list', arg] = positional;
  let req: ControlAsk;
  if (action === 'list' || action === 'here' || action === 'qr') req = { op: 'authenticators', action };
  else if (action === 'remove') {
    if (!arg) fail(t('app authenticators remove <鍵の id>（app authenticators で見える）'));
    req = { op: 'authenticators', action, id: arg };
  } else if (action === 'add') {
    const env = flagString(flags, 'key-env');
    const key = env ? process.env[env]?.trim() : flagBool(flags, 'key-stdin') ? fs.readFileSync(0, 'utf8').trim() : undefined;
    if (!arg || !key) fail(t('app authenticators add <サイトの URL> (--key-env <環境変数の名前> | --key-stdin) [--user <ログイン ID>]'));
    const user = flagString(flags, 'user');
    req = { op: 'authenticators', action, site: arg, key, ...(user ? { user } : {}) };
  } else return fail(t('app authenticators [list|here|add|remove|qr] …'));
  // 置き換え・削除は画面のダイアログで人が確かめる。アプリは押されるのを待たずに waiting で答える
  const r = await askApp(appInfo, req, action === 'qr' ? 120_000 : 60_000);
  if (r.op !== 'authenticators') return;
  if (r.waiting) waitingForPerson(r.waiting);
  if (asJson) {
    const { ok: _ok, op: _op, ...rest } = r;
    return json(rest);
  }
  if (r.cancelled) return out(t('やめました（画面で「やめる」が押された）'));
  if (action === 'here') {
    const h = r.here as { origin: string; keys: Array<{ id: string; name: string; chosen: boolean }> } | null;
    if (!h) return out(t('見えているタブでは認証アプリの鍵を使えません'));
    out(h.origin);
    for (const k of h.keys) out(`${k.chosen ? '▶' : ' '} ${k.id}  ${k.name}`);
    if (h.keys.length === 0) out(t('このサイトの鍵はありません'));
    return;
  }
  const rows = r.items as AuthenticatorRow[];
  if (rows.length === 0) return out(t('認証アプリの鍵はありません'));
  for (const a of rows) out(`${a.id}  ${a.origin}${a.user ? `  ${a.user}` : ''}${a.label ? `  (${a.label})` : ''}`);
}

type PromptsViewOut = {
  model: string;
  models: string[];
  project: { open: boolean; trusted: boolean; overrides: number };
  prompts: Array<{ id: string; label: string; text: string; applied: Array<{ layer: string; model: string | null; mode: string }> }>;
};

/** app prompts: 画面の設定 → プロンプト と同じ（見る・個人とプロジェクトの上書きを足す・消す） */
async function cmdAppPrompts(appInfo: AppControlInfo, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  const [action = 'list', id] = positional;
  const model = flagString(flags, 'model');
  const layer = flagString(flags, 'layer') ?? 'personal';
  if (layer !== 'personal' && layer !== 'project') fail(t('--layer は personal か project'));
  const only = flagString(flags, 'only-model');
  let req: ControlAsk;
  if (action === 'list' || action === 'show') req = { op: 'prompts', action: 'view', ...(model ? { model } : {}) };
  else if (action === 'set') {
    const file = flagString(flags, 'file');
    if (!id || !file) fail(t('app prompts set <種類> --file <path> [--layer personal|project] [--only-model <モデル>] [--replace]'));
    const text = fs.readFileSync(file === '-' ? 0 : file, 'utf8');
    req = { op: 'prompts', action: 'save', ...(model ? { model } : {}), override: { layer, id, model: only ?? null, mode: flagBool(flags, 'replace') ? 'replace' : 'append', text } };
  } else if (action === 'delete') {
    if (!id) fail(t('app prompts delete <種類> [--layer personal|project] [--only-model <モデル>]'));
    req = { op: 'prompts', action: 'delete', ...(model ? { model } : {}), override: { layer, id, model: only ?? null } };
  } else return fail(t('app prompts [list|show <種類>|set|delete] …'));
  const r = await askApp(appInfo, req);
  if (r.op !== 'prompts') return;
  const v = r.view as PromptsViewOut;
  if (asJson) return json(v);
  if (action === 'show') {
    const p = v.prompts.find((x) => x.id === id);
    if (!p) fail(t('プロンプト「{id}」はありません（{list}）', { id: id ?? '', list: v.prompts.map((x) => x.id).join(' / ') }));
    return out(p.text);
  }
  out(t('モデル: {model}', { model: v.model || '-' }));
  for (const p of v.prompts) out(`  ${p.id}  ${p.label}${p.applied.length ? `  + ${p.applied.map((a) => `${a.layer}${a.model ? `@${a.model}` : ''}:${a.mode}`).join(', ')}` : ''}`);
}

/** app recents（最近開いたテスト先）・app diagnostics（診断情報の中身） */
async function cmdAppRecents(appInfo: AppControlInfo, sub: 'recents' | 'diagnostics', flags: Record<string, string | true>): Promise<void> {
  if (sub === 'diagnostics') {
    const r = await askApp(appInfo, { op: 'diagnostics' });
    if (r.op !== 'diagnostics') return;
    const to = flagString(flags, 'out');
    if (!to) return json(r.bundle);
    fs.writeFileSync(to, JSON.stringify(r.bundle, null, 2), 'utf8');
    return out(t('書きました: {file}', { file: to }));
  }
  const r = await askApp(appInfo, { op: 'recents' });
  if (r.op !== 'recents') return;
  if (flagBool(flags, 'json')) return json({ items: r.items });
  const items = r.items as Array<{ ok: boolean; path: string; shown: string; name?: string; baseUrl?: string; error?: string }>;
  if (items.length === 0) return out(t('最近開いたテスト先はありません'));
  for (const x of items) out(x.ok ? `${x.name}  ${x.baseUrl || '-'}  ${x.shown}` : t('{path}  （読めません: {error}）', { path: x.shown, error: x.error ?? '' }));
}

type CommonLoginRow = { origin: string; saved: boolean; user: boolean; totp: boolean; savedAt?: string; passkeys: Array<{ id: string; userName: string }> };
type MailCodeRow = { id: string; origin: string; user?: string; inbox: string; held?: boolean };

/** app logins: 共通のセッションで保存したログイン（画面の設定 → 保存したログイン）とメールのコードの結びつけ。値は出さない */
async function cmdAppLogins(appInfo: AppControlInfo, args: string[], asJson: boolean): Promise<void> {
  const action = args[0] ?? 'list';
  if (!['list', 'forget', 'unlink'].includes(action)) fail('app logins [list|forget <origin>|unlink <id>]');
  if (action !== 'list' && !args[1]) fail(action === 'forget' ? t('忘れるサイトの URL を渡してください（app logins の一覧のもの）') : t('外す結びつけの id を渡してください（app logins の一覧のもの）'));
  const r = await askApp(appInfo, { op: 'logins', action: action as 'list' | 'forget' | 'unlink', ...(action === 'forget' ? { origin: args[1] } : action === 'unlink' ? { id: args[1] } : {}) });
  if (r.op !== 'logins') return;
  if (asJson) return json({ logins: r.logins, ...(r.mailCodes ? { mailCodes: r.mailCodes } : {}) });
  if (action !== 'list') return out(t('済みました'));
  const logins = r.logins as CommonLoginRow[];
  if (logins.length === 0) out(t('保存したログインはありません'));
  for (const l of logins) {
    const marks = [l.saved ? t('パスワード') : '', l.totp ? t('認証アプリ') : '', l.passkeys.length ? t('パスキー {n}', { n: l.passkeys.length }) : ''].filter(Boolean).join(', ');
    out(`${l.origin}  ${marks || '-'}${l.savedAt ? `  ${l.savedAt.slice(0, 10)}` : ''}`);
  }
  const codes = (r.mailCodes ?? []) as MailCodeRow[];
  if (codes.length) {
    out('');
    out(t('メールのコードの結びつけ:'));
    for (const c of codes) out(`  ${c.id}  ${c.origin}${c.user ? ` (${c.user})` : ''} → ${c.inbox}${c.held ? `  ${t('止めています')}` : ''}`);
  }
}

/** app config: 開いているテスト先の設定（画面のテスト先の設定と同じ）。set は --value の JSON か --file の項目だけ重ねる */
async function cmdAppConfig(appInfo: AppControlInfo, args: string[], flags: Record<string, string | true>): Promise<void> {
  const action = args[0] ?? 'show';
  if (!['show', 'set', 'electron'].includes(action)) fail('app config [show|set|electron] [--value <JSON> | --file <path>]');
  let patch: Record<string, unknown> | undefined;
  if (action === 'set') {
    const file = flagString(flags, 'file');
    const raw = flagString(flags, 'value') ?? (file ? fs.readFileSync(file === '-' ? 0 : file, 'utf8') : '');
    if (!raw.trim()) fail(t('変える項目を --value \'{"name":"shop"}\' か --file <path>（- で標準入力）の JSON で渡してください（項目は app config で見えるもの）'));
    try {
      patch = JSON.parse(raw) as Record<string, unknown>;
    } catch (e) {
      fail(t('JSON として読めません: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail(t('項目の名前と値の組（JSON のオブジェクト）で渡してください'));
  }
  const r = await askApp(appInfo, { op: 'config', action: action as 'show' | 'set' | 'electron', ...(patch ? { patch } : {}) });
  if (r.op !== 'config') return;
  if (flagBool(flags, 'json') || action === 'show') {
    json({ config: r.config, originConfirmed: r.originConfirmed });
  } else out(t('保存しました'));
  if (r.originConfirmed === false && !flagBool(flags, 'json')) process.stderr.write(t('対象の URL を検証してよいか、まだ確かめていません（アプリの画面で人が確かめる）') + '\n');
}

/** ホームの下は ~ に縮める（画面と同じく絶対パスをそのまま出さない） */
const homeShort = (p: string) => {
  const home = os.homedir();
  return home && (p === home || p.startsWith(home + path.sep)) ? '~' + p.slice(home.length) : p;
};

/** app targets: 左の一覧のテスト先（画面の左の欄）。remove は一覧から外すだけ（フォルダ・会話は消さない） */
async function cmdAppTargets(appInfo: AppControlInfo, args: string[], asJson: boolean): Promise<void> {
  const action = args[0] ?? 'list';
  if (action !== 'list' && action !== 'remove') fail('app targets [list|remove <folder|name>]');
  if (action === 'remove' && !args[1]) fail(t('外すテスト先のフォルダか名前を渡してください（app targets の一覧のもの）'));
  const dir = action === 'remove' && fs.existsSync(args[1]!) ? path.resolve(args[1]!) : args[1];
  const r = await askApp(appInfo, action === 'remove' ? { op: 'targets', action, dir } : { op: 'targets', action: 'list' });
  if (r.op !== 'targets') return;
  if (asJson) return json({ targets: r.targets, ...(r.closed ? { closed: true } : {}) });
  if (action === 'remove') return out(r.closed ? t('閉じて一覧から外しました') : t('一覧から外しました'));
  const targets = r.targets as Array<{ path: string; name: string; current: boolean; working?: boolean }>;
  if (targets.length === 0) return out(t('一覧にテスト先はありません'));
  for (const x of targets) out(`${x.current ? '★' : ' '} ${x.name}  ${homeShort(x.path)}${x.working ? `  ${t('AI が作業中')}` : ''}`);
}

type UpdateView = { state: string; currentVersion: string; mode: string; autoCheck: boolean; version?: string; percent?: number; message?: string; behind?: number; step?: string };

/** app update: 画面の「更新」と同じ（確かめる・取ってくる・入れて再起動・やめる） */
async function cmdAppUpdate(appInfo: AppControlInfo, action: string, asJson: boolean): Promise<void> {
  if (!(CONTROL_UPDATE_ACTIONS as readonly string[]).includes(action)) fail(t('app update [{list}]', { list: CONTROL_UPDATE_ACTIONS.join('|') }));
  // 取ってくるのはソースからの更新だとビルドまでするので長く待つ
  const r = await askApp(appInfo, { op: 'update', action: action as ControlUpdateAction }, 120_000);
  if (r.op !== 'update') return;
  if (asJson) return json({ status: r.status, ...(r.installing ? { installing: true } : {}) });
  const u = r.status as UpdateView | null;
  if (!u) return out(t('このアプリは更新を確かめません（開発起動など）'));
  out(t('今の版: {version}（{mode}）', { version: u.currentVersion, mode: u.mode }));
  const extra = [u.version ? t('新しい版 {version}', { version: u.version }) : '', u.behind ? t('{n} 件遅れ', { n: u.behind }) : '', u.percent !== undefined ? `${Math.round(u.percent)}%` : '', u.step ?? '', u.message ?? ''].filter(Boolean).join(', ');
  out(t('状態: {state}{extra}', { state: u.state, extra: extra ? ` (${extra})` : '' }));
  if (r.installing) out(t('更新を入れて再起動します'));
  if (action === 'download') {
    if (u.mode === 'manual') out(t('配布ページを既定のブラウザで開きました（入れるのは人）'));
    else if (u.state !== 'downloading' && u.state !== 'downloaded') out(t('取ってくる更新がありません（状態: {state}。先に app update check）', { state: u.state }));
    else out(t('取ってきています。済むとそのまま入れて再起動します（様子は app update）'));
  }
}

type AccountUser = { id: string; name?: string; email?: string };
type AccountAuth = { configured: boolean; signedIn: boolean; pending: boolean; user: AccountUser | null; accounts: AccountUser[] };
type AccountWorkspaces = { signedIn: boolean; items: Array<{ id: string; name: string; role: string }>; current: string | null; error?: string };
type AccountBilling = { signedIn: boolean; workspace: string | null; billing: { plan: string | null; status: string; active: boolean; until?: string; periodEnd?: string; cancelAt?: string } | null; error?: string };

/** app account: 画面のアカウントの欄と同じ。sign-in はブラウザでサインインの画面を開く（済ませるのは人） */
async function cmdAppAccount(appInfo: AppControlInfo, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  const [action = 'status', id] = positional;
  if (!(CONTROL_ACCOUNT_ACTIONS as readonly string[]).includes(action)) fail(t('app account [{list}]', { list: CONTROL_ACCOUNT_ACTIONS.join('|') }));
  if ((action === 'switch' || action === 'workspace') && !id) fail(t('app account {sub} <id>（app account で見える）', { sub: action }));
  const r = await askApp(appInfo, { op: 'account', action: action as ControlAccountAction, ...(id ? { id } : {}), ...(flagBool(flags, 'add') ? { add: true } : {}) });
  if (r.op !== 'account') return;
  if (asJson) return json({ auth: r.auth, ...(r.workspaces !== undefined ? { workspaces: r.workspaces } : {}), ...(r.billing !== undefined ? { billing: r.billing } : {}) });
  const a = r.auth as AccountAuth;
  const who = (u: AccountUser) => u.email ?? u.name ?? u.id;
  if (!a.configured) out(t('このアプリはサインインの発行元が設定されていません'));
  else if (a.pending) out(t('サインイン中: ブラウザでサインインを済ませてください'));
  else out(a.user ? t('サインイン: {who}', { who: who(a.user) }) : t('サインインしていません'));
  for (const u of a.accounts) out(`${u.id === a.user?.id ? '▶' : ' '} ${u.id}  ${who(u)}`);
  const w = r.workspaces as AccountWorkspaces | undefined;
  if (w) {
    if (w.error) out(t('ワークスペース: {error}', { error: w.error }));
    for (const x of w.items) out(t('{mark} ワークスペース {id}  {name}（{role}）', { mark: x.id === w.current ? '▶' : ' ', id: x.id, name: x.name, role: x.role }));
  }
  const b = r.billing as AccountBilling | undefined;
  if (b) {
    if (b.error) out(t('契約: {error}', { error: b.error }));
    else if (!b.signedIn) out(t('契約: サインインしていません（app account sign-in）'));
    else if (!b.workspace) out(t('契約: 入っているワークスペースがありません'));
    else if (!b.billing) out(t('契約: このサーバーは契約に対応していません'));
    else out(t('契約: {plan}（{status}）{until}', { plan: b.billing.plan ?? t('無料'), status: b.billing.status, until: b.billing.periodEnd ? t('・次の更新 {date}', { date: b.billing.periodEnd }) : '' }));
  }
}

type AiConnectionRow = { id: string; label: string; kind: string; model: string; endpoint?: string; account?: string; hasKey: boolean; isDefault: boolean };
type AiUsageTotals = { calls: number; input: number; output: number };

/** API キーはコマンドの行に書かせない（履歴に残る）。環境変数の名前か、標準入力で受け取る */
function aiKeyFromFlags(flags: Record<string, string | true>): string | undefined {
  const env = flagString(flags, 'key-env');
  if (env) {
    const v = process.env[env]?.trim();
    if (!v) fail(t('環境変数 {name} が空です', { name: env }));
    return v;
  }
  if (flagBool(flags, 'key-stdin')) {
    const v = fs.readFileSync(0, 'utf8').trim();
    if (!v) fail(t('標準入力から API キーが読めませんでした'));
    return v;
  }
  return undefined;
}

const AI_USAGE = (u: AiUsageTotals) => t('{n} 回（入力 {input}・出力 {output}）', { n: u.calls, input: u.input.toLocaleString('en-US'), output: u.output.toLocaleString('en-US') });

/** app ai: 画面の設定 → AI の接続 と同じ。接続は id か名前で指す */
async function cmdAppAi(appInfo: AppControlInfo, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  const [action = 'list', ref] = positional;
  const usage = t('app ai [list|usage|models|add|edit|test|default|up|down|fallback|delete] …（gnosis-echo help の「AI の接続」）');
  const draftFromFlags = (): ControlAiDraft => {
    const d: ControlAiDraft = {};
    for (const [k, f] of [['kind', 'kind'], ['label', 'label'], ['model', 'model'], ['endpoint', 'endpoint']] as const) {
      const v = flagString(flags, f);
      if (v) d[k] = v;
    }
    const key = aiKeyFromFlags(flags);
    if (key) d.apiKey = key;
    return d;
  };
  let req: ControlAsk;
  if (action === 'list' || action === 'usage') req = { op: 'ai', action };
  else if (action === 'models') {
    const draft = ref ? undefined : draftFromFlags();
    if (draft?.kind && draft.kind !== 'anthropic') fail(t('保存の前にモデルを読めるのは Claude API（--kind anthropic）だけです'));
    req = ref ? { op: 'ai', action, id: ref } : { op: 'ai', action, draft: draft! };
  }
  else if (action === 'add') {
    if (ref) fail(usage);
    const draft = draftFromFlags();
    if (!draft.kind) fail(t('{key} を渡してください', { key: '--kind <anthropic|openai|azure|compatible|bedrock|vertex>' }));
    req = { op: 'ai', action: 'save', draft };
  } else if (action === 'edit' || action === 'test') {
    if (!ref && action === 'edit') fail(t('app ai {sub} <接続の id か名前>', { sub: action }));
    req = { op: 'ai', action: action === 'edit' ? 'save' : 'test', ...(ref ? { id: ref } : {}), draft: draftFromFlags() };
  } else if (action === 'fallback') {
    if (ref && ref !== 'on' && ref !== 'off') fail(t('app ai fallback [on|off]'));
    req = { op: 'ai', action, ...(ref ? { on: ref === 'on' } : {}) };
  } else if (action === 'default' || action === 'delete' || action === 'up' || action === 'down') {
    if (!ref) fail(t('app ai {sub} <接続の id か名前>', { sub: action }));
    req = { op: 'ai', action, id: ref };
  } else return fail(usage);
  if (req.op === 'ai' && req.action === 'models' && !req.id && !req.draft?.apiKey) fail(t('app ai models <接続の id か名前>（保存の前なら --key-env か --key-stdin で Claude のキー）'));
  const r = await askApp(appInfo, req, action === 'test' || action === 'models' ? 60_000 : undefined);
  if (r.op !== 'ai') return;
  if (asJson) {
    const { ok: _ok, op: _op, ...rest } = r;
    json(rest);
    if (r.modelsError) process.exitCode = 1;
    return;
  }
  if (action === 'models') {
    if (r.modelsError) fail(r.modelsError, 1);
    return out((r.models ?? []).join('\n') || t('モデルを読めませんでした'));
  }
  if (action === 'test') return out(t('つながりました'));
  if (action === 'fallback') return out(r.fallback ? t('上限に達したら次の接続に切り替えます') : t('上限に達しても切り替えません'));
  const rows = r.connections as AiConnectionRow[];
  if (rows.length === 0) return out(t('AI の接続はまだありません（app ai add で足す）'));
  const used = (r.usage ?? {}) as Record<string, { today: AiUsageTotals; week: AiUsageTotals; month: AiUsageTotals }>;
  for (const c of rows) {
    out(`${c.isDefault ? '★' : ' '} ${c.id}  ${c.label}  ${c.kind}  ${c.model}${c.account ? `  ${c.account}` : ''}${c.hasKey ? '' : t('  （キーなし）')}`);
    const u = used[c.id];
    if (action === 'usage' && u) out(t('    今日 {today} / 7 日 {week} / 今月 {month}', { today: AI_USAGE(u.today), week: AI_USAGE(u.week), month: AI_USAGE(u.month) }));
  }
}

async function cmdAppJobs(appInfo: AppControlInfo, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  const [sub, action, jobId] = positional;
  if (sub === 'job' && action === 'trace') {
    if (!jobId) fail(t('app job trace <仕事の id>（--image <ファイル名> でその画像）'));
    const image = flagString(flags, 'image');
    const r = await askApp(appInfo, { op: 'job-trace', jobId, ...(image ? { image } : {}) });
    if (r.op !== 'job-trace') return;
    if (image) {
      if (!r.image) fail(t('画像がありません: {file}', { file: image }), 1);
      const to = flagString(flags, 'out') ?? path.basename(image);
      fs.writeFileSync(to, Buffer.from(r.image.replace(/^data:[^,]*,/, ''), 'base64'));
      return asJson ? json({ file: to }) : out(t('書きました: {file}', { file: to }));
    }
    return json(r.trace);
  }
  let req: ControlAsk = { op: 'jobs' };
  if (sub === 'job') {
    if (!['stop', 'retry', 'answer'].includes(action ?? '') || !jobId) fail(t('app job <stop|retry|answer|trace> <仕事の id> …'));
    if (action === 'stop') req = { op: 'jobs', stop: jobId };
    else if (action === 'retry') req = { op: 'jobs', retry: jobId };
    else {
      const consultationId = positional[3];
      const text = positional.slice(4).join(' ').trim();
      const hold = flagBool(flags, 'hold');
      if (!consultationId || (!text && !hold)) fail(t('app job answer <仕事の id> <相談の id> "<返事>"（この項目をやめるなら --hold）'));
      req = { op: 'jobs', answer: { jobId, consultationId, choice: hold ? JOB_HOLD : JOB_ANSWERED, ...(text ? { note: text } : {}) } };
    }
  }
  const r = await askApp(appInfo, req);
  if (r.op !== 'jobs') return;
  const list = slimJobs(r.jobs);
  if (asJson) return json({ jobs: list });
  if (sub === 'job') return out(t('済みました'));
  if (list.length === 0) return out(t('仕事はありません'));
  for (const j of list) {
    out(`${j.id}  ${j.status}  ${j.chatTitle} / ${j.item.title}${j.stage ? `  (${j.stage})` : ''}`);
    for (const c of j.consultations.filter((x) => !x.answered)) out(t('  相談 {id}: {title}', { id: c.id, title: c.title }));
  }
}

async function cmdAgent(positional: string[], flags: Record<string, string | true>): Promise<void> {
  const sub = positional[0];
  if (!sub || !AGENT_SUBS.includes(sub)) fail(t('{cmd} はありません（{list}）', { cmd: `agent ${sub ?? ''}`.trim(), list: AGENT_SUBS.join(' / ') }));
  const asJson = flagBool(flags, 'json');
  if (['list', 'delete', 'start', 'connection'].includes(sub)) return cmdAgentChats(sub, positional, flags);
  let req: ControlAsk;
  if (sub === 'send') {
    const file = flagString(flags, 'file');
    const text = (positional.slice(1).join(' ') || (file ? fs.readFileSync(file, 'utf8') : flagBool(flags, 'stdin') ? fs.readFileSync(0, 'utf8') : '')).trim();
    if (!text) fail(t('agent send "<依頼>"（--file / --stdin でも渡せる。続きは --task <id>）'));
    const taskId = flagString(flags, 'task');
    // テスト先の中から頼んだら、アプリが同じテスト先を開いているときだけ受けてもらう（違う対象を確かめさせない）
    const near = projectRootNear(flagString(flags, 'project'));
    // 曖昧な依頼は推測で違う所を確かめさせる。短ければ書き方を知らせ（止めない）、新しい依頼には開発中の変更を添える
    if (!taskId && text.length < SHORT_REQUEST) process.stderr.write(t('依頼が短いです。どこで・誰として・手順・期待する結果を書くと、echo が推測せずに確かめられます（gnosis-echo agent-context の agentRequest）') + '\n');
    const context = !taskId && !flagBool(flags, 'no-context') ? workContext(near ?? process.cwd()) : null;
    // 題は依頼の文だけから（添えた開発中の変更を一覧の題に出さない）
    req = { op: 'task-send', text: context ? `${text}\n\n${context}` : text, ...(context ? { title: text } : {}), ...(taskId ? { taskId } : {}), ...(near ? { projectRoot: near } : {}) };
  } else {
    if (!positional[1]) fail(t('agent {sub} <タスクの id>', { sub }));
    req = sub === 'get' ? { op: 'task-get', taskId: positional[1] } : { op: 'task-cancel', taskId: positional[1] };
  }
  const timeoutText = flagString(flags, 'timeout');
  const timeoutSec = timeoutText === undefined ? 0 : Number(timeoutText);
  if (!Number.isFinite(timeoutSec) || timeoutSec < 0) fail(t('--timeout は待つ秒数（0 は終わるまで待つ）'));
  const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
  const got = async (ask: ControlAsk): Promise<ControlTask> => {
    const r = await askApp(appInfo, ask);
    if (r.op !== 'task') fail(t('このアプリはタスクに対応していません。アプリを更新してください'), 1);
    return r.task;
  };
  let task = await got(req);
  const wait = sub === 'send' && !flagBool(flags, 'no-wait');
  // send は終わるまで待つ（--no-wait で頼んだらすぐ戻る）。道具でしたことは待つ間に stderr へ流す
  if (wait) {
    process.stderr.write(t('タスク {id} を頼みました（アプリの会話「{title}」）', { id: task.id, title: task.title }) + '\n');
    const until = timeoutSec > 0 ? Date.now() + timeoutSec * 1000 : Infinity;
    let shown = 0;
    for (;;) {
      for (const e of task.entries.slice(shown)) if (e.kind === 'tool') process.stderr.write(`${e.ok ? '✓' : '✗'} ${e.text}\n`);
      shown = task.entries.length;
      if (task.state !== 'working' || Date.now() >= until) break;
      await new Promise((r) => setTimeout(r, 1000));
      task = await got({ op: 'task-get', taskId: task.id });
    }
  }
  // 待った send は、終わって返事をしたときだけ 0（get・cancel・--no-wait は頼めたら 0。状態は出力で見る）
  // 確かめの記録があれば、その結果も終了コードにする（違った = 1、確かめられなかった = 3）
  if (wait) process.exitCode = task.state !== 'completed' ? 1 : task.check?.result ? CHECK_EXIT_CODE[task.check.result] : 0;
  if (asJson) return json(toA2aTask(task));
  out(taskOut(task));
}

const TASK_STATE_LABEL: Record<ControlTask['state'], string> = {
  working: t('考えています'),
  'input-required': t('答えを待っています'),
  'auth-required': t('人のログインを待っています'),
  unknown: t('分かりません'),
  completed: t('終わりました'),
  failed: t('失敗しました'),
  canceled: t('止めました'),
};

const taskOut = (task: ControlTask) => {
  const lines = [`${task.id}  [${task.state}] ${TASK_STATE_LABEL[task.state]}  ${task.title}`];
  for (const e of task.entries) {
    if (e.kind === 'tool') lines.push(`  ${e.ok ? '✓' : '✗'} ${e.text}${e.url ? `  ${e.url}` : ''}`);
    else if (e.kind === 'question') lines.push('', t('質問: {text}', { text: e.text }), ...e.choices.map((c) => `  - ${c}`));
    else lines.push('', e.text);
  }
  if (task.check) {
    const c = task.check;
    lines.push('', c.result ? t('確かめの結果: {result}', { result: CHECK_LABEL[c.result] }) : t('確かめの途中'));
    for (const i of c.items) lines.push(`  ${i.result === 'pending' ? '…' : CHECK_MARK[i.result]} ${i.title}: ${i.result === 'pending' ? t('まだ') : CHECK_LABEL[i.result]}${i.observed ? ` — ${i.observed}` : ''}`);
    lines.push(
      c.runId
        ? t('→ 画面の写真と詳しい結果は gnosis-echo show --run {runId} --project "{root}"（人はアプリの会話で見られる）', { runId: c.runId, root: c.projectRoot })
        : t('→ 確かめの記録を残せませんでした: {error}', { error: c.error ?? '' }),
    );
  } else if (task.check === null && task.state === 'completed') lines.push('', t('確かめの記録はありません'));
  if (task.state === 'input-required') lines.push('', t('→ 答えは gnosis-echo agent send --task {id} "<答え>"（人がアプリの会話で答えてもよい）', { id: task.id }));
  if (task.state === 'auth-required') lines.push('', task.message, t('→ 人がアプリでログインし終えると続きます。様子は gnosis-echo agent get {id}', { id: task.id }));
  if (task.state === 'unknown' && task.message) lines.push('', task.message);
  if (task.state === 'working') lines.push('', t('→ 様子は gnosis-echo agent get {id}、止めるなら agent cancel {id}', { id: task.id }));
  return lines.join('\n');
};

/**
 * changes start|list|stop|takeover|auto|track|hook: 開発中の自動起動（#758）。コミット・PR を「変更」にして、動いているアプリで
 * PR 確認と同じ AI の確認を流す。review checks（PR / MR の確認項目の読み書き）とは別物。
 * start --auto は Claude Code の hook から呼ぶ形: 近くにテスト先が無い・アプリが動いていない・別のブランチなら、何もせず 0 で終わる
 */
const CHANGES_SUBS = ['start', 'list', 'stop', 'takeover', 'rm', 'auto', 'track', 'hook', 'seen'];
async function cmdChanges(positional: string[], flags: Record<string, string | true>): Promise<void> {
  const sub = positional[0] ?? 'list';
  const asJson = flagBool(flags, 'json');
  if (!CHANGES_SUBS.includes(sub)) fail(t('{cmd} はありません（{list}）', { cmd: `changes ${sub}`, list: CHANGES_SUBS.join(' / ') }));
  if (sub === 'hook') {
    const action = positional[1] ?? 'show';
    const file = userSettingsPath();
    if (action === 'install') {
      const r = installHook(file);
      if (asJson) return json({ file: r.file, added: r.added, command: HOOK_COMMAND });
      out(r.added ? t('Claude Code の hook を {file} に足しました。コミットの後に gnosis-echo changes start --auto が呼ばれます', { file: r.file }) : t('Claude Code の hook は {file} に入っています', { file: r.file }));
      return out(t('AI を流すには、echo の設定「自動で確かめる」で「手元でコミットしたとき」を入れる（gnosis-echo changes auto on commit）。切なら変更の行を足すだけ'));
    }
    if (action === 'rm') {
      const r = removeHook(file);
      if (asJson) return json({ file: r.file, removed: r.removed });
      return out(r.removed ? t('Claude Code の hook を {file} から外しました', { file: r.file }) : t('Claude Code の hook は {file} に入っていません', { file: r.file }));
    }
    if (action !== 'show') fail(t('{cmd} はありません（{list}）', { cmd: `changes hook ${action}`, list: 'show / install / rm' }));
    if (asJson) return json({ file, installed: hookInstalled(file), entry: hookEntry() });
    out(hookInstalled(file) ? t('Claude Code の hook は {file} に入っています', { file }) : t('Claude Code の hook は {file} に入っていません（changes hook install で足す）', { file }));
    return out(JSON.stringify({ hooks: { PostToolUse: [hookEntry()] } }, null, 2));
  }
  const auto = sub === 'start' && flagBool(flags, 'auto');
  const dir = projectRootNear(flagString(flags, 'project'));
  if (!dir) {
    if (auto) return;
    fail(t('プロジェクトが見つかりません。--project <ディレクトリ> を指定するか、project.yaml のあるディレクトリ（またはリポジトリの中）で実行してください'));
  }
  if (auto && listRunningApps().length === 0) return;
  const appInfo = await pickApp(dir, flagString(flags, 'app'));
  if (sub === 'start') {
    const url = flagString(flags, 'url');
    if (url !== undefined) {
      if (!/^https?:\/\/.+/.test(url)) fail(t('--url は http か https の URL'));
      writeLocalTarget(dir, url);
    }
    const ref = flagString(flags, 'change');
    const r = await askApp(appInfo, { op: 'change-start', dir, ...(ref ? { ref } : {}), ...(auto ? { auto: true } : {}) }, 180_000);
    if (r.op !== 'change') return;
    if (asJson) return json({ change: r.change, started: r.started, ...(r.skipped ? { skipped: r.skipped } : {}) });
    if (auto) return;
    if (r.change) out(changeOut(r.change));
    if (r.skipped) out(r.skipped);
    else if (r.started) out(t('流し始めました（様子は changes list、止めるのは changes stop <id>、人が引き取るのは changes takeover <id>）'));
    return;
  }
  if (sub === 'rm') {
    const id = positional[1];
    if (!id) fail(t('changes {sub} <id>（id は changes list）', { sub }));
    await askApp(appInfo, { op: 'change-remove', id });
    return asJson ? json({ ok: true }) : out(t('済みました'));
  }
  if (sub === 'stop' || sub === 'takeover') {
    const id = positional[1];
    if (!id) fail(t('changes {sub} <id>（id は changes list）', { sub }));
    const r = await askApp(appInfo, { op: sub === 'stop' ? 'change-stop' : 'change-takeover', id });
    if (r.op !== 'change' || !r.change) return;
    return asJson ? json({ change: r.change }) : out(changeOut(r.change));
  }
  if (sub === 'seen') {
    // 変わった画面と「見た」の印（画面の「見た」と同じ保存処理）。screen を渡すと見た・--off で外す
    const id = positional[1], screen = positional[2];
    if (!id) fail(t('changes seen <id> [<画面の id>] [--off]（id は changes list）'));
    const r = await askApp(appInfo, { op: 'change-seen', id, ...(screen ? { screen, on: !flagBool(flags, 'off') } : {}) });
    if (r.op !== 'change-screens') return;
    if (asJson) return json({ change: r.change, screens: r.screens });
    out(changeOut(r.change));
    if (r.screens.length === 0) return out(t('  変わった画面はまだありません（AI の確認を流すと出る）'));
    for (const s of r.screens) out(`  ${s.seen ? t('見た') : t('未')}  ${s.id}  ${s.name}  ${s.path}`);
    return;
  }
  if (sub === 'track') {
    // 左上の「git の追跡」と同じもの。changes track [<テスト先>] [on|off] [--ai on|off] [--away on|off]
    const usage = t('changes track [<テスト先の名前|フォルダ>] [on|off] [--ai on|off] [--away on|off]');
    const onOff = (v: string | undefined): boolean | undefined => (v === undefined ? undefined : v === 'on' ? true : v === 'off' ? false : fail(usage));
    const rest = positional.slice(1);
    const track = rest.length && (rest.at(-1) === 'on' || rest.at(-1) === 'off') ? onOff(rest.pop()) : undefined;
    const ai = onOff(flagString(flags, 'ai')), away = onOff(flagString(flags, 'away'));
    if (rest.length > 1 || (rest.length === 1 && track === undefined && ai === undefined)) fail(usage);
    const r = await askApp(appInfo, { op: 'git-track', ...(rest[0] ? { target: rest[0] } : {}), ...(track !== undefined ? { track } : {}), ...(ai !== undefined ? { ai } : {}), ...(away !== undefined ? { away } : {}) });
    if (r.op !== 'git-track') return;
    if (asJson) return json(r.view);
    for (const x of r.view.targets) {
      out(`${x.name}  ${x.track ? t('追跡 on') : t('追跡 off')}  ${x.ai ? t('AI の確認 on') : t('AI の確認 off')}`);
      for (const c of x.checks) out(`  ${c.at.slice(0, 16).replace('T', ' ')}  ${changeState(c.state)}  ${c.label}  ${c.title}${c.tokens ? `  ${t('{n} トークン', { n: c.tokens.toLocaleString('en-US') })}` : ''}`);
    }
    out(r.view.away ? t('席を外している間も AI を使う: on') : t('席を外している間も AI を使う: off'));
    return out(t('今日の AI: {n} トークン', { n: r.view.today.toLocaleString('en-US') }));
  }
  const oldFlag = flags.old;
  const old = oldFlag === undefined ? 0 : oldFlag === true ? 20 : Number(oldFlag);
  if (oldFlag !== undefined && (!Number.isSafeInteger(old) || old < 1)) fail(t('--old は件数（省くと 20）'));
  let req: ControlAsk = { op: 'change-list', ...(old ? { old } : {}) };
  if (sub === 'auto') {
    const want = positional[1];
    const when = positional[2];
    if ((want !== undefined && want !== 'on' && want !== 'off') || (when !== undefined && when !== 'merge' && when !== 'commit')) fail(t('changes auto [on|off] [merge|commit]'));
    // 片方だけ変えられない前のアプリに頼むと、両方が変わってしまう。先に確かめる
    if (when) {
      const now = await askApp(appInfo, { op: 'change-auto' });
      if (now.op !== 'changes' || !now.autos) fail(t('このアプリは取り込みとコミットを分けて変えられません。アプリを更新してください'));
    }
    req = { op: 'change-auto', ...(want ? { on: want === 'on' } : {}), ...(when ? { when } : {}) };
  }
  const r = await askApp(appInfo, req);
  if (r.op !== 'changes') return;
  if (asJson) return json({ auto: r.auto, ...(r.autos ? { autos: r.autos } : {}), changes: r.changes });
  const word = (on: boolean) => (on ? 'on' : 'off');
  out(r.autos
    ? t('自動で確かめる: 取り込み（merge）{merge}・コミット（commit）{commit}', { merge: word(r.autos.merge), commit: word(r.autos.commit) })
    : t('自動で確かめる: {state}', { state: word(r.auto) }));
  if (r.changes.length === 0) return out(t('変更はありません（changes start で今のコミットを流す）'));
  for (const c of r.changes) out(changeOut(c));
}

const changeState = (state: ControlChange['state']): string => ({ idle: t('まだ確かめていません'), skipped: t('確認していません'), queued: t('順番待ち'), planning: t('確認項目を作成中'), running: t('AI が確認中'), waiting: t('人の対応が必要'), done: t('終わりました'), stopped: t('止めました'), failed: t('始められませんでした') })[state];
const changeOut = (c: ControlChange) => {
  const state = changeState(c.state);
  const lines = [`${c.id}  ${c.label}  ${c.title}${c.branch ? `  [${c.branch}]` : ''}${c.current ? '' : `  ${t('（別のブランチ）')}`}`, `  ${state}${c.message && c.message !== state ? `: ${c.message}` : ''}`];
  if (c.batch) lines.push(`  ${t('まとめて確認: {labels}', { labels: c.batch.join(', ') })}`);
  if (c.summary) lines.push(`  ${t('AI が流した {ai} · 人が触る {human} · 判定だけ {judgement} · 既存テスト {passed}/{tests}', { ai: c.summary.ai, human: c.summary.human, judgement: c.summary.judgement, passed: c.summary.testsPassed, tests: c.summary.tests })}`);
  return lines.join('\n');
};

const FLOW_STATE: Record<ReleaseFlowState, () => string> = {
  checking: () => t('AI が確認中'), attention: () => t('要注意'), blocked: () => t('確認できず'), partial: () => t('確認漏れあり'), done: () => t('済'), open: () => t('確認中'), unverified: () => t('PR 確認なし'),
};
const flowOut = (f: ReleaseFlow) => {
  const lines: string[] = [];
  if (!f.selected) {
    lines.push(f.candidates.length ? t('リリース候補を選んでいません（画面の左の欄「変更の流れ」で選ぶ）') : t('比較範囲がまだありません（画面の「PR の確認」→「比較範囲から見る」で読む）'));
  } else {
    const s = f.selected;
    lines.push(t('リリース候補: {from} → {to}（{n} 件の変更）', { from: s.from.input, to: s.to.input, n: s.changes.length }));
    if (s.superseded) lines.push(t('この範囲を読んだ後に今回の版が進みました'));
    lines.push(s.rows ? t('テスト: {rows} 本 · 要確認 {required} · 変更なし {unchanged}', { rows: s.rows.rows, required: s.rows.required, unchanged: s.rows.unchanged }) : t('テストはまだありません（要確認は数えられない）'));
    lines.push(t('変わった画面 {n}（通るテストが無い画面 {m}）', { n: s.changedScreens.length, m: s.screensWithoutRows.length }));
    lines.push(t('状態と影響画面は、この PC に保存した PR 確認（その変更の版を確かめたもの）だけから。別の PC の確認は入らない'));
    for (const c of s.changes) {
      const head = c.pr ? `${c.pr.provider === 'gitlab' ? '!' : '#'}${c.pr.number}` : c.id.slice(0, 7);
      const rows = c.rows ? `  ${t('関係するテスト {n}', { n: c.rows.related })}` : '';
      const gaps = [c.unmapped ? t('画面不明 {n}', { n: c.unmapped }) : '', c.unmappedFiles ? t('未対応ファイル {n}', { n: c.unmappedFiles }) : '', c.tests.failed ? t('テスト失敗 {n}', { n: c.tests.failed }) : ''].filter(Boolean).map((x) => ` · ${x}`).join('');
      lines.push(`${c.cancelled ? '- ' : ''}${head}  ${c.subject}  [${FLOW_STATE[c.state]()}]  ${t('{n} 画面', { n: c.screens.length })}${gaps}${rows}`);
    }
  }
  lines.push('', t('選べる比較範囲: {n}', { n: f.candidates.length }), ...f.candidates.map((c) => `${c.id === f.selected?.id ? '* ' : '  '}${c.from} → ${c.to}  ${c.at.slice(0, 10)}  ${t('{n} 件', { n: c.changes })}${c.superseded ? `  ${t('版が進んだ')}` : ''}`));
  return lines.join('\n');
};

/** 頼んで、断られたら終える */
async function askApp(appInfo: AppControlInfo, req: ControlAsk, timeoutMs = 60_000): Promise<Extract<ControlReply, { ok: true }>> {
  const r = await callApp(appInfo, req, timeoutMs);
  if (!r.ok) fail(r.error, 1);
  return r;
}

const storageOut = (v: ControlStorage) => {
  const lines = [`URL: ${v.url}`, '', t('# Cookie（{n} 件）', { n: v.cookies.length })];
  for (const c of v.cookies) lines.push(`${c.name}=${c.value}  ${c.domain}${c.path}${c.httpOnly ? '  HttpOnly' : ''}${c.secure ? '  Secure' : ''}${c.expires > 0 ? `  ${t('期限 {date}', { date: new Date(c.expires * 1000).toISOString() })}` : ''}`);
  for (const [title, list] of [['localStorage', v.localStorage], ['sessionStorage', v.sessionStorage]] as const) {
    lines.push('', t('# {kind}（{n} 件）', { kind: title, n: list.length }));
    for (const x of list) lines.push(`${x.name}=${x.value}`);
  }
  return lines.join('\n');
};

const rulesOut = (rules: NetRule[]) =>
  rules.length === 0 ? t('細工はありません') : rules.map((r) => `${r.id}  ${r.enabled ? 'on ' : 'off'}  ${describeRule(r)}${r.hits ? t('（当たった {n} 回）', { n: r.hits }) : ''}`).join('\n');

/** --fail <status> / --error <理由> / --delay <ms> / --hold / --replace <status>（--body） から細工の中身 */
function ruleActionOf(flags: Record<string, string | true>): Record<string, unknown> {
  const body = flagString(flags, 'body');
  const kinds = ['fail', 'error', 'delay', 'hold', 'replace'].filter((k) => flags[k] !== undefined);
  if (kinds.length !== 1) fail(t('細工は --fail <status> / --error <理由> / --delay <ms> / --hold / --replace <status> のどれか 1 つ'));
  const kind = kinds[0]!;
  if (kind === 'hold') return { kind };
  const v = flagString(flags, kind);
  if (v === undefined) fail(t('--{kind} に値を渡す', { kind }));
  if (kind === 'error') {
    if (!NET_ERROR_REASONS.some((r) => r.id === v)) fail(t('--error は {list} のどれか', { list: NET_ERROR_REASONS.map((r) => r.id).join(' / ') }));
    return { kind, reason: v };
  }
  if (kind === 'delay') return { kind, ms: Number(v) };
  return { kind, status: Number(v), ...(body !== undefined ? { body } : {}) };
}

/** browser rule [list|add|rm|on|off|clear] */
async function cmdBrowserRule(appInfo: AppControlInfo, positional: string[], flags: Record<string, string | true>): Promise<NetRule[]> {
  const action = positional[1] ?? 'list';
  const current = await askApp(appInfo, { op: 'rules' });
  const rules = current.op === 'rules' ? current.rules : [];
  if (action === 'list') return rules;
  let next: unknown[];
  if (action === 'add') {
    const pattern = flagString(flags, 'pattern');
    if (!pattern) fail(t('--pattern で当てる URL のパターンを渡す（* と ? が使える。例: *example.com/api/*）'));
    const times = flagString(flags, 'times');
    // 上に足す（並びの上が勝つ）
    next = [{ id: newRuleId(), enabled: true, method: (flagString(flags, 'method') ?? '*').toUpperCase(), pattern, action: ruleActionOf(flags), ...(times ? { times: Number(times) } : {}), hits: 0 }, ...rules];
  } else if (action === 'clear') next = [];
  else if (action === 'rm' || action === 'on' || action === 'off') {
    const id = positional[2];
    if (!id || !rules.some((r) => r.id === id)) fail(t('細工「{id}」はありません（browser rule で id を確かめる）', { id: id ?? '' }));
    next = action === 'rm' ? rules.filter((r) => r.id !== id) : rules.map((r) => (r.id === id ? { ...r, enabled: action === 'on' } : r));
  } else fail(t('{cmd} はありません（{list}）', { cmd: `browser rule ${action}`, list: 'list / add / rm / on / off / clear' }));
  const r = await askApp(appInfo, { op: 'rules', set: next });
  return r.op === 'rules' ? r.rules : [];
}

/** --geo / --network / --timezone / --locale / --clock（off で戻す）、--reset で全部戻す */
function conditionsPatch(flags: Record<string, string | true>): Partial<Conditions> | undefined {
  if (flagBool(flags, 'reset')) return { geo: '', network: '', timezone: '', locale: '', clockShiftMs: 0 };
  const patch: Partial<Conditions> = {};
  const pick = (name: string, ids: readonly string[] | null): string | undefined => {
    const v = flagString(flags, name);
    if (v === undefined) {
      if (flags[name] !== undefined) fail(t('--{kind} に値を渡す', { kind: name }));
      return undefined;
    }
    if (v === 'off') return '';
    if (ids && !ids.includes(v)) fail(t('--{name} は {list} のどれか（off で戻す）', { name, list: ids.join(' / ') }));
    return v;
  };
  const geo = pick('geo', GEO_PRESETS.map((g) => g.id));
  if (geo !== undefined) patch.geo = geo;
  const network = pick('network', NETWORK_PRESETS.map((n) => n.id));
  if (network !== undefined) patch.network = network;
  const timezone = pick('timezone', null);
  if (timezone !== undefined) patch.timezone = timezone;
  const locale = pick('locale', null);
  if (locale !== undefined) patch.locale = locale;
  const clock = pick('clock', CLOCK_SHIFTS.map((c) => c.id));
  if (clock !== undefined) patch.clockShiftMs = CLOCK_SHIFTS.find((c) => c.id === clock)?.ms ?? 0;
  return Object.keys(patch).length > 0 ? patch : undefined;
}

const conditionsOut = (c: Conditions) => {
  const now = describeConditions(c);
  return [
    now.length > 0 ? now.join('  ') : t('条件のふりはしていません'),
    '',
    t('選べるもの:'),
    `  --geo ${GEO_PRESETS.map((g) => g.id).join(' | ')}`,
    `  --network ${NETWORK_PRESETS.map((n) => n.id).join(' | ')}`,
    t('  --timezone <IANA の名前（Asia/Tokyo など）>'),
    t('  --locale <言語（en-US など）>'),
    `  --clock ${CLOCK_SHIFTS.map((x) => x.id).join(' | ')}`,
    t('  （どれも off で戻す。--reset で全部戻す）'),
  ].join('\n');
};

/** お気に入りの木（列の順。フォルダの中身は字下げ） */
const bookmarksOut = (items: BookmarkTreeItem[]) => {
  if (items.length === 0) return t('お気に入りはありません（browser bookmark add で見えているタブを足せます）');
  const lines: string[] = [];
  for (const x of items) {
    if (x.kind === 'bookmark') lines.push(`${x.id}  ${x.title}  ${x.url}`);
    else {
      lines.push(`${x.id}  📁 ${x.title}${x.items.length === 0 ? t('（空）') : ''}`);
      for (const b of x.items) lines.push(`  ${b.id}  ${b.title}  ${b.url}`);
    }
  }
  return lines.join('\n');
};

/** browser bookmark [list|add|folder|rename|rm|move] の頼み */
function bookmarkAsk(positional: string[], flags: Record<string, string | true>): ControlAsk {
  const action = positional[1] ?? 'list';
  const folder = flagString(flags, 'folder');
  if (flags.folder !== undefined && folder === undefined) fail(t('--{kind} に値を渡す', { kind: 'folder' }));
  if (action === 'list') return { op: 'bookmarks' };
  if (action === 'add') {
    const title = flagString(flags, 'title');
    return { op: 'bookmarks', change: { kind: 'add', ...(positional[2] ? { url: positional[2] } : {}), ...(title !== undefined ? { title } : {}), ...(folder !== undefined ? { folder } : {}) } };
  }
  if (action === 'folder') {
    const title = positional.slice(2).join(' ').trim();
    if (!title) fail(t('browser bookmark folder <名前>'));
    return { op: 'bookmarks', change: { kind: 'folder', title } };
  }
  const id = positional[2];
  if (action === 'rename') {
    const title = positional.slice(3).join(' ').trim();
    if (!id || !title) fail(t('browser bookmark rename <id> <名前>（id は browser bookmark の一覧）'));
    return { op: 'bookmarks', change: { kind: 'rename', id, title } };
  }
  if (action === 'rm') {
    if (!id) fail(t('browser bookmark rm <id>（id は browser bookmark の一覧）'));
    return { op: 'bookmarks', change: { kind: 'rm', id } };
  }
  if (action === 'move') {
    if (!id) fail(t('browser bookmark move <id> [--folder <id> | --top] [--before <id>]（id は browser bookmark の一覧）'));
    const before = flagString(flags, 'before');
    if (flags.before !== undefined && before === undefined) fail(t('--{kind} に値を渡す', { kind: 'before' }));
    if (folder !== undefined && flagBool(flags, 'top')) fail(t('--folder と --top はどちらか 1 つ'));
    const where = flagBool(flags, 'top') ? { folder: null } : folder !== undefined ? { folder } : {};
    return { op: 'bookmarks', change: { kind: 'move', id, ...where, ...(before !== undefined ? { before } : {}) } };
  }
  fail(t('{cmd} はありません（{list}）', { cmd: `browser bookmark ${action}`, list: 'list / add / folder / rename / rm / move' }));
}

/** browser の中で、アプリに聞かずに済むもの・聞いて答えを出すもの（status / read / act / tabs / net 以外） */
async function cmdBrowserTool(sub: string, positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  if (sub === 'history') {
    // 履歴はプロジェクトの _local/history にある（アプリが動いていなくても読める）
    const project = resolveProject(flagString(flags, 'project'));
    if (asJson) return json({ entries: readHistory(project.root, flagString(flags, 'day')) });
    out(historyForAiText(readHistory(project.root, flagString(flags, 'day')), project.readConfig().baseUrl) ?? t('操作の記録はまだありません（アプリの中のブラウザで操作すると残ります）'));
    return;
  }
  const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
  if (sub === 'shot') {
    const r = await askApp(appInfo, { op: 'shot' });
    if (r.op !== 'shot') return;
    const file = path.resolve(flagString(flags, 'out') ?? path.join(os.tmpdir(), `gnosis-echo-shot-${Date.now()}.jpg`));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.dataUrl.replace(/^data:[^,]*,/, ''), 'base64'));
    return asJson ? json({ file }) : out(file);
  }
  if (sub === 'console') {
    const minutes = flagString(flags, 'since');
    const since = minutes ? new Date(Date.now() - Math.max(0, Number(minutes) || 0) * 60_000).toISOString() : undefined;
    const r = await askApp(appInfo, { op: 'console', ...(since ? { since } : {}) });
    if (r.op !== 'console') return;
    const logs = flagString(flags, 'level') ? r.logs.filter((l) => l.level === flagString(flags, 'level')) : r.logs;
    if (asJson) return json({ logs });
    out(logs.length === 0 ? t('console のエラー・警告はありません') : logs.map((l) => `${l.t}  ${l.level ?? ''}  ${l.account}@${l.device}  ${l.text.replace(/\s*\n\s*/g, ' ')}${l.url ? `  (${l.url})` : ''}`).join('\n'));
    return;
  }
  if (sub === 'storage') {
    let req: ControlAsk = { op: 'storage' };
    if (positional[1] === 'set') {
      const kinds = { cookie: 'cookie', local: 'localStorage', session: 'sessionStorage' } as const;
      const kind = kinds[positional[2] as keyof typeof kinds];
      const name = positional[3];
      if (!kind || !name) fail(t('browser storage set <cookie|local|session> <名前> <値>（消すときは値の代わりに --delete）'));
      const value = flagBool(flags, 'delete') ? null : (positional[4] ?? null);
      if (value === null && !flagBool(flags, 'delete')) fail(t('値を渡す（消すときは --delete）'));
      req = { op: 'storage-set', kind, name, value, ...(flagString(flags, 'domain') ? { domain: flagString(flags, 'domain') } : {}), ...(flagString(flags, 'path') ? { path: flagString(flags, 'path') } : {}) };
    } else if (positional[1] !== undefined) fail(t('{cmd} はありません（{list}）', { cmd: `browser storage ${positional[1]}`, list: 'set' }));
    const r = await askApp(appInfo, req);
    if (r.op !== 'storage') return;
    return asJson ? json(r.storage) : out(storageOut(r.storage));
  }
  if (sub === 'rule') {
    const rules = await cmdBrowserRule(appInfo, positional, flags);
    return asJson ? json({ rules }) : out(rulesOut(rules));
  }
  if (sub === 'conditions') {
    const patch = conditionsPatch(flags);
    const r = await askApp(appInfo, { op: 'conditions', ...(patch ? { patch } : {}) });
    if (r.op !== 'conditions') return;
    return asJson ? json({ conditions: r.conditions }) : out(conditionsOut(r.conditions));
  }
  if (sub === 'bookmark') {
    const r = await askApp(appInfo, bookmarkAsk(positional, flags));
    if (r.op !== 'bookmarks') return;
    return asJson ? json({ items: r.items, ...(r.changed ? { changed: r.changed } : {}) }) : out(bookmarksOut(r.items));
  }
  if ((CONTROL_MEASURES as readonly string[]).includes(sub)) {
    const r = await askApp(appInfo, { op: 'measure', what: sub as ControlMeasure });
    if (r.op !== 'measure') return;
    return asJson ? json({ [sub]: r.value }) : out(measureOut(r.what, r.value));
  }
  if (sub === 'fill') {
    const flavor = positional[1] ?? 'normal';
    if (!['normal', 'edge', 'broken'].includes(flavor)) fail(t('{cmd} はありません（{list}）', { cmd: `browser fill ${flavor}`, list: 'normal / edge / broken' }));
    const r = await askApp(appInfo, { op: 'fill', flavor: flavor as 'normal' | 'edge' | 'broken', onlyEmpty: !flagBool(flags, 'all') });
    if (r.op !== 'fill') return;
    return asJson ? json({ filled: r.filled }) : out(t('{n} 個の欄に入れました', { n: r.filled }));
  }
  if (sub === 'ai') {
    // AI が裏で動かしているブラウザ（画面の左の欄「AI」）。clear <id> で終わった行を片付ける
    if (positional[1] && positional[1] !== 'clear') fail(t('{cmd} はありません（{list}）', { cmd: `browser ai ${positional[1]}`, list: 'clear' }));
    if (positional[1] === 'clear' && !positional[2]) fail(t('browser ai clear <id>（browser ai で見える）'));
    const r = await askApp(appInfo, { op: 'ai-browsers', ...(positional[2] ? { clear: positional[2] } : {}) });
    if (r.op !== 'ai-browsers') return;
    if (asJson) return json({ items: r.items });
    const rows = r.items as Array<{ id: string; kind: string; title: string; account?: string; running: boolean; waiting?: boolean }>;
    if (rows.length === 0) return out(t('AI が動かしているブラウザはありません'));
    for (const a of rows) out(`${a.id}  ${a.kind}  ${a.waiting ? t('人の手を待っています') : a.running ? t('動いています') : t('終わりました')}  ${a.title}${a.account ? `  @${a.account}` : ''}`);
    return;
  }
  if (sub === 'mark') {
    const r = await askApp(appInfo, { op: 'mark', ...(positional[1] ? { title: positional.slice(1).join(' ') } : {}) });
    if (r.op !== 'mark') return;
    if (asJson) return json({ entry: r.entry });
    return out(r.entry ? t('履歴に区切りを入れました') : t('区切りを入れられませんでした（ブラウザの履歴がありません）'));
  }
}

/** 測った結果を人向けに（画面の枠の下の列・⋯ と同じ中身） */
function measureOut(what: ControlMeasure, value: unknown): string {
  if (value === null || value === undefined) return t('測れませんでした（ブラウザが開いていない・ページが無い）');
  if (what === 'speed') {
    const v = value as NetSpeed;
    return t('通信速度: いま {now}・直前 {last}', { now: formatRate(v.bps), last: formatRate(v.last) });
  }
  if (what === 'memory') {
    const v = value as TabMemory;
    const parts = [
      v.process !== undefined ? t('プロセス {v}', { v: formatBytes(v.process) }) : null,
      v.heapUsed !== undefined ? t('JS ヒープ {used} / {total}', { used: formatBytes(v.heapUsed), total: formatBytes(v.heapTotal ?? 0) }) : null,
      v.nodes !== undefined ? t('DOM {n}', { n: v.nodes }) : null,
      v.listeners !== undefined ? t('リスナー {n}', { n: v.listeners }) : null,
    ].filter(Boolean);
    return t('タブのメモリ: {list}', { list: parts.join(LIST_SEP) || t('取れませんでした') });
  }
  if (what === 'timings') {
    const list = value as ActionTiming[];
    if (list.length === 0) return t('測った操作はまだありません');
    const now = Date.now();
    return list.map((x) => `${formatDuration(timingMs(x, now))}${x.running ? t('（測っています）') : ''}  ${x.label}  ${t('要求 {n}', { n: x.requests })}`).join('\n');
  }
  const a = value as { findings: Array<{ kind: string; label: string; detail: string }> };
  if (a.findings.length === 0) return t('アクセシビリティの簡易監査: 見つかったものはありません');
  return [t('アクセシビリティの簡易監査: {n} 件', { n: a.findings.length }), ...a.findings.map((f) => `  ${f.label}  ${f.detail}`)].join('\n');
}

/**
 * `browser smoke <計画.yaml> --base <URL>`: 計画の確認を 1 つずつ、見えているタブで流す（act → 期待の照合 → 写し）。
 * goto の path は --base に対して解くので、同じ計画をローカルとサーバーで流せる。結果は実行先（ラベル）ごとに
 * _local/smoke/<計画名>/<ラベル>/<時刻>/ に残す（手ごとの可否・見当たらない期待・画面の行・写真・実行先と申告の版）。
 * 配置された版は確かめない（--version をそのまま claimedVersion に記録する。無ければ不明）
 */
async function cmdBrowserSmoke(positional: string[], flags: Record<string, string | true>): Promise<void> {
  const asJson = flagBool(flags, 'json');
  const file = positional[1];
  if (!file) fail(t('browser smoke <計画.yaml> --base <URL> で、計画のファイルと実行先を渡す'));
  if (!fs.existsSync(file)) fail(t('計画のファイルがありません: {file}', { file }));
  let plan: SmokePlan;
  try {
    plan = parsePlan(fs.readFileSync(file, 'utf8'), path.basename(file).replace(/\.ya?ml$/i, ''));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  const b = checkBase(flagString(flags, 'base'));
  if ('error' in b) fail(b.error);
  const base = b.base;
  const label = (flagString(flags, 'label') ?? labelOf(base)).trim();
  if (!NAME_OK.test(label)) fail(t('--label はフォルダ名になるので、文字・数字・_ . - だけにする'));
  const claimedVersion = flagString(flags, 'version') ?? null;
  const only = flagString(flags, 'only');
  const checks = only ? plan.checks.filter((c) => c.name === only || c.name.startsWith(only)) : plan.checks;
  if (checks.length === 0) fail(t('--only「{only}」に合う確認がありません（{list}）', { only: only ?? '', list: plan.checks.map((c) => c.name).join(' / ') }));
  // 結果はプロジェクトの _local/smoke に（worktree でも本体の _local。--out で別の所にも置ける）
  const outFlag = flagString(flags, 'out');
  const project = outFlag ? null : resolveProject(flagString(flags, 'project'));
  const at = new Date();
  let dir: string;
  if (outFlag) dir = path.resolve(outFlag);
  else {
    const local = projectLocalDir(project!.root, 'smoke');
    ensureLocalIgnored(local);
    dir = resultDir(local, plan.name, label, at);
  }
  const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
  fs.mkdirSync(dir, { recursive: true });
  const results: SmokeResult[] = [];
  const skipped: string[] = [];
  for (const c of checks) {
    if (results.some((r) => r.kind === 'stopped')) {
      // 人が止めたら残りは流さない（人のタブを奪い続けない）
      skipped.push(c.name);
      continue;
    }
    const steps = resolveSteps(c.steps, base);
    const act = await callApp(appInfo, { op: 'act', steps }, 60_000 + steps.length * 30_000);
    if (!act.ok) fail(act.error, 1);
    if (act.op !== 'act') continue;
    // act の答えの page がいまの画面（read と同じ。読み直さない）
    const page = act.page;
    const { found, missing } = matchExpect(page?.outline ?? '', c.expect);
    let shot: string | null = null;
    try {
      const s = await callApp(appInfo, { op: 'shot' }, 60_000);
      if (s.ok && s.op === 'shot') {
        shot = path.join(dir, `${c.name}.jpg`);
        fs.writeFileSync(shot, Buffer.from(s.dataUrl.replace(/^data:[^,]*,/, ''), 'base64'));
      }
    } catch {
      shot = null;
    }
    const stepResults = act.results.map((x) => ({ n: x.n, describe: x.describe, ok: x.ok, ...(x.reason ? { reason: x.reason } : {}) }));
    const kind = kindOf({ stopped: act.stopped, steps: stepResults, missing, pageUrl: page?.url ?? null, base });
    const r: SmokeResult = { name: c.name, ok: kind === 'ok', kind, steps: stepResults, found, missing, page: page ? { url: page.url, title: page.title } : null, shot };
    results.push(r);
    fs.writeFileSync(path.join(dir, `${c.name}.read.txt`), pageOut(page) + '\n');
    fs.writeFileSync(path.join(dir, `${c.name}.json`), JSON.stringify({ ...r, plan: { steps: recordedSteps(c.steps), expect: c.expect } }, null, 2) + '\n');
    if (!asJson) out(resultLine(r));
  }
  const summary: SmokeSummary = {
    plan: plan.name,
    base,
    label,
    claimedVersion,
    at: at.toISOString(),
    app: { pid: appInfo.pid, name: appInfo.app },
    project: project?.root ?? null,
    ok: skipped.length === 0 && results.every((r) => r.ok),
    checks: results,
    skipped,
  };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  if (!summary.ok) process.exitCode = 1;
  if (asJson) return json({ ...summary, dir });
  if (skipped.length) out(t('流していない: {list}', { list: skipped.join(' / ') }));
  out('');
  out(t('実行先: {base}（{label}）・版（申告）: {version}', { base, label, version: claimedVersion ?? t('不明（--version で記録できる）') }));
  out(t('結果: {dir}', { dir }));
}

const BROWSER_SUBS = ['status', 'read', 'act', 'smoke', 'login', 'totp', 'save-login', 'passkeys', 'apps', 'tabs', 'tab', 'open', 'close', 'move', 'autologin', 'net', 'shot', 'history', 'console', 'storage', 'rule', 'conditions', 'bookmark', ...CONTROL_MEASURES, 'fill', 'mark', 'ai'];

async function cmdBrowser(positional: string[], flags: Record<string, string | true>): Promise<void> {
  const sub = positional[0] ?? 'read';
  const asJson = flagBool(flags, 'json');
  if (!BROWSER_SUBS.includes(sub)) fail(t('{cmd} はありません（{list}）', { cmd: `browser ${sub}`, list: BROWSER_SUBS.join(' / ') }));
  // --tab が効くのは net だけ。ほかで黙って捨てると、指したつもりのないタブを読む・操作するので、何もせずに断る
  if ('tab' in flags && sub !== 'net') fail(t('browser {sub} に --tab はありません。先に browser tab <id> で操作するタブを選ぶ（人の見ているタブは替わらない）', { sub }));
  if (sub === 'smoke') return cmdBrowserSmoke(positional, flags);
  if (['shot', 'history', 'console', 'storage', 'rule', 'conditions', 'bookmark', ...CONTROL_MEASURES, 'fill', 'mark', 'ai'].includes(sub)) return cmdBrowserTool(sub, positional, flags);
  if (sub === 'net' && (positional[1] === 'clear' || positional[1] === 'release')) {
    const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
    if (positional[1] === 'clear') await askApp(appInfo, { op: 'net-clear' });
    else {
      if (!positional[2]) fail(t('browser net release <id> [--fail]（id は browser net の一覧の「止め中」の行）'));
      await askApp(appInfo, { op: 'net-release', id: positional[2], fail: flagBool(flags, 'fail') });
    }
    return asJson ? json({ ok: true }) : out(t('済みました'));
  }
  if (sub === 'apps') {
    // 動いているアプリの一覧（--app に渡す pid と名前）。プロジェクトはそれぞれに聞く
    const apps = listRunningApps();
    const rows = await Promise.all(
      apps.map(async (a) => {
        const r = await callApp(a, { op: 'status' }, 5_000).catch(() => null);
        return { pid: a.pid, app: a.app, startedAt: a.startedAt, project: r?.ok && r.op === 'status' ? r.projectName : null };
      }),
    );
    if (asJson) return json({ apps: rows });
    if (rows.length === 0) return out(t('echo のアプリが動いていません'));
    for (const r of rows) out(`${r.pid}  ${r.app}  ${r.project ?? t('（プロジェクトを開いていない）')}  ${r.startedAt}`);
    return;
  }
  const appInfo = await pickApp(flagString(flags, 'project'), flagString(flags, 'app'));
  let ask: ControlAsk;
  if (sub === 'act') ask = { op: 'act', steps: readSteps(flags) };
  else if (sub === 'tab' || sub === 'close') {
    const id = positional[1];
    if (!id) fail(t('{cmd} <id> で、browser tabs の id（t12 など）を渡す', { cmd: `browser ${sub}` }));
    ask = { op: sub, id };
  } else if (sub === 'move') {
    const [id, to] = [positional[1], positional[2]];
    if (!id || !to) fail(t('browser move <id> <先の id | end> [--after] [--browser] で、browser tabs の id（t12 など）を渡す'));
    ask = { op: 'move', id, to: to === 'end' ? null : to, after: flagBool(flags, 'after'), browser: flagBool(flags, 'browser') };
  } else if (sub === 'open') {
    const url = positional[1];
    if (!url) fail(t('browser open <URL> [--common | --in <id> | --account <id>] で開く URL を渡す'));
    // 付けたのに値が無い・空（--account= や空の変数）は、指定なしとして見えているタブに開かずに断る
    const inTab = flagString(flags, 'in')?.trim(), account = flagString(flags, 'account')?.trim();
    if (('in' in flags && !inTab) || ('account' in flags && !account)) fail(t('browser open <URL> [--common | --in <id> | --account <id>] で開く URL を渡す'));
    ask = { op: 'open', url, common: flagBool(flags, 'common'), ...(inTab ? { in: inTab } : {}), ...(account ? { account } : {}) };
  } else if (sub === 'save-login') {
    const v = positional[1];
    if (v !== 'yes' && v !== 'no') fail(t('browser save-login yes|no で、「パスワードを保存しますか」に答える'));
    ask = { op: 'save-login', save: v === 'yes' };
  } else if (sub === 'passkeys') {
    if (positional[1] !== undefined && (positional[1] !== 'rm' || !positional[2])) fail(t('browser passkeys [rm <id>] で、パスキーの一覧を見る・消す'));
    ask = { op: 'passkeys', ...(positional[1] === 'rm' ? { rm: positional[2] } : {}) };
  } else if (sub === 'autologin') {
    const v = positional[1];
    if (v !== undefined && v !== 'on' && v !== 'off') fail(t('browser autologin [on|off] で、見えているタブのセッションの自動ログインを入れる・切る（無しは今の状態）'));
    ask = { op: 'autologin', ...(v ? { auto: v === 'on' } : {}) };
  } else if (sub === 'net') {
    const only = flagString(flags, 'only');
    if (only !== undefined && !NET_ONLY.includes(only)) fail(t('--only は {list} のどれか', { list: NET_ONLY.join(' / ') }));
    ask = { op: 'net', ...(positional[1] ? { id: positional[1] } : {}), ...(flagString(flags, 'tab') ? { tab: flagString(flags, 'tab') } : {}) };
  } else if (sub === 'totp') {
    const key = flagString(flags, 'key')?.trim();
    if ('key' in flags && !key) fail(t('browser totp [--key <id>] で、見えているタブのコードの欄に認証アプリのコードを打つ'));
    ask = { op: 'totp', ...(key ? { key } : {}) };
  } else ask = { op: sub as 'status' | 'read' | 'tabs' | 'login' };
  // 手を流す間は長くかかる（1 手 = 要素待ち 8 秒＋読み込み 15 秒まで。ログインは手順を流してからできたかを見立てるまで）
  const r = await callApp(appInfo, ask, ask.op === 'act' ? 60_000 + ask.steps.length * 30_000 : ask.op === 'login' ? 180_000 : 60_000);
  if (!r.ok) fail(r.error, 1);
  if (ask.op === 'open' && r.op === 'tabs') {
    const wrong = openLandedWrong(ask, r.tabs);
    if (wrong) fail(wrong, 1);
  }
  if (r.op === 'net') {
    const entries = netShown(r.entries, flags);
    if (asJson) return json({ entries });
    out(netOut(entries, r.tabs));
    return;
  }
  if (asJson) {
    json(r);
    if (r.op === 'act' && (r.stopped || r.results.some((x) => !x.ok))) process.exitCode = 1;
    if (r.op === 'login' && r.result.kind !== 'logged-in') process.exitCode = 1;
    if (r.op === 'totp' && r.result.kind !== 'typed') process.exitCode = 1;
    return;
  }
  if (r.op === 'status') {
    out(t('アプリ: {app}（pid {pid}）', { app: r.app, pid: appInfo.pid }));
    out(t('プロジェクト: {name}', { name: r.projectName ?? t('開いていません') }));
    out(r.browserOpen ? t('ブラウザ: {page}', { page: `${r.title ?? ''} ${r.url ?? ''}` }) : t('ブラウザ: {page}', { page: t('開いていません') }));
    if (r.savedLogin) out(t('保存したログイン: {site}（browser login で入れる）', { site: r.savedLogin }));
    if (r.totp?.length) out(t('認証アプリの鍵: {keys}（browser totp で打つ）', { keys: r.totp.map((k) => `${k.name} [${k.id}]`).join(', ') }));
    if (r.savePrompt) out(t('パスワードを保存するか聞いています: {site}（browser save-login yes|no で答える）', { site: r.savePrompt }));
    if (r.autoLogin === 'running') out(t('自動ログイン: 流しています'));
    else if (r.autoLogin === 'failed') out(t('自動ログイン: できませんでした（人がログインする）'));
    else if (r.autoLogin === 'handed') out(t('自動ログイン: 途中から人の手を待っています'));
    return;
  }
  if (r.op === 'autologin') {
    out(
      r.saved
        ? t('{session}: 覚えたログインで自動ログイン {state}', { session: r.session, state: r.auto ? t('入') : t('切') })
        : t('{session}: 覚えたログインはありません（人がログインすると覚える）', { session: r.session }),
    );
    return;
  }
  if (r.op === 'totp') {
    const x = r.result;
    if (x.kind === 'typed') out(t('✅ 認証アプリのコードを入れました（送信はしていません）'));
    else if (x.kind === 'choose') {
      out(t('⏸ このサイトの鍵が複数あります。--key で選んで頼み直す:'));
      for (const k of x.keys ?? []) out(`  ${k.id}  ${k.name}`);
    } else out(t('❌ 認証アプリのコードを入れられませんでした: {reason}', { reason: x.reason ?? '' }));
    if (r.page) {
      out('');
      out(t('# いまの画面'));
      out(pageOut(r.page));
    }
    if (x.kind !== 'typed') process.exitCode = 1;
    return;
  }
  if (r.op === 'login') {
    const x = r.result;
    out(
      x.kind === 'logged-in'
        ? t('✅ 保存したログインでログインしました')
        : x.kind === 'handed'
          ? t('⏸ 保存したログインを入れました。残りは人の手が要ります: {reason}', { reason: x.reason })
          : t('❌ 保存したログインを入れられませんでした: {reason}', { reason: x.reason }),
    );
    out('');
    out(t('# いまの画面'));
    out(pageOut(r.page));
    if (x.kind !== 'logged-in') process.exitCode = 1;
    return;
  }
  if (r.op === 'read') {
    out(pageOut(r.page));
    return;
  }
  if (r.op === 'save-login') {
    out(r.saved ? t('{site} のパスワードを保存しました', { site: r.site }) : t('{site} のパスワードは保存しませんでした', { site: r.site }));
    return;
  }
  if (r.op === 'passkeys') {
    if (r.removed) out(t('パスキー {id} を消しました', { id: r.removed }));
    if (r.passkeys.length === 0) out(t('パスキーはありません'));
    for (const k of r.passkeys) out(`${k.id}  ${k.rpId}  ${k.userName}  ${'common' in k.where ? t('共通') : k.where.account}`);
    return;
  }
  if (r.op === 'net-detail') {
    out(netDetailOut(r.detail));
    return;
  }
  if (r.op === 'tabs') {
    out(tabsOut(r.tabs));
    // 残した新しいアカウント（タブを全部閉じても残っている。人が左の欄の ＋ で開く）
    for (const k of r.kept ?? []) out(t('  -. [{session}@{device}] （タブなし。左の欄の ＋ で開く）', { session: k.session, device: k.device }));
    if (r.page) {
      out('');
      out(t('# いまの画面'));
      out(pageOut(r.page));
    }
    return;
  }
  if (r.op === 'act') {
    for (const x of r.results) out(x.ok ? `${x.n}. ✅ ${x.describe}${x.note ? t('（{note}）', { note: x.note }) : ''}` : `${x.n}. ❌ ${x.describe}: ${x.reason}`);
    if (r.stopped) out(t('人が止めました。ここで終わり'));
    out('');
    out(t('# いまの画面'));
    out(pageOut(r.page));
    if (r.stopped || r.results.some((x) => !x.ok)) process.exitCode = 1;
  }
}

async function cmdLogin(project: Project, flags: Record<string, string | true>): Promise<void> {
  const { id } = accountOf(project, flags);
  const label = accountLabelOf(project, id);
  const tty = Boolean(process.stdin.isTTY);
  const limitMs = Math.max(1, Number(flagString(flags, 'timeout') ?? 10) || 10) * 60_000;
  requireBaseUrl(project.readConfig());
  // ログインは echo のタブで受ける（echo の外にブラウザの窓を出さない）
  const link = await loginLink(project, id, flagString(flags, 'app'));
  process.stderr.write(t('echo のタブで「{label}」のログインを待っています。パスワード・二段階認証は echo のタブで入れてください。', { label }) + '\n');
  // ログインできたかはアプリがタブを見て決める。端末なら Enter でも保存を頼める
  let rl: import('node:readline').Interface | null = null;
  const lines: string[] = [];
  let wake: (() => void) | null = null;
  if (tty) {
    const readline = await import('node:readline');
    rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.on('line', (l) => {
      lines.push(l.trim());
      wake?.();
    });
    rl.on('close', () => {
      lines.push('q');
      wake?.();
    });
  }
  const ask = async (retry: boolean): Promise<'save' | 'cancel'> => {
    process.stderr.write(retry ? t('まだログイン画面が出ます。ログインし終えたら Enter（やめるなら q と Enter）: ') : t('ログインし終えたら Enter（やめるなら q と Enter）: '));
    while (lines.length === 0) await new Promise<void>((r) => (wake = r));
    return lines.shift() === 'q' ? 'cancel' : 'save';
  };
  try {
    const end = await waitForAppLogin(link, { limitMs, ...(tty ? { ask } : {}) });
    if (tty) process.stderr.write('\n');
    const saved = end === 'saved';
    if (flagBool(flags, 'json')) return json({ account: id, saved });
    if (end === 'timeout') fail(t('{n} 分のうちにログインできませんでした', { n: Math.round(limitMs / 60_000) }), 1);
    if (end === 'gone') fail(t('ログインのタブが閉じられたので、ログインを保存しませんでした'), 1);
    if (!saved) fail(t('ログインを保存しませんでした'), 1);
    out(t('「{label}」のログインを保存しました。run・look はこの状態から始まります', { label }));
  } finally {
    rl?.close();
  }
}

/** ログインのタブを貸すアプリにつなぐ。保存先がずれないよう、同じ userData のアプリにだけ頼む。無ければ案内して終わる */
async function loginLink(project: Project, account: string, explicitApp: string | undefined): Promise<ControlLink> {
  const running = listRunningApps();
  const explicit = explicitApp && explicitApp !== 'any' ? findApp(running, explicitApp) : undefined;
  if (explicitApp && explicitApp !== 'any' && !explicit) fail(t('アプリ "{app}" は動いていません', { app: explicitApp }), 1);
  const apps = appsSharingUserData(explicit ? [explicit] : running, appUserDataDir(), Boolean(process.env.GNOSIS_ECHO_USER_DATA));
  if (apps.length === 0) fail(t('echo のアプリが動いていません。ログインは echo のタブでします。アプリを開いてから、もう一度実行してください'), 1);
  let refused = '';
  for (const app of apps) {
    try {
      return await linkApp(app, { op: 'login-link', projectRoot: project.root, account }, 60_000);
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
  }
  fail(t('echo のアプリでログインのタブを開けませんでした: {error}', { error: refused }), 1);
}

/** 最後の取得が 5 分より前（か失敗したまま）なら、短い時間だけ取りに行く。エージェントが何度も呼ぶ status を長く止めない */
async function fetchIfStale(root: string): Promise<FetchOutcome | undefined> {
  const last = await lastFetch(root);
  if (last.at && Date.now() - Date.parse(last.at) < 5 * 60_000) return undefined;
  return (await fetchForCatchUp(root, { timeoutMs: 15_000 })) ?? undefined;
}

/**
 * 同じ作業フォルダを開いているアプリが、テストを流している・確認項目を組み立てている間の断り文（なければ null）。
 * ファイルを入れ替える git の操作の前に聞く。アプリが動いていない・別のテスト先を開いている・答えない（古いアプリ含む）ときは今までどおり
 */
async function appFileSwapRefusal(root: string): Promise<string | null> {
  // 追いつく・切り替えはリポジトリ全体のファイルを入れ替えるので、同じ作業フォルダ（git のルート）を開いているアプリなら、テスト先が違っても断る
  const top = (p: string) => {
    let real = p;
    try {
      real = fs.realpathSync(p);
    } catch {
      // 消えたフォルダならそのまま比べる
    }
    try {
      const r = spawnSync('git', ['-C', real, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
      return r.status === 0 && r.stdout.trim() ? fs.realpathSync(r.stdout.trim()) : real;
    } catch {
      return real;
    }
  };
  const mine = top(root);
  for (const a of listRunningApps()) {
    const st = await callApp(a, { op: 'status' }, 5_000).catch(() => null);
    if (st?.ok && st.op === 'status' && st.projectRoot && top(st.projectRoot) === mine) {
      const refusal = fileSwapRefusal(st.busy);
      if (refusal) return refusal;
    }
  }
  return null;
}

/** 1 ファイルの差分を unified diff の形で出す（画面の差分と同じ中身） */
function printFileDiff(d: FileDiff): void {
  out(`--- ${d.origPath ?? d.path}`);
  out(`+++ ${d.path}`);
  if (d.binary) return out(t('（バイナリ）'));
  for (const h of d.hunks) {
    out(h.header);
    for (const l of h.lines) out(`${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.text}`);
  }
}

/** 画面の git の欄にある操作（差分・ステージ・取得・stash・途中の中止など）。扱ったら true */
async function gitMore(project: Project, sub: string, positional: string[], flags: Record<string, string | true>): Promise<boolean> {
  const asJson = flagBool(flags, 'json');
  const root = project.root;
  // 渡すパスはほかの git の小コマンドと同じくプロジェクトのフォルダからの相対。core はリポジトリのルートからの相対で受けるので直す
  const top = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout?.trim();
  const toRepo = (p: string) => (top ? path.relative(fs.realpathSync(top), path.resolve(fs.realpathSync(root), p)) || '.' : p);
  const paths = positional.slice(1).map(toRepo);
  const context = flagString(flags, 'context') ? Number(flagString(flags, 'context')) : undefined;
  const done = (r: { output: string }, msg: string) => (asJson ? json({ ok: true, output: r.output }) : out(r.output.trim() || msg));
  // ファイルを入れ替える操作は、同じ作業フォルダのアプリがテストを流している・組み立てている間は断る（画面と同じ）
  const guard = async (): Promise<boolean> => {
    const busy = await appFileSwapRefusal(root);
    if (!busy) return true;
    process.exitCode = 1;
    if (asJson) json({ ok: false, reason: 'busy', message: busy });
    else out(busy);
    return false;
  };
  if (sub === 'diff') {
    if (paths.length === 0) fail(t('差分を見るファイルを渡してください'));
    const diffs = [];
    for (const f of paths) diffs.push(await gitDiffFile(root, f, { staged: flagBool(flags, 'staged'), context }));
    if (asJson) json(diffs);
    else diffs.forEach(printFileDiff);
    return true;
  }
  if (sub === 'show') {
    const sha = positional[1];
    if (!sha) fail(t('コミットの sha を渡してください'));
    const file = positional[2];
    if (file) {
      const d = await gitCommitFileDiff(root, sha, toRepo(file), { context });
      if (asJson) json(d);
      else printFileDiff(d);
      return true;
    }
    const c = await gitShowCommit(root, sha);
    if (asJson) {
      json(c);
      return true;
    }
    out(`${c.short} ${c.date.slice(0, 10)} ${c.author}: ${c.subject}`);
    if (c.body) out(c.body);
    for (const f of c.files) out(`  ${f.kind} ${f.origPath ? `${f.origPath} → ` : ''}${f.path}`);
    return true;
  }
  if (sub === 'stage' || sub === 'unstage' || sub === 'discard') {
    if (paths.length === 0) fail(t('対象のファイルを渡してください'));
    if (sub === 'stage') await gitStage(root, paths);
    else if (sub === 'unstage') await gitUnstage(root, paths);
    else {
      // 取り返しがつかないので、画面の確認の代わりに --yes を求める
      if (!flagBool(flags, 'yes')) fail(t('未コミットの変更を捨てます。取り消せないので --yes を付けてください'));
      if (!(await guard())) return true;
      await gitDiscard(root, paths);
    }
    const msg = { stage: t('ステージしました（{n} 件）', { n: paths.length }), unstage: t('ステージから外しました（{n} 件）', { n: paths.length }), discard: t('変更を捨てました（{n} 件）', { n: paths.length }) }[sub];
    if (asJson) json({ ok: true, paths });
    else out(msg);
    return true;
  }
  if (sub === 'undo') {
    done(await gitUndoCommit(root), t('直前のコミットを取り消しました（変更はステージに戻しました）'));
    return true;
  }
  if (sub === 'fetch') {
    done(await gitFetch(root), t('リモートの最新を取得しました'));
    return true;
  }
  const swaps: Record<string, () => Promise<{ output: string }>> = {
    pull: () => gitPull(root, { rebase: flagBool(flags, 'rebase') }),
    sync: () => gitSync(root),
    abort: () => gitAbort(root),
    continue: () => gitContinue(root),
    stash: () => (positional[1] === 'pop' ? gitStashPop(root) : gitStash(root, positional.slice(1).join(' ') || undefined)),
  };
  const run = swaps[sub];
  if (!run) return false;
  if (!(await guard())) return true;
  done(await run(), t('{cmd} が終わりました', { cmd: `git ${sub}${sub === 'stash' && positional[1] === 'pop' ? ' pop' : ''}` }));
  return true;
}

async function cmdGit(project: Project, positional: string[], flags: Record<string, string | true>, argv: string[]): Promise<void> {
  const sub = positional[0] ?? 'status';
  const asJson = flagBool(flags, 'json');
  try {
    if (sub === 'status') {
      // 共有のブランチより遅れていないか（#989）。最後の取得が古ければ短い時間だけ取りに行く。CI と --no-fetch では行かない。
      // 取得してから両方を読む（従来の behind と catchUp を同じ時点にそろえる）
      const fetched = flagBool(flags, 'no-fetch') || process.env.CI ? undefined : await fetchIfStale(project.root);
      const s = await projectGitStatus(project.root);
      if (!s) return asJson ? json(s) : out(describeProjectGit(s));
      const state = await catchUpState(project.root, { fetch: fetched });
      if (asJson) return json({ ...s, catchUp: state });
      out(describeProjectGit(s));
      const behind = describeCatchUp(state);
      if (behind) out(behind);
      return;
    }
    if (sub === 'catch-up') {
      const busy = await appFileSwapRefusal(project.root);
      if (busy) {
        process.exitCode = 1;
        return asJson ? json({ ok: false, reason: 'busy', message: busy, overlaps: [], target: null }) : out(busy);
      }
      const r = await catchUp(project.root, { fetch: !flagBool(flags, 'no-fetch'), fetchTimeoutMs: 60_000, beforeSwap: () => appFileSwapRefusal(project.root) });
      // 早送りできない（理由つき）も git の失敗も 1。どちらかは --json の ok と reason で見分ける
      if (!r.ok) process.exitCode = 1;
      if (asJson) return json(r);
      // 取得できなかったときは、前に取得した相手の版と比べた結果だと分かるようにする（最新を確かめたように見せない）
      if (r.fetch && r.fetch.ok === false) out(t('取得できませんでした（{message}）。前に取得した版と比べています', { message: r.fetch.failure?.message ?? '' }));
      if (r.ok) {
        if (r.state === 'up-to-date') return out(t('{target} に追いついています', { target: r.target ?? '' }));
        return out(t('{target} に追いつきました（{n} コミット、テスト 追加 {a}・変更 {c}・削除 {d}）', { target: r.target ?? '', n: r.behind, a: r.tests.added.length, c: r.tests.changed.length, d: r.tests.removed.length }));
      }
      out(t('追いつけませんでした: {reason}', { reason: r.message }));
      for (const f of r.overlaps) out(`  ${f}`);
      return;
    }
    if (sub === 'log') {
      const log = await gitLog(project.root, { limit: Number(flagString(flags, 'limit') ?? 20) || 20, onlyProject: true });
      if (asJson) return json(log);
      if (log.length === 0) return out(t('コミットはまだありません'));
      for (const c of log) out(`${c.short} ${c.date.slice(0, 10)} ${c.author}: ${c.subject}${c.refs ? t('（{refs}）', { refs: c.refs }) : ''}`);
      return;
    }
    if (sub === 'branch') {
      const name = positional[1];
      if (!name) {
        const list = await gitBranches(project.root);
        if (asJson) return json(list);
        for (const b of list) out(`${b.current ? '* ' : '  '}${b.name}${b.remote ? t('（リモート）') : ''}`);
        return;
      }
      // echo はブランチを切り替えない（追うブランチは 1 本。マージ前のブランチは PR の確認で試す）。新しく切るだけ
      if (!flagBool(flags, 'create')) fail(t('echo はブランチを切り替えません。新しく切るときは --create を付ける'));
      await gitCreateBranch(project.root, name);
      return asJson ? json({ branch: name }) : out(t('いまのブランチは {name}', { name }));
    }
    if (sub === 'commit') {
      const message = flagString(flags, 'message');
      if (!message) fail(t('--message でコミットのメッセージを渡してください'));
      const r = await gitCommitProject(project.root, message, positional.slice(1));
      return asJson ? json({ commit: r.commit, files: r.files }) : out(t('コミットしました（{commit}、{n} 件のファイル）', { commit: r.commit, n: r.files }));
    }
    if (sub === 'push') {
      const r = await gitPushWithPr(project.root);
      if (asJson) return json({ branch: r.branch, pullRequestUrl: r.url });
      out(t('{branch} を push しました', { branch: r.branch }));
      out(r.url ? t('PR/MR を作る画面: {url}', { url: r.url }) : t('PR/MR を作る画面の URL は分かりませんでした（リモートのサイトで作ってください）'));
      return;
    }
    if (sub === 'pr') {
      const title = flagString(flags, 'title');
      if (!title) fail(t('--title で PR の題を渡してください'));
      const r = await gitOpenPullRequest(project.root, { title, body: flagString(flags, 'body') ?? '', draft: flagBool(flags, 'draft') });
      if (r.state === 'manual') process.exitCode = 1;
      if (asJson) return json({ branch: r.branch, state: r.state, url: r.url, ...(r.reason ? { reason: r.reason } : {}) });
      if (r.state === 'manual') {
        out(t('PR/MR を作れませんでした: {reason}', { reason: r.reason ?? '' }));
        if (r.url) out(t('PR/MR を作る画面: {url}', { url: r.url }));
        return;
      }
      out(`${r.state === 'created' ? t('PR/MR を作りました') : t('PR/MR は既にあります')}: ${r.url}`);
      return;
    }
    if (sub === 'issue') {
      // リモートの無いテスト先の出す先を選ぶ（覚えるので、次からは要らない）。--title が無ければ選ぶだけ
      const repo = flagString(flags, 'repo');
      if (repo) {
        const chosen = await chooseIssueRepo(project.root, repo);
        if (!flagBool(flags, 'options') && !flagString(flags, 'title')) return asJson ? json({ repo: chosen }) : out(t('Issue を出すリポジトリ: {repo}', { repo: chosen }));
      }
      if (flagBool(flags, 'options')) {
        const o = await gitIssueOptions(project.root);
        if (asJson) return json(o);
        if (!o) fail(t('担当者・ラベルの候補を読めません（リモートのログインが無いか、GitHub・GitLab 以外です）'), 1);
        const row = (what: string, names: string[]) => out(`${what}: ${names.join(', ') || t('なし')}`);
        row(t('担当者'), o.assignees.map((x) => (x.name ? `${x.login} (${x.name})` : x.login)));
        row(t('ラベル'), o.labels.map((x) => x.name));
        row(t('マイルストーン'), o.milestones.map((x) => x.title));
        row(t('種類'), o.types);
        return;
      }
      const title = flagString(flags, 'title');
      if (!title) fail(t('--title で Issue の題を渡してください'));
      const fields = { assignees: flagList(argv, 'assignee'), labels: flagList(argv, 'label'), milestone: flagString(flags, 'milestone'), type: flagString(flags, 'type') };
      const r = await gitCreateIssue(project.root, { title, body: flagString(flags, 'body') ?? '', fields });
      if (r.state === 'manual') process.exitCode = 1;
      if (asJson) return json({ state: r.state, url: r.url, ...(r.number ? { number: r.number } : {}), ...(r.reason ? { reason: r.reason } : {}), ...(r.masked ? { masked: r.masked } : {}), ...(r.dropped ? { dropped: r.dropped } : {}), ...(r.fullBody ? { bodyCut: true } : {}) });
      if (r.state === 'manual') {
        out(t('Issue を作れませんでした: {reason}', { reason: r.reason ?? '' }));
        if (r.url) out(t('Issue を作る画面: {url}', { url: r.url }));
        if (r.fullBody) out(t('本文は長いので、作る画面では一部を省きました'));
        return;
      }
      out(`${t('Issue を作りました')}: ${r.url}`);
      if (r.dropped) out(t('付けられませんでした: {list}', { list: r.dropped.join(', ') }));
      return;
    }
    if (await gitMore(project, sub, positional, flags)) return;
  } catch (e) {
    if (e instanceof GitError) fail(e.message, 1);
    throw e;
  }
  fail(t('{cmd} はありません（{list}）', { cmd: `git ${sub}`, list: 'status / catch-up / log / show / diff / stage / unstage / discard / undo / fetch / pull / sync / stash / abort / continue / branch / commit / push / pr / issue' }));
}

// ---- main ---------------------------------------------------------------
async function main(argv: string[]): Promise<void> {
  const { command, positional, flags } = parseArgv(argv);

  if (!command || flagBool(flags, 'help') || command === 'help') {
    const topic = command === 'help' ? positional[0] : undefined;
    const part = topic === undefined ? HELP : helpFor(topic);
    if (part === null) fail(t('未知のコマンド: {command}', { command: topic! }));
    out(part);
    return;
  }
  if (command === 'schema') {
    if (flagBool(flags, 'inbox')) { json(inboxJsonSchema()); return; }
    // --test: テスト（tests/<id>.yaml、操作と確認の DAG）の書き方
    if (flagBool(flags, 'test')) {
      if (flagBool(flags, 'json')) json(testGraphJsonSchema());
      else out(TEST_REFERENCE);
      return;
    }
    if (flagBool(flags, 'json')) json(stepJsonSchema());
    else out(STEP_REFERENCE);
    return;
  }
  // ブラウザのタブを触るもの（browser・mcp）は、アプリへの頼みに名乗りを添える（#1438。操作先のタブ・左の欄の「CLI-名前」を分ける）
  if (command === 'browser' || command === 'mcp') {
    currentCaller = resolveCaller(flags);
    setControlCaller(currentCaller);
  }
  if (command === 'mcp') {
    // 標準入出力で話す MCP サーバー。stdout は JSON-RPC だけにする（ほかの出力を混ぜない）
    await serveMcp({ app: flagString(flags, 'app'), version: '1', near: () => projectRootNear(flagString(flags, 'project')) });
    return;
  }
  if (command === 'agent-context') {
    json(buildAgentContext());
    return;
  }
  if (command === 'browser') {
    await cmdBrowser(positional, flags);
    return;
  }
  if (command === 'mobile') {
    cmdMobile(positional, flags);
    return;
  }
  if (command === 'app') {
    await cmdApp(positional, flags, argv);
    return;
  }
  if (command === 'agent') {
    await cmdAgent(positional, flags);
    return;
  }
  if (command === 'review') {
    await cmdReview(positional, flags);
    return;
  }
  if (command === 'code-review') {
    const { codeReview } = await import('@gnosis-echo/code-review/cli');
    await codeReview(argv.slice(1));
    return;
  }
  if (command === 'changes') {
    await cmdChanges(positional, flags);
    return;
  }
  if (command === 'accept-terms') {
    cmdAcceptTerms(flags);
    return;
  }
  if (command === 'init') {
    cmdInit(positional, flags);
    return;
  }
  // 検証対象に触るコマンドは、利用規約への同意と宣誓が要る（アプリの初回起動か accept-terms）
  if (['run', 'login', 'look'].includes(command) || (command === 'model' && positional[0] === 'import') || (command === 'watch' && positional[0] === 'run')) {
    requireTerms();
  }
  if (command === 'secret') {
    cmdSecret(positional, flags);
    return;
  }
  if (command === 'net') {
    await cmdNet(positional, flags);
    return;
  }
  if (command === 'watch') {
    await cmdWatch(positional, flags, argv, { out, json, fail });
    return;
  }
  if (command === 'ci') {
    await cmdCi(positional, flags, { out, json, fail, userData: appUserDataDir() });
    return;
  }
  if (command === 'connect') {
    await cmdConnect(positional, flags);
    return;
  }

  // git は形式を問わない（衝突した project.yaml を直す・新しい版を取り込むのに使う）
  const project = command === 'git' ? findProject(flagString(flags, 'project')) : resolveProject(flagString(flags, 'project'));
  switch (command) {
    case 'list':
      cmdList(project, flags);
      return;
    case 'test':
      await cmdTest(project, argv, positional, flags);
      return;
    case 'model':
      await cmdModel(project, positional, flags);
      return;
    case 'run':
      await cmdRun(project, argv, flags);
      return;
    case 'runs':
      if (positional[0] === 'stats') cmdRunsStats(project, flags);
      else if (positional[0] !== undefined) fail(t('runs の後ろに書けるのは stats だけです: {sub}', { sub: positional[0] }));
      else cmdRuns(project, flags);
      return;
    case 'show':
      cmdShow(project, flags);
      return;
    case 'diagnose':
      await cmdDiagnose(project, flags);
      return;
    case 'accounts':
      cmdAccounts(project, positional, flags);
      return;
    case 'inbox':
      await cmdInbox(project, positional, flags);
      return;
    case 'results':
      await cmdResults(project, positional, flags);
      return;
    case 'files':
      await cmdFiles(project, positional, flags);
      return;
    case 'ref':
      await cmdRef(project, positional, flags);
      return;
    case 'notes':
      cmdNotes(project, positional, flags);
      return;
    case 'checks':
      // テスト ↔ 画面の対応だけ（判定の ls / mark / marks は 2026-11-09 に検証表と一緒にやめた）
      await cmdCheckScreens(project, positional, flags);
      return;
    case 'look':
      await cmdLook(project, flags);
      return;
    case 'login':
      await cmdLogin(project, flags);
      return;
    case 'git':
      await cmdGit(project, positional, flags, argv);
      return;
    default:
      fail(`${t('未知のコマンド: {command}', { command })}\n\n${HELP}`);
  }
}

function start(): void {
  // 利用状況はコマンドの種類だけ。待たせない（届かなくても CLI の動きは変えない）
  const usage = reportCliUsage(process.argv.slice(2));

  main(process.argv.slice(2)).then(() => usage).catch((e: unknown) => {
    process.stderr.write(t('エラー: {message}', { message: e instanceof Error ? e.message : String(e) }) + '\n');
    process.exit(2);
  });
}

// mac のふつうの node からは、入っているアプリ本体で動かし直す（キーチェーンの確認が node の更新のたびに出ないように）
const appRuntime = currentAppRuntime();
if (appRuntime) void relaunchIn(appRuntime).then((started) => started || start());
else start();
