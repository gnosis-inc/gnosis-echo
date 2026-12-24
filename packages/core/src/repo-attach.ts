/**
 * URL だけで始めたテスト先に、後からリポジトリをつける（#1570）。
 *
 * テスト先の中身をリポジトリの echo-test/ に写し、前の鍵（sessionKeys）をリポジトリの .git に残す。
 * ログイン状態・会話・記録・きっかけは鍵で探すので、動かさずにそのまま続く。
 * コミットも push もしない（写したものは未コミットの変更として見え、PR は人が出す）。元のフォルダは消さない。
 */
import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { keepKeyAt, repoIdentity, sessionKeys } from './branches';
import { projectSlug, REPO_PROJECTS_DIR, repoProjectDir } from './repo';
import { Project } from './workspace';

/** 写さないもの: テスト先だけの git の履歴と、古い版の実行記録（.gitignore で除外しているもの） */
const SKIP = new Set(['.git', 'runs']);

/** リポジトリ（root はその一番上）の中の、テスト先を写す場所。写せないときは理由を投げる */
export function attachDirFor(projectRoot: string, root: string): string {
  if (fs.realpathSync(root) === fs.realpathSync(projectRoot)) throw new Error(t('テスト先そのもののフォルダです。サービスのリポジトリを選んでください'));
  // 取り込んだリポジトリは信頼できない入力。リンクを辿ってリポジトリの外に書かない
  const base = fs.lstatSync(path.join(root, REPO_PROJECTS_DIR), { throwIfNoEntry: false });
  if (base && !base.isDirectory()) throw new Error(t('リポジトリの echo-test がフォルダではないので、テスト先を置けません'));
  const slug = projectSlug(new Project(projectRoot).readConfig().name);
  const dir = repoProjectDir(root, slug);
  if (!dir) throw new Error(t('このリポジトリには既にテスト先があります。「リポジトリから取り込む」で開いてください'));
  // .gitkeep などだけがある echo-test/ には直接写さない（上書きや、失敗したときの後片付けで元のファイルを失わない）
  return fs.existsSync(dir) && fs.readdirSync(dir).length > 0 ? path.join(dir, slug || 'project') : dir;
}

/** テスト先の中身をリポジトリに写し、鍵を引き継ぐ。写した先のフォルダを返す。失敗したら写しかけを消す */
export async function attachRepo(projectRoot: string, root: string): Promise<string> {
  const { key } = sessionKeys(projectRoot);
  const dir = attachDirFor(projectRoot, root);
  try {
    await fs.promises.cp(projectRoot, dir, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => !SKIP.has(path.relative(projectRoot, src)),
    });
    const id = await repoIdentity(dir);
    if (!id) throw new Error(t('git 管理外のテスト先です'));
    keepKeyAt(id, key);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return dir;
}
