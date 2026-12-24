/**
 * ブランチ（git worktree）の列挙。
 *
 * echo のプロジェクト（echo-test/ など）は対象サービスのリポジトリの中に置いて git 管理する
 * 運用を想定している。すると開発者やエージェントが `git worktree` で切った作業ツリーの中にも
 * 同じ相対位置にプロジェクトが現れ、そこで新しいテストが生まれる。
 *
 * アプリはそれらを「同じプロジェクトのブランチ」として横に並べて切り替えられるようにする
 * （UI の呼び名は「ブランチ」。worktree という語は出さない）。ここはその土台で、
 * 開いているプロジェクトから本体リポジトリを特定し、全 worktree の中の同じ相対位置を返す。
 *
 * 一覧は保存せず毎回 git に聞く。worktree が作られれば現れ、消されれば消える。
 * git 管理外のフォルダや git が無い環境では null を返し、呼び出し側は「ブランチなし」として扱う。
 */
import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

const GIT_TIMEOUT_MS = 5_000;
// 呼び出しのたびに process.env を読む（読み込み時に写し取ると、後から入れた名前が届かない）
export const gitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_TERMINAL_PROMPT: '0' });

export type Branch = {
  /** このブランチのプロジェクトフォルダ（worktree + リポジトリ内の相対位置）。 */
  dir: string;
  /** worktree のルート。 */
  worktree: string;
  /** ブランチ名。detached HEAD のときは null（label に短い SHA を入れる）。 */
  branch: string | null;
  /** タブに出す名前。ブランチ名か、無ければ短い SHA。 */
  label: string;
  /** 本線のチェックアウト（`git worktree list` の先頭）か。 */
  isMain: boolean;
  /** このブランチにプロジェクト（project.yaml）があるか。無いブランチは薄く表示する。 */
  hasProject: boolean;
  /** いま開いているプロジェクトがこのブランチか。 */
  current: boolean;
  /** 最後に触られた時刻（ms。worktree の HEAD・index・reflog の更新時刻の最大）。分からなければ 0。 */
  touchedAt: number;
};

export type BranchList = {
  /** 本体リポジトリの識別子（共通 git ディレクトリ）。ログイン状態などブランチ横断で共有する物のキー。 */
  repoDir: string;
  /** リポジトリのルートからプロジェクトまでの相対位置。 */
  relative: string;
  branches: Branch[];
};

export type RepoIdentity = { repoDir: string; relative: string };

function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

function parseIdentity(root: string, stdout: string): RepoIdentity {
  const [toplevel, common] = stdout.trim().split(/\r?\n/);
  if (!toplevel || !common) throw new Error(t('git rev-parse の出力を読めません'));
  // --git-common-dir は相対パス（".git"）で返ることがある。worktree の中から呼ぶと本体側の絶対パスになる
  const repoDir = path.resolve(root, common);
  const relative = path.relative(toplevel, fs.realpathSync.native(root));
  return { repoDir, relative };
}

/** repoIdentitySync の答えを覚えておく時間。git init・worktree の削除はこの時間のうちに反映される */
const IDENTITY_TTL_MS = 10_000;
const identityCache = new Map<string, { at: number; id: RepoIdentity | null }>();

/**
 * プロジェクトが git 管理下ならリポジトリの識別子を返す（同期版。セッションのキー計算など、
 * 起動時の同期処理から呼ぶ用）。git 管理外・git 無しは null。
 *
 * currentProject()・readConfig()・履歴の書き込みなど、あちこちから何度も呼ばれる。毎回 git を
 * 同期で起動すると main プロセスが止まる（ブラウザの移動 1 回で数十回）ので、同じフォルダの答えは少し覚えておく。
 */
export function repoIdentitySync(projectRoot: string): RepoIdentity | null {
  const now = Date.now();
  const hit = identityCache.get(projectRoot);
  if (hit && now - hit.at < IDENTITY_TTL_MS) return hit.id;
  let id: RepoIdentity | null;
  try {
    const stdout = execFileSync(
      'git',
      ['-C', projectRoot, 'rev-parse', '--show-toplevel', '--git-common-dir'],
      { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'] },
    );
    id = parseIdentity(projectRoot, stdout);
  } catch {
    id = null;
  }
  identityCache.set(projectRoot, { at: now, id });
  return id;
}

export async function repoIdentity(projectRoot: string): Promise<RepoIdentity | null> {
  try {
    const { stdout } = await execFileP(
      'git',
      ['-C', projectRoot, 'rev-parse', '--show-toplevel', '--git-common-dir'],
      { timeout: GIT_TIMEOUT_MS, env: gitEnv() },
    );
    return parseIdentity(projectRoot, stdout);
  } catch {
    return null;
  }
}

type WorktreeEntry = { path: string; head: string | null; branch: string | null; bare: boolean; prunable: boolean };

/** `git worktree list --porcelain` の出力を読む。空行区切りで 1 worktree。 */
export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let cur: WorktreeEntry | null = null;
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line === '') {
      if (cur) entries.push(cur);
      cur = null;
      continue;
    }
    const sp = line.indexOf(' ');
    const key = sp === -1 ? line : line.slice(0, sp);
    const value = sp === -1 ? '' : line.slice(sp + 1);
    if (key === 'worktree') {
      if (cur) entries.push(cur);
      cur = { path: value, head: null, branch: null, bare: false, prunable: false };
    } else if (!cur) {
      continue;
    } else if (key === 'HEAD') {
      cur.head = value;
    } else if (key === 'branch') {
      cur.branch = value.replace(/^refs\/heads\//, '');
    } else if (key === 'bare') {
      cur.bare = true;
    } else if (key === 'prunable') {
      cur.prunable = true;
    }
  }
  if (cur) entries.push(cur);
  return entries;
}

/**
 * worktree が最後に触られた時刻。チェックアウト・コミットで HEAD と reflog が、add・status で index が書き換わる。
 * 本線は共通 git ディレクトリ、ほかは `<worktree>/.git` ファイルが指す `worktrees/<名前>/` を見る。
 */
function touchedAt(worktree: string, isMain: boolean, repoDir: string): number {
  let gitDir = repoDir;
  if (!isMain) {
    try {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(worktree, '.git'), 'utf8'));
      if (!m) return 0;
      gitDir = path.resolve(worktree, m[1].trim());
    } catch {
      return 0;
    }
  }
  let t = 0;
  for (const f of ['HEAD', 'index', path.join('logs', 'HEAD')]) {
    try {
      t = Math.max(t, fs.statSync(path.join(gitDir, f)).mtimeMs);
    } catch {
      // 無いファイルは飛ばす
    }
  }
  return t;
}

/**
 * 開いているプロジェクトの「ブランチ」一覧。git 管理外なら null。
 * 本線のチェックアウトを先頭に、以降は最近触られた順（worktree が百を超えるリポジトリでも、
 * いま作業しているものが上に来るように）。
 */
export async function listBranches(projectRoot: string): Promise<BranchList | null> {
  const identity = await repoIdentity(projectRoot);
  if (!identity) return null;
  let stdout: string;
  try {
    ({ stdout } = await execFileP('git', ['-C', projectRoot, 'worktree', 'list', '--porcelain'], {
      timeout: GIT_TIMEOUT_MS,
      env: gitEnv(),
    }));
  } catch {
    return null;
  }
  const branches = parseWorktreeList(stdout)
    .filter((w) => !w.bare && !w.prunable && fs.existsSync(w.path))
    .map((w, i): Branch => {
      const dir = path.join(w.path, identity.relative);
      return {
        dir,
        worktree: w.path,
        branch: w.branch,
        label: w.branch ?? (w.head ? w.head.slice(0, 7) : '(detached)'),
        isMain: i === 0,
        hasProject: fs.existsSync(path.join(dir, 'project.yaml')),
        current: samePath(dir, projectRoot),
        touchedAt: touchedAt(w.path, i === 0, identity.repoDir),
      };
    })
    .sort((a, b) => Number(b.isMain) - Number(a.isMain) || b.touchedAt - a.touchedAt);
  return { repoDir: identity.repoDir, relative: identity.relative, branches };
}

/**
 * git init したテスト先（workspaces.ts の ensureGitRepo）で、git 管理になる前の鍵（sessionKeys の legacy）を
 * 覚えておくファイル。本体の .git の中に置くので、どのワークスペースから見ても同じで、git の履歴には入らない。
 */
export const KEY_FILE = 'gnosis-echo-key';

function readKeyFile(repoDir: string): string | null {
  try {
    const key = fs.readFileSync(path.join(repoDir, KEY_FILE), 'utf8').trim();
    return /^[0-9a-f]{16}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * リポジトリの中（echo-test/ など）に移したテスト先（repo-attach.ts）の前の鍵。相対位置 → 鍵。
 * 1 つのリポジトリに複数のテスト先が並びうるので、KEY_FILE とは別に相対位置ごとに持つ
 */
const KEYS_FILE = 'gnosis-echo-keys.json';

const slashed = (relative: string) => relative.split(path.sep).join('/');

function readKeys(repoDir: string): Record<string, string> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(repoDir, KEYS_FILE), 'utf8')) as unknown;
    if (typeof raw !== 'object' || raw === null) return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string' && /^[0-9a-f]{16}$/.test(e[1])));
  } catch {
    return {};
  }
}

/** リポジトリの relative にあるテスト先が、これからも key を使うようにする */
export function keepKeyAt(id: RepoIdentity, key: string): void {
  const file = path.join(id.repoDir, KEYS_FILE);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...readKeys(id.repoDir), [slashed(id.relative)]: key }, null, 2)}\n`, 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

const shortSha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

/**
 * ログイン状態（sessions/<key>/<account>.json）のキー。
 *
 * git 管理下のプロジェクトは「本体リポジトリ + 相対位置」から作るので、どのブランチ
 * （worktree）から開いても同じキーになり、ログイン状態をブランチ横断で共有できる
 * （MFA のあるサービスでブランチを切るたびにログインし直さなくて済む）。
 * git 管理外は従来どおりフォルダの絶対パスから作る。
 *
 * echo が git init したテスト先は、git 管理になる前のキーを .git に残してあり、それを使い続ける。
 * 後からリポジトリをつけたテスト先（repo-attach.ts）も、つける前のキーを使い続ける。
 *
 * legacy は以前の「絶対パスだけ」のキー。アプリはこれを新キーへ移し、CLI は新キーが無ければ
 * これを読む。
 */
export function sessionKeys(projectRoot: string): { key: string; legacy: string } {
  const legacy = shortSha1(path.resolve(projectRoot));
  const identity = repoIdentitySync(projectRoot);
  const kept = identity ? (identity.relative === '' ? readKeyFile(identity.repoDir) : (readKeys(identity.repoDir)[slashed(identity.relative)] ?? null)) : null;
  const key = kept ?? (identity ? shortSha1(`repo\n${identity.repoDir}\n${identity.relative}`) : legacy);
  return { key, legacy };
}

/**
 * 「どの定義で」実行したか: プロジェクトのフォルダを含むリポジトリの commit・ブランチと、
 * そのフォルダに未コミットの変更があるか。git 管理外・git 無しは空（{}）。
 * 実行の開始時に 1 回だけ呼ぶ（記録のデータモデル参照）。
 */
export function definitionSnapshotSync(projectRoot: string): { commit?: string; branch?: string; dirty?: boolean } {
  const git = (args: string[]) =>
    execFileSync('git', ['-C', projectRoot, ...args], {
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      env: gitEnv(),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  try {
    const commit = git(['rev-parse', 'HEAD']);
    const branchRaw = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    const dirty = git(['status', '--porcelain', '--', '.']).length > 0;
    return {
      commit,
      ...(branchRaw && branchRaw !== 'HEAD' ? { branch: branchRaw } : {}),
      dirty,
    };
  } catch {
    return {};
  }
}

