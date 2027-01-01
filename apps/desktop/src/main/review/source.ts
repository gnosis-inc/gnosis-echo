import { readFileSync } from 'node:fs';
import { fetch as request, ProxyAgent } from 'undici';
import { connectionToken, glabProxy, glabToken } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import { fetchReviewPr, parseReviewPr, isReviewChange, setChangeUrl } from './github.ts';
import { readCommitReview, readRangeReview } from './commit-source.ts';
import { readSetReview } from './change-set.ts';
import { fetchRecentChanges, fetchReviewBranch, fetchReviewCandidates, reviewRepository } from './candidates.ts';
import { findProjectRepository } from './remote.ts';
import { readReviewBranch } from './store.ts';
import { actOnTask, createTask, fetchProjectTasks, taskWriteFailure, type NewTask, type TaskAction, type TaskItem, type TaskList } from './tasks.ts';
import { forgeWrite, type ForgeData } from './forge-fixture.ts';
import type { ReviewCandidate, ReviewCandidateFilter, ReviewPr, ReviewRepository } from './types.ts';

/** GitLab / GitHub の API を呼ぶ。既定は GET で JSON を返す。text: 本文をそのまま返す（ジョブのログ） */
export type Request = (route: string, init?: { method?: 'POST' | 'PUT' | 'PATCH'; body?: unknown; text?: boolean }) => Promise<unknown>;
type GitlabMr = { state?: string; title: string; description?: string | null; target_branch: string; diff_refs: { base_sha: string; head_sha: string; start_sha: string }; changes_count: string };
type Changes = GitlabMr & { overflow: boolean; changes: Array<{ old_path: string; new_path: string; diff?: string; renamed_file: boolean; new_file: boolean; deleted_file: boolean; too_large?: boolean; collapsed?: boolean }> };
const sameRefs = (a: GitlabMr['diff_refs'], b: GitlabMr['diff_refs']) => a && b && ['base_sha', 'head_sha', 'start_sha'].every((key) => a[key as keyof typeof a] === b[key as keyof typeof b]);
const sha = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);

export async function fetchGitlabReview(url: string, get: Request): Promise<ReviewPr> {
  const pr = parseReviewPr(url), project = `projects/${encodeURIComponent(pr.repo)}`, route = `${project}/merge_requests/${pr.number}`;
  const first = await get(route) as GitlabMr;
  const refs = first.diff_refs;
  if (!refs || ![refs.base_sha, refs.head_sha, refs.start_sha].every(sha) || typeof first.target_branch !== 'string') throw new Error(t('MR の比較する版を取得できませんでした'));
  // Self-hosted versions can fail /diffs while providing the complete /changes response.
  const changes = await get(`${route}/changes`) as Changes;
  // The file list must be complete. A collapsed / too_large file only lacks its diff text, like large files on GitHub.
  if (changes.overflow !== false || !Array.isArray(changes.changes) || !/^\d+$/.test(changes.changes_count) || Number(changes.changes_count) !== changes.changes.length || changes.changes.length > 3000) throw new Error(t('MR の変更内容をすべて取得できませんでした'));
  // Fill folded diffs from raw_diffs (GitLab 17.9+). Older servers keep those files without a patch.
  let raw = new Map<string, string>();
  if (changes.changes.some((f) => f.too_large || f.collapsed || typeof f.diff !== 'string')) {
    try { raw = splitRawDiff(String(await get(`${route}/raw_diffs`, { text: true }))); } catch { /* keep the files without a patch */ }
  }
  const branch = `${project}/repository/branches/${encodeURIComponent(first.target_branch)}`;
  const target = await get(branch) as { commit: { id: string } };
  const last = await get(route) as GitlabMr;
  const targetLast = await get(branch) as { commit: { id: string } };
  if (!sha(target.commit?.id) || target.commit.id !== targetLast.commit?.id || last.target_branch !== first.target_branch || !sameRefs(last.diff_refs, refs) || !sameRefs(changes.diff_refs, refs)) throw new Error(t('取得中に MR が更新されました。もう一度開始してください'));
  let remaining = 100_000;
  const files = changes.changes.map((file) => {
    if (typeof file.new_path !== 'string' || typeof file.old_path !== 'string') throw new Error(t('MR の変更内容をすべて取得できませんでした'));
    const diff = typeof file.diff === 'string' && file.diff ? file.diff : raw.get(file.new_path) ?? '';
    const patch = diff.slice(0, Math.min(10_000, remaining));
    remaining -= patch.length;
    return { path: file.new_path, previous: file.renamed_file ? file.old_path : undefined, status: file.deleted_file ? 'removed' : file.new_file ? 'added' : file.renamed_file ? 'renamed' : 'modified', ...(patch ? { patch } : {}) };
  });
  return { ...pr, title: last.title, body: typeof last.description === 'string' ? last.description.slice(0, 60_000) : '', head: refs.head_sha, ancestor: refs.base_sha, base: target.commit.id, merged: last.state === 'merged', state: last.state === 'merged' ? 'merged' : ['opened', 'locked'].includes(last.state ?? '') ? 'open' : 'closed', files };
}

/** Split a unified git diff into hunks by new path (old path for deletions). Quoted paths are skipped. */
export function splitRawDiff(text: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const part of text.split(/^(?=diff --git )/m)) {
    const lines = part.split('\n');
    const to = lines.find((l) => l.startsWith('+++ ')), from = lines.find((l) => l.startsWith('--- '));
    const name = to?.startsWith('+++ b/') ? to.slice(6) : from?.startsWith('--- a/') ? from.slice(6) : null;
    const start = lines.findIndex((l) => l.startsWith('@@'));
    if (!name || start < 0) continue;
    files.set(name.replace(/\t$/, ''), lines.slice(start).join('\n').replace(/\n$/, ''));
  }
  return files;
}

export async function fetchReviewSource(input: string, root: string, allowOpen = false): Promise<ReviewPr> {
  const pr = parseReviewPr(input);
  // コミット由来の変更は手元の git から読む（マージ済みかは問わない。テスト先の worktree にあるそのもの）
  if (pr.set) return readSetReview(pr.url, pr.set, (url) => {
    const sha = parseReviewPr(url).sha;
    return sha && url.startsWith('echo-change:') ? readCommitReview(root, sha, true) : fetchReviewSource(url, root, true);
  });
  if (pr.range) return readRangeReview(root, pr.range.from, pr.range.to);
  if (pr.sha) return readCommitReview(root, pr.sha);
  const host = new URL(pr.url).hostname;
  if (host === 'github.com') {
    const credential = await connectionToken('github');
    return mergedReview(await fetchReviewPr(pr.url, credential?.token ?? null), allowOpen);
  }
  // Never send a global token to a host from a pasted URL. The host must match this repository.
  const repository = await projectRepository(root);
  if (repository.host !== host) throw new Error(t('MR の接続先が、このプロジェクトの GitLab と一致しません'));
  return mergedReview(await withGitlabRequest(host, (get) => fetchGitlabReview(pr.url, get)), allowOpen);
}

/**
 * 変更の参照（開発中の自動起動 #758）: PR / MR の URL か echo-change:<sha> ならそのまま、ほかは手元の git の参照（HEAD・sha・ブランチ名）として読む。
 * カンマでつないだ参照は、まとめて 1 つの変更にする。未マージの PR / MR も通す（確かめる先は手元の worktree）
 */
export async function fetchChangeSource(ref: string, root: string): Promise<ReviewPr> {
  const input = ref.trim();
  let url: string | null = null;
  try { url = parseReviewPr(input).url; } catch { /* URL でなければ git の参照 */ }
  if (!url && input.includes(',')) {
    const refs: string[] = [];
    for (const part of input.split(',').map((x) => x.trim()).filter(Boolean)) {
      try { refs.push(parseReviewPr(part).url); } catch { refs.push((await readCommitReview(root, part, true)).url); }
    }
    url = setChangeUrl(refs);
  }
  return url ? fetchReviewSource(url, root, true) : readCommitReview(root, input);
}

function mergedReview(pr: ReviewPr, allowOpen: boolean): ReviewPr {
  if (isReviewChange(pr.url)) return pr;
  if (allowOpen && pr.state === 'closed') throw new Error(t('未マージまたはマージ済みの PR / MR を選んでください'));
  if (!pr.merged && !allowOpen) throw new Error(t('マージ済みの PR / MR を選んでください'));
  return pr;
}

async function projectRepository(root: string): Promise<ReviewRepository> {
  const choice = await findProjectRepository(root);
  if (choice.kind !== 'found') throw new Error(choice.message);
  return choice.repository;
}

export async function listReviewCandidates(root: string, page = 1, state: 'open' | 'merged' = 'merged', targetBranch?: string | null, filter?: ReviewCandidateFilter) {
  const repository = await projectRepository(root);
  return withRepositoryRequest(repository, async (get) => {
    const branch = await fetchReviewBranch(repository, targetBranch === null ? undefined : targetBranch ?? readReviewBranch(root, repository.url), get);
    return fetchReviewCandidates(repository, page, get, branch, state, filter);
  });
}

/** 「変更」の一覧に出す最近の PR / MR（開いているもの・マージされたもの、マージ先は問わない） */
export async function listRecentChanges(root: string, progress?: (items: ReviewCandidate[]) => boolean): Promise<ReviewCandidate[]> {
  const choice = await findProjectRepository(root);
  // GitHub / GitLab の remote が無いリポジトリ（手元だけ）は PR / MR が無いだけで、誤りではない
  if (choice.kind === 'none') return [];
  if (choice.kind !== 'found') throw new Error(choice.message);
  const { repository } = choice;
  return withRepositoryRequest(repository, (get) => fetchRecentChanges(repository, get, progress));
}

async function withTasksRequest<T>(root: string, work: (request: Request, repository: ReviewRepository) => Promise<T>): Promise<T> {
  const forge = readForgeFixture();
  if (forge) return work(forge.get, forge.repository);
  const repository = await projectRepository(root);
  return withRepositoryRequest(repository, (request) => work(request, repository));
}

/** 「タスク」のボード: テスト先のリポジトリの開いている Issue と PR / MR（#1473） */
export async function listProjectTasks(root: string): Promise<TaskList> {
  return withTasksRequest(root, (get, repository) => fetchProjectTasks(repository, get));
}

/** ボードのカードを動かす・担当・ラベル・閉じる（#1489）。書けなかったら理由（権限など）を出す */
export async function actOnProjectTask(root: string, item: TaskItem, action: TaskAction): Promise<void> {
  return withTasksRequest(root, (request, repository) => actOnTask(repository, item, action, request).catch((e) => { throw taskWriteFailure(e, repository); }));
}

/** テスト先のリポジトリに Issue を作る（#1489） */
export async function createProjectTask(root: string, input: NewTask): Promise<TaskItem> {
  return withTasksRequest(root, (request, repository) => createTask(repository, input, request).catch((e) => { throw taskWriteFailure(e, repository); }));
}

/**
 * 試験用の偽の GitHub / GitLab（--forge-fixture=<ファイル>。開発起動だけで、main が配布版では渡さない）。
 * echo-test/desktop のテスト先の origin は手元の bare リポジトリなので、タスクの読み取りはこのファイルの応答
 * （{ repository: リポジトリの URL, routes: { API の道: 応答 } }）を、本物と同じ読み取りの関数に通して返す
 */
let forgeFixture: string | null = null;
/** 書き込んだあとの応答（#1489）。書くまではファイルをそのつど読む */
let forgeState: ForgeData | null = null;
export function setForgeFixture(file: string | null): void {
  forgeFixture = file;
  forgeState = null;
}
function readForgeFixture(): { repository: ReviewRepository; get: Request } | null {
  if (!forgeFixture) return null;
  const data = forgeState ?? JSON.parse(readFileSync(forgeFixture, 'utf8')) as ForgeData;
  return {
    repository: reviewRepository(data.repository),
    get: async (route, init) => {
      if (init?.method) {
        forgeState = data;
        return forgeWrite(data, route, init.method, init.body);
      }
      if (!Object.hasOwn(data.routes, route)) throw new Error(t('PR を取得できませんでした: HTTP {status}', { status: 404 }));
      return data.routes[route];
    },
  };
}

async function withRepositoryRequest<T>(repository: ReviewRepository, work: (get: Request) => Promise<T>): Promise<T> {
  if (repository.provider === 'gitlab') return withGitlabRequest(repository.host, work);
  const credential = await connectionToken('github');
  if (!credential) return withGithubRequest('https://api.github.com/', null, work, true);
  return withGithubRequest('https://api.github.com/', credential.token, work);
}

/** GitHub の API に送る。トークンが無ければ読むだけ（書き込みは送る前に断る） */
async function withGithubRequest<T>(base: string, token: string | null, work: (get: Request) => Promise<T>, readOnly = false): Promise<T> {
  return work(async (route, init) => {
    const method = init?.method ?? 'GET', write = method !== 'GET';
    if (write && readOnly) throw new Error(t('GitHub のトークンが保存されていないので書き込めません。アプリの「設定 → GitHub・GitLab」で GitHub をつないでください'));
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(write ? { 'Content-Type': 'application/json' } : {}) },
      ...(write ? { body: JSON.stringify(init?.body ?? {}) } : {}),
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw Object.assign(new Error(t('PR を取得できませんでした: HTTP {status}', { status: response.status })), { status: response.status });
    return init?.text ? response.text() : response.json();
  });
}

/** 開いているテスト先の GitLab に送る（リポジトリが GitLab でなければ null を返し、通信しない） */
export async function withProjectGitlab<T>(root: string, work: (get: Request, repository: ReviewRepository) => Promise<T>): Promise<T | null> {
  const choice = await findProjectRepository(root);
  if (choice.kind === 'none' || (choice.kind === 'ambiguous' && choice.repositories.every((r) => r.provider !== 'gitlab'))) return null;
  if (choice.kind !== 'found') throw new Error(choice.message);
  const { repository } = choice;
  if (repository.provider !== 'gitlab') return null;
  return withGitlabRequest(repository.host, (get) => work(get, repository));
}

async function withGitlabRequest<T>(host: string, work: (get: Request) => Promise<T>): Promise<T> {
  // The app-wide GitLab token is only for the fixed gitlab.com endpoint.
  const saved = host === 'gitlab.com' ? await connectionToken('gitlab') : null;
  if (saved) return requestGitlab(host, saved.token, undefined, work);
  // Read credentials in memory; neither raw CLI output nor tokens reach logs or errors.
  const token = await glabToken(host);
  if (!token) throw new Error(t('この GitLab のトークンを glab から読めません。glab auth login で {host} にログインしてください', { host }));
  let proxy: ProxyAgent | undefined;
  try {
    const configured = await glabProxy(host);
    if (configured) proxy = new ProxyAgent(configured);
  } catch { throw new Error(t('この GitLab の HTTPS 接続を glab で確認してください')); }
  try { return await requestGitlab(host, token, proxy, work); } finally { await proxy?.close(); }
}

class GitlabFailure extends Error {
  status: number;
  constructor(status: number) { super(`HTTP ${status}`); this.status = status; }
}
function gitlabHint(status: number): string {
  if (status === 401) return t('認証が切れています。アプリの「設定 → GitHub・GitLab」のトークン（gitlab.com の場合）か、glab auth login でのログインを確かめてください');
  if (status === 403) return t('権限がないか、中継（プロキシ）が止めています。接続先と権限を確認してください');
  if (status === 404) return t('MR またはプロジェクトが見つかりません');
  return t('接続先の状態を確認してください');
}

async function requestGitlab<T>(host: string, token: string, proxy: ProxyAgent | undefined, work: (get: Request) => Promise<T>): Promise<T> {
  return work(async (route, init) => {
    try {
      const post = init?.method !== undefined;
      const response = await request(`https://${host}/api/v4/${route}`, { method: init?.method ?? 'GET', headers: { 'PRIVATE-TOKEN': token, ...(post ? { 'Content-Type': 'application/json' } : {}) }, ...(post ? { body: JSON.stringify(init?.body ?? {}) } : {}), redirect: 'error', dispatcher: proxy, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new GitlabFailure(response.status);
      const body = await response.text();
      if (body.length > 8_000_000) throw new Error();
      return init?.text ? body : JSON.parse(body);
    } catch (e) {
      // 理由（届かない・認証・権限・見つからない）を出す。本文・トークンは出さない
      // status は呼ぶ側が見分けるため（成果物が無い 404 など）
      if (e instanceof GitlabFailure) throw Object.assign(new Error(init?.method === 'POST'
        ? t('GitLab でジョブを起動できませんでした（HTTP {status}）。{hint}', { status: e.status, hint: gitlabHint(e.status) })
        : t('GitLab から MR を取得できませんでした（HTTP {status}）。{hint}', { status: e.status, hint: gitlabHint(e.status) })), { status: e.status });
      throw new Error(t('GitLab に接続できませんでした（{host}）。ネットワーク・プロキシ・VPN を確認してください', { host }));
    }
  });
}
