import { t } from './i18n';
import { z } from 'zod';

export const FailureJudgment = z.object({
  category: z.enum(['login', 'test', 'product', 'environment', 'unknown']),
  summary: z.string().trim().min(1),
  evidence: z.string().trim().min(1),
  fixes: z.array(z.object({
    handId: z.string().min(1),
    reason: z.string().trim().min(1),
    toScreenId: z.string().min(1).optional(),
    changes: z.array(z.string().trim().min(1)).optional(),
  })).max(10),
});

export const FailureDiagnosis = z.object({
  category: z.enum(['login', 'test', 'product', 'environment', 'unknown']),
  summary: z.string().min(1),
  evidence: z.string().min(1),
  model: z.string(),
  at: z.string(),
  status: z.enum(['pending', 'applied', 'rejected']),
  resolvedAt: z.string().optional(),
  fixes: z.array(z.object({
    handId: z.string(),
    reason: z.string().min(1),
    fromScreenId: z.string(),
    toScreenId: z.string().optional(),
    changes: z.array(z.string().trim().min(1)).optional(),
    /** 提案を作った時の手。承認するまでに編集されていたら適用しない */
    before: z.string(),
  })),
});
export type FailureDiagnosis = z.infer<typeof FailureDiagnosis>;

export const FAILURE_CATEGORY_LABEL: Record<z.infer<typeof FailureJudgment>['category'], string> = {
  login: t('ログイン画面'), test: t('テストの問題'), product: t('製品の不具合'), environment: t('環境の問題'), unknown: t('判断できない'),
};
