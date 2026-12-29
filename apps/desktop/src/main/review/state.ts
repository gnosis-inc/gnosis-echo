import type { ReviewPr, ReviewRun, ReviewTarget } from './types.ts';

/** 変更の短い名前: PR は #12、MR は !12、コミット由来の変更は取り込んだ PR / MR の番号、分からなければ短い sha（画面・タブの印・CLI で同じ） */
export function reviewLabel(pr: Pick<ReviewPr, 'url' | 'number' | 'head' | 'change'>): string {
  if (pr.url.startsWith('echo-change:')) return pr.change?.ref ?? pr.head.slice(0, 7);
  if (pr.url.startsWith('echo-range:')) return `${pr.url.slice(11, 18)}…${pr.head.slice(0, 7)}`;
  return `${pr.url.includes('/-/merge_requests/') ? '!' : '#'}${pr.number}`;
}

export function reviewTargetPending(target: ReviewTarget): boolean {
  const last = target.results.at(-1);
  return !target.inputStartedAt && !((last?.method === 'ai' || last?.observed) && last.observed !== 'blocked');
}

export function unresolvedReviewCount(run: ReviewRun): number {
  return run.unmapped.length + (run.automation?.tests.filter((test) => test.state !== 'passed').length ?? 0) + run.targets.reduce((count, target) => count
    + (['expected', 'excluded'].includes(target.results.at(-1)?.state ?? '') ? 0 : 1)
    + (target.hypotheses ?? []).filter((note) => note.verdict?.state !== 'not-reproduced').length, 0);
}
