// 払い出した仕事（アプリの JobRunner）の写しを CLI・MCP で扱う小物。

/** 相談への返事の種類（アプリの JobAnswer の choice。画面の言葉ではなく約束の値なので訳さない） */
export const JOB_ANSWERED = '答えた';
export const JOB_HOLD = '保留';

export type JobRow = {
  id: string;
  status: string;
  stage: string;
  chatTitle: string;
  item: { title: string };
  consultations: Array<{ id: string; title: string; text: string; answered?: unknown; shot?: string; hasShot?: boolean }>;
};

/** 仕事の写しから相談の画面の写し（大きい JPEG）を外す。見たいときは app job trace */
export const slimJobs = (jobs: unknown[]): JobRow[] =>
  (jobs as JobRow[]).map((j) => ({ ...j, consultations: j.consultations.map(({ shot, ...c }) => ({ ...c, ...(shot ? { hasShot: true } : {}) })) }));
