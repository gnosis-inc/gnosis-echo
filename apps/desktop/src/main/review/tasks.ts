import type { ProjectBoard } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import type { Request } from './source.ts';
import type { ReviewRepository } from './types.ts';
import { taskMoves, type TaskColumn } from './task-columns.ts';

export { taskColumn, taskMoves, type TaskColumn } from './task-columns.ts';

/**
 * 開発のタスク（#1473）: テスト先のリポジトリの開いている Issue と PR / MR。
 * 列はどちらのサービスでも同じ形にするため、状態から echo が決める（Projects・Issue ボードの設定は読まない）
 */
export type TaskItem = {
  kind: 'issue' | 'change';
  number: number;
  title: string;
  /** リンクは応答から使わず、リポジトリと番号から作る */
  url: string;
  author?: string;
  assignees: string[];
  labels: string[];
  /** サービスで付けたラベルの色（#rrggbb）。読めたものだけ */
  labelColors?: Record<string, string>;
  /** 本文の書き出し。Markdown の記号・題のくり返しを除いた短い文 */
  excerpt?: string;
  draft: boolean;
  updatedAt: string;
};
export type TaskList = { repository: ReviewRepository; items: TaskItem[]; more: boolean };

const SIZE = 100;
const name = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, 100) : null);
const names = (rows: unknown, pick: (row: any) => unknown): string[] => // eslint-disable-line @typescript-eslint/no-explicit-any -- 外から来た JSON を 1 つずつ確かめる
  Array.isArray(rows) ? rows.slice(0, 30).map(pick).map(name).filter((x): x is string => x !== null) : [];

/** 本文の書き出しを、一覧で読める 1 続きの文にする。区切り線（---）から後ろは署名・自動の書き足しとみなして使わない */
export function taskExcerpt(body: unknown, title: string): string {
  if (typeof body !== 'string') return '';
  const flat = (s: string) => s.replace(/\s+/g, '');
  const text = body.slice(0, 4000)
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/```[\s\S]*?(```|$)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '');
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) break;
    if (/^\s*(#{1,6}\s|\|)/.test(raw)) continue;
    const line = raw.replace(/^\s*(>\s*)*([-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+)?/, '').replace(/\*\*|__|`/g, '').trim();
    // 題と同じ行・「添付:」のような前置きだけの行・パスや URL だけの行は、読んでも中身が分からない
    if (!line || /[:\uff1a]$/.test(line) || flat(title).includes(flat(line)) || /^(https?:\/|~)?\/\S+$/.test(line)) continue;
    out.push(line);
  }
  const joined = [...out.join(' ')];
  return joined.length > 160 ? `${joined.slice(0, 160).join('')}…` : joined.join('');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 外から来た JSON を 1 つずつ確かめる
function labelColors(rows: any): Record<string, string> {
  const out: [string, string][] = [];
  for (const row of Array.isArray(rows) ? rows.slice(0, 30) : []) {
    const label = name(row?.name);
    const hex = typeof row?.color === 'string' ? /^#?([0-9a-f]{6})$/i.exec(row.color) : null;
    if (label && hex) out.push([label, `#${hex[1]!.toLowerCase()}`]);
  }
  return Object.fromEntries(out);
}

/** Issue / PR / MR の 1 行（GitHub の issues・pulls、GitLab の issues・merge_requests） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 外から来た JSON を 1 つずつ確かめる
export function taskRow(repository: ReviewRepository, kind: TaskItem['kind'], row: any): TaskItem {
  const github = repository.provider === 'github';
  const number = github ? row?.number : row?.iid;
  if (!Number.isSafeInteger(number) || number < 1 || typeof row.title !== 'string' || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new Error(t('Issue / PR の一覧を読み取れませんでした'));
  }
  const page = kind === 'issue' ? (github ? 'issues' : '-/issues') : github ? 'pull' : '-/merge_requests';
  const author = name(github ? row.user?.login : row.author?.username);
  const colors = labelColors(row.labels);
  const excerpt = taskExcerpt(github ? row.body : row.description, row.title);
  return {
    kind,
    number,
    title: row.title.slice(0, 1000),
    url: `${repository.url}/${page}/${number}`,
    ...(author ? { author } : {}),
    assignees: names(row.assignees, (a) => (github ? a?.login : a?.username)),
    labels: names(row.labels, (l) => (typeof l === 'string' ? l : l?.name)),
    ...(Object.keys(colors).length ? { labelColors: colors } : {}),
    ...(excerpt ? { excerpt } : {}),
    draft: kind === 'change' && (row.draft === true || row.work_in_progress === true),
    updatedAt: row.updated_at,
  };
}

/** 開いている Issue と PR / MR を、更新の新しい順に各 100 件まで */
export async function fetchProjectTasks(repository: ReviewRepository, get: (route: string) => Promise<unknown>): Promise<TaskList> {
  const github = repository.provider === 'github';
  const base = github ? `repos/${repository.repo}` : `projects/${encodeURIComponent(repository.repo)}`;
  const [issues, changes] = await Promise.all(
    github
      ? [`${base}/issues?state=open&sort=updated&direction=desc&per_page=${SIZE}`, `${base}/pulls?state=open&sort=updated&direction=desc&per_page=${SIZE}`].map(get)
      : [`${base}/issues?state=opened&order_by=updated_at&sort=desc&with_labels_details=true&per_page=${SIZE}`, `${base}/merge_requests?state=opened&order_by=updated_at&sort=desc&with_labels_details=true&per_page=${SIZE}`].map(get),
  );
  if (!Array.isArray(issues) || !Array.isArray(changes) || issues.length > SIZE || changes.length > SIZE) throw new Error(t('Issue / PR の一覧を読み取れませんでした'));
  // GitHub の issues には PR も混ざる（pull_request が付く）
  const items = [
    ...issues.filter((row) => !(github && row?.pull_request)).map((row) => taskRow(repository, 'issue', row)),
    ...changes.map((row) => taskRow(repository, 'change', row)),
  ].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return { repository, items, more: issues.length === SIZE || changes.length === SIZE };
}

/**
 * カードへの操作（#1489）。列の移動は、列の意味（担当がいる・下書き）に合わせて実際の状態を変える:
 * 未着手 → 着手中 は自分を担当に足す、着手中 → 未着手 は担当を空にする、下書き ⇄ レビュー待ち は下書きを外す / 付ける
 */
export type TaskAction =
  | { kind: 'move'; to: TaskColumn }
  | { kind: 'assignees'; names: string[] }
  | { kind: 'labels'; names: string[] }
  | { kind: 'close' };
export type NewTask = { title: string; body: string };

const MAX_NAMES = 30;
/** 画面から来た名前の並び（担当・ラベル）。空白を落とし、重ねず、長すぎるものは断る */
export function taskNames(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > MAX_NAMES) throw new Error(t('担当・ラベルは {n} 個までにしてください', { n: MAX_NAMES }));
  const out: string[] = [];
  for (const raw of input) {
    const v = typeof raw === 'string' ? raw.trim().replace(/^@/, '') : '';
    if (!v) continue;
    if (v.length > 100 || /[,\n]/.test(v)) throw new Error(t('担当・ラベルの名前が正しくありません: {name}', { name: v.slice(0, 100) }));
    if (!out.includes(v)) out.push(v);
  }
  return out;
}
export function parseTaskAction(input: unknown): TaskAction {
  const a = input as { kind?: unknown; to?: unknown; names?: unknown } | null;
  if (a?.kind === 'move' && typeof a.to === 'string' && ['todo', 'doing', 'draft', 'review'].includes(a.to)) return { kind: 'move', to: a.to as TaskColumn };
  if ((a?.kind === 'assignees' || a?.kind === 'labels')) return { kind: a.kind, names: taskNames(a.names) };
  if (a?.kind === 'close') return { kind: 'close' };
  throw new Error(t('タスクの操作を読み取れませんでした'));
}
export function parseNewTask(input: unknown): NewTask {
  const v = input as { title?: unknown; body?: unknown } | null;
  const title = typeof v?.title === 'string' ? v.title.trim() : '';
  const body = typeof v?.body === 'string' ? v.body : '';
  if (!title) throw new Error(t('Issue の題を書いてください'));
  if (title.length > 255 || body.length > 60_000) throw new Error(t('Issue の題か本文が長すぎます'));
  return { title, body };
}

const DRAFT_PREFIX = /^\s*(?:\[draft\]|\(draft\)|draft:|draft\s|\[wip\]|wip:)\s*/i;
const GITHUB_READY = 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }';
const GITHUB_DRAFT = 'mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }';

/** 書けなかった理由。権限が無い（401・403・404）ときは、どの権限が要るかを出す */
export function taskWriteFailure(e: unknown, repository: ReviewRepository): Error {
  const status = (e as { status?: unknown })?.status;
  if (status === 401 || status === 403 || status === 404) {
    return new Error(repository.provider === 'github'
      ? t('GitHub に書き込めませんでした（HTTP {status}）。トークンに、このリポジトリの Issues と Pull requests の Read and write の権限があるか確かめてください', { status })
      : t('GitLab に書き込めませんでした（HTTP {status}）。トークンに api の権限と、このプロジェクトの Reporter 以上の役割があるか確かめてください', { status }));
  }
  // ほかの status（422・429・500 など）も、読み取り・ジョブの文ではなく書き込みの文で出す
  if (typeof status === 'number') return new Error(t('{service} に書き込めませんでした（HTTP {status}）', { service: repository.provider === 'github' ? 'GitHub' : 'GitLab', status }));
  return e instanceof Error ? e : new Error(String(e));
}

/** カードに操作を書き込む。item は直前の一覧で返したもの（番号・種類・担当を使う） */
export async function actOnTask(repository: ReviewRepository, item: TaskItem, action: TaskAction, request: Request): Promise<void> {
  if (action.kind === 'move' && !taskMoves(item).includes(action.to)) throw new Error(t('この列へは動かせません'));
  if (repository.provider === 'github') return actOnGithub(repository, item, action, request);
  return actOnGitlab(repository, item, action, request);
}

async function actOnGithub(repository: ReviewRepository, item: TaskItem, action: TaskAction, request: Request): Promise<void> {
  // PR も Issue の口（issues/<番号>）で担当・ラベル・閉じるを変えられる
  const route = `repos/${repository.repo}/issues/${item.number}`;
  const patch = (body: unknown) => request(route, { method: 'PATCH', body });
  if (action.kind === 'assignees') return void await patch({ assignees: action.names });
  if (action.kind === 'labels') return void await patch({ labels: action.names });
  if (action.kind === 'close') return void await patch({ state: 'closed' });
  if (action.to === 'todo') return void await patch({ assignees: [] });
  if (action.to === 'doing') {
    const me = name((await request('user') as { login?: unknown } | null)?.login);
    if (!me) throw new Error(t('GitHub の自分のアカウントを読めませんでした'));
    return void await patch({ assignees: [...item.assignees.filter((a) => a !== me), me] });
  }
  // 下書きの付け外しは REST に無いので GraphQL（失敗も 200 で errors に入る）
  const pr = await request(`repos/${repository.repo}/pulls/${item.number}`) as { node_id?: unknown } | null;
  if (typeof pr?.node_id !== 'string' || !pr.node_id) throw new Error(t('PR を読み取れませんでした'));
  const res = await request('graphql', { method: 'POST', body: { query: action.to === 'review' ? GITHUB_READY : GITHUB_DRAFT, variables: { id: pr.node_id } } }) as { errors?: unknown } | null;
  if (Array.isArray(res?.errors) && res.errors.length) {
    const type = (res.errors[0] as { type?: unknown })?.type;
    throw Object.assign(new Error(t('GitHub で下書きを切り替えられませんでした')), type === 'FORBIDDEN' || type === 'NOT_FOUND' ? { status: 403 } : {});
  }
}

async function actOnGitlab(repository: ReviewRepository, item: TaskItem, action: TaskAction, request: Request): Promise<void> {
  const route = `projects/${encodeURIComponent(repository.repo)}/${item.kind === 'issue' ? 'issues' : 'merge_requests'}/${item.number}`;
  const put = (body: unknown) => request(route, { method: 'PUT', body });
  if (action.kind === 'assignees') return void await put({ assignee_ids: await gitlabUserIds(action.names, request) });
  if (action.kind === 'labels') return void await put({ labels: action.names.join(',') });
  if (action.kind === 'close') return void await put({ state_event: 'close' });
  if (action.to === 'todo') return void await put({ assignee_ids: [] });
  if (action.to === 'doing') {
    const me = (await request('user') as { id?: unknown } | null)?.id;
    if (!Number.isSafeInteger(me)) throw new Error(t('GitLab の自分のアカウントを読めませんでした'));
    const others = await gitlabUserIds(item.assignees, request);
    return void await put({ assignee_ids: [...others.filter((id) => id !== me), me] });
  }
  // MR の下書きは題の頭の「Draft:」で決まる
  const mr = await request(route) as { title?: unknown } | null;
  if (typeof mr?.title !== 'string') throw new Error(t('MR を読み取れませんでした'));
  const bare = mr.title.replace(DRAFT_PREFIX, '');
  await put({ title: action.to === 'draft' ? `Draft: ${bare}` : bare });
}

async function gitlabUserIds(names: string[], request: Request): Promise<number[]> {
  const ids: number[] = [];
  for (const n of names) {
    const rows = await request(`users?username=${encodeURIComponent(n)}`);
    const id = Array.isArray(rows) ? (rows[0] as { id?: unknown } | undefined)?.id : undefined;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new Error(t('GitLab に利用者が見つかりません: {name}', { name: n }));
    ids.push(id);
  }
  return ids;
}

/** Issue を作る。返す行は一覧と同じ形（リンクはリポジトリと番号から作る） */
export async function createTask(repository: ReviewRepository, input: NewTask, request: Request): Promise<TaskItem> {
  const github = repository.provider === 'github';
  const row = github
    ? await request(`repos/${repository.repo}/issues`, { method: 'POST', body: { title: input.title, body: input.body } })
    : await request(`projects/${encodeURIComponent(repository.repo)}/issues`, { method: 'POST', body: { title: input.title, description: input.body } });
  return taskRow(repository, 'issue', row);
}

/** 開く Web のボードの URL。いまの project.yaml に書いてあるものだけ（renderer から任意の URL を開かせない） */
export function taskBoardUrl(boards: ProjectBoard[] | undefined, url: string): string {
  const board = boards?.find((b) => b.url === url);
  if (!board) throw new Error(t('ボードが見つかりません: {name}', { name: url }));
  return board.url;
}
