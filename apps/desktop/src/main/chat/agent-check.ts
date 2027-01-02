import fs from 'node:fs';
import path from 'node:path';
import { agentCheckId, newRunId, overallCheck, redactSecretText, type AgentCheckResult, type CaseResult, type Project } from '@gnosis-echo/core';
import { appendMessage, type Chat } from './chat-store.ts';
import type { ChatCard } from './chat-types.ts';
import { t } from '../i18n.ts';
import type { RunRecorder } from '../run/run-controller.ts';

/**
 * CLI から頼まれた会話（agent send）の確かめを、実行の記録として残す。
 *
 * 状態の元は会話のカード（会話と一緒に保存される）で、証拠の置き場の manifest.json・result.json はその写し。
 * 途中で止まっても見られるように、項目を書くたびに写しも書き直す。質問で止まった確かめは開いたままにして、
 * 答えが来たら同じ記録の続きに書く。閉じるまでに結果が出なかった項目は「確かめられなかった」になる。
 * electron に依存しない（node:test でそのまま走る）。
 */
export type CheckCard = Extract<ChatCard, { kind: 'check' }>;
export type CheckLook = { url?: string; /** JPEG の base64 */ shot?: string; noShot?: string; /** 共通のログインのタブの写真 */ common?: true };

export const checkCards = (chat: Pick<Chat, 'messages'>): CheckCard[] => chat.messages.flatMap((m) => (m.card?.kind === 'check' ? [m.card] : []));

/** そのテスト先で開いたままの確かめ（続きを書く先） */
export const openCheck = (chat: Pick<Chat, 'messages'>, root: string): CheckCard | undefined => checkCards(chat).filter((c) => !c.finishedAt && c.root === root).at(-1);

/** 項目を決めて記録を始める。開いたままの確かめがあれば、その後ろに足す */
export function startCheck(chat: Chat, project: Project, items: Array<{ title: string; expected: string }>): CheckCard {
  const add = items.map((i) => ({ title: redactSecretText(i.title), expected: redactSecretText(i.expected) }));
  let card = openCheck(chat, project.root);
  if (card) card.items.push(...add);
  else {
    const now = new Date();
    card = { kind: 'check', runId: newRunId(now), caseId: agentCheckId(chat.id), root: project.root, startedAt: now.toISOString(), items: add };
    appendMessage(chat, { role: 'ai', card });
  }
  write(chat, project, card);
  return card;
}

/** 項目 1 つの結果を書く（no は 1 から）。写真はここで置き場に保存する */
export function putCheckResult(chat: Chat, project: Project, card: CheckCard, no: number, r: { result: AgentCheckResult; observed: string } & CheckLook): void {
  const item = card.items[no - 1]!;
  const { title, expected } = item;
  let { shot, noShot } = r;
  if (shot) {
    const rel = `steps/${no}.jpg`;
    try {
      const file = path.join(project.caseResultDir(card.runId, card.caseId), rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(shot, 'base64'));
      shot = rel;
    } catch (e) {
      shot = undefined;
      noShot = saveError(e);
    }
  }
  card.items[no - 1] = {
    title,
    expected,
    result: r.result,
    observed: redactSecretText(r.observed),
    ...(r.url ? { url: redactSecretText(r.url) } : {}),
    ...(shot ? { shot, ...(r.common ? { common: true as const } : {}) } : noShot ? { noShot } : {}),
    at: new Date().toISOString(),
  };
  write(chat, project, card);
}

/** 確かめを閉じて、実行の記録（records.sqlite）に 1 件書く。結果の無い項目は確かめられなかったものにする */
export function finishCheck(chat: Chat, project: Project, card: CheckCard, cancelled: boolean, begin?: RunRecorder['begin']): void {
  for (const i of card.items) i.result ??= 'unverified';
  card.finishedAt = new Date().toISOString();
  if (cancelled) card.cancelled = true;
  write(chat, project, card);
  if (card.error) return;
  const recording = begin?.(project, { runId: card.runId, baseUrl: project.readConfig().baseUrl, startedAt: card.startedAt, trigger: 'cli', label: redactSecretText(chat.title) });
  recording?.record({
    caseId: card.caseId,
    testId: card.caseId,
    account: chat.accountId,
    status: cancelled ? 'cancelled' : statusOf(card),
    startedAt: card.startedAt,
    finishedAt: card.finishedAt,
  });
  recording?.finish(card.finishedAt, cancelled);
}

/** 記録の合否は 2 つしか無いので、確かめられなかったものは failed にする（区別は checks の項目にある） */
const statusOf = (card: CheckCard): 'passed' | 'failed' => (overallCheck(card.items) === 'passed' ? 'passed' : 'failed');

/** 書けなかった理由。OS の文には手元の絶対パスが入るので、符号（ENOSPC など）だけを見せる */
export const saveError = (e: unknown): string => t('記録の置き場に書けませんでした（{code}）', { code: (e as NodeJS.ErrnoException)?.code ?? 'unknown' });

/** 置き場の写しを書き直す。書けなくても確かめは続け、理由をカードに残す（記録があるように見せない） */
function write(chat: Chat, project: Project, card: CheckCard): void {
  try {
    const dir = project.caseResultDir(card.runId, card.caseId);
    fs.mkdirSync(dir, { recursive: true });
    const status = statusOf(card);
    const result: CaseResult = {
      caseId: card.caseId,
      title: redactSecretText(chat.title),
      status,
      startedAt: card.startedAt,
      finishedAt: card.finishedAt ?? new Date().toISOString(),
      steps: [],
      checks: card.items.map((i) => ({ ...i, result: i.result ?? 'unverified', observed: i.observed ?? '' })),
    };
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
    project.writeManifest({
      runId: card.runId,
      startedAt: card.startedAt,
      ...(card.finishedAt ? { finishedAt: card.finishedAt } : {}),
      baseUrl: project.readConfig().baseUrl,
      trigger: 'cli',
      cases: [{ caseId: card.caseId, status, ...(card.cancelled ? { cancelled: true } : {}) }],
    });
    delete card.error;
  } catch (e) {
    card.error = saveError(e);
  }
}
