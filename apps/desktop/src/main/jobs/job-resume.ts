import fs from 'node:fs';
import path from 'node:path';
import type { AgentMessage } from '@gnosis-echo/ai';
import { traceDir } from './agent-trace.ts';
import { writePrivateAtomic } from '../chat/private-files.ts';

/**
 * 組み立ての途中の控え。ターンの区切りごとに、AI との履歴と仕事の中の状態（下書きの区切り・値・誰として操作していたか）を
 * <dir>/jobs/<jobId>.trace/resume.json に書いておく。更新・終了で止まった仕事は、次に席が取れたときこれを読んで
 * ブラウザを開き直し（下書きを再生）、同じ履歴の続きから AI を呼ぶ。仕事が終われば消す。
 *
 * 添付（資料の中身）は会話の側にあるので書かない（読むときに付け直す）。electron に依存しない。
 */
export type JobResume<S> = {
  v: 1;
  /** 書いた時刻（ISO 8601）。これより後の相談の答えは、続けるときに AI へ伝え直す */
  at: string;
  /** 何ターン目まで済んだか */
  turn: number;
  first: AgentMessage;
  /** first の後ろの履歴（古い画面は省いた写し） */
  history: AgentMessage[];
  state: S;
};

const file = (dir: string, jobId: string) => path.join(traceDir(dir, jobId), 'resume.json');

export function saveResume<S>(dir: string, jobId: string, r: Omit<JobResume<S>, 'v' | 'at'>): void {
  const f = file(dir, jobId);
  const first = r.first.role === 'user' ? { role: 'user' as const, parts: r.first.parts } : r.first;
  const body: JobResume<S> = { v: 1, at: new Date().toISOString(), turn: r.turn, first, history: r.history, state: r.state };
  // 途中で落ちても壊れた控えが残らないよう置き換えで書く
  writePrivateAtomic(f, JSON.stringify(body));
}

export function loadResume<S>(dir: string, jobId: string): JobResume<S> | null {
  try {
    const r = JSON.parse(fs.readFileSync(file(dir, jobId), 'utf8')) as JobResume<S>;
    if (r?.v !== 1 || !r.first || !Array.isArray(r.history) || typeof r.turn !== 'number' || !r.state) return null;
    return r;
  } catch {
    return null;
  }
}

export function clearResume(dir: string, jobId: string): void {
  fs.rmSync(file(dir, jobId), { force: true });
}
