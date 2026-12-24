/** 変更ごとに残したコードレビューの結果（results.mjs）。echo の「変更を開く」画面が読む */
export type CodeReviewFinding = { reviewer: string; ai: string; severity: 'high' | 'medium' | 'low'; file: string; line: number | null; summary: string; why: string };
export type CodeReviewRecord = {
  version: 1;
  url: string;
  head: string;
  at: string;
  risk: 0 | 1 | 2 | 3;
  external: boolean;
  complete: boolean;
  merged: boolean;
  why: string;
  userFacingChanges: string[];
  mustFix: string[];
  followUps: string[];
  pendingOwner: string[];
  findings: CodeReviewFinding[];
  unstated: { reviewer: string; text: string }[];
  /** リスクを付ける役が挙げたユースケースごとのリスク（後から足した。古い記録には無い） */
  useCases?: { useCase: string; level: 0 | 1 | 2 | 3; brief: string; why?: string }[];
  /** 担当ごとの見立て。effect = 前に進める / 変わらない / 後ろに下げる（後から足した。古い記録には無い） */
  opinions?: { reviewer: string; ai: string; effect: 'advances' | 'neutral' | 'regresses'; brief: string; why?: string; summary?: string; reasons?: string[] }[];
  /** どの段でどの AI が答えたか（#1396。古い記録には無い）。kind は答えなかった理由の分類だけ */
  ai?: { author: string; answered: string[]; sameAsAuthor: boolean; attempts: { stage: 'assess' | 'review' | 'decide'; ai: string; ok: boolean; kind?: 'missing' | 'auth' | 'limit' | 'timeout' | 'invalid' | 'other' }[] };
  reviewers: { called: string[]; skipped: string[]; failed: string[] };
  /** 次の回へ引き継ぐ判断・コメントの本文・見た時刻（コメントを書かない設定で前回の判断として読む） */
  state?: Record<string, unknown>;
  report?: string;
  since?: string;
  /** 共有の ref（refs/echo/reviews）から読んだもの。手元で回した結果には無い */
  source?: 'shared';
  calls: { ai: string; turns: number | null; inputTokens: number | null; outputTokens: number | null; durationMs: number; costUsd: number | null }[];
};
export const RESULT_VERSION: 1;
export function changeUrlOf(repository: { provider?: string; host?: string; project?: string; number?: number }): string | null;
export function resultsDir(root: string): string;
export function recordOf(input: Record<string, unknown>): CodeReviewRecord;
export function validRecord(record: unknown): record is CodeReviewRecord;
export function saveResult(root: string, record: CodeReviewRecord, options?: { dir?: string }): string;
export function readResult(root: string, url: string, head?: string, options?: { dir?: string; shared?: boolean }): CodeReviewRecord | null;
export function keyOf(url: string, head: string): string;
export function digestOf(record: CodeReviewRecord): string;
