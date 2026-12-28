import type { AgentMessage, AgentOrigin, AgentToolCall } from './ai-provider.ts';
import { t } from './i18n.ts';

/**
 * AI の前の返事を、別の接続へ送れる形に直す（#1681。上限での切り替え ai-fallback.ts と、控えからの再開で使う）。
 *
 * 前の返事は提供元ごとの形（raw）のまま送り直すので、形の違う接続には渡せない。文（text）と道具の呼び出し（calls）は
 * どの提供元でも同じ形で持っているので、そこから相手の形を組み直す。思考の記録は書いた提供元でしか開けないので渡さない。
 */
type Shape = 'claude' | 'responses' | 'chat';
type AssistantMessage = Extract<AgentMessage, { role: 'assistant' }>;

/** 履歴の形（historyFormat）→ raw の形 */
function shapeOf(format: string): Shape {
  switch (format) {
    case 'anthropic':
    case 'bedrock':
    case 'vertex-claude':
    case 'echo-anthropic':
      return 'claude';
    case 'openai':
    case 'azure':
    case 'chatgpt':
      return 'responses';
    default:
      // OpenAI 互換の口（compatible・Gemini）
      return 'chat';
  }
}

/** Responses API の返事から推論を外す（暗号化された推論は出したアカウントでしか開けず、別のアカウントでは断られる） */
function withoutReasoning(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.filter((item: { type?: unknown } | null) => item?.type !== 'reasoning') : raw;
}

function rebuild(shape: Shape, text: string, calls: AgentToolCall[]): unknown {
  // 中身の無い返事は断られるので、空なら印の文を入れる
  const said = text || (calls.length === 0 ? t('（空）') : '');
  if (shape === 'claude') {
    return [...(said ? [{ type: 'text', text: said }] : []), ...calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input }))];
  }
  if (shape === 'responses') {
    return [
      ...(said ? [{ role: 'assistant', content: said }] : []),
      ...calls.map((c) => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) })),
    ];
  }
  if (calls.length === 0) return { role: 'assistant', content: said };
  return { role: 'assistant', content: said || null, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) };
}

/** to の接続へ送る履歴。印（from）の無い返事（印を付ける前の版の控え）は、誰の形か分からないので組み直す */
export function adaptHistory(messages: AgentMessage[], to: AgentOrigin): AgentMessage[] {
  const out = [...messages];
  messages.forEach((m, i) => {
    if (m.role !== 'assistant') return;
    if (m.from?.format === to.format) {
      if (m.from.connection !== to.connection && shapeOf(to.format) === 'responses') out[i] = { ...m, raw: withoutReasoning(m.raw) };
      return;
    }
    // 呼び出しの id は使える字と長さが提供元で違い、往復ごとに同じ id を使い回すものもあるので、場所から付け直す（毎回同じ値になる）
    const calls = m.calls.map((c, n) => ({ ...c, id: `echo_${i}_${n}` }));
    out[i] = { ...m, calls, raw: rebuild(shapeOf(to.format), m.text, calls) } satisfies AssistantMessage;
    const next = messages[i + 1];
    if (next?.role !== 'tool') return;
    // 結果は呼び出しと同じ順に並んでいる（ai-agent.ts）
    out[i + 1] = { ...next, results: next.results.map((r, n) => ({ ...r, callId: calls[n]?.id ?? r.callId })) };
  });
  return out;
}
