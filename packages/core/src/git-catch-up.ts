/**
 * 開いたテスト先が共有のブランチより遅れていないかを見て、早送りで追いつく（#989）。
 *
 * 比べる相手は echo が追うブランチ（project.yaml の trackBranch。無ければリモートの既定ブランチ `origin/main`）。
 * 手元が別のブランチにいるときは知らせるだけで何もしない（echo はブランチを切り替えない）。どちらも分からなければ追跡しているブランチ。
 * 追いつくのは早送りだけ。手元にも新しいコミットがある・マージの途中・手元の変更と重なるときは、何もせず理由を返す。
 *
 * 裏で何度も動くので、git には守りを付ける: リポジトリの設定が手元のプログラムを動かす入口（フック・fsmonitor・
 * サブモジュールの再帰）を切り、認証は聞き返さずに失敗させる（端末・askpass・SSH のパスフレーズ・GCM の窓）。
 * パスはリポジトリのルートからの相対（`/` 区切り）。画面・CLI・AI に絶対パスや URL の認証情報を出さない。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import YAML from 'yaml';
import { parseStatusV2, redactCredentials } from './git-sync';
import { t } from './i18n';

const execFileP = promisify(execFile);

/** リポジトリの設定から手元のプログラムが動く入口を切る（#826 の守りと同じ考え方） */
export const GIT_GUARD = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'submodule.recurse=false',
  '-c', 'fetch.recurseSubmodules=false',
  '-c', 'diff.external=',
  '-c', 'merge.autoStash=false',
];

/**
 * SSH は聞き返さない（BatchMode）。利用者が決めた ssh のコマンド（GIT_SSH_COMMAND、無ければ git の core.sshCommand）を
 * 保ったまま足す（専用の鍵や中継の指定を消さない）
 */
export function batchSshCommand(configured: string | null): string {
  const base = process.env.GIT_SSH_COMMAND?.trim() || configured?.trim() || 'ssh';
  // ssh は同じ指定が何度あっても最初のものを使うので、元の BatchMode の指定（no も）を外してから yes を足す
  const without = base.replace(/\s+-o\s*["']?BatchMode\s*[= ]\s*\w+["']?/gi, '').trim();
  return `${without} -o BatchMode=yes`;
}

/**
 * 認証で止まらない環境。端末・askpass・SSH のパスフレーズ・Windows の Git Credential Manager の窓を出さない。
 * sshCommand: そのリポジトリの core.sshCommand（呼び出し側が読む）
 */
export function guardedGitEnv(sshCommand: string | null = null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    GIT_EXTERNAL_DIFF: '',
  };
  // GIT_SSH（プログラムの指定）を使っている人の設定は変えない
  if (!process.env.GIT_SSH) env.GIT_SSH_COMMAND = batchSshCommand(sshCommand);
  return env;
}

type Run = { stdout: string; stderr: string; code: number; killed: boolean };

async function run(cwd: string, args: string[], timeout = 15_000, sshCommand: string | null = null): Promise<Run> {
  try {
    const { stdout, stderr } = await execFileP('git', [...GIT_GUARD, '-C', cwd, ...args], { timeout, env: guardedGitEnv(sshCommand), maxBuffer: 64 * 1024 * 1024 });
    return { stdout, stderr, code: 0, killed: false };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; code?: unknown; killed?: boolean; message?: string };
    return {
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? (err.message ?? String(e)),
      code: typeof err.code === 'number' ? err.code : -1,
      killed: Boolean(err.killed),
    };
  }
}

async function out(cwd: string, args: string[]): Promise<string | null> {
  const r = await run(cwd, args);
  return r.code === 0 ? r.stdout.trim() : null;
}

// ---- 取得（fetch） ----

/** 取得の失敗の種類。機械が読む値（文は message） */
export type FetchFailureKind = 'auth' | 'network' | 'not-found' | 'timeout' | 'no-remote' | 'other';

export type FetchFailure = {
  kind: FetchFailureKind;
  /** 人が読む短い理由（種類ごとに決まった文。相手のサーバーが返した文は入れない） */
  message: string;
  /** git の出力の 1 行目（認証情報を伏せ、手元のパスを消したもの）。kind が other のときだけ */
  detail?: string;
};

export type FetchOutcome = {
  /** 取得できたか。ロックが重なってできなかったときは null（失敗として見せない。次の回に回す） */
  ok: boolean | null;
  at: string;
  remote: string | null;
  failure?: FetchFailure;
};

const FAILURE_TEXT: Record<FetchFailureKind, () => string> = {
  auth: () => t('認証で取得できませんでした'),
  network: () => t('つながらず取得できませんでした'),
  'not-found': () => t('リモートが見つかりませんでした'),
  timeout: () => t('時間内に取得できませんでした'),
  'no-remote': () => t('リモートがありません'),
  other: () => t('取得できませんでした'),
};

export function fetchFailure(kind: FetchFailureKind, detail?: string): FetchFailure {
  return { kind, message: FAILURE_TEXT[kind](), ...(kind === 'other' && detail ? { detail } : {}) };
}

/** git の出力から失敗の種類を決める（順番が大事: 認証 → 見つからない → つながらない） */
export function classifyFetchError(text: string): FetchFailureKind {
  if (/Authentication failed|Permission denied|could not read (Username|Password)|terminal prompts disabled|Host key verification failed|returned error: 40[13]|HTTP 40[13]|access denied|invalid credentials|Bad credentials|publickey/i.test(text)) return 'auth';
  if (/Repository not found|does not appear to be a git repository|returned error: 404|HTTP 404|not found/i.test(text)) return 'not-found';
  if (/Could not resolve host|Connection refused|Connection timed out|Operation timed out|Network is unreachable|Failed to connect|Connection reset|Could not read from remote|unable to access|SSL|proxy/i.test(text)) return 'network';
  return 'other';
}

const LOCKED = /\.lock'?: File exists|Unable to create '[^']*\.lock'|cannot lock ref|another git process/i;

function cleanDetail(text: string, root: string): string {
  const line = redactCredentials(text).split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return line.split(root).join('.').replace(/^(fatal|error): /i, '').slice(0, 200);
}

/** 比べる相手のリモート（追跡しているブランチのリモート、無ければ origin、無ければ最初のもの） */
async function targetRemote(root: string, upstream: string | null): Promise<string | null> {
  const remotes = (await out(root, ['remote']))?.split(/\r?\n/).filter(Boolean) ?? [];
  if (upstream) {
    const named = remotes.filter((r) => upstream.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
    if (named) return named;
  }
  if (remotes.includes('origin')) return 'origin';
  return remotes[0] ?? null;
}

async function repoRoot(projectRoot: string): Promise<string | null> {
  const r = await out(projectRoot, ['rev-parse', '--show-toplevel']);
  return r ? path.resolve(r) : null;
}

/**
 * 比べる相手のリモートを守りつきで取得する。失敗は投げずに種類で返す。
 * ロックが重なった（アプリと CLI・人の git が同時に動いた）ときは 1 回だけ待って試し直し、それでも駄目なら ok: null。
 */
export async function fetchForCatchUp(projectRoot: string, opts: { timeoutMs?: number } = {}): Promise<FetchOutcome | null> {
  const root = await repoRoot(projectRoot);
  if (!root) return null;
  const upstream = await out(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const remote = await targetRemote(root, upstream);
  const at = () => new Date().toISOString();
  if (!remote) return { ok: false, at: at(), remote: null, failure: fetchFailure('no-remote') };
  const timeout = opts.timeoutMs ?? 90_000;
  const ssh = await out(root, ['config', '--get', 'core.sshCommand']);
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await run(root, ['fetch', '--prune', '--quiet', remote], timeout, ssh);
    if (r.code === 0) return { ok: true, at: at(), remote };
    if (r.killed) return { ok: false, at: at(), remote, failure: fetchFailure('timeout') };
    const text = `${r.stderr}\n${r.stdout}`;
    if (LOCKED.test(text)) {
      if (attempt === 0) {
        await new Promise((res) => setTimeout(res, 1500));
        continue;
      }
      return { ok: null, at: at(), remote };
    }
    const kind = classifyFetchError(text);
    return { ok: false, at: at(), remote, failure: fetchFailure(kind, cleanDetail(text, root)) };
  }
  return { ok: null, at: at(), remote };
}

async function fetchHeadPath(root: string): Promise<string | null> {
  return out(root, ['rev-parse', '--path-format=absolute', '--git-path', 'FETCH_HEAD']);
}

/**
 * 最後に取得できた時刻。FETCH_HEAD は取得に失敗すると空になる（時刻は進む）ので、中身があるときだけ時刻を使う。
 * 空なら「直前の取得は失敗した」（lastFailed）。一度も取得していなければ両方 null/false。
 */
export async function lastFetch(projectRoot: string): Promise<{ at: string | null; lastFailed: boolean }> {
  const root = await repoRoot(projectRoot);
  if (!root) return { at: null, lastFailed: false };
  const file = await fetchHeadPath(root);
  if (!file) return { at: null, lastFailed: false };
  try {
    const st = fs.statSync(file);
    if (st.size === 0) return { at: null, lastFailed: true };
    return { at: st.mtime.toISOString(), lastFailed: false };
  } catch {
    return { at: null, lastFailed: false };
  }
}

// ---- 状態 ----

/** 早送りできない理由。機械が読む値（文は message） */
export type CatchUpBlock = 'in-progress' | 'detached' | 'diverged' | 'overlap' | 'no-commits' | 'other-branch';

export type CatchUpState = {
  /** 比べる相手（`origin/develop`）。リモートも既定ブランチも分からなければ null（何も出さない） */
  target: string | null;
  /** tracked: project.yaml の trackBranch / default: リモートの既定ブランチ / upstream: どちらも分からないので追跡しているブランチ */
  against: 'tracked' | 'default' | 'upstream' | null;
  /** 今のブランチ（detached は null） */
  branch: string | null;
  /** 今のコミットと比べる相手のコミット（完全な sha） */
  head: string | null;
  targetHead: string | null;
  behind: number;
  ahead: number;
  /** 追いつくと変わるテスト（テスト先の tests/*.yaml）。パスはテスト先のフォルダからの相対 */
  tests: { added: string[]; changed: string[]; removed: string[] };
  /** 追いつくと project.yaml が変わるか（秘密の送り先・端末などの設定が変わりうる） */
  projectYamlChanged: boolean;
  /** 取り込む側で変わるファイルの数（リポジトリ全体） */
  files: number;
  /** 最後に取得できた時刻（分からなければ null） */
  fetchedAt: string | null;
  /** 直近の取得の失敗。null は失敗していない（か分からない） */
  fetchFailure: FetchFailure | null;
  /** 早送りで追いつけるか（behind > 0 で、止める理由が無い） */
  canFastForward: boolean;
  block: CatchUpBlock | null;
  /** 止める理由の文 */
  blockMessage: string | null;
  /** 手元の変更と重なるファイル（リポジトリのルートからの相対） */
  overlaps: string[];
};

type Local = { inProgress: boolean; detached: boolean; head: string | null; upstream: string | null; branch: string | null; changed: Set<string> };

async function readLocal(root: string): Promise<Local | null> {
  const r = await run(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=all']);
  if (r.code !== 0) return null;
  const s = parseStatusV2(r.stdout);
  const changed = new Set<string>();
  for (const c of [...s.staged, ...s.unstaged, ...s.conflicts]) {
    changed.add(c.path);
    if (c.origPath) changed.add(c.origPath);
  }
  const gitDir = await out(root, ['rev-parse', '--absolute-git-dir']);
  const inProgress = Boolean(
    gitDir && ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((f) => fs.existsSync(path.join(gitDir, f))),
  );
  const head = await out(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  return { inProgress: inProgress || s.conflicts.length > 0, detached: s.branch === null, head, upstream: s.upstream, branch: s.branch, changed };
}

/** project.yaml の trackBranch（読めない・無ければ null）。壊れた設定でも遅れの表示は止めない */
export function trackBranchSetting(projectRoot: string): string | null {
  try {
    const doc = YAML.parse(fs.readFileSync(path.join(projectRoot, 'project.yaml'), 'utf8')) as { trackBranch?: unknown } | null;
    const v = typeof doc?.trackBranch === 'string' ? doc.trackBranch.trim() : '';
    return v && !v.startsWith('-') && !/[\s~^:?*[\\]/.test(v) ? v : null;
  } catch {
    return null;
  }
}

async function resolveTarget(root: string, local: Pick<Local, 'upstream'>, track: string | null): Promise<{ target: string; against: 'tracked' | 'default' | 'upstream' } | null> {
  const remote = await targetRemote(root, null);
  if (remote && track) return { target: `${remote}/${track}`, against: 'tracked' };
  const def = remote ? await out(root, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]) : null;
  if (def) return { target: def, against: 'default' };
  // origin/HEAD が無い（clone でなく remote add した）ときは、既定ブランチを名前から推しはからない
  // （既定が develop で main も残っているリポジトリで、違うブランチと比べて取り込んでしまう）。追跡しているブランチと比べる
  if (local.upstream) return { target: local.upstream, against: 'upstream' };
  return null;
}

/**
 * 手元の先頭と、echo が追うブランチの先頭だけを読む（開いていないテスト先を見張る #1688）。git status も差分も読まないので、
 * 大きいリポジトリを何度見ても軽い。repo は git の本体（同じリポジトリの取得を 1 回にまとめる鍵）。git 管理外は null
 */
export async function catchUpTips(projectRoot: string): Promise<{ repo: string; branch: string | null; head: string | null; target: string | null; targetHead: string | null } | null> {
  const root = await repoRoot(projectRoot);
  const repo = root && (await out(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  if (!root || !repo) return null;
  const branch = await out(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const upstream = await out(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const found = await resolveTarget(root, { upstream }, trackBranchSetting(projectRoot));
  const tip = (ref: string) => out(root, ['rev-parse', '--verify', '-q', '--end-of-options', `${ref}^{commit}`]);
  return { repo, branch, head: await tip('HEAD'), target: found?.target ?? null, targetHead: found ? await tip(`refs/remotes/${found.target}`) : null };
}

/** 比べる相手のブランチ名（`origin/develop` → `develop`） */
function branchOfTarget(target: string, remotes: string[]): string {
  const r = remotes.find((x) => target.startsWith(`${x}/`));
  return r ? target.slice(r.length + 1) : target.slice(target.indexOf('/') + 1);
}

type Diff = { status: string; path: string }[];
const diffCache = new Map<string, Diff>();

/** 今の版 → 取り込む版で変わるファイル（名前変更は削除＋追加として数える） */
async function changedFiles(root: string, from: string, to: string): Promise<Diff> {
  const key = `${root}\0${from}\0${to}`;
  const hit = diffCache.get(key);
  if (hit) return hit;
  const r = await run(root, ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', from, to], 60_000);
  if (r.code !== 0) return [];
  const parts = r.stdout.split('\0');
  const list: Diff = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) list.push({ status: parts[i][0], path: parts[i + 1] });
  if (diffCache.size > 20) diffCache.clear();
  diffCache.set(key, list);
  return list;
}

const BLOCK_TEXT: Record<CatchUpBlock, () => string> = {
  'in-progress': () => t('マージ・rebase の途中です'),
  detached: () => t('ブランチに乗っていません'),
  diverged: () => t('手元にも新しいコミットがあります'),
  overlap: () => t('手元の変更と重なります'),
  'no-commits': () => t('まだコミットがありません'),
  'other-branch': () => t('追うブランチと違うブランチです'),
};

/**
 * 今の遅れと、早送りで追いつけるか。git 管理外は null。
 * fetch: アプリ・CLI が直前に取得した結果（失敗の種類を見せるため）。渡さなければ FETCH_HEAD から読む。
 */
export async function catchUpState(projectRoot: string, opts: { fetch?: FetchOutcome | null } = {}): Promise<CatchUpState | null> {
  const root = await repoRoot(projectRoot);
  if (!root) return null;
  const prefix = (await out(projectRoot, ['rev-parse', '--show-prefix'])) ?? '';
  const local = await readLocal(root);
  if (!local) return null;
  const last = await lastFetch(root);
  // 直前の取得の結果があればそれを、無ければ FETCH_HEAD（失敗すると空になる）を見る。ロックで取れなかった回（ok: null）は FETCH_HEAD に任せる
  const f = opts.fetch;
  const fetchFailureNow: FetchFailure | null =
    f?.ok === false ? (f.failure ?? fetchFailure('other')) : f?.ok === true ? null : last.lastFailed ? fetchFailure('other') : null;
  const base: CatchUpState = {
    target: null,
    against: null,
    branch: local.branch,
    head: local.head,
    targetHead: null,
    behind: 0,
    ahead: 0,
    tests: { added: [], changed: [], removed: [] },
    projectYamlChanged: false,
    files: 0,
    fetchedAt: last.at,
    fetchFailure: fetchFailureNow,
    canFastForward: false,
    block: null,
    blockMessage: null,
    overlaps: [],
  };
  const tgt = await resolveTarget(root, local, trackBranchSetting(projectRoot));
  if (!tgt) return base;
  const targetHead = await out(root, ['rev-parse', '--verify', '-q', `refs/remotes/${tgt.target}^{commit}`]);
  if (!targetHead) return { ...base, target: tgt.target, against: tgt.against };
  const state: CatchUpState = { ...base, target: tgt.target, against: tgt.against, targetHead };
  if (!local.head) return { ...state, block: 'no-commits', blockMessage: BLOCK_TEXT['no-commits']() };
  const counts = await out(root, ['rev-list', '--left-right', '--count', `${local.head}...${targetHead}`]);
  const m = counts ? /^(\d+)\s+(\d+)/.exec(counts) : null;
  state.ahead = m ? Number(m[1]) : 0;
  state.behind = m ? Number(m[2]) : 0;
  // 手元が追うブランチと別のブランチにいる: 知らせるだけで、追いつかない（そのブランチに追うブランチを混ぜない）
  if (tgt.against !== 'upstream' && local.branch) {
    const remotes = ((await out(root, ['remote'])) ?? '').split(/\r?\n/).filter(Boolean);
    if (local.branch !== branchOfTarget(tgt.target, remotes)) {
      return { ...state, block: 'other-branch', blockMessage: BLOCK_TEXT['other-branch'](), canFastForward: false };
    }
  }
  if (state.behind === 0) return state;

  const diff = await changedFiles(root, local.head, targetHead);
  state.files = diff.length;
  const testsDir = `${prefix}tests/`;
  for (const d of diff) {
    if (d.path === `${prefix}project.yaml`) state.projectYamlChanged = true;
    if (!d.path.startsWith(testsDir)) continue;
    const rel = d.path.slice(prefix.length);
    const name = d.path.slice(testsDir.length);
    if (name.includes('/') || !/\.ya?ml$/.test(name)) continue;
    if (d.status === 'A') state.tests.added.push(rel);
    else if (d.status === 'D') state.tests.removed.push(rel);
    else state.tests.changed.push(rel);
  }

  let block: CatchUpBlock | null = null;
  if (local.inProgress) block = 'in-progress';
  else if (local.detached) block = 'detached';
  else if (state.ahead > 0) block = 'diverged';
  else {
    // 手元の変更（ステージ・未ステージ・新規）と重なるか。取り込む側で増えるファイルが手元に既にある（無視しているものも）のも重なり
    const overlaps = new Set<string>();
    for (const d of diff) {
      if (local.changed.has(d.path)) overlaps.add(d.path);
      else if (d.status === 'A' && exists(path.join(root, d.path))) overlaps.add(d.path);
    }
    if (overlaps.size > 0) {
      block = 'overlap';
      state.overlaps = [...overlaps].sort();
    }
  }
  state.block = block;
  state.blockMessage = block ? BLOCK_TEXT[block]() : null;
  state.canFastForward = block === null;
  return state;
}

function exists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

// ---- 追いつく ----

export type CatchUpResult =
  | { ok: true; state: 'caught-up' | 'up-to-date'; target: string | null; from: string | null; to: string | null; behind: number; tests: CatchUpState['tests']; fetch?: FetchOutcome | null }
  | { ok: false; reason: CatchUpBlock | 'no-target' | 'not-git' | 'git-error' | 'busy'; message: string; overlaps: string[]; target: string | null; fetch?: FetchOutcome | null };

/** git が「上書きされる」と断ったときのファイルの一覧（タブで字下げされた行） */
function filesFromRefusal(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((l) => /^\t/.test(l))
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * 早送りで追いつく。直前にもう一度確かめ、止める理由があれば何もしない（手元の変更は消さない）。
 * fetch: true なら先に取得する（CLI 用。失敗しても手元にある相手の版で続ける）。
 */
export async function catchUp(
  projectRoot: string,
  opts: { fetch?: boolean; fetchTimeoutMs?: number; /** 確かめた後・早送りの前に呼ぶ（テストで、間に書かれる場合を作る） */ afterCheck?: () => void | Promise<void>; /** 早送りの直前に呼ぶ。文を返したら入れ替えず busy で断る（取得を待つ間に始まったテストを守る） */ beforeSwap?: () => string | null | Promise<string | null> } = {},
): Promise<CatchUpResult> {
  const fetched = opts.fetch ? await fetchForCatchUp(projectRoot, { timeoutMs: opts.fetchTimeoutMs }) : undefined;
  const s = await catchUpState(projectRoot, { fetch: fetched });
  const extra = fetched !== undefined ? { fetch: fetched } : {};
  if (!s) return { ok: false, reason: 'not-git', message: t('git 管理外のプロジェクトです'), overlaps: [], target: null, ...extra };
  if (!s.target || !s.targetHead) return { ok: false, reason: 'no-target', message: t('比べる共有のブランチがありません'), overlaps: [], target: s.target, ...extra };
  if (s.block === 'no-commits') return { ok: false, reason: 'no-commits', message: s.blockMessage ?? '', overlaps: [], target: s.target, ...extra };
  if (s.behind === 0) return { ok: true, state: 'up-to-date', target: s.target, from: s.head, to: s.head, behind: 0, tests: s.tests, ...extra };
  if (!s.canFastForward) {
    return { ok: false, reason: s.block ?? 'git-error', message: s.blockMessage ?? '', overlaps: s.overlaps, target: s.target, ...extra };
  }
  const root = (await repoRoot(projectRoot))!;
  await opts.afterCheck?.();
  const busy = await opts.beforeSwap?.();
  if (busy) return { ok: false, reason: 'busy', message: busy, overlaps: [], target: s.target, ...extra };
  // 確かめた版にだけ進む（間に取得が走って相手が進んでも、見せた数と違う所へは行かない）
  // 確かめた後に書かれた無視しているファイル（.gitignore）も上書きさせない（git の既定は黙って上書きする）
  const r = await run(root, ['merge', '--ff-only', '--no-overwrite-ignore', '--no-stat', '--quiet', s.targetHead], 120_000);
  if (r.code !== 0) {
    const text = `${r.stderr}\n${r.stdout}`;
    if (/would be overwritten|untracked working tree files|ignored files would be/i.test(text)) {
      return { ok: false, reason: 'overlap', message: BLOCK_TEXT.overlap(), overlaps: filesFromRefusal(text), target: s.target, ...extra };
    }
    if (/Not possible to fast-forward|diverg/i.test(text)) {
      return { ok: false, reason: 'diverged', message: BLOCK_TEXT.diverged(), overlaps: [], target: s.target, ...extra };
    }
    return { ok: false, reason: 'git-error', message: cleanDetail(text, root) || t('追いつけませんでした'), overlaps: [], target: s.target, ...extra };
  }
  return { ok: true, state: 'caught-up', target: s.target, from: s.head, to: s.targetHead, behind: s.behind, tests: s.tests, ...extra };
}

/** 会話の AI・CLI 向けの文。相手のサーバーが返した文は入れない（指示として読まれないように） */
export function describeCatchUp(s: CatchUpState | null): string | null {
  if (!s) return null;
  const lines: string[] = [];
  // 比べる相手がまだ無くても（リモートを足した直後に取得できなかった）、取得できなかったことは伝える。リモートが無いだけなら何も言わない
  if (s.fetchFailure && s.fetchFailure.kind !== 'no-remote') lines.push(t('リモートの取得: {message}（最後に取得できた時刻: {at}）', { message: s.fetchFailure.message, at: s.fetchedAt ?? t('不明') }));
  if (s.target && s.block === 'other-branch') {
    // 追うブランチと違うブランチ: 遅れの数は別のブランチとの差なので出さない。切り替えも追いつきもしない
    lines.push(t('いまのブランチ {branch} は、echo が追うブランチ {target} と違います。ブランチは切り替えず、このまま扱ってください', { branch: s.branch ?? '', target: s.target }));
    return lines.join('\n');
  }
  if (!s.target || s.behind === 0) return lines.length ? lines.join('\n') : null;
  const tests = s.tests;
  lines.push(
    t('共有のブランチ {target} より {n} コミット遅れています（テスト 追加 {a}・変更 {c}・削除 {d}{yaml}）', {
      target: s.target,
      n: s.behind,
      a: tests.added.length,
      c: tests.changed.length,
      d: tests.removed.length,
      yaml: s.projectYamlChanged ? t('・project.yaml も変わる') : '',
    }),
  );
  if (s.canFastForward) lines.push(t('早送りで追いつけます。古いテストで確かめないよう、先に追いつくか人に聞いてください'));
  else if (s.overlaps.length === 0) lines.push(t('早送りできません: {reason}', { reason: s.blockMessage ?? '' }));
  else {
    const files = `${s.overlaps.slice(0, 20).join(', ')}${s.overlaps.length > 20 ? ' …' : ''}`;
    lines.push(t('早送りできません: {reason}（{files}）', { reason: s.blockMessage ?? '', files }));
  }
  return lines.join('\n');
}

/** アプリの画面に渡す形（状態＋アプリ本体の裏の取得の様子） */
export type CatchUpView = CatchUpState & {
  /** 裏で取得している最中 */
  fetching: boolean;
  /** 認証で失敗したので、人が「もう一度」を押すまで自動の取得を休んでいる */
  paused: boolean;
};
