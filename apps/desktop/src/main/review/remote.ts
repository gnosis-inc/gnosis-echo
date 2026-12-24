import { t } from '../i18n.ts';
import { reviewRepository } from './candidates.ts';
import { git } from './range.ts';
import type { ReviewRepository } from './types.ts';

export type RemoteChoice =
  | { kind: 'found'; remote: string; repository: ReviewRepository }
  /** GitHub / GitLab の URL を持つ remote が無い（remote が 1 つも無い・手元のパスだけ） */
  | { kind: 'none'; message: string }
  /** origin はあるが GitHub / GitLab の URL ではない */
  | { kind: 'invalid'; message: string }
  /** 別々のリポジトリを指す remote が複数あり、追跡先からも決められない */
  | { kind: 'ambiguous'; repositories: ReviewRepository[]; message: string };

const urlOf = async (root: string, remote: string) => (await git(root, ['remote', 'get-url', remote], [2, 128])).trim();

/** いまのブランチの追跡先の remote の名前。設定だけを見る（まだ取得していなくても分かる） */
async function trackedRemote(root: string): Promise<string> {
  const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [1, 128])).trim();
  return branch ? (await git(root, ['config', '--get', `branch.${branch}.remote`], [1])).trim() : '';
}

/**
 * テスト先の git から、読む GitHub / GitLab のリポジトリを決める（#1526）。
 * origin があれば origin。無ければ、GitHub / GitLab の URL を持つ remote のうち、いまのブランチの追跡先 → 1 つだけならそれ。
 * 手元のパスは候補にしない。決められないときは選ばずに理由を返す（違うリポジトリの Issue を出さない）。
 * URL には鍵が入っていることがあるので、理由には remote の名前とリポジトリの場所だけを書く
 */
export async function findProjectRepository(root: string): Promise<RemoteChoice> {
  const origin = await urlOf(root, 'origin');
  if (origin) {
    try { return { kind: 'found', remote: 'origin', repository: reviewRepository(origin) }; }
    catch (e) { return { kind: 'invalid', message: e instanceof Error ? e.message : String(e) }; }
  }
  const names = (await git(root, ['remote'], [128])).split(/\r?\n/).filter(Boolean);
  if (!names.length) return { kind: 'none', message: t('このプロジェクトの git に remote が無いので、GitHub / GitLab リポジトリを決められません') };
  const candidates: Array<{ remote: string; repository: ReviewRepository }> = [];
  for (const remote of names) {
    const url = await urlOf(root, remote);
    try { candidates.push({ remote, repository: reviewRepository(url) }); } catch { /* 手元のパスなど */ }
  }
  if (!candidates.length) return { kind: 'none', message: t('GitHub / GitLab の URL（https か ssh）を持つ remote がありません。見た remote: {remotes}', { remotes: names.join(', ') }) };
  const tracked = await trackedRemote(root);
  // 同じリポジトリを https と ssh の 2 つで足しているだけなら、1 つと数える
  const repositories = [...new Map(candidates.map((c) => [c.repository.url, c.repository])).values()];
  const chosen = candidates.find((c) => c.remote === tracked) ?? (repositories.length === 1 ? candidates[0] : undefined);
  if (chosen) return { kind: 'found', ...chosen };
  return {
    kind: 'ambiguous', repositories,
    message: t('GitHub / GitLab の remote が複数あり、どれを読むか決められません。見た remote: {remotes}。いまのブランチの追跡先を設定するか、読む remote の名前を origin にしてください', { remotes: candidates.map((c) => `${c.remote} (${c.repository.url})`).join(', ') }),
  };
}
