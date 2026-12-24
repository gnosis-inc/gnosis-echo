import { execFileSync } from 'node:child_process';
import { extractTree } from '../temp-tree.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

export const REVIEW_MARK = '<!-- echo:review -->';
const REVIEW_MARKS = [REVIEW_MARK, '<!-- mr-review -->'];
const REPLY_MARKS = ['<!-- echo:reply -->', '<!-- mr-review:reply -->'];
const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const trustedNote = (note, trusted) => !note.system && trusted.includes(note.author?.username);

export function repliesAfter(notes, trusted, after) {
  if (after && !Number.isFinite(Date.parse(after))) throw new Error('返事の確認時刻が読めません');
  return notes.filter((n) => trustedNote(n, trusted)).flatMap((n) => {
    const mark = REPLY_MARKS.find((m) => n.body?.startsWith(m));
    if (!mark) return [];
    const at = Date.parse(n.updated_at ?? n.created_at);
    if (!Number.isFinite(at)) throw new Error('返事の時刻が読めません');
    return !after || at >= Date.parse(after) ? [n.body.slice(mark.length).trim()] : [];
  });
}

export function previousReview(notes, trusted) {
  const candidates = notes.filter((n) => trustedNote(n, trusted) && REVIEW_MARKS.some((m) => n.body?.startsWith(m)));
  if (candidates.some((n) => !Number.isFinite(Date.parse(n.updated_at ?? n.created_at)))) throw new Error('前回のレビューの時刻が読めません');
  // During migration both tools may have left a note. Never restore an older judgement.
  const mine = candidates.sort((a, b) => Date.parse(b.updated_at ?? b.created_at) - Date.parse(a.updated_at ?? a.created_at) || b.id - a.id)[0];
  if (!mine) return null;
  const head = /<!-- head: ([a-f0-9]{40}) since: (\S+) -->/.exec(mine.body);
  const encoded = /<!-- (state|decided): ([A-Za-z0-9_+/=-]+) -->/.exec(mine.body);
  let state = null;
  if (encoded) {
    try {
      state = JSON.parse(Buffer.from(encoded[2], 'base64url').toString('utf8'));
      if (!state || typeof state !== 'object' || Array.isArray(state) || !Array.isArray(state.mustFix)) throw new Error();
    } catch { throw new Error('前回のレビューの記録が読めません'); }
  } else {
    if (/<!--\s*(state|decided):/.test(mine.body)) throw new Error('前回のレビューの記録が読めません');
    const section = /\*\*マージの前に必ず直すもの\*\*\r?\n\r?\n((?:- .*\r?\n?)+)/.exec(mine.body);
    if (section) state = { mustFix: section[1].trim().split(/\r?\n/).map((l) => l.slice(2)), pendingOwner: [] };
  }
  return { id: mine.id, head: head?.[1], since: head?.[2], updatedAt: mine.updated_at, body: mine.body,
    state, decided: state, replies: repliesAfter(notes, trusted, state?.repliesUntil ?? mine.updated_at) };
}

/** Transport is bound to one remote project; callers cannot supply a host. */
export class GitLab {
  constructor(request, { project, config, trusted, now = Date.now, pause = sleep }) {
    this.request = request;
    this.project = `projects/${encodeURIComponent(project)}`;
    this.config = config;
    this.trusted = trusted;
    this.now = now;
    this.pause = pause;
  }
  call(method, route, body) { return this.request(method, `${this.project}/${route}`, body); }
  async list(route) {
    const result = [];
    for (let page = 1; page <= 1000; page++) {
      const items = await this.call('GET', `${route}${route.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      if (!Array.isArray(items)) throw new Error('GitLab の一覧を取得できません');
      result.push(...items);
      if (items.length < 100) return result;
    }
    throw new Error('GitLab の一覧が上限を超えました');
  }
  mr(number) { return this.call('GET', `merge_requests/${number}`); }
  async notes(number) { return (await this.list(`merge_requests/${number}/notes?sort=asc&order_by=created_at`)).filter((n) => !n.system); }
  jobs(pipeline) { return this.list(`pipelines/${pipeline}/jobs?include_retried=false`); }
  async targetHead() {
    const branch = await this.call('GET', `repository/branches/${encodeURIComponent(this.config.targetBranch)}`);
    if (!isSha(branch.commit?.id)) throw new Error('取り込み先の版を取得できません');
    return branch.commit.id;
  }
  previousReview(number) { return this.notes(number).then((notes) => previousReview(notes, this.trusted)); }
  writeNote(number, body, previous) {
    return this.call(previous ? 'PUT' : 'POST', `merge_requests/${number}/notes${previous ? `/${previous.id}` : ''}`, { body });
  }
  setLabels(number, level) {
    const prefix = this.config.labelPrefix;
    return this.call('PUT', `merge_requests/${number}`, { add_labels: `${prefix}${level}`, remove_labels: [0, 1, 2, 3].filter((n) => n !== level).map((n) => `${prefix}${n}`).join(',') });
  }
  async markReviewed(head, level, number) {
    const data = await this.assertCurrent(number, head);
    const pipeline = data.head_pipeline;
    // Do not create a review-only successful pipeline that could masquerade as CI.
    if (pipeline?.sha !== head || !Number.isSafeInteger(pipeline.id) || pipeline.id < 1) throw new Error('見た版のパイプラインがまだありません。作成後にもう一度回してください');
    return this.call('POST', `statuses/${head}`, { state: 'success', name: this.config.statusName, pipeline_id: pipeline.id, description: `リスク ${level} として見た版（gitleaks 済み）` });
  }
  async writeBack(number, body, level, previous, head) {
    await this.assertCurrent(number, head);
    await this.writeNote(number, body.replace(/^<!-- mr-review -->/, REVIEW_MARK), previous);
    await this.setLabels(number, level);
    await this.markReviewed(head, level, number);
  }
  async assertCurrent(number, head) {
    const data = await this.mr(number);
    if (data.sha !== head || data.target_branch !== this.config.targetBranch || data.state !== 'opened') throw new Error('MR の版・取り込み先・状態が変わりました');
    return data;
  }
  async waitForPipeline(number, head) {
    const deadline = this.now() + this.config.pipelineWaitMs;
    for (;;) {
      const data = await this.assertCurrent(number, head);
      const pipeline = data.head_pipeline;
      const status = pipeline?.sha === head ? pipeline.status : undefined;
      if (status === 'success') {
        if (!Number.isSafeInteger(pipeline.id) || pipeline.id < 1) throw new Error('パイプラインの番号が読めません');
        const jobs = await this.jobs(pipeline.id);
        const required = jobs.filter((j) => this.config.blockingJobPrefixes.some((p) => j.name.startsWith(p)));
        if (this.config.blockingJobPrefixes.length && !required.length) throw new Error('指定した検査がパイプラインにありません');
        const blocked = required.filter((j) => j.status !== 'success');
        if (blocked.length) throw new Error(`止める検査が成功していません: ${blocked.map((j) => j.name).join(', ')}`);
        return pipeline.id;
      }
      if (['failed', 'canceled', 'skipped', 'manual'].includes(status)) throw new Error(`パイプラインが ${status} です`);
      if (this.now() >= deadline) throw new Error('パイプラインの待ち時間を超えました');
      await this.pause(Math.min(this.config.pipelinePollMs, deadline - this.now()));
    }
  }
  async mergeIfAllowed({ number, pr, repliesUntil, can }) {
    if (!can.ok) throw new Error(can.why);
    const checkReplies = async () => {
      if (repliesAfter(await this.notes(number), this.trusted, repliesUntil).length) throw new Error('レビュー中に返事が届きました。もう一度回してください');
    };
    await checkReplies();
    const pipelineId = await this.waitForPipeline(number, pr.head);
    const latest = await this.assertCurrent(number, pr.head);
    if (latest.head_pipeline?.id !== pipelineId || latest.head_pipeline?.sha !== pr.head || latest.head_pipeline?.status !== 'success') throw new Error('パイプラインが変わりました');
    const migration = pr.files.some((f) => this.config.migrationDirs.some((dir) => f.filename.startsWith(dir)));
    if (migration && pr.base !== await this.targetHead()) throw new Error('migration の取り込み先が先に進んでいます。取り込んでからやり直してください');
    await checkReplies();
    const result = await this.call('PUT', `merge_requests/${number}/merge`, { sha: pr.head, should_remove_source_branch: true });
    if (result?.state !== 'merged') throw new Error('GitLab がマージしませんでした');
    return true;
  }
}

/** Fetch fixed refs, never execute checkout hooks or a configured external diff. */
export async function loadMr(forge, number, { root, remote, run = execFileSync }) {
  const git = (...args) => run('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const data = await forge.mr(number);
  if (!isSha(data.sha)) throw new Error('MR の版を取得できません');
  await forge.assertCurrent(number, data.sha);
  const target = await forge.targetHead();
  try { git('fetch', '-q', '--', remote, `refs/merge-requests/${number}/head`, `refs/heads/${forge.config.targetBranch}`); }
  catch { /* Relay users may already have synchronized these exact commits locally. */ }
  try {
    git('cat-file', '-e', `${data.sha}^{commit}`);
    git('cat-file', '-e', `${target}^{commit}`);
  } catch { throw new Error('MR と取り込み先の版が手元にありません。remote または relay の同期を確認してください'); }
  // worktree を作らず一時フォルダーに書き出す（Orca などに作業場所として並ばない。中断でも git に残らない）
  const { tree, cleanup } = extractTree({ root, rev: data.sha, prefix: 'echo-code-review-', run });
  try {
    const base = git('merge-base', target, data.sha);
    const diff = git('diff', '--no-ext-diff', '--no-textconv', base, data.sha);
    const entries = git('-c', 'core.quotepath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', base, data.sha);
    const files = entries.split('\0').filter(Boolean).map((line) => {
      const [a, d, ...name] = line.split('\t');
      return { filename: name.join('\t'), additions: Number(a) || 0, deletions: Number(d) || 0 };
    });
    await forge.assertCurrent(number, data.sha);
    if (await forge.targetHead() !== target) throw new Error('取り込み先が取得中に更新されました');
    return { number, head: data.sha, base, title: data.title, body: data.description ?? '', tree, cleanup, diff, files,
      external: data.source_project_id !== data.target_project_id || !forge.trusted.includes(data.author?.username),
      trailers: git('log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${base}..${data.sha}`).split('\n'), labels: data.labels ?? [] };
  } catch (error) { cleanup(); throw error; }
}
