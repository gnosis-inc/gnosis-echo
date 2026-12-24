import { t } from '../i18n.ts';
import { findApprovals, isFinishedJob, playApproval, readApprovalJob, type Approval, type ApprovalJob, type SummaryCache } from './approvals.ts';
import { withProjectGitlab, type Request } from './source.ts';
import type { ReviewRepository } from './types.ts';

export type ApprovalLaunch = { approval: Approval; job: ApprovalJob; at: string };
export type ApprovalBoardView = { supported: boolean; items: Approval[]; launched: ApprovalLaunch[]; error?: string };
type Gitlab = <T>(root: string, work: (get: Request, repository: ReviewRepository) => Promise<T>) => Promise<T | null>;

/**
 * 承認待ちの板（#1332）。テスト先（root）ごとに、読んだ要約・最後に見た承認待ち・アプリを開いている間に承認したものを持つ。
 * 承認は最後に見た一覧にあるものだけ（画面から id だけ渡されても、要約は main が読んだものを使う）
 */
export class ApprovalBoard {
  private roots = new Map<string, { cache: SummaryCache; items: Approval[]; launched: Map<number, ApprovalLaunch> }>();
  private gitlab: Gitlab;
  constructor(gitlab: Gitlab = withProjectGitlab) { this.gitlab = gitlab; }

  private of(root: string) {
    let s = this.roots.get(root);
    if (!s) { s = { cache: new Map(), items: [], launched: new Map() }; this.roots.set(root, s); }
    return s;
  }

  private view(root: string, supported: boolean, error?: string): ApprovalBoardView {
    const s = this.of(root);
    return { supported, items: s.items, launched: [...s.launched.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20), ...(error ? { error } : {}) };
  }

  async list(root: string): Promise<ApprovalBoardView> {
    const s = this.of(root);
    try {
      const items = await this.gitlab(root, async (get, repository) => {
        // 承認して実行中のジョブも、一覧を読み直すたびに状態を読み直す（詳しくの画面を離れても追う）
        for (const launch of s.launched.values()) {
          if (!isFinishedJob(launch.job.status)) launch.job = await readApprovalJob(repository, get, launch.approval.id);
        }
        return findApprovals(repository, get, s.cache);
      });
      if (items === null) return this.view(root, false);
      // 承認したものは、GitLab の一覧に遅れて残っていても出さない
      s.items = items.filter((a) => !s.launched.has(a.id));
      if (s.cache.size > 2000) s.cache.clear();
      return this.view(root, true);
    } catch (e) { return this.view(root, true, e instanceof Error ? e.message : String(e)); }
  }

  async approve(root: string, id: number, allowDestroy: boolean): Promise<ApprovalLaunch> {
    const s = this.of(root);
    const approval = s.items.find((a) => a.id === id);
    if (!approval) throw new Error(t('承認待ちが見つかりません。一覧を読み直してください'));
    const job = await this.gitlab(root, (get, repository) => playApproval(repository, get, approval, allowDestroy === true));
    if (!job) throw new Error(t('このテスト先は GitLab ではありません'));
    const launch = { approval, job, at: new Date().toISOString() };
    s.launched.set(id, launch);
    s.items = s.items.filter((a) => a.id !== id);
    return launch;
  }

  /** 開くリンク（main が作った URL だけ。画面からは id と種類だけ受ける） */
  link(root: string, id: number, which: 'plan' | 'job' | 'pipeline'): string {
    const s = this.of(root);
    const approval = s.items.find((a) => a.id === id) ?? s.launched.get(id)?.approval;
    if (!approval) throw new Error(t('承認待ちが見つかりません。一覧を読み直してください'));
    return which === 'plan' ? approval.planUrl : which === 'pipeline' ? approval.pipelineUrl : approval.jobUrl;
  }

  /** 承認したジョブの今の状態（終わっていれば読み直さない） */
  async job(root: string, id: number): Promise<ApprovalLaunch> {
    const launch = this.of(root).launched.get(id);
    if (!launch) throw new Error(t('承認待ちが見つかりません。一覧を読み直してください'));
    if (isFinishedJob(launch.job.status)) return launch;
    const job = await this.gitlab(root, (get, repository) => readApprovalJob(repository, get, id));
    if (job) launch.job = job;
    return launch;
  }
}
