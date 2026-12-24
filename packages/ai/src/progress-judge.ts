import type { RunnerEvent } from '@gnosis-echo/core';
import type { AiProvider } from './ai-provider.ts';
import type { AiAttachment } from './ai-attachments.ts';
import { systemPrompt } from './system-prompts.ts';
import { t } from './i18n.ts';

/**
 * 時間切れの延長の判断（#528）。ランナーが長い上限の確認の手で時間切れになったとき、その時点の画面を AI に見せて
 * 「まだ処理が進んでいるか」を聞く。進んでいればランナーは同じ手をもう一度待つ（延長は 1 回だけ。ランナーが決める）。
 * AI が使えない・答えが壊れている・拒否されたときは延長しない（今までどおり失敗）。reason はそのまま結果に出る文
 * （AI が判断したものは「AI の判断: …」、判断していないものはその理由）。
 */

export type ProgressQuestion = Extract<RunnerEvent, { type: 'judge:progress' }>;
export type ProgressVerdict = { progressing: boolean; reason: string };

const SCHEMA = {
  type: 'object', required: ['progressing', 'reason'], additionalProperties: false,
  properties: { progressing: { type: 'boolean' }, reason: { type: 'string' } },
};

export async function judgeProgress(ai: AiProvider | null, q: ProgressQuestion, projectRoot: string | null, noAiReason?: string): Promise<ProgressVerdict> {
  if (!ai) return { progressing: false, reason: noAiReason ?? t('AI の接続が未設定のため延長しません') };
  try {
    const attachments: AiAttachment[] = q.shot ? [{ kind: 'image', name: t('時間切れの画面'), mediaType: 'image/jpeg', data: q.shot }] : [];
    const res = await ai.structured({
      system: systemPrompt('progress', ai.model, projectRoot),
      // 旧版のランナーから値が届いても、URLや画面の読み取りを外部へ渡さない。
      text: JSON.stringify({ step: q.describe, waitedSeconds: Math.round(q.waitedMs / 1000) }),
      attachments,
      schema: SCHEMA,
      maxTokens: 1000,
    });
    if (res.refused) return { progressing: false, reason: t('AI が判断を返しませんでした') };
    // 形が約束どおりでない答え（理由が無い・型が違う）では延長しない
    const v = JSON.parse(res.text) as { progressing?: unknown; reason?: unknown };
    const reason = typeof v.reason === 'string' ? v.reason.trim().slice(0, 200) : '';
    if (typeof v.progressing !== 'boolean' || !reason) return { progressing: false, reason: t('AI の答えの形が正しくありません') };
    return { progressing: v.progressing, reason: t('AI の判断: {reason}', { reason }) };
  } catch (e) {
    return { progressing: false, reason: t('AI に判断を頼めませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) };
  }
}
