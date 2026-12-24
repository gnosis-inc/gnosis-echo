import { t } from '../i18n.ts';
import type { ReviewCandidate, ReviewCandidateFilter, ReviewCandidatePage, ReviewRepository } from './types.ts';

/** Derive the web/API repository from origin, never from a response's links. */
export function reviewRepository(remote: string): ReviewRepository {
  try {
    const scp = /^git@([^/:]+):(.+)$/.exec(remote.trim());
    const url = new URL(scp ? `ssh://git@${scp[1]}/${scp[2]}` : remote.trim());
    const repo = url.pathname.replace(/^\//, '').replace(/\/?$/, '').replace(/\.git$/, '');
    if (!['https:', 'ssh:'].includes(url.protocol) || (url.protocol === 'https:' && url.port) || url.password || url.search || url.hash || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(repo) || repo.split('/').some((s) => s === '.' || s === '..')) throw new Error();
    const provider = url.hostname === 'github.com' ? 'github' : 'gitlab';
    if (provider === 'github' && repo.split('/').length !== 2) throw new Error();
    return { provider, host: url.hostname, repo, url: `https://${url.hostname}/${repo}` };
  } catch { throw new Error(t('このプロジェクトの GitHub / GitLab リポジトリを取得できません。origin を確認してください')); }
}

export function reviewBranch(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 255 || value === '@' || /[\s~^:?*\[\\\x00-\x1f\x7f]/.test(value) || value.includes('..') || value.includes('@{') || value.endsWith('.') || value.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) throw new Error(t('対象ブランチ名を確認してください'));
  return value;
}

export async function fetchReviewBranch(repository: ReviewRepository, value: string | undefined, get: (route: string) => Promise<unknown>): Promise<string> {
  const github = repository.provider === 'github';
  const repo = github ? `repos/${repository.repo}` : `projects/${encodeURIComponent(repository.repo)}`;
  const branch = reviewBranch(value ?? (await get(repo) as { default_branch?: unknown })?.default_branch);
  const found = await get(`${repo}/${github ? '' : 'repository/'}branches/${encodeURIComponent(branch)}`) as { name?: unknown };
  if (found?.name !== branch) throw new Error(t('対象ブランチ名を確認してください'));
  return branch;
}

export async function fetchReviewCandidates(repository: ReviewRepository, page: number, get: (route: string) => Promise<unknown>, targetBranch: string, state: 'open' | 'merged' = 'merged', filter: ReviewCandidateFilter = {}): Promise<ReviewCandidatePage> {
  if (!['open', 'merged'].includes(state) || !Number.isSafeInteger(page) || page < 1 || page > 1000) throw new Error(t('入力が長すぎるか、形式が正しくありません'));
  const branch = encodeURIComponent(reviewBranch(targetBranch));
  const github = repository.provider === 'github', size = 30;
  const { author, text } = reviewCandidateFilter(filter, github);
  const filtered = !!(author || text);
  // GitHub の PR 一覧は作成者・語で絞れないので、絞るときだけ検索 API を使う
  const route = github && filtered
    ? `search/issues?q=${encodeURIComponent(`repo:${repository.repo} is:pr ${state === 'open' ? 'is:open' : 'is:merged'} base:${targetBranch}${author ? ` author:${author}` : ''}${text ? ` ${text} in:title` : ''}`)}&sort=updated&order=desc&per_page=${size}&page=${page}`
    : github
    ? `repos/${repository.repo}/pulls?state=${state === 'open' ? 'open' : 'closed'}&base=${branch}&sort=updated&direction=desc&per_page=${size}&page=${page}`
    : `projects/${encodeURIComponent(repository.repo)}/merge_requests?scope=all&state=${state === 'open' ? 'opened' : 'merged'}&target_branch=${branch}&order_by=updated_at&sort=desc${author ? `&author_username=${encodeURIComponent(author)}` : ''}${text ? `&in=title&search=${encodeURIComponent(text)}` : ''}&per_page=${size}&page=${page}`;
  const response = await get(route);
  const rows = github && filtered ? (response as { items?: unknown })?.items : response;
  if (!Array.isArray(rows) || rows.length > size) throw new Error(t('PR / MR の一覧を読み取れませんでした'));
  const wanted = state;
  const items = rows.map((row) => {
    if (github && filtered) {
      const number = row?.number;
      if (!Number.isSafeInteger(number) || number < 1 || typeof row.title !== 'string' || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) throw new Error(t('PR / MR の一覧を読み取れませんでした'));
      return { number, title: row.title.slice(0, 1000), url: `${repository.url}/pull/${number}`, state: wanted, draft: row.draft === true, source: '', target: targetBranch, updatedAt: row.updated_at, author: typeof row.user?.login === 'string' ? row.user.login.slice(0, 100) : undefined } as ReviewCandidate;
    }
    return candidateRow(repository, row);
  });
  return { repository, targetBranch, page, items: items.filter(item => item.state === state && item.target === targetBranch), hasMore: rows.length === size };
}

/** PR / MR の一覧の 1 行を読む（GitHub の pulls・GitLab の merge_requests）。リンクは応答から使わず、リポジトリから作る */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 外から来た JSON を 1 つずつ確かめる
function candidateRow(repository: ReviewRepository, row: any): ReviewCandidate {
  const github = repository.provider === 'github';
  const number = github ? row?.number : row?.iid;
  const source = github ? row?.head?.ref : row?.source_branch, target = github ? row?.base?.ref : row?.target_branch;
  const states = github ? ['open', 'closed'] : ['opened', 'closed', 'merged', 'locked'];
  if (!Number.isSafeInteger(number) || number < 1 || typeof row.title !== 'string' || typeof source !== 'string' || typeof target !== 'string' || !states.includes(row.state) || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) throw new Error(t('PR / MR の一覧を読み取れませんでした'));
  const state = (github ? row.merged_at : row.state === 'merged') ? 'merged' : ['open', 'opened', 'locked'].includes(row.state) ? 'open' : 'closed';
  const mergedAt = state === 'merged' && typeof row.merged_at === 'string' && Number.isFinite(Date.parse(row.merged_at)) ? row.merged_at : undefined;
  return { number, title: row.title.slice(0, 1000), url: `${repository.url}/${github ? 'pull' : '-/merge_requests'}/${number}`, state: state as 'open' | 'merged' | 'closed', draft: row.draft === true || row.work_in_progress === true, source: source.slice(0, 500), target: target.slice(0, 500), updatedAt: row.updated_at, ...(mergedAt ? { mergedAt } : {}), author: (github ? typeof row.user?.login === 'string' && row.user.login : typeof row.author?.username === 'string' && row.author.username) ? String(github ? row.user.login : row.author.username).slice(0, 100) : undefined };
}

/** GitLab は更新中に行が移動しにくい作成順で全ページを取得。表示順は listRows が決める。 */
export async function fetchRecentChanges(
  repository: ReviewRepository, get: (route: string) => Promise<unknown>,
  progress?: (items: ReviewCandidate[]) => boolean,
): Promise<ReviewCandidate[]> {
  const github = repository.provider === 'github', size = github ? 30 : 100;
  const seen = new Set<number>();
  const items: ReviewCandidate[] = [];
  for (let page = 1; ; page++) {
    const route = github
      ? `repos/${repository.repo}/pulls?state=all&sort=updated&direction=desc&per_page=${size}`
      : `projects/${encodeURIComponent(repository.repo)}/merge_requests?scope=all&state=all&order_by=created_at&sort=desc&per_page=${size}&page=${page}`;
    const rows = await get(route);
    if (!Array.isArray(rows) || rows.length > size) throw new Error(t('PR / MR の一覧を読み取れませんでした'));
    const before = seen.size;
    for (const row of rows) {
      const item = candidateRow(repository, row);
      if (seen.has(item.number)) continue;
      seen.add(item.number);
      if (item.state !== 'closed') items.push(item);
    }
    if (github || rows.length < size) return items;
    // ページ指定が無視されるサーバーで無限に読み続けない。
    if (seen.size === before) throw new Error(t('PR / MR の一覧を読み取れませんでした'));
    if (progress && !progress(items)) return [];
  }
}

/** 作成者（ユーザー名）と題の語。検索の書き方（`repo:` など）を混ぜられないよう整える */
export function reviewCandidateFilter(filter: ReviewCandidateFilter | undefined, github: boolean): { author: string; text: string } {
  const author = String(filter?.author ?? '').trim().replace(/^@/, '');
  if (author && !/^[\w.-]{1,100}$/.test(author)) throw new Error(t('作成者はユーザー名で指定してください'));
  const raw = String(filter?.text ?? '').trim();
  if (raw.length > 100) throw new Error(t('入力が長すぎるか、形式が正しくありません'));
  const text = github ? raw.replace(/[:"\\\x00-\x1f]/g, ' ').split(/\s+/).filter(Boolean).join(' ') : raw;
  return { author, text };
}
