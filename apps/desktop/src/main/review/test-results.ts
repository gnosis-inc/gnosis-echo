import type { Project } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import type { ReviewTest, ReviewTestExecution } from './types.ts';

/** Read every required device result. A manifest alone is not evidence of success. */
export function reviewTestResults(
  project: Pick<Project, 'listRuns' | 'readCaseResult'>,
  tests: Array<{ id: string; title: string; reason?: string; problems?: string[] }>,
  execution: ReviewTestExecution,
): ReviewTest[] {
  const manifest = project.listRuns().find((r) => r.runId === execution.runId);
  return tests.map((test) => {
    const required = execution.cases.filter((c) => (c.testId ?? c.caseId) === test.id);
    const details = [...(test.problems ?? [])];
    let blocked = required.length === 0 || Boolean(test.problems?.length), failed = false;
    if (!required.length) details.push(t('実行できなかったテストがあります'));
    for (const c of required) {
      const entry = manifest?.cases.find((r) => r.caseId === c.caseId);
      const result = project.readCaseResult(execution.runId, c.caseId);
      const incomplete = !manifest?.finishedAt || !entry || entry.cancelled || !result?.finishedAt;
      blocked ||= Boolean(incomplete);
      if (incomplete) details.push(`${c.caseId}: ${entry?.cancelled ? t('テストの実行が中止されました') : t('実行結果が揃っていないため確認できません')}`);
      const errors = [
        ...(result?.units?.filter((u) => u.status === 'failed').map((u) => `${u.title}: ${u.error || t('失敗理由を取得できませんでした')}`) ?? []),
        ...(result?.steps.filter((s) => s.status === 'failed').map((s) => `${s.describe}: ${s.error || t('失敗理由を取得できませんでした')}`) ?? []),
      ];
      const caseFailed = entry?.status === 'failed' || result?.status === 'failed' || errors.length > 0;
      failed ||= caseFailed;
      if (caseFailed && !errors.length) errors.push(t('失敗理由を取得できませんでした'));
      details.push(...[...new Set(errors)].map((error) => `${c.caseId}: ${error}`));
    }
    return { id: test.id, title: test.title, reason: test.reason ?? '', state: blocked ? 'blocked' : failed ? 'failed' : 'passed', ...(execution.runId ? { runId: execution.runId } : {}), detail: details.join('\n').slice(0, 8000) };
  });
}
