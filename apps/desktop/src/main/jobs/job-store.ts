import { readQuestionInput } from '../ai/question-input.ts';
import { HOLD_CHOICE } from './job-types.ts';
import { t } from '../i18n.ts';
import { traceDir } from './agent-trace.ts';
import { writePrivateAtomic } from '../chat/private-files.ts';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Job, JobItem } from './job-types.ts';

/**
 * 仕事の保存。1 仕事 = 1 JSON ファイル（<dir>/jobs/<jobId>.json）。
 * dir は会話と同じアプリ設定領域のプロジェクトごとの場所（main が決める）。
 * electron に依存しない（node:test でそのまま走る）。
 *
 * 会話ごとの「分かっていること」（利用者の補足と学び）もここに置く（<dir>/knowledge/<chatId>.json）。
 * 会話のファイルは会話の往復だけが書き、仕事は会話のファイルに書かない。
 * 並列に走る仕事が会話の保存と取り合って片方の書き込みが消えるのを避けるため。
 */

const SAFE_ID = /^[A-Za-z0-9]+$/;

export function newJobId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

/** 作るものの名前に付ける符号（短い英数字。読める長さで衝突しにくい） */
export function newToken(): string {
  return randomUUID().replace(/-/g, '').slice(0, 4);
}

export function newJob(input: {
  chatId: string;
  chatTitle: string;
  item: JobItem;
  from?: string;
  accountId: string;
  exclusive?: boolean;
  publishBranch?: string;
  connectionId?: string;
  model?: string;
}): Job {
  const now = new Date().toISOString();
  return {
    id: newJobId(),
    seq: 0,
    chatId: input.chatId,
    chatTitle: input.chatTitle,
    item: input.item,
    from: input.from,
    accountId: input.accountId,
    token: newToken(),
    exclusive: input.exclusive ?? false,
    ...(input.publishBranch ? { publishBranch: input.publishBranch } : {}),
    ...(input.connectionId ? { connectionId: input.connectionId } : {}),
    ...(input.connectionId && input.model ? { model: input.model } : {}),
    status: 'queued',
    stage: '',
    log: [],
    attempts: 0,
    steps: [],
    finallySteps: [],
    consultations: [],
    createdAt: now,
    updatedAt: now,
  };
}

function jobsDir(dir: string): string {
  return path.join(dir, 'jobs');
}

export function jobPath(dir: string, jobId: string): string {
  if (!SAFE_ID.test(jobId)) throw new Error(t('仕事の id が不正です'));
  return path.join(jobsDir(dir), `${jobId}.json`);
}

function writeAtomic(file: string, data: unknown): void {
  writePrivateAtomic(file, JSON.stringify(data));
}

export function saveJob(dir: string, job: Job): void {
  job.updatedAt = new Date().toISOString();
  writeAtomic(jobPath(dir, job.id), job);
}

export function loadJob(dir: string, jobId: string): Job | null {
  try {
    const raw = JSON.parse(fs.readFileSync(jobPath(dir, jobId), 'utf8')) as Job;
    if (!raw || typeof raw !== 'object' || !raw.item || typeof raw.status !== 'string') return null;
    raw.log ??= [];
    raw.steps ??= [];
    raw.finallySteps ??= [];
    raw.consultations ??= [];
    for (const c of raw.consultations) {
      const parsed = readQuestionInput(c.text, c.choices.filter((choice) => choice !== HOLD_CHOICE));
      if (!parsed.error && parsed.question !== c.text.trim()) {
        c.text = parsed.question;
        c.choices = [...parsed.choices.filter((choice) => choice.trim() && choice !== HOLD_CHOICE).slice(0, 5), HOLD_CHOICE];
      }
    }
    raw.stage ??= '';
    raw.attempts ??= 0;
    raw.exclusive ??= false;
    raw.seq ??= 0;
    return raw;
  } catch {
    return null;
  }
}

/** 仕事の一覧（作った順）。壊れたファイルは飛ばす。 */
export function listJobs(dir: string): Job[] {
  let names: string[];
  try {
    names = fs.readdirSync(jobsDir(dir));
  } catch {
    return [];
  }
  const out: Job[] = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const job = loadJob(dir, n.slice(0, -5));
    if (job) out.push(job);
  }
  return out.sort(compareJobs);
}

/** 払い出した順。古い保存（seq 無し）は作った時刻で */
export function compareJobs(a: Job, b: Job): number {
  if (a.seq !== b.seq) return a.seq - b.seq;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

/** 仕事を消す。記録（trace.jsonl・resume.json・画面の写し）も一緒に */
export function deleteJob(dir: string, jobId: string): void {
  fs.rmSync(jobPath(dir, jobId), { force: true });
  fs.rmSync(traceDir(dir, jobId), { recursive: true, force: true });
}

/** 仕事の JSON が無い記録を消す（記録を残したまま仕事だけ消していた前の版の分） */
export function removeOrphanTraces(dir: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(jobsDir(dir));
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.endsWith('.trace')) continue;
    const id = n.slice(0, -'.trace'.length);
    if (SAFE_ID.test(id) && !names.includes(`${id}.json`)) fs.rmSync(traceDir(dir, id), { recursive: true, force: true });
  }
}

/** 会話の仕事とメモを、この置き場から消す（開いていないテスト先の分を消すのに使う） */
export function deleteChatJobs(dir: string, chatId: string): void {
  for (const j of listJobs(dir)) if (j.chatId === chatId) deleteJob(dir, j.id);
  deleteKnowledge(dir, chatId);
}

// ---- 会話ごとの「分かっていること」----

export type Knowledge = {
  /** 作っている最中に利用者が足した補足（以降の仕事の依頼に添える） */
  notes: string[];
  /**
   * 試し走りで分かったこと。止まった時の利用者の指摘と、直して通ったやり方。
   * 以降の仕事の生成と直しに渡す（一度教わったことを別の項目でまた聞かないため）
   */
  lessons: string[];
};

export function knowledgePath(dir: string, chatId: string): string {
  if (!SAFE_ID.test(chatId)) throw new Error(t('会話の id が不正です'));
  return path.join(dir, 'knowledge', `${chatId}.json`);
}

export function loadKnowledge(dir: string, chatId: string): Knowledge {
  try {
    const raw = JSON.parse(fs.readFileSync(knowledgePath(dir, chatId), 'utf8')) as Partial<Knowledge>;
    return { notes: Array.isArray(raw.notes) ? raw.notes : [], lessons: Array.isArray(raw.lessons) ? raw.lessons : [] };
  } catch {
    return { notes: [], lessons: [] };
  }
}

/** 読んで・変えて・書く（並列の仕事が同時に足しても消えないように、その場で読み直す）。 */
export function updateKnowledge(dir: string, chatId: string, fn: (k: Knowledge) => void): Knowledge {
  const k = loadKnowledge(dir, chatId);
  fn(k);
  writeAtomic(knowledgePath(dir, chatId), k);
  return k;
}

export function deleteKnowledge(dir: string, chatId: string): void {
  fs.rmSync(knowledgePath(dir, chatId), { force: true });
}
