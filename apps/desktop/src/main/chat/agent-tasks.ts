import { overallCheck, redactSecretText, type ControlTask, type ControlTaskCheck, type ControlTaskEntry, type ControlTaskState } from '@gnosis-echo/core';
import type { ChatView } from './chat-types.ts';
import { t } from '../i18n.ts';

/**
 * CLI から頼まれたタスク（gnosis-echo agent send）を、会話の写しから組み立てる。
 *
 * タスク 1 つ = 会話 1 本（chat.via = 'cli'）。会話は画面の一覧に出て、人も見て答えられるので、状態は別に持たず
 * 毎回いまの会話から決める（終わり方 lastEnd は会話に保存してあるので、アプリを開き直しても同じ）。
 * 見せるのは最後の依頼（利用者の発言）より後の分だけ（前の往復は依頼した側が持っている）。
 * live = このプロセスでいま考えているか（保存は thinking でも、止まった前のプロセスなら false）。
 * 外（CLI と、それを読むエージェントの文脈）に出るので、返す文字列は全部 JWT を伏せる。
 * electron に依存しない（node:test でそのまま走る）。
 */
export function taskOf(view: ChatView, live: boolean, project: string | null): ControlTask {
  let from = view.messages.length;
  while (from > 0 && view.messages[from - 1]!.role !== 'user') from--;
  const entries: ControlTaskEntry[] = [];
  for (const m of view.messages.slice(from)) {
    if (m.role !== 'ai') continue;
    const c = m.card;
    if (!c) {
      if (m.text) entries.push({ kind: 'text', text: m.text });
    } else if (c.kind === 'tool') entries.push({ kind: 'tool', text: c.text, ok: c.ok, ...(c.url ? { url: c.url } : {}) });
    else if (c.kind === 'question') entries.push({ kind: 'question', text: c.text, choices: c.choices });
    else if (c.kind === 'plan') {
      const titles = c.tests.map((x) => `- ${x.title}`).join('\n');
      entries.push({ kind: 'plan', text: `${t('テストの計画（作る {n} 件・保留 {m} 件）。作り始めるのはアプリの計画のカードから', { n: c.tests.length, m: c.skipped.length })}${titles ? `\n${titles}` : ''}` });
    } else if (c.kind === 'jobs') entries.push({ kind: 'plan', text: t('テストを {n} 件作り始めました（アプリの会話で進み具合が見える）', { n: c.jobIds.length }) });
  }
  const lastCard = view.messages[view.messages.length - 1]?.card;
  let state: ControlTaskState;
  let message = [...entries].reverse().find((e) => e.kind === 'text')?.text ?? '';
  if (view.phase === 'thinking' && live) {
    // 人のログインを待っている間は、頼んだ側が人へ引き継げるように理由を返す（済めば working に戻る）
    state = view.waitingLogin ? 'auth-required' : 'working';
    message = view.waitingLogin ? t('人がアプリでログインするのを待っています: {reason}', { reason: view.waitingLogin.reason }) : '';
  } else if (view.phase === 'thinking') {
    // 前のプロセスで考えている最中に止まった（テスト先を開くと続きから考え直す）。終わったとは言わない
    state = 'unknown';
    message = t('echo が止まって返事が途切れました。アプリでこのテスト先を開くと続きから考え直します');
  } else if (lastCard?.kind === 'question' && !lastCard.answered) {
    // 答えを待っている質問（ボタンでも、agent send --task の文でも答えられる）
    state = 'input-required';
    message = lastCard.text;
  } else if (view.lastEnd === 'stopped') state = 'canceled';
  else if (view.lastEnd === 'error') state = 'failed';
  else if (view.lastEnd === 'limit') state = 'input-required';
  else if (view.lastEnd === 'done') state = 'completed';
  // 終わり方が分からない（返事を考えたことが無い）なら、終わったと言わない
  else state = 'unknown';
  return redactTask({ id: view.id, title: view.title, state, message, entries, project, updatedAt: view.updatedAt, check: checkOf(view, from, state) });
}

/**
 * 今の依頼の確かめ。質問をまたいだ確かめはカードが依頼より前にあるので、位置だけでなく
 * 「まだ開いている」「依頼の後に閉じた」でも今のものと見る（前の依頼の結果は返さない）
 */
function checkOf(view: ChatView, from: number, state: ControlTaskState): ControlTaskCheck | null {
  const asked = view.messages[from - 1]?.at ?? '';
  const card = view.messages.flatMap((m, i) => (m.card?.kind === 'check' && (i >= from || !m.card.finishedAt || m.card.finishedAt >= asked) ? [m.card] : [])).at(-1);
  if (!card) return null;
  // 終わったのに閉じられていない（途中で落ちた）確かめも、結果の無い項目は確かめられなかったものとして返す
  const ended = Boolean(card.finishedAt) || state === 'completed' || state === 'failed' || state === 'canceled';
  return {
    runId: card.error ? null : card.runId,
    projectRoot: card.root,
    result: ended ? overallCheck(card.items) : null,
    items: card.items.map((i) => ({ title: i.title, expected: i.expected, result: i.result ?? (ended ? 'unverified' : 'pending'), observed: i.observed ?? '', ...(i.url ? { url: i.url } : {}) })),
    ...(card.error ? { error: card.error } : {}),
  };
}

/** 外へ返す文字列を全部伏せる（題・状態の文・道具の行と URL・質問と答えの候補・計画の題） */
function redactTask(task: ControlTask): ControlTask {
  const r = redactSecretText;
  return {
    ...task,
    title: r(task.title),
    message: r(task.message),
    project: task.project === null ? null : r(task.project),
    ...(task.check
      ? { check: { ...task.check, items: task.check.items.map((i) => ({ ...i, title: r(i.title), expected: r(i.expected), observed: r(i.observed), ...(i.url ? { url: r(i.url) } : {}) })) } }
      : {}),
    entries: task.entries.map((e) =>
      e.kind === 'tool'
        ? { ...e, text: r(e.text), ...(e.url ? { url: r(e.url) } : {}) }
        : e.kind === 'question'
          ? { ...e, text: r(e.text), choices: e.choices.map(r) }
          : { ...e, text: r(e.text) },
    ),
  };
}
