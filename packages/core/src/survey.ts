/**
 * 初回起動のアンケート（どんな人が使っているか）。答えはどれも任意で、送るのは利用者が「送る」を押したときだけ。
 * 送り先は gnosis-echo.com の受け口（apps/site/worker）。サインインのアカウントとは結び付けない。
 * 選択肢の id は受け口も同じものだけを受け付ける（apps/site のテストが突き合わせる）。表示の文は描画が持つ。
 */

export const SURVEY_URL = 'https://gnosis-echo.com/api/survey';

export const SURVEY_ROLES = ['developer', 'qa', 'pm', 'business', 'other'] as const;
export const SURVEY_ORG_SIZES = ['1', '2-10', '11-100', '101-1000', '1001+'] as const;
export const SURVEY_SOURCES = ['search', 'sns', 'referral', 'article', 'other'] as const;

export type SurveyAnswers = {
  role?: (typeof SURVEY_ROLES)[number];
  orgSize?: (typeof SURVEY_ORG_SIZES)[number];
  source?: (typeof SURVEY_SOURCES)[number];
};

/** 受け口に送る中身。答えのほかは、版・OS・表示言語だけ */
export type SurveyPayload = SurveyAnswers & { appVersion: string; os: string; lang: string };

/** 選択肢に無い値を落とす。1 つも答えていなければ null */
export function cleanSurvey(v: unknown): SurveyAnswers | null {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const pick = <T extends string>(list: readonly T[], x: unknown): T | undefined => (list as readonly unknown[]).includes(x) ? (x as T) : undefined;
  const out: SurveyAnswers = {};
  const role = pick(SURVEY_ROLES, o.role);
  const orgSize = pick(SURVEY_ORG_SIZES, o.orgSize);
  const source = pick(SURVEY_SOURCES, o.source);
  if (role) out.role = role;
  if (orgSize) out.orgSize = orgSize;
  if (source) out.source = source;
  return Object.keys(out).length ? out : null;
}
