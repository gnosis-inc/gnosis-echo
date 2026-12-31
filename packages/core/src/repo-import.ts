/**
 * リポジトリの取り込み（Orca のように、フォルダを指すのではなく取りにいく）。
 * GitHub・GitLab の接続（connections.ts。GitHub は gh CLI のログインにも乗る）で自分のリポジトリを一覧し、
 * 選んだものをアプリのデータの下に clone する。手元の git を探しには行かない（人のフォルダを読まない）。
 */
import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { connectionToken } from './connections';
import { gitAuthEnv, tokenServiceFor } from './refs';
import { glabHosts, glabProxy, glabToken } from './glab';

const execFileP = promisify(execFile);

export type RepoService = 'github' | 'gitlab';

export type RemoteRepo = {
  service: RepoService;
  /** リポジトリのあるホスト（github.com・gitlab.com・自前の GitLab）。同じ名前のリポジトリを見分ける */
  host: string;
  /** owner/name（GitLab は group/sub/name） */
  fullName: string;
  /** https の clone URL */
  cloneUrl: string;
  private: boolean;
  /** 最後に更新された時刻（並べ替え用） */
  updatedAt: string;
};

export type RepoList = {
  service: RepoService;
  connected: boolean;
  repos: RemoteRepo[];
  /** 読めなかったホスト（glab でログイン済みの GitLab のうち、一覧を取れなかったもの）。読めたホストの一覧は repos に残す */
  failedHosts?: string[];
};

/** proxy: そのホスト向けに glab に設定したプロキシ（http / https の URL）。渡されたら、その経由で送ること */
export type RepoFetch = (
  url: string,
  init?: { headers?: Record<string, string>; redirect?: 'error'; proxy?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
type Fetch = RepoFetch;

/** GitHub の一覧を読むページ数の上限（1 ページ 100 件） */
const GITHUB_PAGES = 10;

/** 接続でリポジトリを一覧する（最近更新した順。GitHub は最大 1000、GitLab は 100）。接続が無ければ connected: false */
export async function listRemoteRepos(service: RepoService, fetchFn: Fetch = fetch as unknown as Fetch): Promise<RepoList> {
  const conn = await connectionToken(service);
  if (service === 'github') {
    if (!conn) return { service, connected: false, repos: [] };
    const list: Array<{ full_name: string; clone_url: string; private: boolean; pushed_at: string | null }> = [];
    for (let page = 1; page <= GITHUB_PAGES; page++) {
      const res = await fetchFn(`https://api.github.com/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`, {
        headers: { Authorization: `Bearer ${conn.token}`, Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) throw new Error(t('GitHub のリポジトリを読めませんでした（{status}）', { status: res.status }));
      const got = (await res.json()) as typeof list;
      list.push(...got);
      if (got.length < 100) break;
    }
    return { service, connected: true, repos: list.map((r) => ({ service, host: 'github.com', fullName: r.full_name, cloneUrl: r.clone_url, private: r.private, updatedAt: r.pushed_at ?? '' })) };
  }
  // 保存したトークン（設定の「GitHub・GitLab」・環境変数）は gitlab.com か指定の GitLab だけに送る。
  // 無ければ glab でログイン済みのホストを、それぞれのホストのトークンで読む
  if (conn) {
    const host = (process.env.GNOSIS_ECHO_GITLAB_HOST ?? '').trim() || 'gitlab.com';
    return { service, connected: true, repos: await gitlabProjects(host, conn.token, fetchFn) };
  }
  const hosts = await glabHosts();
  if (hosts.length === 0) return { service, connected: false, repos: [] };
  return { service, connected: true, ...(await glabRepos(hosts, fetchFn)) };
}

/**
 * glab でログイン済みのホストを 1 つずつ、そのホストのトークンとプロキシで読む。
 * 1 つのホストが読めなくても、ほかのホストの一覧は残し、読めなかったホストを failedHosts に返す
 */
export async function glabRepos(
  hosts: string[],
  fetchFn: Fetch,
  glab: { token: (host: string) => Promise<string | null>; proxy: (host: string) => Promise<string | null> } = { token: glabToken, proxy: glabProxy },
): Promise<{ repos: RemoteRepo[]; failedHosts?: string[] }> {
  const repos: RemoteRepo[] = [];
  const failedHosts: string[] = [];
  for (const host of hosts) {
    try {
      const token = await glab.token(host);
      if (!token) throw new Error('no token');
      // glab に設定したプロキシが読めない・使えないときは、直接つながず読めなかった扱いにする
      const proxy = await glab.proxy(host);
      repos.push(...(await gitlabProjects(host, token, fetchFn, proxy)));
    } catch {
      failedHosts.push(host);
    }
  }
  repos.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return failedHosts.length ? { repos, failedHosts } : { repos };
}

async function gitlabProjects(host: string, token: string, fetchFn: Fetch, proxy: string | null = null): Promise<RemoteRepo[]> {
  const res = await fetchFn(`https://${host}/api/v4/projects?membership=true&order_by=last_activity_at&per_page=100&simple=true`, {
    headers: { 'PRIVATE-TOKEN': token },
    // PRIVATE-TOKEN はリダイレクト先にも付いて行くので、別のホストへ流れないよう断る
    redirect: 'error',
    ...(proxy ? { proxy } : {}),
  });
  if (!res.ok) throw new Error(t('GitLab のリポジトリを読めませんでした（{status}）', { status: res.status }));
  const list = (await res.json()) as Array<{ path_with_namespace: string; http_url_to_repo: string; visibility?: string; last_activity_at?: string }>;
  return list.map((r) => ({ service: 'gitlab', host, fullName: r.path_with_namespace, cloneUrl: r.http_url_to_repo, private: r.visibility !== 'public', updatedAt: r.last_activity_at ?? '' }));
}

/** 取り込める URL か（https / ssh の git だけ。file: や ext:: は通さない） */
export function importableRepoUrl(url: string): boolean {
  const s = url.trim();
  if (/^git@[\w.-]+:[\w./-]+$/.test(s)) return true;
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'ssh:') && u.pathname.length > 1;
  } catch {
    return false;
  }
}

/** clone 先（<置き場>/<ホスト>/<パス>）。URL から決めるので、同じリポジトリは同じ場所になる */
export function repoDirFor(base: string, url: string): string {
  const s = url.trim();
  const scp = /^git@([\w.-]+):(.+)$/.exec(s);
  const [host, p] = scp ? [scp[1]!, scp[2]!] : [new URL(s).hostname, new URL(s).pathname];
  const parts = p
    .replace(/\.git$/, '')
    .split('/')
    .filter((x) => x && x !== '.' && x !== '..')
    .map((x) => x.replace(/[^\w.-]/g, '_'));
  if (parts.length === 0) throw new Error(t('リポジトリの URL を読めません: {url}', { url }));
  return path.join(base, host.replace(/[^\w.-]/g, '_'), ...parts);
}

/**
 * リポジトリを置き場に clone する（既にあればそのまま）。まずこの PC の git 設定（SSH 鍵・credential helper）で、
 * 届かなければ接続のトークンを、完全一致で信頼できるホスト（github.com・gitlab.com・指定の GitLab）にだけ付けて試す
 */
export async function importRepo(base: string, url: string): Promise<{ dir: string; cloned: boolean }> {
  if (!importableRepoUrl(url)) throw new Error(t('取り込めない URL です（https か ssh の git の URL を入れてください）'));
  const dir = repoDirFor(base, url);
  if (fs.existsSync(path.join(dir, '.git'))) return { dir, cloned: false };
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const clone = (extra: Record<string, string> = {}) => execFileP('git', ['clone', '--', url.trim(), dir], { timeout: 600_000, env: { ...env, ...extra } });
  try {
    await clone();
  } catch (first) {
    fs.rmSync(dir, { recursive: true, force: true });
    const service = tokenServiceFor(url.trim());
    // 保存したトークンが無ければ glab のもの。glab のトークンは、glab がログインしたホストそのものの https の URL にだけ付ける
    const conn = (service ? await connectionToken(service) : null) ?? (service === 'github' ? null : await glabTokenForUrl(url.trim()));
    if (conn) {
      try {
        await clone(gitAuthEnv(url.trim(), service ?? 'gitlab', conn.token));
        return { dir, cloned: true };
      } catch {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    const stderr = (first as { stderr?: string }).stderr?.trim();
    throw new Error(
      t('取り込めませんでした（{url}）。private のリポジトリは、SSH 鍵・gh CLI のログイン・設定の「GitHub・GitLab」のトークンのどれかで届く必要があります', { url }) +
        (stderr ? `\n${stderr.split('\n').slice(-3).join('\n')}` : ''),
    );
  }
  return { dir, cloned: true };
}

async function glabTokenForUrl(url: string): Promise<{ token: string } | null> {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.port) return null;
    host = u.hostname.toLowerCase();
  } catch {
    return null;
  }
  const token = await glabToken(host);
  return token ? { token } : null;
}
