import { t } from '../i18n.ts';
import type { ReviewPr } from './types.ts';

/** コミット由来の変更の参照（echo-change:<sha>）。PR / MR の URL と同じ所に渡せる */
export const CHANGE_SCHEME = 'echo-change:';
/** 比較範囲まるごと 1 つの変更の参照（echo-range:<from の sha>..<to の sha>）。範囲の中の PR を 1 つの PR のように確かめる */
export const RANGE_SCHEME = 'echo-range:';
/** 選んだ変更をまとめた 1 つの変更の参照（echo-set:<変更の参照>,<変更の参照>…。それぞれ URL エンコードする）。離れたコミット・マージ前の PR 同士もまとめられる */
export const SET_SCHEME = 'echo-set:';
/** まとめられる数と、参照の長さ（保存の上限と同じ） */
export const SET_MAX = 20;
const SET_URL_MAX = 2000;
export const isReviewChange = (url: string): boolean => url.startsWith(CHANGE_SCHEME) || url.startsWith(RANGE_SCHEME) || url.startsWith(SET_SCHEME);
export const rangeChangeUrl = (from: string, to: string): string => `${RANGE_SCHEME}${from}..${to}`;
export const changeUrl = (sha: string): string => `${CHANGE_SCHEME}${sha}`;

/** 変更の参照をまとめる。まとめたものの中身は開いて入れ、同じものは 1 つにする */
export function setChangeUrl(refs: readonly string[]): string {
  const members = [...new Set(refs.flatMap((ref) => { const pr = parseReviewPr(ref); return pr.set ?? [pr.url]; }))];
  if (members.length < 2) throw new Error(t('まとめる変更を 2 件以上選んでください'));
  const url = `${SET_SCHEME}${members.map(encodeURIComponent).join(',')}`;
  if (members.length > SET_MAX || url.length > SET_URL_MAX) throw new Error(t('一度にまとめられる変更は {n} 件までです', { n: SET_MAX }));
  return url;
}

/** PR / MR の URL か、コミット由来の変更の参照（echo-change:<40 桁の sha>。repo は空・number は 0・sha が付く） */
export function parseReviewPr(input: string): { repo: string; number: number; url: string; sha?: string; range?: { from: string; to: string }; set?: string[] } {
  const u = new URL(input.trim());
  if (u.protocol === SET_SCHEME) {
    let refs: string[];
    try { refs = input.trim().length <= SET_URL_MAX && !u.search && !u.hash && !u.host ? u.pathname.split(',').map(decodeURIComponent) : []; } catch { refs = []; }
    // 版（sha）は持たない。中の PR / MR が進めば、次に読んだときの版も変わる
    const url = setChangeUrl(refs);
    return { repo: '', number: 0, url, set: url.slice(SET_SCHEME.length).split(',').map(decodeURIComponent) };
  }
  if (u.protocol === RANGE_SCHEME) {
    const m = /^([a-f0-9]{40})\.\.([a-f0-9]{40})$/.exec(u.pathname);
    if (!m || u.search || u.hash || u.host) throw new Error(t('GitHub の PR または GitLab の MR URL を入力してください'));
    // sha は範囲の終わり（確認の「版」）。保存した確認・変更の検証が PR 確認と同じ形で通る
    return { repo: '', number: 0, url: rangeChangeUrl(m[1], m[2]), sha: m[2], range: { from: m[1], to: m[2] } };
  }
  if (u.protocol === CHANGE_SCHEME) {
    if (!/^[a-f0-9]{40}$/.test(u.pathname) || u.search || u.hash || u.host) throw new Error(t('GitHub の PR または GitLab の MR URL を入力してください'));
    return { repo: '', number: 0, url: changeUrl(u.pathname), sha: u.pathname };
  }
  const mr = /^\/([\w.-]+(?:\/[\w.-]+)+)\/-\/merge_requests\/([1-9]\d*)\/?$/.exec(u.pathname);
  if (mr && u.protocol === 'https:' && !u.port && !u.username && !u.password && Number.isSafeInteger(Number(mr[2]))) {
    return { repo: mr[1], number: Number(mr[2]), url: `${u.origin}/${mr[1]}/-/merge_requests/${mr[2]}` };
  }
  const m = /^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)\/?$/.exec(u.pathname);
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.port || u.username || u.password || !m || !Number.isSafeInteger(Number(m[3]))) {
    throw new Error(t('GitHub の PR または GitLab の MR URL を入力してください'));
  }
  return { repo: `${m[1]}/${m[2]}`, number: Number(m[3]), url: `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` };
}

type PrData = { state?: string; merged?: boolean; title: string; body?: string | null; head: { sha: string }; base: { sha: string }; changed_files: number };
type FileData = { filename: string; previous_filename?: string; status: string; patch?: string };
const sha = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);

/** Fixed API host, no redirects or commands from a PR. Pin files to the same head/base pair. */
export async function fetchReviewPr(input: string, token: string | null, request: typeof fetch = fetch): Promise<ReviewPr> {
  const pr = parseReviewPr(input);
  if (new URL(pr.url).hostname !== 'github.com') throw new Error(t('GitHub の PR URL を入力してください'));
  const get = async <T>(route: string): Promise<T> => {
    const response = await request(`https://api.github.com/repos/${pr.repo}/${route}`, {
      headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(t('PR を取得できませんでした: HTTP {status}', { status: response.status }));
    return await response.json() as T;
  };
  const first = await get<PrData>(`pulls/${pr.number}`);
  if (!sha(first.head?.sha) || !sha(first.base?.sha) || !Number.isInteger(first.changed_files) || first.changed_files < 0 || first.changed_files > 3000) {
    throw new Error(t('PR の版または変更ファイルを取得できませんでした'));
  }
  const comparison = await get<{ merge_base_commit: { sha: string } }>(`compare/${first.base.sha}...${first.head.sha}`);
  if (!sha(comparison.merge_base_commit?.sha)) throw new Error(t('PR の共通祖先を取得できませんでした'));
  const files: ReviewPr['files'] = [];
  let remaining = 100_000;
  for (let page = 1; files.length < first.changed_files; page++) {
    const part = await get<FileData[]>(`pulls/${pr.number}/files?per_page=100&page=${page}`);
    if (!Array.isArray(part) || part.length === 0 || page > 30) throw new Error(t('変更ファイルの取得が途中で止まりました'));
    files.push(...part.map((f) => {
      const patch = typeof f.patch === 'string' ? f.patch.slice(0, Math.min(10_000, remaining)) : '';
      remaining -= patch.length;
      return { path: f.filename, previous: f.previous_filename, status: f.status, ...(patch ? { patch } : {}) };
    }));
  }
  const last = await get<PrData>(`pulls/${pr.number}`);
  if (first.head.sha !== last.head.sha || first.base.sha !== last.base.sha || files.length !== first.changed_files) {
    throw new Error(t('取得中に PR が更新されました。もう一度開始してください'));
  }
  return { ...pr, title: last.title, body: typeof last.body === 'string' ? last.body.slice(0, 60_000) : '', head: first.head.sha, base: first.base.sha, ancestor: comparison.merge_base_commit.sha, merged: last.merged === true, state: last.merged ? 'merged' : last.state === 'open' ? 'open' : 'closed', files };
}
