import type { Locator, Page } from 'playwright';
import fs from 'node:fs';
import type { Project, Step, StepRecord } from '@gnosis-echo/core';
import { withDeadline } from './guard';
import { t } from '../i18n';

/**
 * AI が中身を見て確かめる手 expectAi（#961）。
 * 「有るか無いか」では、AI の分析・生成の結果のように毎回文面が変わる画面を確かめられない。
 * 文字が出そろうのを待ってから、見ること（points）と過去の実行で読んだ文字を添えて親（アプリ）の AI に判断を頼む。
 */

type AiStep = Extract<Step, { action: 'expectAi' }>;

/** 文字がこの間変わらなければ出そろったとみなす（流れて出てくる生成の文） */
export const SETTLE_MS = 3000;
/** AI に渡す文字の上限（長い画面は頭から） */
export const TEXT_MAX = 8000;
/** 添える過去の文字の数（新しい順） */
export const PAST_MAX = 5;
/** 親の答えを待つ上限（手の上限 stepCeilingMs の足しより短く） */
export const JUDGE_CHECK_MS = 150_000;
/** 過去の文字を探しに見る実行の数（新しい順） */
const PAST_SCAN = 50;

/** 前の実行（新しい順）で、この手が通った回に読んだ文字。落ちた回（壊れた出力・ログイン切れの画面）は「いつも」にしない */
export function pastObserved(project: Project, runId: string, item: string, key: string): PastText[] {
  const out: PastText[] = [];
  let runs: string[];
  try {
    runs = fs.readdirSync(project.runsDir).filter((r) => r !== runId).sort().reverse().slice(0, PAST_SCAN);
  } catch {
    return out;
  }
  for (const r of runs) {
    const steps = project.readCaseResult(r, item)?.steps ?? [];
    const hit = steps.find((st) => st.observed?.key === key && st.status === 'passed');
    if (hit?.observed) out.push({ runId: r, text: hit.observed.text });
    if (out.length >= PAST_MAX) break;
  }
  return out;
}

export type CheckQuestion = { index: number; describe: string; points: string[]; text: string; past: string[]; shot?: string };
/** by = 判断した AI（モデル名）。error = 判断できなかった理由（接続が無い・答えが来ない・形が違う。失敗にする） */
export type CheckVerdict = { points: Array<{ point: string; ok: boolean; reason: string }>; unusual?: string; error?: string; by?: string };
/** 親（アプリ）に判断を頼む。頼む口が無い実行（CLI だけ）では undefined */
export type JudgeCheck = (q: CheckQuestion) => Promise<CheckVerdict>;
export type Observed = Omit<NonNullable<StepRecord['observed']>, 'key'>;
/** 前の実行でこの手が読んだ文字（通った回だけ。新しい順） */
export type PastText = { runId: string; text: string };

/**
 * 同じテストの中でこの手を指す名前。節・遷移図の手・アカウント・手の説明と見ること（値を入れる前）・対象の要素で決める（番号は手を足すとずれる）。
 * 見ること・説明・対象を書き直すと別の手になり、比べる過去なしから始まる（意図した変化を受け入れるのはテストの書き直し＝PR で人が見る）
 */
export function observedKey(unitKey: string, handId: string, step: AiStep, account: string): string {
  // 対象の要素とアカウントも含める（同じ説明・見ることで別の欄を確かめる手や、節のアカウントを変えた前の文面と比べない）
  const target = [step.selector, step.role, step.name, step.text, step.exact].map((x) => x ?? null);
  return JSON.stringify([unitKey, handId, account, step.describe, step.points, target]);
}

/**
 * 文字が SETTLE_MS 変わらなくなるまで待つ。締め切りまで動き続けたら moving（書いている途中の文で判断しない）。
 * 読めなかった・隠れていた回は落ち着きを数え直し、締め切りまで読めなければ unreadable（消えた・隠れた対象の古い文字で判断しない）
 */
export async function settledText(page: Page, locator: Locator, deadline: number): Promise<{ text: string } | { why: 'moving' | 'unreadable' }> {
  let last: string | null = null;
  let since = Date.now();
  for (;;) {
    // 隠れた（display:none 等）対象の文字は読めなかったとみなす（見えていない結果で合格させない）
    const shown = await locator.isVisible().catch(() => false);
    const now = shown ? await locator.innerText({ timeout: 1000 }).then((x) => x.trim(), () => null) : null;
    if (now === null || now !== last) {
      last = now;
      since = Date.now();
    } else if (now && Date.now() - since >= SETTLE_MS) {
      return { text: now };
    }
    if (Date.now() >= deadline) return { why: last === null ? 'unreadable' : 'moving' };
    await page.waitForTimeout(500);
  }
}

/** 写しで塗るもの（入力した値・秘密が見えうる入力欄と、中を塗れない埋め込みのページ）。時間切れの延長と同じ */
const MASK = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), iframe, frame';

/** 判断の答えを失敗の文にする。通るなら null */
export function verdictError(v: CheckVerdict): string | null {
  if (v.error) return t('AI で確かめられませんでした: {error}', { error: v.error });
  const lines = v.points.filter((p) => !p.ok).map((p) => t('・{point}: {reason}', { point: p.point, reason: p.reason }));
  if (v.unusual) lines.push(t('・いつもと違う: {reason}', { reason: v.unusual }));
  if (v.points.length === 0) lines.push(t('・AI の答えに見ることごとの判断がありません'));
  return lines.length ? `${t('AI が確かめて、満たしていない点がありました')}\n${lines.join('\n')}` : null;
}

export async function runAiCheck(
  page: Page,
  step: AiStep,
  index: number,
  timeoutMs: number,
  locator: Locator,
  judge: JudgeCheck | undefined,
  pastAll: PastText[],
  onObserved: (o: Observed) => void,
): Promise<void> {
  if (!judge) throw new Error(t('expectAi（AI で確かめる手）は AI に頼む口のある実行だけで動きます。アプリの中か、アプリを起動したまま CLI から実行してください'));
  const s = Math.round(timeoutMs / 1000);
  const deadline = Date.now() + timeoutMs;
  try {
    await locator.waitFor({ state: 'visible', timeout: timeoutMs });
  } catch {
    throw new Error(t('「{describe}」の対象が {s} 秒待っても見えませんでした', { describe: step.describe, s }));
  }
  const read = await settledText(page, locator, deadline);
  if ('why' in read && read.why === 'moving') {
    throw new Error(t('「{describe}」の文字が {s} 秒たっても変わり続けました（時計・経過秒のある所を外すよう対象を絞るか、timeoutMs を延ばしてください）', { describe: step.describe, s }));
  }
  if ('why' in read) throw new Error(t('「{describe}」の対象の文字を読めませんでした（対象が消えた・差し替わった）', { describe: step.describe }));
  const settled = read.text;
  if (!settled) throw new Error(t('「{describe}」の対象に文字がありませんでした', { describe: step.describe }));
  // 長い画面は頭から切る（切ったことは AI にも結果にも残る）
  const text = settled.length > TEXT_MAX ? `${settled.slice(0, TEXT_MAX)}\n[…${settled.length - TEXT_MAX}]` : settled;
  const past = step.compare === false ? [] : pastAll.slice(0, PAST_MAX);
  const compared = past.map((p) => p.runId);
  onObserved({ text, compared });
  const shot = await withDeadline(locator.screenshot({ type: 'jpeg', quality: 60, timeout: 10_000, mask: [page.locator(MASK)], maskColor: '#888' }), 12_000, () => 'screenshot')
    .then((b) => b.toString('base64'))
    .catch(() => undefined);
  // 写しを撮る間に隠れていたら送らない
  if (!(await locator.isVisible().catch(() => false))) throw new Error(t('「{describe}」の対象の文字を読めませんでした（対象が消えた・差し替わった）', { describe: step.describe }));
  const v = await judge({
    index,
    describe: step.describe,
    points: step.points,
    text,
    past: past.map((p) => p.text),
    ...(shot ? { shot } : {}),
  });
  onObserved({
    text,
    compared,
    ...(v.by ? { by: v.by } : {}),
    ...(v.points.length ? { points: v.points } : {}),
    ...(v.unusual ? { unusual: v.unusual } : {}),
    ...(v.error ? { error: v.error } : {}),
  });
  const error = verdictError(v);
  if (error) throw new Error(error);
}
