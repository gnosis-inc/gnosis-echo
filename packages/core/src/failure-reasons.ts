/**
 * 落ちた理由の機械的な分類（#985）。AI は使わず、result.json の最初に落ちた手の error と action だけから決める。
 * 成功率と並べて「直しが効いたか」「何で落ちているか」を数字で見るためのもの。
 *
 * 分類は 2026-11 の手元の記録（主のテスト先 120 件ほど）を見て決めた。ランナーの文は実行時の言語で残るので、
 * 日本語と英語の両方で当てる。上から順に見て最初に当たったものにする（ログイン切れ・ブラウザが落ちたの前置きは
 * 後ろに Playwright の Timeout が続くので、先に見る）。
 *
 * 製品の不具合か・テストの問題かは言い換えない（records.ts の決まり）。分けるのは「何が起きたか」だけ。
 */
import { t } from './i18n';
import type { CaseResult } from './schema';
import { CRASHED, DEFINITION, ELEMENT, LOGIN, TIMEOUT, UNREACHABLE } from './failure-patterns';

export const FAILURE_REASONS = [
  /** ログイン画面で止まった（保存したログインが切れた・していない） */
  'login',
  /** ブラウザが応答しなくなった・閉じた */
  'crashed',
  /** テストの書き方で走らせられない（要素の指定が無い・files/ に無い等） */
  'definition',
  /** 相手のサイトを開けない（net::ERR_…・echo の設定で止めたサイト） */
  'unreachable',
  /** 確かめる手（expect…）で、思った状態にならなかった */
  'mismatch',
  /** 操作する相手の要素が出てこなかった */
  'element',
  /** ページの読み込みなど、要素を待つ以外の時間切れ */
  'timeout',
  /** 人が止めた（中止） */
  'stopped',
  /** 証拠（result.json）が無く、理由を読めない（保持の上限で消えた等） */
  'unknown',
  /** どれにも当たらない */
  'other',
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export const FAILURE_REASON_LABEL: Record<FailureReason, string> = {
  login: t('ログイン切れ'),
  crashed: t('ブラウザが落ちた'),
  definition: t('テストの書き方'),
  unreachable: t('サイトを開けない'),
  mismatch: t('確認の不一致'),
  element: t('要素が見つからない'),
  timeout: t('時間切れ'),
  stopped: t('人が止めた'),
  unknown: t('証拠なし'),
  other: t('その他'),
};

/** 1 つの error（と、落ちた手の action）を分類する。 */
export function classifyError(error: string, action?: string): FailureReason {
  if (LOGIN.test(error)) return 'login';
  if (CRASHED.test(error)) return 'crashed';
  if (DEFINITION.test(error)) return 'definition';
  if (UNREACHABLE.test(error)) return 'unreachable';
  if (action?.startsWith('expect')) return 'mismatch';
  if (ELEMENT.test(error)) return 'element';
  if (TIMEOUT.test(error)) return 'timeout';
  return 'other';
}

/**
 * 最初に落ちた手（人が挟んだ手は除く）。本編を先に見て、無ければ節の error、それも無ければ後始末の手。
 * 本編が通って後始末だけ落ちたテストは、後始末の手が理由になる。
 */
export function firstFailure(result: CaseResult): { action?: string; error: string } | null {
  const failed = result.steps.filter((s) => s.status === 'failed' && s.error && s.by !== 'human');
  const main = failed.find((s) => !s.phase);
  if (main) return { action: main.action, error: main.error! };
  const unit = result.units?.find((u) => u.status === 'failed' && u.error);
  if (unit) return { error: unit.error! };
  const fin = failed[0];
  return fin ? { action: fin.action, error: fin.error! } : null;
}

/**
 * 記録 1 件の落ちた理由。成功・走らせなかったものは null。中止は result を見ずに「人が止めた」、
 * result が無ければ「証拠なし」、error が無ければ「その他」。
 */
export function classifyFailure(result: CaseResult | null, status: 'passed' | 'failed' | 'cancelled' | 'skipped'): FailureReason | null {
  if (status === 'passed' || status === 'skipped') return null;
  if (status === 'cancelled') return 'stopped';
  if (!result) return 'unknown';
  const f = firstFailure(result);
  return f ? classifyError(f.error, f.action) : 'other';
}

/**
 * 節の前提を見た数（#986）。結果の節ごとの needs から数える。見た節が無ければ null。
 * ログイン画面だった節は欠けに数えない（ログイン切れは login の理由で数える）
 */
export function needsCounts(result: CaseResult | null): { checked: number; missed: number; missedPassed: number } | null {
  const seen = (result?.units ?? []).filter((u) => u.needs);
  if (seen.length === 0) return null;
  const missed = seen.filter((u) => u.needs!.missing.length > 0 && !u.needs!.login);
  return { checked: seen.length, missed: missed.length, missedPassed: missed.filter((u) => u.status === 'passed').length };
}
