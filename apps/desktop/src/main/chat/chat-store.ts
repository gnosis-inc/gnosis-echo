import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AiAttachment } from '@gnosis-echo/ai';
import type { ChatCard, ChatMessage, ChatPhase, ChatSummary, ChatView, PlanItem } from './chat-types.ts';
import { t } from '../i18n.ts';
import { writePrivateAtomic } from './private-files.ts';
import { readWithGoogleLogin } from '../ai/ai-send-guard.ts';

/**
 * 会話の保存。1 会話 = 1 JSON ファイル（<dir>/<chatId>.json）。
 * dir はアプリ設定領域のプロジェクトごとの場所（main が決める）。プロジェクトの共有資産には入れない。
 * electron に依存しない（node:test でそのまま走る）。
 */

/** main が持つ会話の全体。renderer には toView() で写しを送る。 */
export type Chat = ChatView & {
  /** 利用者が添えた資料（会話を通して全部。名前で重複を除く） */
  attachments: AiAttachment[];
  /** Google のログインで読んだ資料が一度でも入った（同じ名前で差し替えても、資料をもとにした返事は会話に残るので消さない） */
  hasGoogleData?: boolean;
};

export function newId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

export function newChat(input: { from?: string; accountId: string; title?: string; connectionId?: string; model?: string; via?: 'cli' }): Chat {
  const now = new Date().toISOString();
  return {
    id: newId(),
    title: input.title?.trim() || t('新しい会話'),
    createdAt: now,
    updatedAt: now,
    from: input.from,
    accountId: input.accountId,
    ...(input.connectionId ? { connectionId: input.connectionId } : {}),
    ...(input.connectionId && input.model ? { model: input.model } : {}),
    ...(input.via ? { via: input.via } : {}),
    phase: 'idle',
    messages: [],
    attachments: [],
  };
}

export function appendMessage(
  chat: Chat,
  m: { role: 'user' | 'ai'; text?: string; attachmentNames?: string[]; card?: ChatCard; via?: 'cli' },
): ChatMessage {
  const msg: ChatMessage = { id: newId(), at: new Date().toISOString(), ...m };
  chat.messages.push(msg);
  chat.updatedAt = msg.at;
  return msg;
}

/** 添付を会話に足す（同じ名前は後のもので置き換える）。 */
export function mergeAttachments(chat: Chat, more: AiAttachment[]): void {
  for (const a of more) {
    if (readWithGoogleLogin(a)) chat.hasGoogleData = true;
    const i = chat.attachments.findIndex((x) => x.name === a.name);
    if (i >= 0) chat.attachments[i] = a;
    else chat.attachments.push(a);
  }
}

/** 最後の計画カード（利用者のチェックを反映した現状）。無ければ null。 */
export function latestPlan(chat: Chat): Extract<ChatCard, { kind: 'plan' }> | null {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const c = chat.messages[i].card;
    if (c?.kind === 'plan') return c;
  }
  return null;
}

/**
 * 答えを待っている質問カード（AI の最後の質問で、まだ答えが無く、その後に利用者の発言が無いもの）。無ければ null。
 * 開いている間に利用者が入力欄へ書いた文は、この質問への答えとして扱う。
 */
export function pendingQuestion(chat: Chat): Extract<ChatCard, { kind: 'question' }> | null {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i];
    if (m.role === 'user') return null;
    const c = m.card;
    if (c?.kind === 'question') return c.answered ? null : c;
  }
  return null;
}

/** 最後の jobs カード（払い出した仕事）。無ければ null。 */
export function latestJobs(chat: Chat): Extract<ChatCard, { kind: 'jobs' }> | null {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const c = chat.messages[i].card;
    if (c?.kind === 'jobs') return c;
  }
  return null;
}

/** 作る対象 = 計画でチェックが付いている項目（作る側・保留側を問わず、並び順のまま）。 */
export function selectedItems(plan: Extract<ChatCard, { kind: 'plan' }>): PlanItem[] {
  return [...plan.tests, ...plan.skipped].filter((t) => t.selected);
}

/** 最初の依頼文から会話の名前を作る（長ければ切る）。 */
export function titleFrom(text: string, attachmentNames: string[]): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line) return line.length > 40 ? line.slice(0, 40) + '…' : line;
  if (attachmentNames[0]) return t('{name} から作る', { name: attachmentNames[0] });
  return t('新しい会話');
}

/** renderer に送る写し（添付の中身は送らない）。 */
export function toView(chat: Chat): ChatView {
  const { attachments: _a, hasGoogleData: _g, ...view } = chat;
  return view;
}

export function toSummary(chat: Chat): ChatSummary {
  return {
    id: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    phase: chat.phase,
    asking: pendingQuestion(chat) !== null,
    messageCount: chat.messages.length,
  };
}


export function setPhase(chat: Chat, phase: ChatPhase): void {
  chat.phase = phase;
  chat.updatedAt = new Date().toISOString();
}

// ---- ファイル ----

const SAFE_ID = /^[A-Za-z0-9]+$/;

export function chatPath(dir: string, chatId: string): string {
  if (!SAFE_ID.test(chatId)) throw new Error(t('会話の id が不正です'));
  return path.join(dir, `${chatId}.json`);
}

export function saveChat(dir: string, chat: Chat): void {
  // 作っている最中は何度も書くので、途中で落ちても壊れたファイルが残らないよう置き換えで書く。
  // 添付の中身が平文で入るので、本人だけが読める権限にする
  writePrivateAtomic(chatPath(dir, chat.id), JSON.stringify(chat));
}

export function loadChat(dir: string, chatId: string): Chat | null {
  try {
    const raw = JSON.parse(fs.readFileSync(chatPath(dir, chatId), 'utf8')) as Chat & Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.messages)) return null;
    // AI が考えている最中に落ちた会話は、再開できないので待ちを解く（古い building / waiting も同じ）
    if (raw.phase !== 'idle') raw.phase = 'idle';
    raw.attachments ??= [];
    // 〜2026-10-08 の形。補足と学びは仕事側（knowledge）に移った
    delete raw.buildNotes;
    delete raw.lessons;
    delete raw.createdNodeIds;
    // 〜2026-10-22 の形。画面の読み取り・調査メモは会話の AI が道具で取るようになった
    delete raw.screen;
    delete raw.researchNotes;
    return raw;
  } catch {
    return null;
  }
}

/**
 * AI が返事を考えている最中に止まった会話（更新・終了・落ちた）。読むと idle に戻るので、ファイルの印で見る。
 * 古い順（先に話しかけた方から考え直す）
 */
export function interruptedChats(dir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: Array<{ id: string; at: string }> = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as Partial<Chat>;
      if (raw?.phase === 'thinking' && typeof raw.id === 'string' && SAFE_ID.test(raw.id)) out.push({ id: raw.id, at: raw.updatedAt ?? '' });
    } catch {
      // 壊れたファイルは飛ばす
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : 1)).map((c) => c.id);
}

/** 会話の一覧（新しい順）。壊れたファイルは飛ばす。 */
export function listChats(dir: string): ChatSummary[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: ChatSummary[] = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const chat = loadChat(dir, n.slice(0, -5));
    if (chat) out.push(toSummary(chat));
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export function deleteChat(dir: string, chatId: string): void {
  fs.rmSync(chatPath(dir, chatId), { force: true });
}

/**
 * テスト先ごとに置いていた会話（<chats>/<テスト先の鍵>/<id>.json）を、共通の置き場へ移す（会話は全部のテスト先で共通）。
 * 仕事（jobs/）とメモ（knowledge/）はテスト先ごとのまま。同じ id が共通の側にあれば移さない。移した数を返す
 */
export function migrateChatsToCommon(perTargetRoot: string, commonDir: string): number {
  let targets: string[];
  try {
    targets = fs.readdirSync(perTargetRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return 0;
  }
  let moved = 0;
  for (const target of targets) {
    const dir = path.join(perTargetRoot, target);
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json') || !SAFE_ID.test(name.slice(0, -'.json'.length))) continue;
      const to = path.join(commonDir, name);
      if (fs.existsSync(to)) continue;
      fs.mkdirSync(commonDir, { recursive: true });
      fs.renameSync(path.join(dir, name), to);
      moved++;
    }
  }
  return moved;
}
