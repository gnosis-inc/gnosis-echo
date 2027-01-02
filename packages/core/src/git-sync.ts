/**
 * プロジェクトを含むリポジトリの git 操作（アプリの「git」タブ）。
 *
 * テストは対象サービスのリポジトリの中に置いて PR で育てる運用なので、変更の確認（差分）・
 * ステージ・コミット・取り込み・送り出し・ブランチ・履歴・PR までアプリの中で済ませられるようにする。
 * 扱いは VS Code のソース管理と同じで、リポジトリ全体を見せ、コミットするのはステージしたものだけ。
 *
 * パスはすべてリポジトリのルートからの相対（`/` 区切り）。画面に絶対パスは出さない。
 * 認証は利用者の git の設定（credential helper・ssh-agent）に任せる。聞き返しで止まらないよう
 * GIT_TERMINAL_PROMPT=0 にし、通信は時間で打ち切る。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { t, tc } from './i18n';
import { maskSecrets, maskedCount } from './secret-scan';
import { connectionToken } from './connections';
import { glabHosts, glabToken } from './glab';
import { cliLoginAllowed } from './service-cli';
import { tokenServiceFor } from './refs';
import { readIssueRepo, writeIssueRepo } from './issue-repo';
import { cleanIssueFields, droppedIssueFields, issueFieldsForUrl, issueOptionsViaApi, resolveIssueFields, withRecentUse, type IssueFields, type IssueOptions, type ResolvedIssueFields } from './issue-fields';

const execFileP = promisify(execFile);

const LOCAL_TIMEOUT_MS = 15_000;
const NETWORK_TIMEOUT_MS = 90_000;
// 呼び出しのたびに process.env を読む（読み込み時に写し取ると、後から入れた名前（テストの GIT_AUTHOR_NAME など）が届かない）
const gitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' });

/** M 変更 / A 追加 / D 削除 / R 名前変更 / ? 新規（未追跡） / U 衝突 */
export type GitChangeKind = 'M' | 'A' | 'D' | 'R' | '?' | 'U';

export type GitChange = {
  /** リポジトリのルートからの相対パス（`/` 区切り）。 */
  path: string;
  /** 名前変更の元。 */
  origPath?: string;
  kind: GitChangeKind;
};

export type GitStatus = {
  /** リポジトリのルートからプロジェクトまでの相対位置（末尾 `/` 付き、ルートそのものなら空）。 */
  prefix: string;
  /** ブランチ名。detached HEAD は null。 */
  branch: string | null;
  /** 今のコミット（短い SHA）。まだ 1 つも無ければ null。 */
  head: string | null;
  /** 追跡しているリモートのブランチ（`origin/main`）。無ければ null。 */
  upstream: string | null;
  /** upstream より先にあるコミット数（push していない）。 */
  ahead: number;
  /** upstream より遅れているコミット数（pull していない）。 */
  behind: number;
  /** リモートの既定ブランチ（`main`）。分からなければ null。 */
  defaultBranch: string | null;
  /** push 先のリモート名。リモートが無ければ null。 */
  remote: string | null;
  /** ステージ済み（次のコミットに入る）。 */
  staged: GitChange[];
  /** 未ステージの変更と新規ファイル。 */
  unstaged: GitChange[];
  /** 衝突しているファイル。 */
  conflicts: GitChange[];
  /** マージ・rebase の途中か。 */
  inProgress: 'merge' | 'rebase' | 'cherry-pick' | null;
  /** stash の数。 */
  stashes: number;
};

export type GitResult = { output: string };

/** 出力に混ざり得る URL の認証情報（https://user:token@host）を伏せる。 */
export function redactCredentials(s: string): string {
  return s.replace(/(https?:\/\/)[^\s/@]+@/g, '$1');
}

export class GitError extends Error {}

type RunOpts = { timeout?: number; okCodes?: number[]; env?: Record<string, string> };

async function git(cwd: string, args: string[], opts: RunOpts = {}): Promise<string> {
  const timeout = opts.timeout ?? LOCAL_TIMEOUT_MS;
  try {
    const { stdout, stderr } = await execFileP('git', ['-C', cwd, ...args], {
      timeout,
      env: opts.env ? { ...gitEnv(), ...opts.env } : gitEnv(),
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout + stderr;
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string; killed?: boolean; code?: unknown; message?: string };
    if (typeof err.code === 'number' && opts.okCodes?.includes(err.code)) return err.stdout ?? '';
    if (err.killed) throw new GitError(t('git {cmd} が {n} 秒で終わりませんでした', { cmd: args[0], n: Math.round(timeout / 1000) }));
    if (err.code === 'ENOENT') throw new GitError(t('git が見つかりません'));
    const text = redactCredentials(`${err.stderr ?? ''}${err.stdout ?? ''}`.trim() || (err.message ?? String(e)));
    throw new GitError(text);
  }
}

/** 出力をそのまま（stderr を混ぜずに）受け取る。差分・ファイルの中身用。 */
async function gitOut(cwd: string, args: string[], opts: RunOpts = {}): Promise<string> {
  try {
    const { stdout } = await execFileP('git', ['-C', cwd, ...args], {
      timeout: opts.timeout ?? LOCAL_TIMEOUT_MS,
      env: opts.env ? { ...gitEnv(), ...opts.env } : gitEnv(),
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; code?: unknown; message?: string };
    if (typeof err.code === 'number' && opts.okCodes?.includes(err.code)) return err.stdout ?? '';
    throw new GitError(redactCredentials((err.stderr ?? '').trim() || (err.message ?? String(e))));
  }
}

async function gitOrNull(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await git(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** プロジェクトを含むリポジトリのルート。git 管理外は null。 */
async function repoRoot(projectRoot: string): Promise<string | null> {
  const out = await gitOrNull(projectRoot, ['rev-parse', '--show-toplevel']);
  return out ? path.resolve(out) : null;
}

async function requireRoot(projectRoot: string): Promise<string> {
  const root = await repoRoot(projectRoot);
  if (!root) throw new GitError(t('git 管理外のプロジェクトです'));
  return root;
}

/** 画面から来たパスを確かめる（リポジトリの外・オプションに見えるものは断る）。 */
function checkPaths(root: string, paths: string[]): string[] {
  if (!Array.isArray(paths) || paths.length === 0) throw new GitError(t('ファイルが指定されていません'));
  return paths.map((p) => {
    if (typeof p !== 'string' || !p || p.startsWith('-') || path.isAbsolute(p)) throw new GitError(t('扱えないパスです: {path}', { path: p }));
    const abs = path.resolve(root, p);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new GitError(t('リポジトリの外です: {path}', { path: p }));
    return p;
  });
}

function checkRef(name: string, what: string): string {
  if (typeof name !== 'string' || !name || name.startsWith('-') || /[\s~^:?*[\\]|\.\.|@\{/.test(name)) {
    throw new GitError(t('{what}の名前として使えません: {name}', { what, name }));
  }
  return name;
}

function checkSha(sha: string): string {
  if (typeof sha !== 'string' || !/^[0-9a-f]{4,64}$/i.test(sha)) throw new GitError(t('コミットを指せません: {sha}', { sha }));
  return sha;
}

function kindOfCode(c: string): GitChangeKind {
  if (c === 'A' || c === 'C') return 'A';
  if (c === 'D') return 'D';
  if (c === 'R') return 'R';
  return 'M';
}

type ParsedStatus = Pick<GitStatus, 'branch' | 'head' | 'upstream' | 'ahead' | 'behind' | 'staged' | 'unstaged' | 'conflicts'>;

/** `git status --porcelain=v2 --branch -z` を読む。 */
export function parseStatusV2(out: string): ParsedStatus {
  const status: ParsedStatus = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, staged: [], unstaged: [], conflicts: [] };
  const records = out.split('\0');
  const push = (xy: string, p: string, orig?: string) => {
    const [x, y] = [xy[0], xy[1]];
    if (x !== '.') status.staged.push({ path: p, kind: kindOfCode(x), ...(orig && x === 'R' ? { origPath: orig } : {}) });
    if (y !== '.') status.unstaged.push({ path: p, kind: kindOfCode(y) });
  };
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (!r) continue;
    if (r.startsWith('# branch.oid ')) {
      const oid = r.slice('# branch.oid '.length);
      status.head = oid === '(initial)' ? null : oid.slice(0, 7);
    } else if (r.startsWith('# branch.head ')) {
      const head = r.slice('# branch.head '.length);
      status.branch = head === '(detached)' ? null : head;
    } else if (r.startsWith('# branch.upstream ')) {
      status.upstream = r.slice('# branch.upstream '.length);
    } else if (r.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(r);
      if (m) {
        status.ahead = Number(m[1]);
        status.behind = Number(m[2]);
      }
    } else if (r.startsWith('1 ')) {
      // 1 XY sub mH mI mW hH hI path
      const parts = r.split(' ');
      push(parts[1], parts.slice(8).join(' '));
    } else if (r.startsWith('2 ')) {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const parts = r.split(' ');
      push(parts[1], parts.slice(9).join(' '), records[i + 1]);
      i++;
    } else if (r.startsWith('u ')) {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const parts = r.split(' ');
      status.conflicts.push({ path: parts.slice(10).join(' '), kind: 'U' });
    } else if (r.startsWith('? ')) {
      status.unstaged.push({ path: r.slice(2), kind: '?' });
    }
  }
  return status;
}

async function pushRemote(root: string, upstream: string | null): Promise<string | null> {
  const remotes = (await gitOrNull(root, ['remote']))?.split(/\r?\n/).filter(Boolean) ?? [];
  if (upstream) {
    const named = remotes.find((r) => upstream.startsWith(`${r}/`));
    if (named) return named;
  }
  if (remotes.includes('origin')) return 'origin';
  return remotes[0] ?? null;
}

async function inProgress(root: string): Promise<GitStatus['inProgress']> {
  const gitDir = await gitOrNull(root, ['rev-parse', '--absolute-git-dir']);
  if (!gitDir) return null;
  if (fs.existsSync(path.join(gitDir, 'rebase-merge')) || fs.existsSync(path.join(gitDir, 'rebase-apply'))) return 'rebase';
  if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))) return 'merge';
  if (fs.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
  return null;
}

/** リポジトリの状態。git 管理外・git 無しは null。 */
export async function gitStatus(projectRoot: string): Promise<GitStatus | null> {
  const root = await repoRoot(projectRoot);
  if (!root) return null;
  const prefix = (await git(projectRoot, ['rev-parse', '--show-prefix'])).trim();
  const out = await gitOut(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  const status = parseStatusV2(out);
  const remote = await pushRemote(root, status.upstream);
  let defaultBranch: string | null = null;
  if (remote) {
    const head = await gitOrNull(root, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
    if (head) defaultBranch = head.slice(remote.length + 1);
  }
  const stashList = await gitOrNull(root, ['stash', 'list']);
  return {
    ...status,
    prefix,
    remote,
    defaultBranch,
    inProgress: await inProgress(root),
    stashes: stashList ? stashList.split(/\r?\n/).filter(Boolean).length : 0,
  };
}

// ---- 変更の扱い ----

export async function gitStage(projectRoot: string, paths: string[]): Promise<void> {
  const root = await requireRoot(projectRoot);
  await git(root, ['add', '--all', '--', ...checkPaths(root, paths)]);
}

export async function gitUnstage(projectRoot: string, paths: string[]): Promise<void> {
  const root = await requireRoot(projectRoot);
  const ps = checkPaths(root, paths);
  const hasHead = (await gitOrNull(root, ['rev-parse', '--verify', '-q', 'HEAD'])) !== null;
  // まだコミットが 1 つも無いリポジトリには HEAD が無いので、索引から外すだけにする
  if (hasHead) await git(root, ['restore', '--staged', '--', ...ps]);
  else await git(root, ['rm', '--cached', '-r', '-q', '--', ...ps]);
}

/**
 * 未ステージの変更を捨てる。追跡しているファイルは索引の内容に戻し、新規（未追跡）のファイルは消す。
 * 取り返しがつかないので、確認は呼び出し側でする。
 */
export async function gitDiscard(projectRoot: string, paths: string[]): Promise<void> {
  const root = await requireRoot(projectRoot);
  const ps = checkPaths(root, paths);
  const untracked = new Set(
    (await gitOut(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...ps])).split('\0').filter(Boolean),
  );
  const tracked = ps.filter((p) => !untracked.has(p));
  for (const p of untracked) fs.rmSync(path.join(root, p), { force: true });
  if (tracked.length > 0) await git(root, ['restore', '--worktree', '--', ...tracked]);
}

/**
 * コミットする。ステージしたものが無ければ、変更をすべてステージしてからコミットする
 * （VS Code の「スマートコミット」と同じ）。amend なら直前のコミットを作り直す。
 */
export async function gitCommit(projectRoot: string, message: string, opts: { amend?: boolean } = {}): Promise<GitResult> {
  const root = await requireRoot(projectRoot);
  const msg = message.trim();
  if (!msg) throw new GitError(t('コミットのメッセージが空です'));
  const staged = await gitOut(root, ['diff', '--cached', '--name-only']);
  if (!staged.trim() && !opts.amend) {
    await git(root, ['add', '--all']);
    const again = await gitOut(root, ['diff', '--cached', '--name-only']);
    if (!again.trim()) throw new GitError(t('コミットする変更がありません'));
  }
  return { output: await git(root, ['commit', '-m', msg, ...(opts.amend ? ['--amend'] : [])]) };
}

/** 直前のコミットを取り消す（変更はステージに戻す）。push 済みかどうかは呼び出し側が見る。 */
export async function gitUndoCommit(projectRoot: string): Promise<GitResult> {
  const root = await requireRoot(projectRoot);
  return { output: await git(root, ['reset', '--soft', 'HEAD~1']) };
}

// ---- リモート ----

/** リモートの最新を取ってくる（作業ツリーは変えない）。ahead/behind を正しくするため。 */
export async function gitFetch(projectRoot: string): Promise<GitResult> {
  const root = await requireRoot(projectRoot);
  const remotes = (await gitOrNull(root, ['remote']))?.split(/\r?\n/).filter(Boolean) ?? [];
  if (remotes.length === 0) throw new GitError(t('リモートがありません'));
  return { output: await git(root, ['fetch', '--prune', '--all'], { timeout: NETWORK_TIMEOUT_MS }) };
}

/** upstream を取り込む。既定は早送りだけ（勝手にマージコミットを作らない）。rebase なら手元のコミットを上に積み直す。 */
export async function gitPull(projectRoot: string, opts: { rebase?: boolean } = {}): Promise<GitResult> {
  const status = await gitStatus(projectRoot);
  if (!status) throw new GitError(t('git 管理外のプロジェクトです'));
  if (!status.upstream) throw new GitError(t('このブランチはリモートを追跡していません'));
  const root = await requireRoot(projectRoot);
  try {
    return {
      output: await git(root, ['pull', opts.rebase ? '--rebase' : '--ff-only'], { timeout: NETWORK_TIMEOUT_MS }),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/Not possible to fast-forward|diverging branches/i.test(msg)) {
      throw new GitError(t('手元とリモートの両方に新しいコミットがあるので、早送りでは取り込めません。「pull（rebase）」で積み直してください'));
    }
    if (/would be overwritten/i.test(msg)) {
      throw new GitError(`${t('手元の未コミットの変更と重なるので取り込めません。先にコミットするか stash してください')}\n${msg}`);
    }
    throw e;
  }
}

/**
 * push する。upstream が無ければリモートに同名のブランチを作って追跡する。
 * 既定のブランチには直接 push しない（テストの変更は PR のレビューで通す）。
 */
export async function gitPush(projectRoot: string): Promise<GitResult> {
  const status = await requireWorkBranch(projectRoot, t('直接 push しません'));
  if (!status.remote) throw new GitError(t('リモートがありません'));
  const root = await requireRoot(projectRoot);
  const args = status.upstream ? ['push'] : ['push', '--set-upstream', status.remote, status.branch!];
  return { output: await git(root, args, { timeout: NETWORK_TIMEOUT_MS }) };
}

/** 同期: 取り込んでから送る（VS Code の「変更の同期」）。 */
export async function gitSync(projectRoot: string): Promise<GitResult> {
  const outputs: string[] = [];
  const status = await requireWorkBranch(projectRoot, t('直接 push しません'));
  if (status.upstream) outputs.push((await gitPull(projectRoot)).output);
  outputs.push((await gitPush(projectRoot)).output);
  return { output: outputs.join('\n') };
}

// ---- ブランチ ----

export type GitBranch = {
  name: string;
  /** リモートのブランチ（`origin/x`）か。 */
  remote: boolean;
  current: boolean;
  upstream: string | null;
  /** 最後のコミットの日時（ISO）。 */
  date: string;
};

export async function gitBranches(projectRoot: string): Promise<GitBranch[]> {
  const root = await requireRoot(projectRoot);
  const out = await gitOut(root, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)%00%(refname:short)%00%(upstream:short)%00%(HEAD)%00%(committerdate:iso-strict)',
    'refs/heads',
    'refs/remotes',
  ]);
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [ref, name, upstream, head, date] = line.split('\0');
      return { name, remote: ref.startsWith('refs/remotes/'), current: head === '*', upstream: upstream || null, date };
    })
    // origin/HEAD（短縮すると `origin`）は既定ブランチを指すだけなので出さない
    .filter((b) => !b.remote || (b.name.includes('/') && !b.name.endsWith('/HEAD')));
}

/** 今の位置から新しいブランチを切って移る（作業ツリーの変更はそのまま付いてくる）。 */
export async function gitCreateBranch(projectRoot: string, name: string): Promise<GitResult> {
  const root = await requireRoot(projectRoot);
  checkRef(name, tc('ref', 'ブランチ'));
  await git(root, ['check-ref-format', '--branch', name]);
  return { output: await git(root, ['switch', '-c', name]) };
}

// ---- stash・途中の中止 ----

/** 作業中の変更を退避する（CLI の git stash。画面には出さない） */
export async function gitStash(projectRoot: string, message?: string): Promise<GitResult> {
  const root = await requireRoot(projectRoot);
  const args = ['stash', 'push', '--include-untracked'];
  if (message?.trim()) args.push('-m', message.trim());
  return { output: await git(root, args) };
}

export async function gitStashPop(projectRoot: string): Promise<GitResult> {
  const root = await requireRoot(projectRoot);
  return { output: await git(root, ['stash', 'pop']) };
}

export async function gitAbort(projectRoot: string): Promise<GitResult> {
  const status = await gitStatus(projectRoot);
  if (!status?.inProgress) throw new GitError(t('途中の操作はありません'));
  const root = await requireRoot(projectRoot);
  return { output: await git(root, [status.inProgress, '--abort']) };
}

/** 衝突を直したあと rebase・cherry-pick を続ける（マージはコミットで終わる）。 */
export async function gitContinue(projectRoot: string): Promise<GitResult> {
  const status = await gitStatus(projectRoot);
  if (!status?.inProgress) throw new GitError(t('途中の操作はありません'));
  const root = await requireRoot(projectRoot);
  if (status.inProgress === 'merge') return { output: await git(root, ['commit', '--no-edit']) };
  // rebase --continue はエディタを開こうとするので、メッセージはそのまま使わせる
  return { output: await git(root, ['-c', 'core.editor=true', status.inProgress, '--continue']) };
}

// ---- 差分・履歴 ----

export type DiffLine = { type: 'ctx' | 'add' | 'del'; text: string; old: number | null; new: number | null };
export type DiffHunk = { header: string; lines: DiffLine[] };
export type FileDiff = {
  path: string;
  origPath?: string;
  /** バイナリ（中身を出さない）。 */
  binary: boolean;
  hunks: DiffHunk[];
  added: number;
  removed: number;
};

/** 1 ファイルぶんの unified diff を行に分ける。 */
export function parseUnifiedDiff(patch: string): Omit<FileDiff, 'path'> {
  const result: Omit<FileDiff, 'path'> = { binary: false, hunks: [], added: 0, removed: 0 };
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of patch.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (h) {
      hunk = { header: line, lines: [] };
      result.hunks.push(hunk);
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      continue;
    }
    if (!hunk) {
      if (/^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch')) result.binary = true;
      if (line.startsWith('rename from ')) result.origPath = line.slice('rename from '.length);
      continue;
    }
    if (line.startsWith('\\')) continue; // \ No newline at end of file
    const c = line[0];
    const text = line.slice(1);
    if (c === '+') {
      hunk.lines.push({ type: 'add', text, old: null, new: newNo++ });
      result.added++;
    } else if (c === '-') {
      hunk.lines.push({ type: 'del', text, old: oldNo++, new: null });
      result.removed++;
    } else if (c === ' ') {
      hunk.lines.push({ type: 'ctx', text, old: oldNo++, new: newNo++ });
    }
  }
  return result;
}

/**
 * 作業中の 1 ファイルの差分。staged ならステージ済み（HEAD ↔ 索引）、そうでなければ未ステージ
 * （索引 ↔ 作業ツリー。新規ファイルは全行が追加）。context は前後に添える行数（大きくすると全体）。
 */
export async function gitDiffFile(
  projectRoot: string,
  file: string,
  opts: { staged?: boolean; context?: number } = {},
): Promise<FileDiff> {
  const root = await requireRoot(projectRoot);
  const [p] = checkPaths(root, [file]);
  const ctx = `-U${Math.max(0, Math.min(opts.context ?? 3, 100_000))}`;
  let patch: string;
  const untracked = !opts.staged && (await gitOut(root, ['ls-files', '--others', '--exclude-standard', '--', p])).trim() !== '';
  if (untracked) {
    patch = await gitOut(root, ['diff', '--no-color', '--no-index', ctx, '--', '/dev/null', p], { okCodes: [1] });
  } else {
    patch = await gitOut(root, ['diff', '--no-color', '-M', ctx, ...(opts.staged ? ['--cached'] : []), '--', p]);
  }
  return { path: p, ...parseUnifiedDiff(patch) };
}

export type GitCommit = {
  sha: string;
  short: string;
  subject: string;
  body: string;
  author: string;
  date: string;
  /** ブランチ・タグの名前（`HEAD -> main, origin/main`）。 */
  refs: string;
  parents: string[];
};

const LOG_FORMAT = '%H%x00%h%x00%s%x00%b%x00%an%x00%aI%x00%D%x00%P%x1e';

function parseLog(out: string): GitCommit[] {
  return out
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter(Boolean)
    .map((r) => {
      const [sha, short, subject, body, author, date, refs, parents] = r.split('\0');
      return { sha, short, subject, body: body.trim(), author, date, refs, parents: parents.trim() ? parents.trim().split(' ') : [] };
    });
}

/** 今のブランチの履歴。onlyProject ならプロジェクトのフォルダに触れたコミットだけ。 */
export async function gitLog(projectRoot: string, opts: { limit?: number; onlyProject?: boolean } = {}): Promise<GitCommit[]> {
  const root = await requireRoot(projectRoot);
  if ((await gitOrNull(root, ['rev-parse', '--verify', '-q', 'HEAD'])) === null) return [];
  const args = ['log', `-n${Math.max(1, Math.min(opts.limit ?? 100, 1000))}`, `--format=${LOG_FORMAT}`];
  if (opts.onlyProject) args.push('--', path.relative(root, fs.realpathSync.native(projectRoot)) || '.');
  return parseLog(await gitOut(root, args));
}

export type CommitDetail = GitCommit & { files: GitChange[] };

/** 1 コミットの中身（変わったファイルの一覧）。 */
export async function gitShowCommit(projectRoot: string, sha: string): Promise<CommitDetail> {
  const root = await requireRoot(projectRoot);
  checkSha(sha);
  const [commit] = parseLog(await gitOut(root, ['show', '-s', `--format=${LOG_FORMAT}`, sha]));
  if (!commit) throw new GitError(t('コミットが見つかりません: {sha}', { sha }));
  // 最初のコミットは親が無いので --root を付ける。マージは 1 つ目の親との差分を見せる
  const out = await gitOut(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--name-status', '-z', '--root', ...(commit.parents.length > 1 ? [commit.parents[0]] : []), sha]);
  const parts = out.split('\0').filter(Boolean);
  const files: GitChange[] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    const kind = kindOfCode(code[0]);
    if (code[0] === 'R' || code[0] === 'C') {
      files.push({ path: parts[i + 2], origPath: parts[i + 1], kind });
      i += 2;
    } else {
      files.push({ path: parts[i + 1], kind });
      i += 1;
    }
  }
  return { ...commit, files };
}

/** 1 コミットの中の 1 ファイルの差分（1 つ目の親から）。 */
export async function gitCommitFileDiff(projectRoot: string, sha: string, file: string, opts: { context?: number } = {}): Promise<FileDiff> {
  const root = await requireRoot(projectRoot);
  checkSha(sha);
  const [p] = checkPaths(root, [file]);
  const ctx = `-U${Math.max(0, Math.min(opts.context ?? 3, 100_000))}`;
  const parents = (await gitOut(root, ['rev-list', '--parents', '-n1', sha])).trim().split(' ').slice(1);
  const patch = parents.length
    ? await gitOut(root, ['diff', '--no-color', '-M', ctx, parents[0], sha, '--', p])
    : await gitOut(root, ['show', '--no-color', '--format=', ctx, sha, '--', p]);
  return { path: p, ...parseUnifiedDiff(patch) };
}

// ---- PR ----

/** `git@github.com:o/r.git` / `https://github.com/o/r.git` → `https://github.com/o/r`。読めなければ null。 */
export function remoteWebUrl(remoteUrl: string): string | null {
  const u = redactCredentials(remoteUrl.trim());
  let host: string;
  let repo: string;
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(u);
  const url = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(u);
  if (url) {
    host = url[1];
    repo = url[2];
  } else if (scp) {
    host = scp[1];
    repo = scp[2];
  } else {
    return null;
  }
  repo = repo.replace(/\.git$/, '').replace(/\/+$/, '');
  if (!repo) return null;
  return `https://${host}/${repo}`;
}

/** PR（GitLab なら MR）を作る画面の URL。GitHub・GitLab 以外は null。 */
export function pullRequestUrl(remoteUrl: string, branch: string, base: string | null, kind?: ForgeKind | null): string | null {
  const web = remoteWebUrl(remoteUrl);
  if (!web) return null;
  const host = new URL(web).host;
  const enc = encodeURIComponent;
  const k = kind ?? forgeKindByName(host);
  if (k === 'github') {
    return `${web}/compare/${base ? `${enc(base)}...` : ''}${enc(branch)}?expand=1`;
  }
  if (k === 'gitlab') {
    const q = `merge_request%5Bsource_branch%5D=${enc(branch)}` + (base ? `&merge_request%5Btarget_branch%5D=${enc(base)}` : '');
    return `${web}/-/merge_requests/new?${q}`;
  }
  return null;
}

/**
 * issue を新しく書く画面の URL（題と本文を入れた状態で）。GitHub・GitLab 以外は null。
 * kind を渡さなければホスト名で決める（自前ホストの GitLab は forgeKindOf で決めて渡す）
 */
export function issueUrl(remoteUrl: string, title: string, body: string, kind?: ForgeKind | null): string | null {
  const web = remoteWebUrl(remoteUrl);
  if (!web) return null;
  const host = new URL(web).host;
  const enc = encodeURIComponent;
  const k = kind ?? forgeKindByName(host);
  if (k === 'github') {
    return `${web}/issues/new?title=${enc(title)}&body=${enc(body)}`;
  }
  if (k === 'gitlab') {
    return `${web}/-/issues/new?issue%5Btitle%5D=${enc(title)}&issue%5Bdescription%5D=${enc(body)}`;
  }
  return null;
}

/** push 先のリモートの URL（認証情報は伏せる）。リモートが無ければ null。 */
export async function gitRemoteUrl(projectRoot: string): Promise<string | null> {
  const root = await repoRoot(projectRoot);
  if (!root) return null;
  const status = await gitStatus(projectRoot);
  if (!status?.remote) return null;
  const url = await gitOrNull(root, ['remote', 'get-url', status.remote]);
  return url ? redactCredentials(url) : null;
}

/** push の出力にリモートが添える「PR を作るならここ」の URL。 */
export function pullRequestUrlFromPushOutput(output: string): string | null {
  for (const m of output.matchAll(/https?:\/\/\S+/g)) {
    const url = m[0];
    if (/\/pull\/new\/|\/compare\/|\/merge_requests\/new|\/pull-requests\/new/.test(url)) return url;
  }
  return null;
}

/** 既定ブランチの上から PR を出すときに切るブランチの名前。 */
export function prBranchName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `echo/tests-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export type PullRequestResult = {
  /** PR を出すブランチ。 */
  branch: string;
  /** 新しくブランチを切ったか（既定ブランチの上にいたとき）。 */
  created: boolean;
  /** PR を作る画面。分からなければ null。 */
  url: string | null;
  output: string;
};

/**
 * PR を出す。既定ブランチ（か detached HEAD）の上にいるなら、今の位置から新しいブランチ
 * （branchName か echo/tests-<日時>）を切って移り、既定ブランチは upstream の位置に戻す
 * （push していないコミットは新しいブランチだけに載る）。未コミットの変更があれば message で
 * コミットし、push して PR を作る画面の URL を返す。開くのは呼び出し側。
 */
export async function gitPullRequest(projectRoot: string, message: string, branchName?: string): Promise<PullRequestResult> {
  const status = await gitStatus(projectRoot);
  if (!status) throw new GitError(t('git 管理外のプロジェクトです'));
  if (!status.remote) throw new GitError(t('リモートがありません'));
  const root = await requireRoot(projectRoot);
  const outputs: string[] = [];
  let branch = status.branch;
  let created = false;
  const onDefault = status.defaultBranch ? branch === status.defaultBranch : branch === 'main' || branch === 'master';
  if (!branch || onDefault) {
    const from = branch;
    branch = branchName?.trim() ? checkRef(branchName.trim(), tc('ref', 'ブランチ')) : prBranchName();
    outputs.push(await git(root, ['switch', '-c', branch]));
    created = true;
    if (from && status.upstream && status.ahead > 0 && status.behind === 0) {
      outputs.push(await git(root, ['branch', '-f', from, status.upstream]));
    }
  }
  if (status.staged.length + status.unstaged.length > 0) {
    outputs.push((await gitCommit(projectRoot, message)).output);
  }
  const pushed = await gitPush(projectRoot);
  outputs.push(pushed.output);
  const remoteUrl = await gitOrNull(root, ['remote', 'get-url', status.remote]);
  const url =
    pullRequestUrlFromPushOutput(pushed.output) ??
    (remoteUrl ? pullRequestUrl(remoteUrl, branch, status.defaultBranch, await forgeKindOf(remoteUrl)) : null);
  return { branch, created, url, output: outputs.join('\n') };
}

// ---- エージェントが作ったテストを、作業ツリーに触らずにブランチへ積んで push する ----

export type PublishResult = {
  branch: string;
  /** 積んだコミット（短い SHA）。変わったものが無ければ null */
  commit: string | null;
  /** このブランチをリモートに初めて作ったか（PR の画面を開くのはこのときだけ） */
  created: boolean;
  /** PR を作る画面。分からなければ null */
  url: string | null;
  /** 共有のブランチでも同じところが変わっていたファイル。1 つでもあれば何も積まない（commit は null）。パスはリポジトリのルートからの相対 */
  skipped: PublishSkip[];
};

export type PublishSkip = { path: string; reason: 'conflict' };

type Blob = { mode: string; sha: string };

const sameBlob = (a: Blob | null, b: Blob | null) => (a?.sha ?? null) === (b?.sha ?? null) && (a?.mode ?? null) === (b?.mode ?? null);

/** ref の木にある files（フォルダは中身ごと）の blob。パスはリポジトリのルートからの相対 */
async function blobsAt(root: string, ref: string | null, files: string[]): Promise<Map<string, Blob>> {
  const out = new Map<string, Blob>();
  if (!ref) return out;
  const text = await gitOut(root, ['ls-tree', '-r', '-z', '--full-tree', ref, '--', ...files]);
  for (const line of text.split('\0')) {
    const m = /^(\d+) blob ([0-9a-f]+)\t(.+)$/s.exec(line);
    if (m) out.set(m[3]!, { mode: m[1]!, sha: m[2]! });
  }
  return out;
}

/**
 * ancestor から作業ツリーまでに files（フォルダは中身ごと）の中で変わったファイル。orig は ancestor の blob、
 * ours は作業ツリーの中身（消えていれば null）。.gitignore は効く（_local/ などは入らない）
 */
async function changesSince(
  root: string,
  ancestor: string | null,
  files: string[],
  indexFile: string,
): Promise<Map<string, { orig: Blob | null; ours: Blob | null }>> {
  const env = { GIT_INDEX_FILE: indexFile };
  const orig = await blobsAt(root, ancestor, files);
  await git(root, ancestor ? ['read-tree', ancestor] : ['read-tree', '--empty'], { env });
  // 作業ツリーにも ancestor にも無いパスを add に渡すと止まるので外す
  const present = files.filter((f) => fs.existsSync(path.join(root, f)) || [...orig.keys()].some((k) => k === f || k.startsWith(`${f}/`)));
  const ours = new Map<string, Blob>();
  if (present.length > 0) {
    await git(root, ['add', '--all', '--', ...present], { env });
    const text = await gitOut(root, ['ls-files', '-s', '-z', '--', ...present], { env });
    for (const line of text.split('\0')) {
      const m = /^(\d+) ([0-9a-f]+) \d\t(.+)$/s.exec(line);
      if (m) ours.set(m[3]!, { mode: m[1]!, sha: m[2]! });
    }
  }
  const changed = new Map<string, { orig: Blob | null; ours: Blob | null }>();
  for (const p of new Set([...orig.keys(), ...ours.keys()])) {
    const o = orig.get(p) ?? null;
    const w = ours.get(p) ?? null;
    if (o?.sha === w?.sha && o?.mode === w?.mode) continue;
    changed.set(p, { orig: o, ours: w });
  }
  return changed;
}

/** 文字のファイルを三方向で混ぜた blob。重なる・文字でない・失敗したら null */
async function mergeBlobs(root: string, tmp: string, orig: string, ours: string, theirs: string): Promise<string | null> {
  const files = await Promise.all(
    [ours, orig, theirs].map(async (sha, i) => {
      const text = await gitOut(root, ['cat-file', 'blob', sha]);
      const f = path.join(tmp, `merge-${i}`);
      fs.writeFileSync(f, text, 'utf8');
      return { f, text };
    }),
  );
  if (files.some(({ text }) => text.includes('\0') || text.includes('\uFFFD'))) return null;
  try {
    // 重なると 0 以外で終わる（gitOut が投げる）
    await gitOut(root, ['merge-file', '-q', ...files.map(({ f }) => f)]);
  } catch {
    return null;
  }
  return (await gitOut(root, ['hash-object', '-w', '--', files[0]!.f])).trim();
}

/** 同じリポジトリへの積み込みを 1 つずつにする（並列のエージェントが同時に終わってもブランチの先端を取り合わない） */
const publishQueues = new Map<string, Promise<unknown>>();

async function refExists(root: string, ref: string): Promise<string | null> {
  return gitOrNull(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
}

/**
 * まだ使われていないブランチ名を返す（手元にもリモートにも無いもの）。使われていれば -2, -3 … を付ける。
 * 名前は英小文字・数字・`-`・`/` に整え、`echo/` で始める。
 */
export async function gitFreeBranchName(projectRoot: string, wanted: string): Promise<string> {
  const root = await requireRoot(projectRoot);
  let base = wanted
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/(^[-/]+|[-/]+$)/g, '')
    .replace(/\/-|-\//g, '/');
  if (base === 'echo' || base === '') base = 'echo/tests';
  else if (!base.startsWith('echo/')) base = `echo/${base}`;
  const remotes = (await gitOrNull(root, ['remote']))?.split(/\r?\n/).filter(Boolean) ?? [];
  const taken = async (name: string) =>
    (await refExists(root, `refs/heads/${name}`)) !== null ||
    (await Promise.all(remotes.map((r) => refExists(root, `refs/remotes/${r}/${name}`)))).some((x) => x !== null);
  let name = base;
  for (let n = 2; await taken(name); n++) name = `${base}-${n}`;
  return name;
}

/**
 * files（リポジトリのルートからの相対。フォルダも可）の中で手元が変えたところ（HEAD と積む先の分かれ目から
 * 作業ツリーまでの差）を、branch の先端に当てて 1 コミット積み、push する。積む先にだけあるファイル・積む先で
 * 変わったファイルはそのまま残す。両方が同じところを変えたファイルがあれば、何も積まずに skipped で返す
 * （一部だけ積むと、外した画面の手を使うテストが共有の側で動かない）。
 * 作業ツリー・索引・今のブランチには触らない（一時の索引で木を作る）ので、並列で走る他のエージェントや
 * 利用者の作業を邪魔しない。branch が手元に無ければ、リモートの同名ブランチか、無ければリモートの既定ブランチ
 * （それも無ければ HEAD）から始める。今チェックアウトしているブランチには積まない。
 */
export async function gitPublishFiles(
  projectRoot: string,
  input: { branch: string; files: string[]; message: string },
): Promise<PublishResult> {
  const root = await requireRoot(projectRoot);
  const prev = publishQueues.get(root) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => publishNow(projectRoot, root, input));
  publishQueues.set(root, next);
  try {
    return await next;
  } finally {
    if (publishQueues.get(root) === next) publishQueues.delete(root);
  }
}

async function publishNow(
  projectRoot: string,
  root: string,
  input: { branch: string; files: string[]; message: string },
): Promise<PublishResult> {
  const branch = checkRef(input.branch, tc('ref', 'ブランチ'));
  await git(root, ['check-ref-format', '--branch', branch]);
  const msg = input.message.trim();
  if (!msg) throw new GitError(t('コミットのメッセージが空です'));
  const status = await gitStatus(projectRoot);
  if (!status?.remote) throw new GitError(t('リモートがありません'));
  if (status.branch === branch) throw new GitError(t('{branch} は今チェックアウトしているブランチなので、裏からは積めません', { branch }));
  const remote = status.remote;

  const local = await refExists(root, `refs/heads/${branch}`);
  const remoteTip = await refExists(root, `refs/remotes/${remote}/${branch}`);
  const base =
    local ??
    remoteTip ??
    (status.defaultBranch ? await refExists(root, `refs/remotes/${remote}/${status.defaultBranch}`) : null) ??
    (await refExists(root, 'HEAD'));
  if (!base) throw new GitError(t('積み始めるコミットがありません'));

  const files = checkPaths(root, input.files);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-publish-'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
  const skipped: PublishSkip[] = [];
  try {
    // 手元で変えたところ（作業ツリーの元 → 作業ツリー）だけを、共有の中身に当てる。フォルダを丸ごと置き換えると、
    // 遅れた作業ツリーから積んだとき、共有にだけある他の人のファイルが消え、変わったものが古い中身に戻る。
    // 共有の中身はこのブランチが枝分かれした既定ブランチのコミット（新しいブランチなら既定ブランチの先端）。
    // このブランチの先端は同じ作業ツリーから前に積んだものなので、比べずに今の結果で置き換える
    // （続けて積むと、前に積んだ版と今の版が同じ行を変えていて、ぶつかったように見えるため）
    const defaultTip = status.defaultBranch ? await refExists(root, `refs/remotes/${remote}/${status.defaultBranch}`) : null;
    const branchTip = local ?? remoteTip;
    const shared = branchTip ? ((await gitOrNull(root, ['merge-base', branchTip, defaultTip ?? 'HEAD'])) ?? base) : base;
    const ancestor = (await gitOrNull(root, ['merge-base', 'HEAD', shared])) ?? (await refExists(root, 'HEAD'));
    const mine = await changesSince(root, ancestor, files, path.join(tmp, 'mine'));
    const sharedBlobs = await blobsAt(root, shared, files);
    const tipBlobs = shared === base ? sharedBlobs : await blobsAt(root, base, files);
    if (mine.size === 0 && tipBlobs.size === 0 && !files.some((f) => fs.existsSync(path.join(root, f)))) {
      throw new GitError(t('積むファイルがありません'));
    }
    await git(root, ['read-tree', base], { env });
    const put = async (p: string, b: Blob | null) => {
      if (sameBlob(tipBlobs.get(p) ?? null, b)) return; // もう同じ
      if (b) await git(root, ['update-index', '--add', '--cacheinfo', `${b.mode},${b.sha},${p}`], { env });
      else await git(root, ['update-index', '--force-remove', '--', p], { env });
    };
    for (const [p, c] of mine) {
      const shared = sharedBlobs.get(p) ?? null;
      const there = shared?.sha ?? null;
      const ours = c.ours?.sha ?? null;
      // 権限は中身と別に決める（手元が変えていなければ共有の権限を残す）
      const mode = (m: string) => (c.orig && shared && m === c.orig.mode ? shared.mode : m);
      // 共有はこのファイルの中身を変えていない・もう同じ: 手元の中身にする
      if (there === (c.orig?.sha ?? null) || there === ours) {
        await put(p, c.ours ? { mode: mode(c.ours.mode), sha: c.ours.sha } : null);
        continue;
      }
      // 両方が変えている: 行が重ならなければ混ぜる。重なる・片方が消した・両方が新しく作ったものは積まない
      const merged = c.orig && c.ours && there ? await mergeBlobs(root, tmp, c.orig.sha, c.ours.sha, there) : null;
      if (merged) await put(p, { mode: mode(c.ours!.mode), sha: merged });
      else skipped.push({ path: p, reason: 'conflict' });
    }
    // 前に積んだのに、今の手元では変えていない（元に戻した・前に足したものを消した）ファイルは共有の中身に戻す
    for (const p of new Set([...tipBlobs.keys(), ...sharedBlobs.keys()])) {
      if (mine.has(p) || sameBlob(tipBlobs.get(p) ?? null, sharedBlobs.get(p) ?? null)) continue;
      await put(p, sharedBlobs.get(p) ?? null);
    }
    // 一部だけ積むと、外した画面の手を使うテストが共有の側で動かない。ぶつかったら何も積まずに返す
    if (skipped.length > 0) return { branch, commit: null, created: false, url: null, skipped };
    const tree = (await gitOut(root, ['write-tree'], { env })).trim();
    const baseTree = (await gitOut(root, ['rev-parse', `${base}^{tree}`])).trim();
    let tip = base;
    let commit: string | null = null;
    if (tree !== baseTree) {
      tip = (await gitOut(root, ['commit-tree', tree, '-p', base, '-m', msg])).trim();
      commit = tip.slice(0, 7);
    }
    // 変わったものが無く、手元とリモートが揃っているなら何もしない（既定ブランチと同じ中身のブランチは作らない）
    if (!commit && (local === null || remoteTip === local)) {
      return { branch, commit: null, created: false, url: null, skipped };
    }
    await git(root, ['update-ref', `refs/heads/${branch}`, tip, ...(local ? [local] : [''])]);
    const pushed = await git(root, ['push', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`], {
      timeout: NETWORK_TIMEOUT_MS,
    });
    const remoteUrl = await gitOrNull(root, ['remote', 'get-url', remote]);
    const url =
      pullRequestUrlFromPushOutput(pushed) ?? (remoteUrl ? pullRequestUrl(remoteUrl, branch, status.defaultBranch, await forgeKindOf(remoteUrl)) : null);
    return { branch, commit, created: remoteTip === null, url, skipped };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** 今あるブランチの PR を作る画面の URL（会話のカードの「PR」から開く）。分からなければ null */
export async function gitPullRequestUrl(projectRoot: string, branch: string): Promise<string | null> {
  const status = await gitStatus(projectRoot);
  if (!status?.remote) return null;
  const root = await requireRoot(projectRoot);
  const remoteUrl = await gitOrNull(root, ['remote', 'get-url', status.remote]);
  return remoteUrl ? pullRequestUrl(remoteUrl, checkRef(branch, tc('ref', 'ブランチ')), status.defaultBranch, await forgeKindOf(remoteUrl)) : null;
}

// ---- エージェント（会話の AI・CLI）向け: プロジェクトのフォルダの中だけを扱う ----
// パスはプロジェクトのフォルダからの相対で受け取り・返す。モノレポの中のプロジェクトで、サービスのコードなど
// プロジェクトの外の変更を巻き込まないため（外の変更は数だけ見せて、触らない）。

export type ProjectGitStatus = {
  branch: string | null;
  defaultBranch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  remote: string | null;
  /** プロジェクトの中の変更（ステージの有無は問わない）。path はプロジェクトのフォルダからの相対 */
  changes: GitChange[];
  /** プロジェクトの外の変更の数（触らない） */
  outside: number;
  inProgress: GitStatus['inProgress'];
};

export async function projectGitStatus(projectRoot: string): Promise<ProjectGitStatus | null> {
  const s = await gitStatus(projectRoot);
  if (!s) return null;
  const inside = new Map<string, GitChange>();
  const outside = new Set<string>();
  for (const c of [...s.conflicts, ...s.staged, ...s.unstaged]) {
    if (!c.path.startsWith(s.prefix)) {
      outside.add(c.path);
      continue;
    }
    const rel = c.path.slice(s.prefix.length);
    if (!inside.has(rel)) inside.set(rel, { ...c, path: rel, ...(c.origPath ? { origPath: c.origPath.slice(s.prefix.length) } : {}) });
  }
  return {
    branch: s.branch,
    defaultBranch: s.defaultBranch,
    upstream: s.upstream,
    ahead: s.ahead,
    behind: s.behind,
    remote: s.remote,
    changes: [...inside.values()],
    outside: outside.size,
    inProgress: s.inProgress,
  };
}

const KIND_WORD: Record<GitChangeKind, string> = { M: tc('git', '変更'), A: tc('git', '追加'), D: tc('git', '削除'), R: tc('git', '名前変更'), '?': tc('git', '新規'), U: tc('git', '衝突') };

/** 状態を人と AI が読む文にする（変更は多ければフォルダごとに数える）。 */
export function describeProjectGit(s: ProjectGitStatus | null, opts: { maxFiles?: number } = {}): string {
  if (!s) return t('git 管理外のプロジェクトです');
  const lines: string[] = [];
  lines.push(t('ブランチ: {branch}', { branch: s.branch ?? t('（ブランチに乗っていない）') }) + (s.defaultBranch ? t('（既定のブランチ: {branch}）', { branch: s.defaultBranch }) : ''));
  if (!s.remote) lines.push(t('リモート: なし（push できない）'));
  else if (!s.upstream) lines.push(t('リモート: {remote}（このブランチはまだ push していない）', { remote: s.remote }));
  else lines.push(t('リモート: {remote}（push していないコミット {ahead}・取り込んでいないコミット {behind}）', { remote: s.upstream, ahead: s.ahead, behind: s.behind }));
  if (s.inProgress) lines.push(t('途中の操作: {op}', { op: s.inProgress }));
  if (s.changes.length === 0) lines.push(t('プロジェクトの中の変更: なし'));
  else {
    lines.push(t('プロジェクトの中の変更: {n} 件', { n: s.changes.length }));
    const max = opts.maxFiles ?? 40;
    if (s.changes.length <= max) {
      for (const c of s.changes) lines.push(`  ${KIND_WORD[c.kind]} ${c.path}`);
    } else {
      const byDir = new Map<string, Map<GitChangeKind, number>>();
      for (const c of s.changes) {
        const dir = c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/') + 1) : './';
        const m = byDir.get(dir) ?? new Map<GitChangeKind, number>();
        m.set(c.kind, (m.get(c.kind) ?? 0) + 1);
        byDir.set(dir, m);
      }
      for (const [dir, m] of byDir) lines.push(`  ${dir}: ${[...m].map(([k, n]) => `${KIND_WORD[k]} ${n}`).join(t('・'))}`);
    }
  }
  if (s.outside > 0) lines.push(t('プロジェクトの外の変更: {n} 件（触らない）', { n: s.outside }));
  return lines.join('\n');
}

/** プロジェクトのフォルダからの相対パスを、リポジトリのルートからの相対にする（フォルダの外は断る）。 */
async function projectPaths(projectRoot: string, paths: string[] | undefined): Promise<{ root: string; repoPaths: string[] }> {
  const root = await requireRoot(projectRoot);
  const prefix = (await git(projectRoot, ['rev-parse', '--show-prefix'])).trim();
  const list = paths && paths.length > 0 ? paths : ['.'];
  const repoPaths = list.map((p) => {
    if (typeof p !== 'string' || !p.trim() || p.startsWith('-') || path.isAbsolute(p)) throw new GitError(t('扱えないパスです: {path}', { path: p }));
    const rel = path.posix.normalize(p.trim().replace(/\\/g, '/'));
    if (rel === '..' || rel.startsWith('../')) throw new GitError(t('プロジェクトのフォルダの外です: {path}', { path: p }));
    const joined = path.posix.join(prefix, rel);
    return joined === '' || joined === '.' ? '.' : joined.replace(/\/$/, '');
  });
  return { root, repoPaths };
}

/** 既定のブランチ（か detached HEAD）の上なら断る。エージェントは新しいブランチを切ってから積む */
async function requireWorkBranch(projectRoot: string, refusal: string): Promise<GitStatus> {
  const s = await gitStatus(projectRoot);
  if (!s) throw new GitError(t('git 管理外のプロジェクトです'));
  if (!s.branch) throw new GitError(t('ブランチに乗っていません（detached HEAD）'));
  const def = s.defaultBranch ?? (s.branch === 'main' || s.branch === 'master' ? s.branch : null);
  if (s.branch === def) throw new GitError(t('既定のブランチ（{branch}）には{refusal}。先に新しいブランチを切るか、PR を作ってください', { branch: def, refusal }));
  return s;
}

/**
 * プロジェクトの中の変更（paths を渡せばそれだけ。省略でプロジェクトのフォルダ全部）をコミットする。
 * 先にステージしてあった他のファイルは巻き込まない（`git commit -- <paths>`）。既定のブランチの上では断る。
 */
export async function gitCommitProject(
  projectRoot: string,
  message: string,
  paths?: string[],
): Promise<{ commit: string; files: number; output: string }> {
  const msg = message.trim();
  if (!msg) throw new GitError(t('コミットのメッセージが空です'));
  await requireWorkBranch(projectRoot, t('直接コミットしません'));
  const { root, repoPaths } = await projectPaths(projectRoot, paths);
  await git(root, ['add', '--all', '--', ...repoPaths]);
  const staged = (await gitOut(root, ['diff', '--cached', '--name-only', '-z', '--', ...repoPaths])).split('\0').filter(Boolean);
  if (staged.length === 0) throw new GitError(t('コミットする変更がありません'));
  const output = await git(root, ['commit', '-m', msg, '--', ...repoPaths]);
  const commit = (await gitOut(root, ['rev-parse', '--short', 'HEAD'])).trim();
  return { commit, files: staged.length, output };
}

/** 今のブランチを push し、PR（GitLab なら MR）を作る画面の URL を添える（分からなければ null）。既定のブランチの上では断る。 */
export async function gitPushWithPr(projectRoot: string): Promise<{ branch: string; url: string | null; output: string }> {
  const { branch } = await requireWorkBranch(projectRoot, t('直接 push しません'));
  const pushed = await gitPush(projectRoot);
  const url = pullRequestUrlFromPushOutput(pushed.output) ?? (await gitPullRequestUrl(projectRoot, branch!));
  return { branch: branch!, url, output: pushed.output };
}

// ---- PR / MR を作る（会話の AI・CLI）----
// トークンはリモートと同じホストのものだけを使う（gh のログイン → git の credential helper の順）。
// 取れない・GitHub/GitLab 以外なら作らずに、PR を作る画面の URL を返す（人がそこで作る）。

export type PrHost = { kind: 'github' | 'gitlab'; host: string; repo: string; api: string };

/** リモートから PR を作る API の先。GitHub・GitLab 以外は null。 */
export function prHostOf(remoteUrl: string, kind?: ForgeKind | null): PrHost | null {
  const web = remoteWebUrl(remoteUrl);
  if (!web) return null;
  const u = new URL(web);
  const repo = u.pathname.replace(/^\/+/, '');
  const k = kind ?? forgeKindByName(u.host);
  if (k === 'github') return { kind: 'github', host: u.host, repo, api: u.host === 'github.com' ? 'https://api.github.com' : `https://${u.host}/api/v3` };
  if (k === 'gitlab') return { kind: 'gitlab', host: u.host, repo, api: `https://${u.host}/api/v4` };
  return null;
}

export type ForgeKind = 'github' | 'gitlab';

/** ホスト名だけで分かる種類（github / gitlab を名前に含む） */
function forgeKindByName(host: string): ForgeKind | null {
  if (host === 'github.com' || host.includes('github')) return 'github';
  if (host.includes('gitlab')) return 'gitlab';
  return null;
}

/**
 * リモートの種類。名前で分からない自前ホストの GitLab（例: code.example.co.jp）は、
 * この PC の glab がそのホストにログインしているか、環境変数 GNOSIS_ECHO_GITLAB_HOST で指したときだけ GitLab とみなす
 * （PR / MR の確認と同じ。プロジェクトから来た名前だけでは決めない）
 */
export async function forgeKindOf(remoteUrl: string): Promise<ForgeKind | null> {
  const web = remoteWebUrl(remoteUrl);
  if (!web) return null;
  const host = new URL(web).hostname.toLowerCase();
  const byName = forgeKindByName(host);
  if (byName) return byName;
  const selfHosted = (process.env.GNOSIS_ECHO_GITLAB_HOST ?? '').trim().toLowerCase();
  if (selfHosted && selfHosted === host) return 'gitlab';
  return (await glabHosts(host).catch(() => [] as string[])).includes(host) ? 'gitlab' : null;
}

export type OpenPrResult = {
  branch: string;
  /** created 作った / exists 既にあった / manual 作れなかった（url は作る画面） */
  state: 'created' | 'exists' | 'manual';
  /** PR（manual なら PR を作る画面）。分からなければ null */
  url: string | null;
  /** manual のときの理由 */
  reason?: string;
};

export type FetchLike = (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

/** API で PR（MR）を作る。既にあればそれを返す。base が null なら API でリポジトリの既定ブランチを引く。 */
export async function createPrViaApi(
  h: PrHost,
  token: string,
  pr: { branch: string; base: string | null; title: string; body: string; draft?: boolean },
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ state: 'created' | 'exists'; url: string }> {
  const call = async (method: string, p: string, body?: unknown) => {
    const headers: Record<string, string> =
      h.kind === 'github'
        ? { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
        : { Authorization: `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetchImpl(h.api + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, ok: res.ok, data };
  };
  const fail = (what: string, r: { status: number; data: Record<string, unknown> }) => {
    const errs = Array.isArray(r.data.errors) ? r.data.errors.map((e) => (e as { message?: string }).message ?? '').filter(Boolean) : [];
    const msg = [r.data.message, ...errs].filter(Boolean).map(String).join(' / ');
    if (r.status === 401) return new GitError(t('{what}: {host} のログインが通りませんでした（401）', { what, host: h.host }));
    if (r.status === 403 || r.status === 404) return new GitError(t('{what}: このリポジトリに PR を作る権限が無いか、トークンの権限が足りません（{detail}）', { what, detail: `${r.status}${msg ? `: ${msg}` : ''}` }));
    return new GitError(`${what} (${r.status})${msg ? `: ${msg}` : ''}`);
  };

  if (h.kind === 'github') {
    let base = pr.base;
    if (!base) {
      const r = await call('GET', `/repos/${h.repo}`);
      if (!r.ok) throw fail(t('リポジトリを読めませんでした'), r);
      base = String(r.data.default_branch ?? '');
    }
    const r = await call('POST', `/repos/${h.repo}/pulls`, { title: pr.title, body: pr.body, head: pr.branch, base, draft: pr.draft === true });
    if (r.ok) return { state: 'created', url: String(r.data.html_url) };
    if (r.status === 422 && JSON.stringify(r.data).includes('already exists')) {
      const owner = h.repo.split('/')[0];
      const list = await call('GET', `/repos/${h.repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${pr.branch}`)}`);
      const first = Array.isArray(list.data) ? (list.data[0] as { html_url?: string } | undefined) : undefined;
      if (first?.html_url) return { state: 'exists', url: first.html_url };
    }
    throw fail(t('PR を作れませんでした'), r);
  }

  const proj = `/projects/${encodeURIComponent(h.repo)}`;
  let base = pr.base;
  if (!base) {
    const r = await call('GET', proj);
    if (!r.ok) throw fail(t('リポジトリを読めませんでした'), r);
    base = String(r.data.default_branch ?? '');
  }
  const title = pr.draft && !/^draft:/i.test(pr.title) ? `Draft: ${pr.title}` : pr.title;
  const r = await call('POST', `${proj}/merge_requests`, { source_branch: pr.branch, target_branch: base, title, description: pr.body });
  if (r.ok) return { state: 'created', url: String(r.data.web_url) };
  if (r.status === 409) {
    const list = await call('GET', `${proj}/merge_requests?state=opened&source_branch=${encodeURIComponent(pr.branch)}`);
    const first = Array.isArray(list.data) ? (list.data[0] as { web_url?: string } | undefined) : undefined;
    if (first?.web_url) return { state: 'exists', url: first.web_url };
  }
  throw fail(t('MR を作れませんでした'), r);
}

/** Finder から起動したアプリの PATH には Homebrew が無いので、よくある置き場も探す。 */
function findTool(name: string): string | null {
  if (process.platform === 'win32') return name;
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')];
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      // 次の置き場
    }
  }
  return null;
}

/** リモートと同じホストのトークン。gh / glab のログイン → git の credential helper → echo の「接続」。無ければ null。 */
async function tokenFor(root: string, h: PrHost): Promise<string | null> {
  if (h.kind === 'github') {
    const gh = cliLoginAllowed('github') ? findTool('gh') : null;
    if (gh) {
      try {
        const { stdout } = await execFileP(gh, ['auth', 'token', '--hostname', h.host], { timeout: LOCAL_TIMEOUT_MS, env: gitEnv() });
        if (stdout.trim()) return stdout.trim();
      } catch {
        // gh にログインしていない
      }
    }
  }
  if (h.kind === 'gitlab') {
    // glab auth login 済みならそのトークン（PR / MR の確認と同じ）
    const glab = await glabToken(h.host).catch(() => null);
    if (glab) return glab;
  }
  const out = await new Promise<string | null>((resolve) => {
    const child = execFile('git', ['-C', root, 'credential', 'fill'], { timeout: LOCAL_TIMEOUT_MS, env: gitEnv() }, (err, stdout) =>
      resolve(err ? null : stdout),
    );
    child.stdin?.end(`protocol=https\nhost=${h.host}\n\n`);
  });
  const pw = out ? /^password=(.*)$/m.exec(out)?.[1]?.trim() : null;
  if (pw) return pw;
  // echo の「接続」でつないだトークン（gh も git の資格情報も無い PC）。送ってよいホストは参照の読み取りと同じ完全一致で決める。読めない値は無いのと同じに扱う
  const service = tokenServiceFor(`https://${h.host}`);
  const saved = service ? await connectionToken(service).catch(() => null) : null;
  // gh-cli で返るのは、上でこのホストのログインが無かった gh の別のホスト（GitHub Enterprise など）のトークン。ここへは送らない
  return saved && saved.via !== 'gh-cli' ? saved.token : null;
}

/** ログインが無いときの理由と、次にすること */
function noLoginReason(h: PrHost): string {
  // 「接続」のトークンを使えるホストでだけ、つなぎ方として案内する
  const connect = tokenServiceFor(`https://${h.host}`) !== null;
  const how =
    h.kind === 'github'
      ? connect
        ? t('echo の「設定 → GitHub・GitLab」で GitHub をつなぐか、ターミナルで gh auth login してください')
        : t('ターミナルで gh auth login するか、git の credential helper にトークンを入れてください')
      : connect
        ? t('echo の「設定 → GitHub・GitLab」で GitLab をつなぐか、ターミナルで glab auth login してください')
        : t('ターミナルで glab auth login するか、git の credential helper にトークンを入れてください');
  return t('{host} のログインが見つかりませんでした（{how}）', { host: h.host, how });
}

/**
 * 今のブランチの PR（GitLab なら MR）を作る。push していなければ先に push する。既定のブランチの上では断る。
 * 作れないとき（ログインが無い・権限が無い・GitHub/GitLab 以外）は state: 'manual' で PR を作る画面の URL を返す。
 */
export async function gitOpenPullRequest(
  projectRoot: string,
  pr: { title: string; body?: string; draft?: boolean },
  /** そのホストへの送り方（glab に設定したプロキシなど）。無ければ普通の fetch */
  netFor?: (h: PrHost) => Promise<{ fetchImpl: FetchLike } | null>,
): Promise<OpenPrResult> {
  const title = pr.title.trim();
  if (!title) throw new GitError(t('PR の題が空です'));
  const status = await requireWorkBranch(projectRoot, t('PR を出せません'));
  if (!status.remote) throw new GitError(t('リモートがありません'));
  const branch = status.branch!;
  const root = await requireRoot(projectRoot);
  let pushed = '';
  if (!status.upstream || status.ahead > 0) pushed = (await gitPush(projectRoot)).output;
  const remoteUrl = await gitOrNull(root, ['remote', 'get-url', status.remote]);
  const kind = remoteUrl ? await forgeKindOf(remoteUrl) : null;
  const manualUrl = pullRequestUrlFromPushOutput(pushed) ?? (remoteUrl ? pullRequestUrl(remoteUrl, branch, status.defaultBranch, kind) : null);
  const h = remoteUrl ? prHostOf(remoteUrl, kind) : null;
  if (!h) return { branch, state: 'manual', url: manualUrl, reason: t('GitHub・GitLab 以外のリモートなので、PR はリモートのサイトで作ってください') };
  const token = await tokenFor(root, h);
  if (!token) {
    return { branch, state: 'manual', url: manualUrl, reason: noLoginReason(h) };
  }
  try {
    const net = netFor ? await netFor(h) : null;
    const made = await createPrViaApi(h, token, { branch, base: status.defaultBranch, title, body: pr.body?.trim() ?? '', draft: pr.draft }, net?.fetchImpl);
    return { branch, ...made };
  } catch (e) {
    // 権限・中身の問題でも、人が作る画面は渡せる
    return { branch, state: 'manual', url: manualUrl, reason: e instanceof Error ? e.message : String(e) };
  }
}

// ---- Issue を作る（会話の AI・画面・CLI）----
// トークンは PR と同じ（リモートと同じホストの gh / glab のログイン → git の credential helper → echo の「接続」）。
// 作れないときは、題と本文を入れた Issue の作成画面の URL を返す（人がそこで作る）。

export type CreateIssueResult = {
  /** created 作った / manual 作れなかった（url は作る画面） */
  state: 'created' | 'manual';
  /** Issue（manual なら作る画面）。分からなければ null */
  url: string | null;
  /** 作った Issue の番号 */
  number?: number;
  /** manual のときの理由 */
  reason?: string;
  /** 出す前に伏せた秘密らしい値の数（題と本文。0 なら無し） */
  masked: number;
  /** 頼んだのに付かなかった担当者・ラベルなど（権限が足りないときなど）。全部付いたら無い */
  dropped?: string[];
  /** 作る画面の URL に本文が入り切らず一部を省いたときの、省く前の全文（秘密らしい値は伏せてある）。省いていなければ無い */
  fullBody?: string;
};

/** API で Issue を作る */
export async function createIssueViaApi(
  h: PrHost,
  token: string,
  issue: { title: string; body: string; fields?: ResolvedIssueFields | null },
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ url: string; number?: number; dropped?: string[] }> {
  const github = h.kind === 'github';
  const headers: Record<string, string> = github
    ? { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' }
    : { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const url = github ? `${h.api}/repos/${h.repo}/issues` : `${h.api}/projects/${encodeURIComponent(h.repo)}/issues`;
  const body = { title: issue.title, ...(github ? { body: issue.body } : { description: issue.body }), ...issue.fields?.payload };
  const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) {
    const n = Number(github ? data.number : data.iid);
    const dropped = issue.fields ? droppedIssueFields(h.kind, issue.fields.names, data) : [];
    return { url: String(github ? data.html_url : data.web_url), ...(Number.isFinite(n) ? { number: n } : {}), ...(dropped.length ? { dropped } : {}) };
  }
  const msg = data.message ? String(typeof data.message === 'string' ? data.message : JSON.stringify(data.message)) : '';
  if (res.status === 401) throw new GitError(t('Issue を作れませんでした: {host} のログインが通りませんでした（401）', { host: h.host }));
  if (res.status === 403 || res.status === 404 || res.status === 410) {
    throw new GitError(t('Issue を作れませんでした: Issue を作る権限が無いか、Issue が使えないリポジトリです（{detail}）', { detail: `${res.status}${msg ? `: ${msg}` : ''}` }));
  }
  throw new GitError(`${t('Issue を作れませんでした')} (${res.status})${msg ? `: ${msg}` : ''}`);
}

/** Issue に添える写し。png はバイト列（名前は昔のまま。type が無ければ PNG、JPEG なら type: 'image/jpeg'） */
export type IssueImage = { png: Uint8Array; name?: string; type?: 'image/png' | 'image/jpeg' };

/** 写しを上げる通信（GitLab は multipart で送るので本文は文字に限らない） */
export type UploadFetchLike = (
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: string | FormData },
) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

/** GitHub で写しを置く枝。コードの枝とは履歴がつながらない（要らなければ枝ごと消せば写しも消える） */
export const ISSUE_IMAGE_BRANCH = 'echo-issue-images';

/** 写しのファイル名（年月のフォルダ・時刻・乱数。同じ名前で上書きしない） */
export function issueImagePath(now: Date = new Date(), rand: string = Math.random().toString(36).slice(2, 8), ext: 'png' | 'jpg' = 'png'): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const ym = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}`;
  const stamp = `${ym}-${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `${ym}/${stamp}-${rand.replace(/[^a-z0-9]/gi, '') || 'x'}.${ext}`;
}

/**
 * Issue に添える写しを、その Issue を作るリポジトリに上げ、本文に貼る Markdown を返す。
 * GitHub は API で Issue に画像を付けられないので、画像だけの枝（ISSUE_IMAGE_BRANCH）に置いて参照する（無ければ空の履歴から作る）。
 * GitLab はプロジェクトのアップロード（Issue に貼るのと同じ扱い）
 */
export async function uploadIssueImage(
  h: PrHost,
  token: string,
  image: IssueImage,
  fetchImpl: UploadFetchLike = fetch as unknown as UploadFetchLike,
  file: string = issueImagePath(undefined, undefined, image.type === 'image/jpeg' ? 'jpg' : 'png'),
): Promise<{ url: string; markdown: string }> {
  const mime = image.type ?? 'image/png';
  const alt = (image.name ?? t('画面の写し')).replace(/[[\]\n]/g, ' ');
  const b64 = Buffer.from(image.png).toString('base64');
  const fail = (r: { status: number; data: Record<string, unknown> }) => {
    const msg = r.data.message ? String(typeof r.data.message === 'string' ? r.data.message : JSON.stringify(r.data.message)) : '';
    if (r.status === 401) return new GitError(t('写しを上げられませんでした: {host} のログインが通りませんでした（401）', { host: h.host }));
    return new GitError(`${t('写しを上げられませんでした')} (${r.status})${msg ? `: ${msg}` : ''}`);
  };
  if (h.kind === 'gitlab') {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(image.png)], { type: mime }), file.split('/').pop() ?? 'screen.png');
    const res = await fetchImpl(`${h.api}/projects/${encodeURIComponent(h.repo)}/uploads`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof data.url !== 'string') throw fail({ status: res.status, data });
    // url はプロジェクトからの相対（/uploads/…）。同じプロジェクトの Issue ならそのまま表示される
    const url = data.url;
    return { url, markdown: `![${alt}](${url})` };
  }
  const call = async (method: string, p: string, body: unknown) => {
    const res = await fetchImpl(h.api + p, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, ok: res.ok, data };
  };
  const message = t('Issue の写しを置く');
  const enc = file.split('/').map(encodeURIComponent).join('/');
  const put = await call('PUT', `/repos/${h.repo}/contents/${enc}`, { message, content: b64, branch: ISSUE_IMAGE_BRANCH });
  if (!put.ok) {
    // 枝がまだ無い（404 / 422）: 写しだけを入れた、親の無いコミットから枝を作る
    if (put.status !== 404 && put.status !== 422) throw fail(put);
    const blob = await call('POST', `/repos/${h.repo}/git/blobs`, { content: b64, encoding: 'base64' });
    if (!blob.ok) throw fail(blob);
    const tree = await call('POST', `/repos/${h.repo}/git/trees`, { tree: [{ path: file, mode: '100644', type: 'blob', sha: blob.data.sha }] });
    if (!tree.ok) throw fail(tree);
    const commit = await call('POST', `/repos/${h.repo}/git/commits`, { message, tree: tree.data.sha, parents: [] });
    if (!commit.ok) throw fail(commit);
    const ref = await call('POST', `/repos/${h.repo}/git/refs`, { ref: `refs/heads/${ISSUE_IMAGE_BRANCH}`, sha: commit.data.sha });
    if (!ref.ok) throw fail(ref);
  }
  const url = `https://${h.host}/${h.repo}/blob/${ISSUE_IMAGE_BRANCH}/${enc}?raw=true`;
  return { url, markdown: `![${alt}](${url})` };
}

/** 出す先のリポジトリで選べる担当者・ラベルなど。出す先が無い・GitHub/GitLab 以外・ログインが無いなら null（読めなければ投げる） */
export async function gitIssueOptions(
  projectRoot: string,
  fetchImpl?: FetchLike,
  netFor?: (h: PrHost) => Promise<{ fetchImpl: FetchLike } | null>,
): Promise<IssueOptions | null> {
  const remoteUrl = await issueRepoUrlRaw(projectRoot);
  const h = remoteUrl ? prHostOf(remoteUrl, await forgeKindOf(remoteUrl)) : null;
  if (!h) return null;
  const token = await tokenFor((await repoRoot(projectRoot)) ?? projectRoot, h);
  if (!token) return null;
  const net = !fetchImpl && netFor ? await netFor(h) : null;
  const send = fetchImpl ?? net?.fetchImpl;
  return withRecentUse(h, token, await issueOptionsViaApi(h, token, send), send);
}

/** 作成画面の URL の長さの上限。長すぎる URL はブラウザ・サーバーが受け付けない */
const ISSUE_URL_MAX = 7000;

/**
 * 作成画面の URL に入る本文を選ぶ。candidates は長い順で、初めて入ったものを使う。どれも入らなければ、一番短いものを入る所で切る。
 * 題だけの画面は開かない（何が起きたのかが届かない。#1668）
 */
function issueFormUrl(urlOf: (body: string) => string | null, candidates: string[]): { url: string | null; cut: boolean } {
  const fits = (body: string) => (urlOf(body)?.length ?? 0) <= ISSUE_URL_MAX;
  const at = candidates.findIndex(fits);
  if (at >= 0) return { url: urlOf(candidates[at]), cut: at > 0 };
  // 文字の途中（サロゲートペア）で切ると URL にできないので、文字の単位で数える
  const chars = [...candidates[candidates.length - 1]];
  const head = (n: number) => `${chars.slice(0, n).join('').trimEnd()}\n\n${t('（入り切らないため、ここから先を省きました）')}`;
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(head(mid))) lo = mid;
    else hi = mid - 1;
  }
  return { url: urlOf(lo > 0 ? head(lo) : ''), cut: true };
}

/**
 * 開いているプロジェクトの push 先のリポジトリに Issue を作る。
 * 作れないとき（ログインが無い・権限が無い・GitHub/GitLab 以外）は state: 'manual' で作成画面の URL を返す。
 * fields の名前がリポジトリに無いときは、何も作らずに候補を添えて投げる。
 * shorter は body が作成画面の URL に入り切らないときに代わりに使う短い版（長い順）。API で作るときは使わない。
 */
export async function gitCreateIssue(
  projectRoot: string,
  issue: { title: string; body?: string; shorter?: string[]; image?: IssueImage; images?: IssueImage[]; fields?: IssueFields },
  fetchImpl?: FetchLike,
  uploadFetch?: UploadFetchLike,
  /** そのホストへの送り方（glab に設定したプロキシなど）。呼んだ側が決める。無ければ普通の fetch */
  netFor?: (h: PrHost) => Promise<{ fetchImpl: FetchLike; uploadFetch: UploadFetchLike } | null>,
): Promise<CreateIssueResult> {
  // 外へ出る直前に、秘密らしい値（鍵・トークン・パスワード等）を形で伏せる。作成画面の URL にも伏せた方を使う
  const maskedTitle = maskSecrets(issue.title.trim());
  const maskedBody = maskSecrets(issue.body?.trim() ?? '');
  const title = maskedTitle.text;
  if (!title) throw new GitError(t('Issue の題が空です'));
  const body = maskedBody.text;
  const masked = maskedCount(maskedTitle.hits) + maskedCount(maskedBody.hits);
  const remoteUrl = await issueRepoUrlRaw(projectRoot);
  if (!remoteUrl) throw new GitError(t('Issue を出すリポジトリが決まっていません。右上の「Issue」の「リポジトリを選ぶ」か、gnosis-echo git issue --repo <URL> で選んでください'));
  const kind = await forgeKindOf(remoteUrl);
  const wanted = cleanIssueFields(issue.fields);
  const forUrl = issueFieldsForUrl(kind, wanted);
  const formUrl = (text: string) => {
    const url = issueUrl(redactCredentials(remoteUrl), title, `${text}${forUrl.body}`, kind);
    return url && `${url}${forUrl.query}`;
  };
  // 作成画面には写しを渡せない（呼んだ側がクリップボードに入れる）。貼り忘れに気づけるよう、貼る場所を本文に残す（本文を省いても残す）
  const paste = issue.image ? t('（ここに画面の写しを貼り付けてください）') : '';
  const withPaste = (text: string) => [text, paste].filter(Boolean).join('\n\n');
  const form = issueFormUrl((text) => formUrl(withPaste(text)), [body, ...(issue.shorter ?? []).map((x) => maskSecrets(x.trim()).text)]);
  const manual = { state: 'manual' as const, url: form.url, masked, ...(form.cut ? { fullBody: withPaste(body) } : {}) };
  const h = prHostOf(remoteUrl, kind);
  if (!h) return { ...manual, reason: t('GitHub・GitLab 以外のリモートなので、Issue はリモートのサイトで作ってください') };
  const root = (await repoRoot(projectRoot)) ?? projectRoot;
  const token = await tokenFor(root, h);
  if (!token) {
    return { ...manual, reason: noLoginReason(h) };
  }
  const manualBecause = (e: unknown): CreateIssueResult => ({ ...manual, reason: e instanceof Error ? e.message : String(e) });
  let net: { fetchImpl: FetchLike; uploadFetch: UploadFetchLike } | null;
  let options: IssueOptions | null;
  try {
    net = !fetchImpl && netFor ? await netFor(h) : null;
    options = wanted ? await issueOptionsViaApi(h, token, fetchImpl ?? net?.fetchImpl) : null;
  } catch (e) {
    return manualBecause(e);
  }
  // 無い名前はここで投げる（写しを上げる前に止める）
  const fields = wanted && options ? resolveIssueFields(h.kind, wanted, options) : null;
  try {
    // 写しは先に上げ、本文の終わりに貼る（上げられなければ作らずに作成画面へ。写しは呼んだ側がクリップボードに入れる）
    const shots: string[] = [];
    for (const image of [...(issue.image ? [issue.image] : []), ...(issue.images ?? [])]) shots.push((await uploadIssueImage(h, token, image, uploadFetch ?? net?.uploadFetch)).markdown);
    const withShot = [body, ...shots].filter(Boolean).join('\n\n');
    const made = await createIssueViaApi(h, token, { title, body: withShot, fields }, fetchImpl ?? net?.fetchImpl);
    return { state: 'created', ...made, masked };
  } catch (e) {
    return manualBecause(e);
  }
}

/** PR / MR の URL（GitHub の …/pull/<n>・GitLab の …/-/merge_requests/<n>）から、ホスト・リポジトリ・番号。それ以外は null */
export function changeRequestOf(url: string): { host: string; repo: string; number: number; kind: ForgeKind } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
  const mr = /^\/([\w.-]+(?:\/[\w.-]+)+)\/-\/merge_requests\/([1-9]\d*)\/?$/.exec(u.pathname);
  if (mr) return { host: u.host, repo: mr[1], number: Number(mr[2]), kind: 'gitlab' };
  const pr = /^\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/.exec(u.pathname);
  if (pr) return { host: u.host, repo: pr[1], number: Number(pr[2]), kind: 'github' };
  return null;
}

/** PR / MR にコメントを付ける（GitHub は Issue のコメント、GitLab は MR の notes）。できたコメントの URL を返す */
export async function createChangeCommentViaApi(
  h: PrHost,
  token: string,
  change: { number: number; url: string },
  body: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<{ url: string }> {
  const github = h.kind === 'github';
  const headers: Record<string, string> = github
    ? { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' }
    : { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const url = github ? `${h.api}/repos/${h.repo}/issues/${change.number}/comments` : `${h.api}/projects/${encodeURIComponent(h.repo)}/merge_requests/${change.number}/notes`;
  const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ body }) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) {
    if (github) return { url: typeof data.html_url === 'string' ? data.html_url : change.url };
    return { url: typeof data.id === 'number' ? `${change.url}#note_${data.id}` : change.url };
  }
  const msg = data.message ? String(typeof data.message === 'string' ? data.message : JSON.stringify(data.message)) : '';
  if (res.status === 401) throw new GitError(t('コメントを付けられませんでした: {host} のログインが通りませんでした（401）', { host: h.host }));
  if (res.status === 403 || res.status === 404) throw new GitError(t('コメントを付けられませんでした: コメントする権限が無いか、PR / MR が見つかりません（{detail}）', { detail: `${res.status}${msg ? `: ${msg}` : ''}` }));
  throw new GitError(`${t('コメントを付けられませんでした')} (${res.status})${msg ? `: ${msg}` : ''}`);
}

/**
 * PR / MR にコメントを付ける。付けられるのは、テスト先の push 先と同じリポジトリの PR / MR だけ。
 * 付けられないとき（ログイン・権限が無い・別のリポジトリ）は state: 'manual' で、その PR / MR の URL を返す（本文は呼んだ側が渡す）
 */
export async function gitCommentOnChange(
  projectRoot: string,
  comment: { url: string; body: string; images?: IssueImage[] },
  fetchImpl?: FetchLike,
  uploadFetch?: UploadFetchLike,
  netFor?: (h: PrHost) => Promise<{ fetchImpl: FetchLike; uploadFetch: UploadFetchLike } | null>,
): Promise<CreateIssueResult> {
  const target = changeRequestOf(comment.url);
  if (!target) throw new GitError(t('PR / MR の URL ではありません'));
  const masked = maskSecrets(comment.body.trim());
  const body = masked.text;
  if (!body) throw new GitError(t('コメントの本文が空です'));
  const result = { url: comment.url, masked: maskedCount(masked.hits) };
  const remoteUrl = await gitRemoteUrlRaw(projectRoot);
  if (!remoteUrl) throw new GitError(t('リモートがありません'));
  const h = prHostOf(remoteUrl, await forgeKindOf(remoteUrl));
  if (!h || h.kind !== target.kind || h.host.toLowerCase() !== target.host.toLowerCase() || h.repo.replace(/\.git$/, '').toLowerCase() !== target.repo.toLowerCase()) {
    return { state: 'manual', ...result, reason: t('テスト先の push 先と別のリポジトリの PR / MR なので、コメントは PR / MR の画面で付けてください') };
  }
  const root = await requireRoot(projectRoot);
  const token = await tokenFor(root, h);
  if (!token) {
    return { state: 'manual', ...result, reason: noLoginReason(h) };
  }
  try {
    const net = !fetchImpl && netFor ? await netFor(h) : null;
    const shots: string[] = [];
    for (const image of comment.images ?? []) shots.push((await uploadIssueImage(h, token, image, uploadFetch ?? net?.uploadFetch)).markdown);
    const made = await createChangeCommentViaApi(h, token, { number: target.number, url: comment.url }, [body, ...shots].join('\n\n'), fetchImpl ?? net?.fetchImpl);
    return { state: 'created', ...result, url: made.url };
  } catch (e) {
    return { state: 'manual', ...result, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** push 先のリモートの URL（そのまま。API の先を決めるのに使う）。リモートが無ければ null */
/**
 * Issue を出すリポジトリのリモートの URL（生）。リモートが無ければ null。
 * 追っているリモートが GitHub・GitLab でないとき（手元の中継用の bare リポジトリなど）は、
 * origin → ほかのリモートの順に GitHub・GitLab のものを探して使う。見つからなければ追っているリモートのまま。
 */
async function gitRemoteUrlRaw(projectRoot: string): Promise<string | null> {
  const root = await repoRoot(projectRoot);
  if (!root) return null;
  const status = await gitStatus(projectRoot);
  if (!status?.remote) return null;
  const tracked = await gitOrNull(root, ['remote', 'get-url', status.remote]);
  if (tracked && (await forgeKindOf(tracked))) return tracked;
  const remotes = (await gitOrNull(root, ['remote']))?.split(/\r?\n/).filter(Boolean) ?? [];
  const order = [...remotes.filter((r) => r === 'origin'), ...remotes.filter((r) => r !== 'origin' && r !== status.remote)];
  for (const r of order) {
    const url = await gitOrNull(root, ['remote', 'get-url', r]);
    if (url && (await forgeKindOf(url))) return url;
  }
  return tracked;
}

/** Issue を出すリポジトリ（生）。リモートがあればそれ、無ければ（URL だけで始めたテスト先など）人が選んだもの。どちらも無ければ null */
async function issueRepoUrlRaw(projectRoot: string): Promise<string | null> {
  return (await gitRemoteUrlRaw(projectRoot)) ?? readIssueRepo(projectRoot);
}

/** Issue を出すリポジトリの URL（認証情報は伏せる）。選び方は gitCreateIssue と同じ。決まっていなければ null。 */
export async function gitIssueRemoteUrl(projectRoot: string): Promise<string | null> {
  const url = await issueRepoUrlRaw(projectRoot);
  return url ? redactCredentials(url) : null;
}

/** Issue を出すリポジトリを人が選べるか（リモートがあるテスト先は、そのリモートに決まっている） */
export async function canChooseIssueRepo(projectRoot: string): Promise<boolean> {
  return (await gitRemoteUrlRaw(projectRoot)) === null;
}

/** リモートの無いテスト先で、Issue を出すリポジトリを選ぶ（この PC に覚える）。GitHub・GitLab のリポジトリの URL だけ。覚えた URL を返す */
export async function chooseIssueRepo(projectRoot: string, url: string): Promise<string> {
  if (!(await canChooseIssueRepo(projectRoot))) throw new GitError(t('このテスト先の Issue は、git のリモートのリポジトリに出します'));
  const web = remoteWebUrl(url);
  const kind = web ? await forgeKindOf(web) : null;
  const u = web && kind ? new URL(web) : null;
  // 画面からコピーした URL（…/issues・…/-/issues など）でも、リポジトリの所だけを取る
  const parts = u ? u.pathname.split('/-/')[0]!.split('/').filter(Boolean) : [];
  const repo = kind === 'github' ? parts.slice(0, 2) : parts;
  if (!u || repo.length < 2) throw new GitError(t('GitHub か GitLab のリポジトリの URL を入れてください'));
  const chosen = `https://${u.host}/${repo.join('/').replace(/\.git$/, '')}`;
  writeIssueRepo(projectRoot, chosen);
  return chosen;
}
