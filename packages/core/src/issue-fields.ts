/**
 * Issue に付ける担当者・ラベル・マイルストーン・種類（#1548）。
 * 候補は出す先のリポジトリから読む。名前で受け取って候補と突き合わせ、無い名前では作らない
 * （GitHub・GitLab とも、知らないラベルを送ると新しいラベルができてしまうため）。
 */
import { GitError, type FetchLike, type ForgeKind, type PrHost } from './git-sync';
import { t } from './i18n';

/** 付けるもの。担当者は login / username、ほかは名前 */
export type IssueFields = { assignees?: string[]; labels?: string[]; milestone?: string; type?: string };

/** 選べる候補。id は作るときに API へ渡す値（GitHub の担当者・ラベル・種類は名前だけで足りる） */
export type IssueOptions = {
  assignees: { login: string; name?: string; id: number; avatar?: string }[];
  /** color は #rrggbb */
  labels: { name: string; color?: string }[];
  milestones: { title: string; id: number }[];
  /** GitHub の組織の Issue の種類（Bug・Task など）。無ければ空 */
  types: string[];
  /** ログインしている本人。分からなければ無い */
  me?: string;
  /** 最近の Issue によく付いているもの（多い順）。選ぶ欄で先に出す */
  recent?: { assignees: string[]; labels: string[] };
};

const PAGE = 100;
/** 1 つの項目で読むページの上限（1000 件） */
const MAX_PAGES = 10;

type Row = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((x): x is Row => typeof x === 'object' && x !== null) : []);

/** 出す先のリポジトリで選べる担当者・ラベル・開いているマイルストーン・種類を読む */
export async function issueOptionsViaApi(h: PrHost, token: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<IssueOptions> {
  const github = h.kind === 'github';
  const headers: Record<string, string> = github
    ? { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
    : { Authorization: `Bearer ${token}` };
  const list = async (route: string): Promise<Row[]> => {
    const all: Row[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await fetchImpl(`${h.api}${route}${route.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`, { headers });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = text((data as Row | null)?.message);
        throw new GitError(`${t('担当者・ラベルの候補を読めませんでした')} (${res.status})${msg ? `: ${msg}` : ''}`);
      }
      const got = rows(data);
      all.push(...got);
      if (got.length < PAGE) break;
    }
    return all;
  };
  if (github) {
    const repo = `/repos/${h.repo}`;
    const [people, labels, milestones, types] = await Promise.all([
      list(`${repo}/assignees`),
      list(`${repo}/labels`),
      list(`${repo}/milestones?state=open`),
      // 種類は組織だけの機能。個人のリポジトリ・古い GitHub Enterprise では読めないので、無いものとして扱う
      list(`/orgs/${h.repo.split('/')[0]}/issue-types`).catch(() => [] as Row[]),
    ]);
    return {
      assignees: people.map((x) => ({ login: text(x.login), id: Number(x.id) })).filter((x) => x.login),
      labels: labels.map((x) => ({ name: text(x.name), ...(text(x.color) ? { color: `#${text(x.color)}` } : {}) })).filter((x) => x.name),
      milestones: milestones.map((x) => ({ title: text(x.title), id: Number(x.number) })).filter((x) => x.title),
      types: types.filter((x) => x.is_enabled !== false).map((x) => text(x.name)).filter(Boolean),
    };
  }
  const proj = `/projects/${encodeURIComponent(h.repo)}`;
  const [people, labels, milestones] = await Promise.all([
    list(`${proj}/members/all`),
    list(`${proj}/labels`),
    list(`${proj}/milestones?state=active&include_ancestors=true`),
  ]);
  return {
    assignees: people
      .filter((x) => x.state === undefined || x.state === 'active')
      .map((x) => ({ login: text(x.username), id: Number(x.id), ...(text(x.name) ? { name: text(x.name) } : {}) }))
      .filter((x) => x.login),
    labels: labels.map((x) => ({ name: text(x.name), ...(text(x.color) ? { color: text(x.color) } : {}) })).filter((x) => x.name),
    milestones: milestones.map((x) => ({ title: text(x.title), id: Number(x.id) })).filter((x) => x.title),
    types: [],
  };
}

const RECENT_QUERY = `query($owner: String!, $name: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    assignableUsers(first: 100) { nodes { login name avatarUrl(size: 48) } }
    issues(first: 50, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { assignees(first: 10) { nodes { login } } labels(first: 20) { nodes { name } } }
    }
  }
}`;

/** 多い順（同じ数なら先に出た順）の名前 */
function byCount(names: string[]): string[] {
  const n = new Map<string, number>();
  for (const x of names) if (x) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([x]) => x);
}

/** 選びやすくするための情報（本人・本名・顔・最近よく付いているもの）を候補に足す。読めなければ候補をそのまま返す */
export async function withRecentUse(h: PrHost, token: string, o: IssueOptions, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<IssueOptions> {
  const Authorization = `Bearer ${token}`;
  const node = (v: unknown): Row => (typeof v === 'object' && v !== null ? (v as Row) : {});
  try {
    if (h.kind === 'github') {
      const [owner, name] = h.repo.split('/');
      const url = h.host === 'github.com' ? 'https://api.github.com/graphql' : `https://${h.host}/api/graphql`;
      const res = await fetchImpl(url, { method: 'POST', headers: { Authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: RECENT_QUERY, variables: { owner, name } }) });
      if (!res.ok) return o;
      const data = node(node(await res.json()).data);
      const repo = node(data.repository);
      const people = new Map(rows(node(repo.assignableUsers).nodes).map((x) => [text(x.login), x]));
      const issues = rows(node(repo.issues).nodes);
      return {
        ...o,
        assignees: o.assignees.map((a) => {
          const x = people.get(a.login);
          return { ...a, ...(text(x?.name) ? { name: text(x?.name) } : {}), ...(text(x?.avatarUrl) ? { avatar: text(x?.avatarUrl) } : {}) };
        }),
        ...(text(node(data.viewer).login) ? { me: text(node(data.viewer).login) } : {}),
        recent: {
          assignees: byCount(issues.flatMap((i) => rows(node(i.assignees).nodes).map((x) => text(x.login)))),
          labels: byCount(issues.flatMap((i) => rows(node(i.labels).nodes).map((x) => text(x.name)))),
        },
      };
    }
    const get = async (route: string) => {
      const res = await fetchImpl(`${h.api}${route}`, { headers: { Authorization } });
      return res.ok ? res.json() : null;
    };
    const [me, list] = await Promise.all([get('/user'), get(`/projects/${encodeURIComponent(h.repo)}/issues?per_page=50&order_by=created_at`)]);
    const issues = rows(list);
    return {
      ...o,
      ...(text(node(me).username) ? { me: text(node(me).username) } : {}),
      recent: {
        assignees: byCount(issues.flatMap((i) => rows(i.assignees).map((x) => text(x.username)))),
        labels: byCount(issues.flatMap((i) => (Array.isArray(i.labels) ? i.labels.map(text) : []))),
      },
    };
  } catch {
    return o;
  }
}

/** 空白・重複・空を落とす。何も無ければ null */
export function cleanIssueFields(f: IssueFields | undefined): IssueFields | null {
  const names = (v: string[] | undefined) => [...new Set((v ?? []).map((x) => x.trim()).filter(Boolean))];
  const assignees = names(f?.assignees?.map((x) => x.trim().replace(/^@/, '')));
  const labels = names(f?.labels);
  const milestone = f?.milestone?.trim();
  const type = f?.type?.trim();
  if (!assignees.length && !labels.length && !milestone && !type) return null;
  return { ...(assignees.length ? { assignees } : {}), ...(labels.length ? { labels } : {}), ...(milestone ? { milestone } : {}), ...(type ? { type } : {}) };
}

/** 候補と突き合わせて API に渡す形にしたもの。names は正しい書き方の名前（付いたかを後で比べる） */
export type ResolvedIssueFields = { names: IssueFields; payload: Record<string, unknown> };

/** 名前を候補と突き合わせる（大文字・小文字は問わない）。無い名前があれば、候補を添えて断る */
export function resolveIssueFields(kind: ForgeKind, f: IssueFields, o: IssueOptions): ResolvedIssueFields {
  const problems: string[] = [];
  const find = <T>(what: string, name: string, from: T[], nameOf: (x: T) => string): T | undefined => {
    const hit = from.find((x) => nameOf(x) === name) ?? from.find((x) => nameOf(x).toLowerCase() === name.toLowerCase());
    if (!hit) {
      const shown = from.slice(0, 30).map(nameOf).join(', ');
      problems.push(t('{what}「{name}」は出す先のリポジトリにありません（候補: {list}）', { what, name, list: shown ? `${shown}${from.length > 30 ? ', …' : ''}` : t('なし') }));
    }
    return hit;
  };
  const people = (f.assignees ?? []).flatMap((x) => find(t('担当者'), x, o.assignees, (a) => a.login) ?? []);
  const labels = (f.labels ?? []).flatMap((x) => find(t('ラベル'), x, o.labels, (l) => l.name)?.name ?? []);
  const milestone = f.milestone ? find(t('マイルストーン'), f.milestone, o.milestones, (m) => m.title) : undefined;
  const type = f.type ? find(t('種類'), f.type, o.types, (x) => x) : undefined;
  if (problems.length) throw new GitError(problems.join(' / '));
  const github = kind === 'github';
  return {
    names: {
      ...(people.length ? { assignees: people.map((x) => x.login) } : {}),
      ...(labels.length ? { labels } : {}),
      ...(milestone ? { milestone: milestone.title } : {}),
      ...(type ? { type } : {}),
    },
    payload: {
      ...(people.length ? (github ? { assignees: people.map((x) => x.login) } : { assignee_ids: people.map((x) => x.id) }) : {}),
      ...(labels.length ? { labels: github ? labels : labels.join(',') } : {}),
      ...(milestone ? (github ? { milestone: milestone.id } : { milestone_id: milestone.id }) : {}),
      ...(type ? { type } : {}),
    },
  };
}

/** 頼んだのに、できた Issue に付いていないもの（権限が足りないと GitHub は黙って落とす。GitLab の無料版は担当者が 1 人だけ） */
export function droppedIssueFields(kind: ForgeKind, asked: IssueFields, made: Row): string[] {
  const has = new Set([
    ...rows(made.assignees).map((x) => `a:${text(kind === 'github' ? x.login : x.username)}`),
    ...(Array.isArray(made.labels) ? made.labels : []).map((x) => `l:${typeof x === 'string' ? x : text((x as Row | null)?.name)}`),
    `m:${text((made.milestone as Row | null | undefined)?.title)}`,
    `t:${text((made.type as Row | null | undefined)?.name)}`,
  ]);
  return [
    ...(asked.assignees ?? []).map((x) => ['a', x]),
    ...(asked.labels ?? []).map((x) => ['l', x]),
    ...(asked.milestone ? [['m', asked.milestone]] : []),
    ...(asked.type ? [['t', asked.type]] : []),
  ].flatMap(([k, x]) => (has.has(`${k}:${x}`) ? [] : [x]));
}

/** 作成画面の URL にも選んだものを引き継ぐ。GitHub は URL の引数、GitLab は本文の終わりのクイックアクション */
export function issueFieldsForUrl(kind: ForgeKind | null, f: IssueFields | null): { query: string; body: string } {
  if (!f) return { query: '', body: '' };
  if (kind === 'github') {
    const q = new URLSearchParams();
    if (f.assignees) q.set('assignees', f.assignees.join(','));
    if (f.labels) q.set('labels', f.labels.join(','));
    if (f.milestone) q.set('milestone', f.milestone);
    if (f.type) q.set('type', f.type);
    return { query: `&${q}`, body: '' };
  }
  if (kind !== 'gitlab') return { query: '', body: '' };
  const quoted = (x: string) => `"${x.replace(/["\r\n]/g, ' ')}"`;
  const lines = [
    ...(f.assignees ? [`/assign ${f.assignees.map((x) => `@${x.replace(/\s/g, '')}`).join(' ')}`] : []),
    ...(f.labels ? [`/label ${f.labels.map((x) => `~${quoted(x)}`).join(' ')}`] : []),
    ...(f.milestone ? [`/milestone %${quoted(f.milestone)}`] : []),
  ];
  return { query: '', body: lines.length ? `\n\n${lines.join('\n')}` : '' };
}
