import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findApprovals, logTail, playApproval, readApprovalJob, readPlanSummary, type SummaryCache } from './approvals.ts';
import { ApprovalBoard } from './approval-board.ts';
import type { ReviewRepository } from './types.ts';

const repository: ReviewRepository = { provider: 'gitlab', host: 'gitlab.example.test', repo: 'infra/platform', url: 'https://gitlab.example.test/infra/platform' };
const P = 'projects/infra%2Fplatform';
const summary = (pipeline: number, env = 'stg', extra: Record<string, unknown> = {}) => ({
  schema: 1, env, pipeline_id: pipeline, commit: 'a'.repeat(40), created_at: '2026-12-14T00:00:00Z', job_url: 'https://evil.example/x',
  summary: { total: 3, counts: { create: 1, update: 1, delete: 1, replace: 0 }, persistent: 1, outputs: ['api_url'], has_changes: true, changes: [{ action: 'create', address: 'aws_s3_bucket.a' }, { action: 'delete', address: 'aws_iam_role.old' }], truncated: false },
  applied: null, approve_job: 'tf:apply:approved', needs_allow_destroy: true, ...extra,
});
const job = (id: number, name: string, status: string, pipeline: number, artifacts = false, ref = 'main') => ({ id, name, status, ref, tag: false, pipeline: { id: pipeline }, artifacts: artifacts ? [{ file_type: 'archive' }, { file_type: 'trace' }] : [{ file_type: 'trace' }] });

/** GitLab の応答を模す。呼ばれた経路を覚える */
function fakeGitlab(given: Record<string, unknown>) {
  const routes: Record<string, unknown> = { [P]: { default_branch: 'main' }, [`${P}/protected_branches?per_page=100`]: [{ name: 'release/*' }], ...given };
  const calls: Array<{ route: string; init?: { method?: string; body?: unknown; text?: boolean } }> = [];
  const get = async (route: string, init?: { method?: 'POST' | 'PUT' | 'PATCH'; body?: unknown; text?: boolean }) => {
    calls.push({ route, init });
    if (!(route in routes)) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    const v = routes[route];
    return typeof v === 'function' ? (v as () => unknown)() : v;
  };
  return { get, calls };
}

test('要約: 形が違う・別のパイプライン・適用済みは外し、値の無い要約だけ読む', () => {
  assert.equal(readPlanSummary(summary(10), 11), null);
  assert.equal(readPlanSummary({ ...summary(10), schema: 2 }, 10), null);
  assert.equal(readPlanSummary(summary(10, 'stg', { applied: { at: 'x' } }), 10), null);
  assert.equal(readPlanSummary(summary(10, ''), 10), null);
  const s = readPlanSummary(summary(10), 10)!;
  assert.equal(s.env, 'stg');
  assert.equal(s.needsAllowDestroy, true);
  assert.deepEqual(s.counts, { create: 1, update: 1, delete: 1, replace: 0 });
  assert.equal(s.changes.length, 2);
  assert.ok(!JSON.stringify(s).includes('evil.example'), 'リンクは要約から使わない');
});

test('承認待ち: 手動のジョブのパイプラインで成果物の要約を読み、同じ env は新しい 1 件だけ。要約は 1 回だけ読む', async () => {
  const { get, calls } = fakeGitlab({
    [`${P}/jobs?scope[]=manual&per_page=50`]: [job(21, 'tf:apply:approved', 'manual', 200), job(11, 'tf:apply:approved', 'manual', 100), job(31, 'deploy', 'manual', 300), job(41, 'tf:apply:approved', 'manual', 400, false, 'feature/x'), job(51, 'tf:apply:approved', 'manual', 500, false, 'release/1.2')],
    [`${P}/pipelines/400/jobs?per_page=100`]: [job(40, 'tf:plan', 'success', 400, true, 'feature/x'), job(41, 'tf:apply:approved', 'manual', 400, false, 'feature/x')],
    [`${P}/jobs/40/artifacts/tf-plan-summary.json`]: summary(400, 'stg'),
    [`${P}/pipelines/500/jobs?per_page=100`]: [job(50, 'tf:plan', 'success', 500, true, 'release/1.2'), job(51, 'tf:apply:approved', 'manual', 500, false, 'release/1.2')],
    [`${P}/jobs/50/artifacts/tf-plan-summary.json`]: summary(500, 'stg'),
    [`${P}/pipelines/200/jobs?per_page=100`]: [job(20, 'tf:plan', 'success', 200, true), job(21, 'tf:apply:approved', 'manual', 200), job(19, 'lint', 'success', 200, true)],
    [`${P}/pipelines/100/jobs?per_page=100`]: [job(10, 'tf:plan', 'success', 100, true), job(11, 'tf:apply:approved', 'manual', 100)],
    [`${P}/pipelines/300/jobs?per_page=100`]: [job(30, 'build', 'success', 300, true), job(31, 'deploy', 'manual', 300)],
    [`${P}/jobs/20/artifacts/tf-plan-summary.json`]: summary(200),
    [`${P}/jobs/10/artifacts/tf-plan-summary.json`]: summary(100),
  });
  const cache: SummaryCache = new Map();
  const items = await findApprovals(repository, get, cache);
  // 誰でも push できるブランチ（feature/x）は出さない。保護されたブランチ（release/*）は env が同じでもブランチごとに 1 件
  assert.deepEqual(items.map((a) => [a.id, a.env, a.ref, a.older]), [[51, 'stg', 'release/1.2', 0], [21, 'stg', 'main', 1]]);
  assert.ok(!calls.some((c) => c.route.includes('/pipelines/400/')), '信頼しないブランチのパイプラインは読まない');
  assert.equal(items[1]!.planUrl, 'https://gitlab.example.test/infra/platform/-/jobs/20');
  assert.equal(items[1]!.pipelineUrl, 'https://gitlab.example.test/infra/platform/-/pipelines/200');
  const artifactCalls = calls.filter((c) => c.route.includes('/artifacts/')).length;
  await findApprovals(repository, get, cache);
  assert.equal(calls.filter((c) => c.route.includes('/artifacts/')).length, artifactCalls, '2 回目は成果物を読み直さない');
});

test('承認: 削除を含むのに確かめていなければ起動しない。起動は TF_ALLOW_DESTROY を付けて、まだ手動のときだけ', async () => {
  const approval = { ...readPlanSummary(summary(200), 200)!, id: 21, planJob: 20, planUrl: '', jobUrl: '', pipelineUrl: '', ref: 'main', older: 0 };
  const { get, calls } = fakeGitlab({
    [`${P}/jobs/21`]: job(21, 'tf:apply:approved', 'manual', 200),
    [`${P}/jobs/21/play`]: { ...job(21, 'tf:apply:approved', 'pending', 200), user: { username: 'alice' } },
  });
  await assert.rejects(playApproval(repository, get, approval, false));
  assert.equal(calls.length, 0);
  const played = await playApproval(repository, get, approval, true);
  assert.equal(played.status, 'pending');
  assert.equal(played.user, 'alice');
  const post = calls.find((c) => c.route.endsWith('/play'))!;
  assert.equal(post.init?.method, 'POST');
  assert.deepEqual(post.init?.body, { job_variables_attributes: [{ key: 'TF_ALLOW_DESTROY', value: 'true' }] });

  const noDestroy = { ...approval, needsAllowDestroy: false };
  const other = fakeGitlab({ [`${P}/jobs/21`]: job(21, 'tf:apply:approved', 'manual', 200), [`${P}/jobs/21/play`]: job(21, 'tf:apply:approved', 'pending', 200) });
  await playApproval(repository, other.get, noDestroy, false);
  assert.deepEqual(other.calls.find((c) => c.route.endsWith('/play'))!.init?.body, {});

  const started = fakeGitlab({ [`${P}/jobs/21`]: job(21, 'tf:apply:approved', 'running', 200) });
  await assert.rejects(playApproval(repository, started.get, approval, true), /起動されています|already been started/);
  assert.ok(!started.calls.some((c) => c.route.endsWith('/play')));
  const renamed = fakeGitlab({ [`${P}/jobs/21`]: job(21, 'deploy', 'manual', 200) });
  await assert.rejects(playApproval(repository, renamed.get, approval, true));
  const moved = fakeGitlab({ [`${P}/jobs/21`]: job(21, 'tf:apply:approved', 'manual', 200, false, 'feature/x') });
  await assert.rejects(playApproval(repository, moved.get, approval, true));
});

test('起動したジョブ: 失敗ならログの最後を色の記号を除いて付ける', async () => {
  const { get } = fakeGitlab({
    [`${P}/jobs/21`]: { ...job(21, 'tf:apply:approved', 'failed', 200), failure_reason: 'script_failure' },
    [`${P}/jobs/21/trace`]: 'section_start:1:step\r\x1b[0K\x1b[31mplan is stale\x1b[0m\nERROR: Job failed\n',
  });
  const state = await readApprovalJob(repository, get, 21);
  assert.equal(state.failureReason, 'script_failure');
  assert.equal(state.log, 'plan is stale\nERROR: Job failed');
  assert.equal(logTail('a\nb\nc', 2), 'b\nc');
});

test('板: 承認は最後に見た一覧にあるものだけ。承認したものは一覧から外し、終わるまで状態を追う', async () => {
  let status = 'manual';
  const { get } = fakeGitlab({
    [`${P}/jobs?scope[]=manual&per_page=50`]: () => status === 'manual' ? [job(21, 'tf:apply:approved', 'manual', 200)] : [],
    [`${P}/pipelines/200/jobs?per_page=100`]: () => [job(20, 'tf:plan', 'success', 200, true), job(21, 'tf:apply:approved', status, 200)],
    [`${P}/jobs/20/artifacts/tf-plan-summary.json`]: summary(200, 'prd', { needs_allow_destroy: false }),
    [`${P}/jobs/21`]: () => job(21, 'tf:apply:approved', status, 200),
    [`${P}/jobs/21/play`]: () => { status = 'running'; return job(21, 'tf:apply:approved', status, 200); },
  });
  const board = new ApprovalBoard(async (_root, work) => work(get, repository));
  await assert.rejects(board.approve('/r', 21, false), /一覧|Reload/);
  assert.equal((await board.list('/r')).items.length, 1);
  const launch = await board.approve('/r', 21, false);
  assert.equal(launch.job.status, 'running');
  const after = await board.list('/r');
  assert.deepEqual([after.items.length, after.launched.length], [0, 1]);
  status = 'success';
  // 一覧を読み直すだけでも、実行中だったジョブの状態が新しくなる
  assert.equal((await board.list('/r')).launched[0]!.job.status, 'success');
  assert.equal((await board.job('/r', 21)).job.status, 'success');
  assert.equal(board.link('/r', 21, 'job'), 'https://gitlab.example.test/infra/platform/-/jobs/21');

  const none = new ApprovalBoard(async () => null);
  assert.deepEqual(await none.list('/r'), { supported: false, items: [], launched: [] });
});
