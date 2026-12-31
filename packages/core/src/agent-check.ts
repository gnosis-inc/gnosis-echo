/**
 * agent send（アプリの会話の AI への依頼）の確かめを、実行の記録として残すときの決まり。
 *
 * 記録は 1 回の確かめ = 実行 1 回・結果 1 件で、置き場・容量の片付けはテストの実行と同じ。
 * テストそのものではないので、「最新の実行」や成功率の集計には混ぜない（番号を指せば show で見られる）。
 */
import type { CaseResult, RunManifest } from './schema';

/** 項目の結果。passed = 期待どおり、failed = 違った、unverified = 確かめられなかった */
export type AgentCheckResult = 'passed' | 'failed' | 'unverified';
export const AGENT_CHECK_RESULTS: readonly AgentCheckResult[] = ['passed', 'failed', 'unverified'];

const PREFIX = 'agent-check-';
/** 会話の id は 12 桁の 16 進。人が agent-check-… と名付けたテストと取り違えないよう、形まで見る */
const AGENT_CHECK_ID = /^agent-check-[0-9a-f]{12}$/;

/** 確かめの記録の名前（同じ会話の確かめは同じ名前になる） */
export const agentCheckId = (chatId: string): string => `${PREFIX}${chatId}`;

export const isAgentCheckId = (id: string): boolean => AGENT_CHECK_ID.test(id);

/** この実行は agent send の確かめか（テストの実行ではない） */
export const isAgentCheckRun = (run: Pick<RunManifest, 'cases'>): boolean => run.cases.length > 0 && run.cases.every((c) => isAgentCheckId(c.caseId));

/** 番号を指さないときに使う、最新のテストの実行（runs は新しい順） */
export const latestTestRun = <T extends Pick<RunManifest, 'cases'>>(runs: readonly T[]): T | undefined => runs.find((r) => !isAgentCheckRun(r));

/**
 * 全体の結果。違ったものがあれば違った、無くても結果の出ていない項目があれば確かめられなかった。
 * 全部の項目が期待どおりのときだけ passed（項目が 1 つも無いものを通ったことにしない）
 */
export function overallCheck(items: ReadonlyArray<{ result?: string }>): AgentCheckResult {
  if (items.some((i) => i.result === 'failed')) return 'failed';
  return items.length > 0 && items.every((i) => i.result === 'passed') ? 'passed' : 'unverified';
}

/** 待った agent send の終了コード（3 = 対象の壊れではなく、判断できなかった。run と同じ） */
export const CHECK_EXIT_CODE: Record<AgentCheckResult, number> = { passed: 0, failed: 1, unverified: 3 };

export type AgentCheckItem = NonNullable<CaseResult['checks']>[number];
