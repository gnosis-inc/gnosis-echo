import type { ControlJudgeQuestion, ControlJudgeVerdict } from '@gnosis-echo/core';
import type { AiProvider } from './ai-provider.ts';
import type { AiAttachment } from './ai-attachments.ts';
import { systemPrompt } from './system-prompts.ts';
import { t } from './i18n.ts';

/**
 * expectAi の判断（#961）。ランナー（か CLI）が読んだ文字と写しを、見ること・過去の文字と一緒に AI に見せ、
 * 見ることごとの ok と、いつもと性格が違う点（unusual）を返す。道具を持たない structured で聞き、
 * 文字は JSON の中の資料として渡す（URL・読み取りは送らない）。判断できないときは error を返し、ランナーは失敗にする
 */

export type CheckQuestion = ControlJudgeQuestion;
export type CheckVerdict = ControlJudgeVerdict;

const SCHEMA = {
  type: 'object',
  required: ['points', 'unusual'],
  additionalProperties: false,
  properties: {
    points: {
      type: 'array',
      items: {
        type: 'object',
        required: ['ok', 'reason'],
        additionalProperties: false,
        properties: { ok: { type: 'boolean' }, reason: { type: 'string' } },
      },
    },
    unusual: { type: 'string' },
  },
};

const clip = (s: string) => s.trim().slice(0, 200);

export async function judgeCheck(ai: AiProvider | null, q: CheckQuestion, projectRoot: string | null, noAiReason?: string): Promise<CheckVerdict> {
  if (!ai) return { points: [], error: noAiReason ?? t('AI の接続が未設定です') };
  try {
    const attachments: AiAttachment[] = q.shot ? [{ kind: 'image', name: t('確かめる画面'), mediaType: 'image/jpeg', data: q.shot }] : [];
    const res = await ai.structured({
      system: systemPrompt('check', ai.model, projectRoot),
      // 手の説明と見ることは毎回同じなので頭に置き、キャッシュさせる。読んだ文字と過去は毎回変わる（#1178）
      head: JSON.stringify({ step: q.describe, points: q.points }),
      text: JSON.stringify({ text: q.text, past: q.past }),
      attachments,
      schema: SCHEMA,
      maxTokens: 2000,
    });
    if (res.refused) return { points: [], error: t('AI が判断を返しませんでした'), by: ai.model };
    const v = JSON.parse(res.text) as { points?: unknown; unusual?: unknown };
    // 見ることと同じ数・形の答えで、いつもとの違い（unusual、同じなら空文字）も文字でなければ判断できなかったとする
    // （足りない・余分な判断や欠けた比べを通したことにしない）
    const got: unknown[] = Array.isArray(v.points) ? v.points : [];
    const valid = (p: unknown): p is { ok: boolean; reason: string } =>
      typeof (p as { ok?: unknown })?.ok === 'boolean' && typeof (p as { reason?: unknown }).reason === 'string';
    if (got.length !== q.points.length || !got.every(valid) || typeof v.unusual !== 'string') {
      return { points: [], error: t('AI の答えの形が正しくありません'), by: ai.model };
    }
    const points = got.map((p, i) => ({ point: q.points[i]!, ok: p.ok, reason: clip(p.reason) }));
    const unusual = q.past.length > 0 ? clip(v.unusual) : '';
    return { points, ...(unusual ? { unusual } : {}), by: ai.model };
  } catch (e) {
    return { points: [], error: t('AI に判断を頼めませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) };
  }
}
