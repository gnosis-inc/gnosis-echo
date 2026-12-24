/**
 * リポジトリの中のプロジェクト。
 *
 * echo のプロジェクト（project.yaml + cases/）は対象サービスのリポジトリの中に置いて
 * git 管理する運用が主になった。置き場所は決め打ちで、
 *
 *   <repo>/echo-test/project.yaml          … 対象サービスが 1 つのリポジトリ
 *   <repo>/echo-test/<app>/project.yaml    … モノレポ（対象サービスが複数）
 *
 * とする。利用者は「リポジトリを開く」だけでよく、アプリと CLI はここを見てプロジェクトを
 * 見つける。無ければ同じ場所に作る（`gnosis-echo init` / アプリの初期化）。
 *
 * git 管理外のただのフォルダ（お試し・個人利用・サンプル）は従来どおり project.yaml の
 * あるフォルダをそのまま開く。どちらで開いても Project クラスは同じで、違いは「出どころ」だけ。
 */
import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Project } from './workspace';
import { ProjectConfig, Reference } from './schema';
import { writeStarterTest } from './starter-test';

/** リポジトリの中でプロジェクトを置くフォルダ名。 */
export const REPO_PROJECTS_DIR = 'echo-test';

const GIT_TIMEOUT_MS = 5_000;

/** プロジェクトフォルダとして読めるか（project.yaml / 旧 config.yaml / cases のどれかがある）。 */
export function isProjectDir(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, 'project.yaml')) ||
    fs.existsSync(path.join(dir, 'config.yaml')) ||
    fs.existsSync(path.join(dir, 'cases'))
  );
}

/** dir を含む git リポジトリのルート（worktree ならその worktree のルート）。git 管理外・git 無しは null。 */
export function findRepoRoot(dir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out ? path.resolve(out) : null;
  } catch {
    return null;
  }
}

export type RepoProject = {
  /** プロジェクトフォルダ。 */
  dir: string;
  /** リポジトリのルートからの相対位置（`echo-test` / `echo-test/web-app`）。 */
  relative: string;
} & ({ ok: true; name: string; baseUrl: string } | { ok: false; error: string });

function describe(root: string, dir: string): RepoProject {
  const relative = path.relative(root, dir).split(path.sep).join('/');
  try {
    const c = new Project(dir).readConfig();
    return { dir, relative, ok: true, name: c.name, baseUrl: c.baseUrl };
  } catch (e) {
    return { dir, relative, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * リポジトリのルートの下にあるプロジェクトの一覧。`echo-test/` 自体がプロジェクトならそれ 1 件、
 * そうでなければ `echo-test/*` のうちプロジェクトであるもの（名前順）。
 */
export function listRepoProjects(root: string): RepoProject[] {
  const base = path.join(root, REPO_PROJECTS_DIR);
  if (!fs.existsSync(base)) return [];
  if (isProjectDir(base)) return [describe(root, base)];
  return fs
    .readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_'))
    .map((d) => path.join(base, d.name))
    .filter((dir) => isProjectDir(dir))
    .sort()
    .map((dir) => describe(root, dir));
}

export type OpenTarget =
  /** そのフォルダ自体がプロジェクト。 */
  | { kind: 'project'; dir: string }
  /** git リポジトリ（の中）。root はリポジトリのルート、projects は echo-test/ の下で見つかったもの。 */
  | { kind: 'repo'; root: string; projects: RepoProject[] }
  /** どちらでもない。 */
  | { kind: 'none'; dir: string };

/**
 * 利用者が選んだフォルダから「何を開くか」を決める。
 * プロジェクトそのものならそれ。そうでなく git リポジトリの中なら、ルートの echo-test/ を見る。
 */
export function resolveOpenTarget(dir: string): OpenTarget {
  if (isProjectDir(dir)) return { kind: 'project', dir };
  const root = findRepoRoot(dir);
  if (root) return { kind: 'repo', root, projects: listRepoProjects(root) };
  return { kind: 'none', dir };
}

/**
 * リポジトリに新しくプロジェクトを作る場所。
 * echo-test/ が無い（または空）なら `echo-test/` そのもの。既に他のプロジェクトが
 * `echo-test/<app>/` の形で並んでいればその隣に `echo-test/<slug>/`。
 * `echo-test/` 自体が既にプロジェクトなら、もう 1 つは置けないので null。
 */
export function repoProjectDir(root: string, slug: string): string | null {
  const base = path.join(root, REPO_PROJECTS_DIR);
  if (!fs.existsSync(base)) return base;
  if (isProjectDir(base)) return null;
  const hasSiblings = listRepoProjects(root).length > 0;
  const entries = fs.readdirSync(base).filter((n) => !n.startsWith('.'));
  if (!hasSiblings && entries.length === 0) return base;
  let id = slug || 'project';
  let n = 1;
  while (fs.existsSync(path.join(base, id))) id = `${slug || 'project'}-${++n}`;
  return path.join(base, id);
}

/** 表示名からフォルダ名を作る（英数字以外は `-`）。 */
export function projectSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * git に入れないものの .gitignore。新しいプロジェクトには必ず書く（git 管理外のフォルダでも害はない）。
 * 録画・trace はいまはアプリの userData に置くが、古い版は runs/ に書いていたので念のため除外する。
 */
export const PROJECT_GITIGNORE = [
  t('# gnosis-echo が書くもののうち、git に入れないもの'),
  t('# _local/ … この PC だけの設定（ブランチごとの対象 URL の上書きなど）と、手元の note（_local/notes。人が確かめたものは notes/ に移して git へ）'),
  t('# runs/   … 古い版が書いていた録画・trace・スクショ（いまはアプリ側に保存する）'),
  '_local/',
  'runs/',
  '',
].join('\n');

/**
 * プロジェクトに置くエージェント向けの入口。ここから agent-context にたどり着ければよいので、
 * 書き方そのものは載せない（CLI の版と食い違わないよう、形は agent-context が唯一の出どころ）。
 */
export const PROJECT_AGENTS_MD = [
  t('# gnosis-echo のテストプロジェクト'),
  '',
  t('このフォルダは gnosis-echo のプロジェクト（project.yaml がある場所）です。テストを読む・書く・走らせる前に、'),
  t('最初に次を実行して、コマンド・テストの形（JSON Schema）・注意を読んでください。'),
  '',
  '    gnosis-echo agent-context',
  '',
  t('- `gnosis-echo` が見つからないときは、アプリの設定 → コマンドラインで登録してもらう。'),
  t('  登録前でも macOS なら `/Applications/gnosis-echo.app/Contents/Resources/bin/gnosis-echo` を直接呼べる'),
  t('- 手でファイルを書かず `gnosis-echo test add` で書く（検査して直すところを返す）'),
  t('- cases/ は古い形。新しく書かない'),
  t('- テストは echo のアプリの左の一覧に出る場所（対象サービスのリポジトリの echo-test/ の下）に置く。'),
  t('  `gnosis-echo run` で流したテスト先と結果（録画・スクショ）は、アプリの一覧と実行の履歴に「コマンドライン」として出る'),
  '',
].join('\n');

/** Claude Code は AGENTS.md を読まないので、読み込むだけの CLAUDE.md を並べる */
export const PROJECT_CLAUDE_MD = `@AGENTS.md
`;

export type InitProjectInput = {
  name: string;
  baseUrl: string;
  /** ブラウザを表示するか。アプリから作るときは true、CLI（無人実行）は false。 */
  headed: boolean;
  /** 参照（対象のソース等）。リポジトリの中なら、リポジトリ自身は書かなくても自動で付く。 */
  references?: Reference[];
};

/**
 * リポジトリの一番上が Electron のアプリか（package.json の dependencies / devDependencies に electron がある）。
 * 中のコードは動かさず、package.json を読むだけ。決めつけには使わない（Web とアプリが同居するリポジトリもある）。人に選ばせる入口を出すかどうかだけ
 */
export function isElectronAppDir(dir: string): boolean {
  try {
    // フォルダは信頼できない入力。ふつうのファイルで小さいものだけ読む（名前付きパイプ・巨大なファイルで固まらない）
    const file = path.join(dir, 'package.json');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 1024 * 1024) return false;
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
    return Boolean(pkg.dependencies?.electron ?? pkg.devDependencies?.electron);
  } catch {
    return false;
  }
}

/** プロジェクトのフォルダから、リポジトリの一番上の Electron のアプリを起動する target */
export function electronTargetFor(projectDir: string, repoRoot: string): { kind: 'electron'; cwd: string; args: string[] } {
  return { kind: 'electron', cwd: path.relative(projectDir, repoRoot).split(path.sep).join('/') || '.', args: ['.'] };
}

/**
 * プロジェクトを 1 つ作る（project.yaml / tests/ と初期テスト / files/ / .gitignore）。
 * アプリの「新しいプロジェクト」と CLI の `init` が共用する。既にあれば throw。
 */
export function initProject(dir: string, input: InitProjectInput): Project {
  const project = new Project(dir);
  if (fs.existsSync(project.configPath)) throw new Error(t('{path} は既に存在します', { path: project.configPath }));
  project.writeConfig(
    ProjectConfig.parse({
      name: input.name,
      baseUrl: input.baseUrl,
      browser: 'chromium',
      headed: input.headed,
      viewport: { width: 1280, height: 720 },
      devices: ['pc'],
      stepTimeoutMs: 15000,
      accounts: [],
      references: input.references ?? [],
    }),
  );
  // 空の cases/ を作ると古い形（操作の木）の置き場に見えるので、作るのはテストの置き場
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.mkdirSync(project.filesDir, { recursive: true });
  // 何も書かなくても回る初期テスト（押せないボタン・文字の重なり、#1435）。同じ名前のファイルがあれば置かない
  writeStarterTest(project);
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, PROJECT_GITIGNORE, 'utf8');
  writeAgentGuide(dir);
  return project;
}

/** エージェント向けの入口（AGENTS.md・CLAUDE.md）を置く。既にあるものは上書きしない。置いたファイル名を返す */
export function writeAgentGuide(dir: string): string[] {
  const written: string[] = [];
  for (const [name, body] of [
    ['AGENTS.md', PROJECT_AGENTS_MD],
    ['CLAUDE.md', PROJECT_CLAUDE_MD],
  ] as const) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) continue;
    fs.writeFileSync(file, body, 'utf8');
    written.push(name);
  }
  return written;
}

/**
 * リポジトリの中にプロジェクトを作る。置き場所は repoProjectDir。
 * リポジトリ自身は宣言しなくても自動の参照（id: repo）になるので、project.yaml には書かない。
 */
export function initRepoProject(
  root: string,
  input: Omit<InitProjectInput, 'references'>,
): Project {
  const dir = repoProjectDir(root, projectSlug(input.name));
  if (!dir) {
    throw new Error(
      t('{path} は既にプロジェクトです。対象サービスを増やすには、まず echo-test/ を echo-test/<既存の名前>/ に移し、次を echo-test/<名前> に作ってください', { path: path.join(root, REPO_PROJECTS_DIR) }),
    );
  }
  return initProject(dir, input);
}
