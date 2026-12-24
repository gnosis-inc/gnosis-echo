/** コードレビューの結果を git の ref で共有する（shared.mjs） */
import type { CodeReviewRecord } from './results.mjs';
export function reviewRemote(root: string): string;
export function sharesResults(root: string): boolean;
export const SHARED_REF: 'refs/echo/reviews';
export function fetchShared(root: string, options?: { remote?: string }): boolean;
export function fetchSharedAsync(root: string, options?: { remote?: string; timeoutMs?: number }): Promise<boolean>;
export function shareResult(root: string, record: CodeReviewRecord, options?: { remote?: string }): string;
export function readShared(root: string, url: string, head?: string): CodeReviewRecord[];
export type CodeReviewReply = { version: 1; url: string; at: string; author: string; body: string };
export function shareReply(root: string, reply: { url: string; author: string; body: string; at?: string }, options?: { remote?: string }): string;
export function readReplies(root: string, url: string): CodeReviewReply[];
export function replyDigest(reply: CodeReviewReply): string;
export function shareFile(root: string, url: string, name: string, body: string, options?: { remote?: string }): string;
export function readFile(root: string, url: string, name: string): string | null;
export function shareFiles(root: string, url: string, files: Array<{ name: string; body: string | Uint8Array }>, options?: { remote?: string }): string;
/** 紙芝居のスクショ（shots/<中身の sha256 の頭 32 桁>.png）。中身が名前と合わなければ null */
export function readShot(root: string, url: string, name: string): Uint8Array | null;
