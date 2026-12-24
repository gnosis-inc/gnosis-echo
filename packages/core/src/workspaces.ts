/**
 * ワークスペース（会話 1 つ分の作業場所）。
 *
 * テスト先は git のチェックアウト（clone・手元のフォルダ・URL だけなら echo が git init したフォルダ）で、
 * これを「本線」と呼ぶ。会話を始めると、本線から git worktree と新しいブランチを切ってワークスペースにする
 * （Orca と同じ。会話どうしがファイルで衝突せず、終わったらそのブランチで PR を出す）。
 *
 * 置き場は呼び出し側が決める（アプリはアプリのデータの下）。一覧は保存せず git に聞く（branches.ts の listBranches）。
 * ログイン状態・会話・記録の鍵（sessionKeys）は本体リポジトリから作るので、ワークスペースをまたいで同じ。
 */
import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitFreeBranchName } from './git-sync';
import { KEY_FILE, repoIdentity } from './branches';
import { PROJECT_GITIGNORE } from './repo';

const execFileP = promisify(execFile);

const LOCAL_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 20_000;
// 呼び出しのたびに process.env を読む（読み込み時に写し取ると、後から入れた名前が届かない）
const gitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_TERMINAL_PROMPT: '0' });

/** git にユーザー名が設定されていない PC でも echo 自身のコミットは通す */
const ECHO_IDENTITY = ['-c', 'user.name=gnosis-echo', '-c', 'user.email=noreply@gnosis-echo.com'];

async function git(cwd: string, args: string[], timeout = LOCAL_TIMEOUT_MS): Promise<string> {
  try {
    const { stdout } = await execFileP('git', ['-C', cwd, ...args], { timeout, env: gitEnv() });
    return stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; code?: unknown; message?: string };
    if (err.code === 'ENOENT') throw new Error(t('git が見つかりません'));
    throw new Error((err.stderr ?? '').trim() || (err.message ?? String(e)));
  }
}

async function gitOrNull(cwd: string, args: string[], timeout?: number): Promise<string | null> {
  try {
    return await git(cwd, args, timeout);
  } catch {
    return null;
  }
}

/** echo がコミットするときの引数。この PC にユーザー名があればそれを使う */
async function commitArgs(cwd: string): Promise<string[]> {
  return (await gitOrNull(cwd, ['config', 'user.name'])) ? [] : ECHO_IDENTITY;
}

/**
 * フォルダを git のリポジトリにする（URL だけで作ったテスト先用）。既に git 管理下なら何もしない。
 * 中身を最初のコミットにし、それまでの鍵（legacy）を .git に残して、ログイン状態・会話・記録を引き継ぐ。
 * 作ったら true。
 */
export async function ensureGitRepo(dir: string, legacyKey: string): Promise<boolean> {
  if (await gitOrNull(dir, ['rev-parse', '--show-toplevel'])) return false;
  // 手元だけのもの（クッキー・画面の写し）が最初のコミットに入らないよう、先に除外を書く
  const ignore = path.join(dir, '.gitignore');
  const cur = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (!cur) fs.writeFileSync(ignore, PROJECT_GITIGNORE, 'utf8');
  else if (!cur.split(/\r?\n/).some((l) => /^\/?_local\/?$/.test(l.trim()))) fs.writeFileSync(ignore, `${cur.replace(/\n*$/, '\n')}_local/\nruns/\n`, 'utf8');
  await git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, '.git', KEY_FILE), `${legacyKey}\n`, 'utf8');
  await git(dir, ['add', '--all']);
  await git(dir, [...(await commitArgs(dir)), 'commit', '-q', '--allow-empty', '-m', t('gnosis-echo: テスト先を作る')]);
  return true;
}

export type CreatedWorkspace = {
  /** ワークスペースの中のテスト先のフォルダ（worktree + リポジトリ内の相対位置）。これを開く */
  dir: string;
  /** worktree のルート */
  worktree: string;
  branch: string;
};

/** 切る元: origin の既定ブランチ（取ってこられれば最新）、無ければ本線の HEAD */
async function startPoint(root: string): Promise<string> {
  const head = await gitOrNull(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (head) {
    await gitOrNull(root, ['fetch', '-q', 'origin', head.slice('origin/'.length)], FETCH_TIMEOUT_MS);
    return head;
  }
  return 'HEAD';
}

/**
 * 本線（projectRoot を含むリポジトリ）からワークスペースを切る。worktree は `<base>/<id>/` に置く。
 * ブランチは `echo/<name>`（使われていれば -2, -3 …）。
 */
export async function createWorkspace(projectRoot: string, input: { base: string; id: string; name: string }): Promise<CreatedWorkspace> {
  if (!/^[A-Za-z0-9-]+$/.test(input.id)) throw new Error(t('ワークスペースの id が不正です'));
  const identity = await repoIdentity(projectRoot);
  if (!identity) throw new Error(t('git 管理外のテスト先です'));
  const root = (await git(projectRoot, ['rev-parse', '--show-toplevel'])) || projectRoot;
  const worktree = path.join(input.base, input.id);
  if (fs.existsSync(worktree)) throw new Error(t('{path} は既に存在します', { path: worktree }));
  fs.mkdirSync(input.base, { recursive: true });
  const branch = await gitFreeBranchName(root, input.name);
  await git(root, ['worktree', 'add', '-q', '-b', branch, worktree, await startPoint(root)]);
  return { dir: path.join(worktree, identity.relative), worktree, branch };
}

/**
 * ワークスペースを外す。未コミットの変更はそのブランチにコミットしてから外し、ブランチは残す
 * （同じブランチから worktree を作り直せば戻せる）。外したら残ったブランチ名を返す。
 */
export async function removeWorkspace(worktree: string): Promise<{ branch: string | null; saved: boolean }> {
  const branch = await gitOrNull(worktree, ['symbolic-ref', '--short', 'HEAD']);
  const dirty = ((await gitOrNull(worktree, ['status', '--porcelain'])) ?? '').length > 0;
  if (dirty) {
    await git(worktree, ['add', '--all']);
    await git(worktree, [...(await commitArgs(worktree)), 'commit', '-q', '-m', t('gnosis-echo: ワークスペースを外す前の変更')]);
  }
  const common = await git(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  await git(path.dirname(common), ['worktree', 'remove', worktree]);
  return { branch, saved: dirty };
}
