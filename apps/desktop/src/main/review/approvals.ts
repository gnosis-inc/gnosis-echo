import { t } from '../i18n.ts';
import type { Request } from './source.ts';
import type { ReviewRepository } from './types.ts';

/**
 * CI の手動承認（#1332）: GitLab のパイプラインで plan を作るジョブが成果物に出す要約（tf-plan-summary.json）を読み、
 * 手動のまま残っている承認のジョブ（approve_job）を「承認待ち」にする。承認 = そのジョブを押した人のトークンで起動すること。
 * 古い plan・別の commit・適用済みなどで止めるのは起動された側の CI（echo は止める判断をしない）。
 * リンクは要約・応答の URL を使わず、リポジトリとジョブの id から作る
 */

export const PLAN_SUMMARY_FILE = 'tf-plan-summary.json';
export type PlanCounts = { create: number; update: number; delete: number; replace: number };
export type PlanSummary = {
  env: string; pipelineId: number; commit: string; createdAt: string;
  total: number; counts: PlanCounts; persistent: number; outputs: string[]; hasChanges: boolean;
  changes: Array<{ action: string; address: string }>; truncated: boolean;
  approveJob: string; needsAllowDestroy: boolean;
};
export type Approval = PlanSummary & {
  /** 承認で起動するジョブの id（承認待ちの鍵） */
  id: number;
  /** 要約を出した plan のジョブ */
  planJob: number;
  planUrl: string; jobUrl: string; pipelineUrl: string;
  /** パイプラインのブランチ（既定ブランチか保護されたブランチだけ） */
  ref: string;
  /** 同じ env・ブランチで、これより古い承認待ちの数（出さない） */
  older: number;
};
export type ApprovalJob = { id: number; name: string; status: string; url: string; failureReason?: string; user?: string; finishedAt?: string; log?: string };

const int = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** 要約を読む。形が違う・別のパイプライン・適用済みなら null（黙って外す） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 外から来た JSON を 1 つずつ確かめる
export function readPlanSummary(raw: any, pipelineId: number): PlanSummary | null {
  if (!raw || typeof raw !== 'object' || raw.schema !== 1 || raw.pipeline_id !== pipelineId && String(raw.pipeline_id) !== String(pipelineId)) return null;
  if (raw.applied !== null && raw.applied !== undefined) return null;
  const s = raw.summary, c = s?.counts;
  if (!str(raw.env, 100) || !str(raw.approve_job, 255) || !s || !c || ![c.create, c.update, c.delete, c.replace, s.total].every(int)) return null;
  const commit = typeof raw.commit === 'string' && /^[a-f0-9]{7,64}$/.test(raw.commit) ? raw.commit : '';
  const createdAt = typeof raw.created_at === 'string' && Number.isFinite(Date.parse(raw.created_at)) ? raw.created_at : '';
  const changes = (Array.isArray(s.changes) ? s.changes : []).slice(0, 2000)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .filter((x: any) => str(x?.action, 20) && str(x?.address, 1000))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((x: any) => ({ action: x.action as string, address: x.address as string }));
  return {
    env: raw.env, pipelineId, commit, createdAt,
    total: s.total, counts: { create: c.create, update: c.update, delete: c.delete, replace: c.replace },
    persistent: int(s.persistent) ? s.persistent : 0,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputs: (Array.isArray(s.outputs) ? s.outputs : []).filter((x: any) => str(x, 200)).slice(0, 200),
    hasChanges: s.has_changes === true || s.total > 0,
    changes, truncated: s.truncated === true || changes.length < (Array.isArray(s.changes) ? s.changes.length : 0),
    approveJob: raw.approve_job, needsAllowDestroy: raw.needs_allow_destroy === true,
  };
}

type Job = { id: number; name: string; status: string; pipelineId: number; artifacts: boolean; ref: string; tag: boolean };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readJob(row: any): Job | null {
  if (!int(row?.id) || !str(row?.name, 255) || !str(row?.status, 40)) return null;
  const pipelineId = row.pipeline?.id;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { id: row.id, name: row.name, status: row.status, pipelineId: int(pipelineId) ? pipelineId : 0, ref: typeof row.ref === 'string' ? row.ref.slice(0, 255) : '', tag: row.tag === true, artifacts: Array.isArray(row.artifacts) && row.artifacts.some((a: any) => a?.file_type === 'archive') };
}

const project = (repository: ReviewRepository) => `projects/${encodeURIComponent(repository.repo)}`;
const jobUrl = (repository: ReviewRepository, id: number) => `${repository.url}/-/jobs/${id}`;
const statusOf = (e: unknown) => (e as { status?: number })?.status;

/** 読んだ要約（ジョブの成果物は変わらないので、ジョブの id ごとに 1 回だけ読む。無ければ null を覚える） */
export type SummaryCache = Map<number, PlanSummary | null>;

/**
 * 承認待ちにしてよいブランチ: 既定ブランチと保護されたブランチ（* の入った名前も）。
 * 誰でも push できるブランチのパイプラインは、CI の書き換えで env や件数を偽れるので出さない。タグ・MR のパイプラインも出さない
 */
export async function trustedRefs(repository: ReviewRepository, get: Request): Promise<(ref: string, tag: boolean) => boolean> {
  const info = await get(project(repository)) as { default_branch?: unknown };
  const rows = await get(`${project(repository)}/protected_branches?per_page=100`);
  const names = [typeof info?.default_branch === 'string' ? info.default_branch : '', ...(Array.isArray(rows) ? rows.map((r) => typeof r?.name === 'string' ? r.name : '') : [])].filter(Boolean);
  const patterns = names.map((n) => new RegExp(`^${n.split('*').map((x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
  return (ref, tag) => !tag && !!ref && !ref.startsWith('refs/') && patterns.some((p) => p.test(ref));
}

/**
 * 承認待ちを探す: 手動のまま残っているジョブ → そのパイプラインの成功したジョブの成果物の要約 → approve_job が手動のジョブと合うもの。
 * 同じ env では新しいパイプラインの 1 件だけを返す（古いものは数だけ）。新しい順
 */
export async function findApprovals(repository: ReviewRepository, get: Request, cache: SummaryCache, maxPipelines = 8): Promise<Approval[]> {
  const rows = await get(`${project(repository)}/jobs?scope[]=manual&per_page=50`);
  if (!Array.isArray(rows)) throw new Error(t('承認待ちを読み取れませんでした'));
  const trusted = await trustedRefs(repository, get);
  const manual = rows.map(readJob).filter((j): j is Job => j !== null && j.status === 'manual' && j.pipelineId > 0 && trusted(j.ref, j.tag));
  const pipelines = [...new Set(manual.map((j) => j.pipelineId))].sort((a, b) => b - a).slice(0, maxPipelines);
  const found: Approval[] = [];
  for (const pipelineId of pipelines) {
    const all = await get(`${project(repository)}/pipelines/${pipelineId}/jobs?per_page=100`);
    if (!Array.isArray(all)) continue;
    const jobs = all.map(readJob).filter((j): j is Job => j !== null);
    const waiting = jobs.filter((j) => j.status === 'manual');
    for (const plan of jobs.filter((j) => j.status === 'success' && j.artifacts).slice(0, 10)) {
      if (!cache.has(plan.id)) {
        try { cache.set(plan.id, readPlanSummary(await get(`${project(repository)}/jobs/${plan.id}/artifacts/${PLAN_SUMMARY_FILE}`), pipelineId)); }
        catch (e) { if (statusOf(e) === 404) cache.set(plan.id, null); else throw e; }
      }
      const summary = cache.get(plan.id);
      const approve = summary && waiting.find((j) => j.name === summary.approveJob && trusted(j.ref, j.tag));
      if (!summary || !approve || found.some((a) => a.id === approve.id)) continue;
      found.push({ ...summary, id: approve.id, planJob: plan.id, planUrl: jobUrl(repository, plan.id), jobUrl: jobUrl(repository, approve.id), pipelineUrl: `${repository.url}/-/pipelines/${pipelineId}`, ref: approve.ref, older: 0 });
    }
  }
  return latestPerEnv(found);
}

/** 同じ env・ブランチは新しいパイプラインの 1 件だけ残し、古いものの数を付ける。新しい順 */
export function latestPerEnv(items: Approval[]): Approval[] {
  const sorted = [...items].sort((a, b) => b.pipelineId - a.pipelineId || b.id - a.id);
  const out: Approval[] = [];
  for (const item of sorted) {
    const kept = out.find((x) => x.env === item.env && x.ref === item.ref);
    if (kept) kept.older++;
    else out.push({ ...item, older: 0 });
  }
  return out;
}

/**
 * 承認: ジョブを読み直して、まだ手動で名前が approve_job のままなら起動する。削除を含む要約は allowDestroy が無ければ起動しない
 * （そのときは TF_ALLOW_DESTROY=true を付ける）
 */
export async function playApproval(repository: ReviewRepository, get: Request, approval: Approval, allowDestroy: boolean): Promise<ApprovalJob> {
  if (approval.needsAllowDestroy && !allowDestroy) throw new Error(t('削除を含む変更です。確かめの印を付けてから承認してください'));
  const now = readJob(await get(`${project(repository)}/jobs/${approval.id}`));
  if (!now || now.name !== approval.approveJob || now.pipelineId !== approval.pipelineId || now.ref !== approval.ref) throw new Error(t('承認のジョブが見つかりません'));
  if (now.status !== 'manual') throw new Error(t('このジョブはもう起動されています（{status}）', { status: now.status }));
  const body = approval.needsAllowDestroy ? { job_variables_attributes: [{ key: 'TF_ALLOW_DESTROY', value: 'true' }] } : {};
  const played = await get(`${project(repository)}/jobs/${approval.id}/play`, { method: 'POST', body });
  return jobState(repository, played) ?? { id: approval.id, name: approval.approveJob, status: 'pending', url: jobUrl(repository, approval.id) };
}

/** 起動したジョブの状態。失敗・取り消しならログの最後の 20 行（色の記号を除く）を付ける */
export async function readApprovalJob(repository: ReviewRepository, get: Request, id: number): Promise<ApprovalJob> {
  const job = jobState(repository, await get(`${project(repository)}/jobs/${id}`));
  if (!job) throw new Error(t('承認のジョブが見つかりません'));
  if (job.status === 'failed' || job.status === 'canceled') {
    try { job.log = logTail(String(await get(`${project(repository)}/jobs/${id}/trace`, { text: true }))); } catch { /* ログが読めなくても状態は出す */ }
  }
  return job;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function jobState(repository: ReviewRepository, row: any): ApprovalJob | null {
  const job = readJob(row);
  if (!job) return null;
  return {
    id: job.id, name: job.name, status: job.status, url: jobUrl(repository, job.id),
    ...(str(row.failure_reason, 200) ? { failureReason: row.failure_reason } : {}),
    ...(str(row.user?.username, 100) ? { user: row.user.username } : {}),
    ...(typeof row.finished_at === 'string' && Number.isFinite(Date.parse(row.finished_at)) ? { finishedAt: row.finished_at } : {}),
  };
}

/** ログの最後の行（GitLab の節の印・色の記号を除き、空行は詰める） */
export function logTail(text: string, lines = 20): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.slice(-200_000).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/section_(start|end):\d+:[\w.-]+(\[[^\]]*\])?\r?/g, '').split(/\r?\n/).map((l) => l.replace(/.*\r(?!$)/, '').trimEnd()).filter(Boolean);
  return clean.slice(-lines).join('\n');
}

export const isFinishedJob = (status: string) => ['success', 'failed', 'canceled', 'skipped'].includes(status);
