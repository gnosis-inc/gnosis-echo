import type { JobView } from '../../../main/jobs/job-types';

/** 終了状態を優先する。無応答の長さから停止を推測しない。 */
export function jobPresence(job: Pick<JobView, 'status' | 'now' | 'stopRequested'>) {
  switch (job.status) {
    case 'passed': case 'fixed': return { label: 'done', moving: false };
    case 'held': return { label: 'held', moving: false };
    case 'failed': return { label: 'failed', moving: false };
    case 'stopped': return { label: 'stopped', moving: false };
    case 'consulting': return { label: 'human', moving: false };
    case 'queued': return { label: 'queued', moving: false };
    case 'designing':
      if (job.stopRequested) return { label: 'stopping', moving: false };
      return { label: job.now?.kind === 'think' ? 'waiting' : 'working', moving: true };
  }
}
