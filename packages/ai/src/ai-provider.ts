import type { AiAttachment } from './ai-attachments.ts';
import { t } from './i18n.ts';

/**
 * AI の呼び出し先（Claude / OpenAI / Azure OpenAI / Bedrock / Vertex AI）を隠す薄い入口。
 *
 * echo が AI に頼む形は 2 つだけ: スキーマに沿った JSON を 1 回で返してもらう（structured）と、
 * 履歴を渡して道具を使う 1 ターンを返してもらう（turn。往復のループは ai-agent.ts が持つ）。
 * 各実装（ai-claude.ts / ai-openai.ts）は、ここの形を自分の API の形に直すだけ。
 * electron と SDK に依存しない（node:test でそのまま走る）。
 */

export type JsonSchema = { readonly [key: string]: unknown };

export type AiTool = {
  name: string;
  description: string;
  /** 引数の JSON Schema（Claude の input_schema / OpenAI の parameters） */
  parameters: JsonSchema;
};

export type StructuredRequest = {
  system: string;
  /**
   * 毎回同じになる依頼の頭（目的・見ることなど）。資料・依頼文より前に置く。
   * Claude はシステムプロンプトとここまでにキャッシュの区切りを付ける。実行ごとに変わる値（日時・符号）は入れない（#1178）
   */
  head?: string;
  /** 依頼文の前に置く資料 */
  attachments?: AiAttachment[];
  text: string;
  schema: JsonSchema;
  maxTokens: number;
  /** 同じ添付を何往復も送るときに付ける（Claude だけが使う。OpenAI は自動でキャッシュする） */
  cacheAttachments?: boolean;
};

/** refused: モデルが応答を拒否した（呼び出し元が自分の文言で伝える）。text: スキーマに沿った JSON の文字列 */
export type StructuredResult = { refused: true } | { refused: false; text: string };

// ---- エージェントのループ（履歴を持って道具を往復する）----
// ループそのもの（上限・記録・補足の差し込み・古い画面の置き換え）は ai-agent.ts が持ち、各実装は
// 「この履歴で 1 回呼ぶ」だけを自分の API の形に直す。

/** 履歴の中身の部品。screen は画面の読み取り（古くなったら置き換えてよい大きな文） */
export type AgentPart =
  | { type: 'text'; text: string; screen?: boolean }
  | { type: 'image'; mediaType: 'image/jpeg' | 'image/png'; data: string; screen?: boolean };

export type AgentToolCall = { id: string; name: string; input: Record<string, unknown> };

/** 返事を書いた接続と、raw の形（historyFormat）。別の接続へ送るときに直すため（ai-history.ts） */
export type AgentOrigin = { connection: string; format: string };

export type AgentMessage =
  | { role: 'user'; parts: AgentPart[]; attachments?: AiAttachment[] }
  /** raw は各実装の応答そのもの（推論の途中経過を次の呼び出しに渡し直すため）。中身は実装だけが読む */
  | { role: 'assistant'; text: string; calls: AgentToolCall[]; raw: unknown; from?: AgentOrigin }
  | { role: 'tool'; results: Array<{ callId: string; name: string; parts: AgentPart[] }> };

export type AgentTurnRequest = {
  system: string;
  tools: AiTool[];
  messages: AgentMessage[];
  maxTokens: number;
  /** 同じループの呼び出しに同じ値（OpenAI の prompt_cache_key。同じ所へ送ってキャッシュを当てやすくする） */
  cacheKey?: string;
};

export type AgentUsage = { input: number; output: number; cacheRead?: number; cacheWrite?: number };

/** 呼び出し 1 回ぶんの使った量を受け取る（ai-usage.ts の記録へ）。input は入力の全部（キャッシュの分を含む） */
export type UsageSink = (u: AgentUsage) => void;

export type AgentTurnResult = {
  text: string;
  calls: AgentToolCall[];
  raw: unknown;
  usage: AgentUsage;
  /** tool = 道具を呼んだ、end = 文章だけで終えた、max_tokens = 出力の上限で切れた、refusal = 拒否 */
  stop: 'tool' | 'end' | 'max_tokens' | 'refusal';
  /** 答えた接続（FallbackProvider が付ける）。履歴の返事に残す */
  from?: AgentOrigin;
};

export interface AiProvider {
  /** 設定の接続名（エラーの文言に出す） */
  readonly label: string;
  /** モデル名（Azure ではデプロイ名）。記録に残す */
  readonly model: string;
  structured(req: StructuredRequest): Promise<StructuredResult>;
  /** 履歴を渡して 1 回だけ呼ぶ（エージェントのループの 1 ターン） */
  turn(req: AgentTurnRequest): Promise<AgentTurnResult>;
}

/** 出力が上限で途中で切れた（切れた JSON は読めない）。呼ぶ側は短く頼み直せる */
export class AiOutputLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiOutputLimitError';
  }
}

/**
 * 呼び出しの失敗。retryable なら同じ呼び出しをもう 1 回試してよい（混雑・通信の切れ）。
 * limit はこの接続の利用上限（429・プランの上限・クレジット切れ）。順番の次の接続へ切り替えてよい（ai-fallback.ts）
 */
export class AiError extends Error {
  readonly retryable: boolean;
  readonly limit: boolean;
  constructor(message: string, retryable: boolean, limit = false) {
    super(message);
    this.name = 'AiError';
    this.retryable = retryable;
    this.limit = limit;
  }
}

/** 応答の待ち上限。生成は数分かかることがある */
export const AI_TIMEOUT_MS = 300_000;

/**
 * SDK のエラー（Anthropic も OpenAI も status を持つ）を、どの接続で何が起きたか分かる日本語に直す。
 * 「401 {"type":"error",...}」のような生の文では、利用者がどこを直せばよいか分からないため。
 */
export function describeAiError(label: string, e: unknown, opts: { plan?: boolean; echo?: boolean; cloud?: boolean } = {}): AiError {
  const status = typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : undefined;
  const raw = e instanceof Error ? e.message : String(e);
  const where = t('AI の接続「{label}」', { label });
  const fix = t('設定 → AI の接続 で確かめてください');
  // ChatGPT のプランの経路の決まったエラー（https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery）
  const code = String((e as { code?: unknown })?.code ?? '');
  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return new AiError(t('{where}: ChatGPT プランの利用上限に達しました。ChatGPT の設定 → 利用状況（{url}）で確かめてください', { where, url: 'https://chatgpt.com/settings/usage' }), false, true);
    case 'subscription_sharing_user_not_eligible':
      return new AiError(t('{where}: このアカウントでは ChatGPT プランを使えません（Plus か Pro が必要です）', { where }), false);
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return new AiError(t('{where}: ChatGPT プランの利用状況を確かめられませんでした。少し待ってから試してください', { where }), true);
    case 'subscription_sharing_unsupported_capability': {
      // どの項目が使えないかは param に入る（文に名前が無いことがあるので添える）
      const param = (e as { param?: unknown })?.param;
      const what = typeof param === 'string' && param && !raw.includes(param) ? `${raw}: ${param}` : raw;
      return new AiError(t('{where}: ChatGPT プランでは使えない機能が依頼に入っています（{raw}）', { where, raw: what }), false);
    }
    case 'subscription_sharing_invalid_user':
      return new AiError(t('{where}: ChatGPT のログインを確かめられませんでした。設定 → AI の接続 でログインし直してください', { where }), false);
  }
  if (opts.plan && (status === 401 || status === 403)) {
    return new AiError(t('{where}: ChatGPT のプランで呼べませんでした（{status}）。設定 → AI の接続 でログインし直してください: {raw}', { where, status, raw }), false);
  }
  if (opts.plan && status === 429) {
    return new AiError(t('{where}: ChatGPT プランの利用上限に達しました。ChatGPT の設定 → 利用状況（{url}）で確かめてください', { where, url: 'https://chatgpt.com/settings/usage' }), false, true);
  }
  // echo のサーバーの AI（protocol の ai.md）がクレジットの残りが無いと断った（403 not_available / no_credits）。
  // Anthropic の SDK は本文を error に、OpenAI の SDK は error の中だけを持つので、本文と文の両方を見る
  if (status === 403 && noCredits(e, raw)) {
    return new AiError(t('{where}: ワークスペースのクレジットが足りません。設定 → プラン でプランを変えるか、別の AI に切り替えてください', { where }), false, true);
  }
  // echo のサーバーの AI はキーを持たない。サーバー自身の断り（ai.md の { error, detail? }）はサインインとワークスペースの契約の言葉で。
  // 上流（Vertex など）の誤りはそのままの状態コードで届くので、本文の error で見分ける（上流の 401 を「サインインし直して」と言わない）
  if (opts.echo) {
    const code = echoServerCode(e);
    if (status === 401 && code === 'unauthorized') return new AiError(t('{where}: echo にサインインし直してください', { where }), false);
    if (status === 403 && code === 'not_available') {
      if (/limit_reached/.test(raw)) return new AiError(t('{where}: ワークスペースの今月の上限に達しました。設定 → プラン で確かめてください', { where }), false, true);
      return new AiError(t('{where}: このワークスペースでは echo の AI を使えません。設定 → プラン で確かめてください', { where }), false);
    }
    if (status === 404 && code === 'not_found') return new AiError(t('{where}: このワークスペースに入っていません。設定 → アカウント で確かめてください', { where }), false);
    if (status === 429 && code === 'rate_limited') return new AiError(t('{where}: 同時に使える数か短い時間の回数を超えました。少し待ってから試してください', { where }), true, true);
    if (status === 401 || status === 403) return new AiError(t('{where}: echo のサーバーが AI を呼べませんでした（{status}）。少し待ってから試してください: {raw}', { where, status, raw }), true);
  }
  // Bedrock・Vertex AI は、キーの期限・権限・使える場所（会社の IP だけ、など）・モデルの利用開始のどれで断ったかを文で言うので、そのまま見せる
  if (opts.cloud && (status === 401 || status === 403)) {
    return new AiError(t('{where}に断られました（{status}）。キーの期限と権限、使えるネットワーク（会社の IP だけに絞っていないか）を確かめてください: {raw}', { where, status, raw }), false);
  }
  switch (status) {
    case 401:
      return new AiError(t('{where}のキーが拒否されました（401）。キーが無効になっていないか、{fix}', { where, fix }), false);
    case 403:
      return new AiError(t('{where}のキーには、このモデルを使う権限がありません（403）。{fix}', { where, fix }), false);
    case 404:
      return new AiError(t('{where}のモデル名（Azure ではデプロイ名）かエンドポイントが見つかりません（404）。{fix}', { where, fix }), false);
    case 429:
      return new AiError(t('{where}の利用上限に達しました（429）。少し待ってから試すか、利用上限を確かめてください', { where }), true, true);
    case 400:
    case 413:
    case 422:
      return new AiError(t('{where}が依頼を受け付けませんでした（{status}）: {raw}', { where, status, raw }), false);
  }
  if (status !== undefined && status >= 500) {
    return new AiError(t('{where}のサーバーが混み合っているか、障害が起きています（{status}）。少し待ってから試してください', { where, status }), true);
  }
  if (status === undefined && /connection|ENOTFOUND|ECONNREFUSED|ECONNRESET|socket|fetch failed|timed? ?out|terminated/i.test(raw)) {
    return new AiError(t('{where}につながりませんでした。ネットワークとエンドポイントを確かめてください（{raw}）', { where, raw }), true);
  }
  return new AiError(t('{where}でエラーが起きました: {raw}', { where, raw }), false);
}

/** echo のサーバー自身の断りの error（Anthropic の SDK は本文を、OpenAI の SDK は本文の error の値だけを持つ） */
function echoServerCode(e: unknown): string | undefined {
  const body = (e as { error?: unknown })?.error;
  if (typeof body === 'string') return body;
  const code = body && typeof body === 'object' && !Array.isArray(body) ? (body as { error?: unknown }).error : undefined;
  return typeof code === 'string' ? code : undefined;
}

/** 403 の本文が { error: 'not_available', detail: 'no_credits' } か */
function noCredits(e: unknown, raw: string): boolean {
  const body = (e as { error?: unknown })?.error;
  const detail = body && typeof body === 'object' ? (body as { detail?: unknown }).detail : undefined;
  return detail === 'no_credits' || /"detail"\s*:\s*"no_credits"/.test(raw);
}

/**
 * OpenAI の strict な構造化出力は「全項目が required で、省略できる項目は null も許す」形しか受け付けない。
 * echo のスキーマは Claude 向けに省略できる項目で書いてあるので、送る前にこの形に直す。
 * 返ってきた JSON は stripNulls で null の項目を外し、元のスキーマと同じ形に戻す。
 */
export function toStrictSchema(schema: JsonSchema): JsonSchema {
  return convert(schema) as JsonSchema;

  function convert(node: unknown): unknown {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const s = node as Record<string, unknown>;
    const out: Record<string, unknown> = { ...s };
    if (s.items) out.items = convert(s.items);
    if (s.properties && typeof s.properties === 'object') {
      const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
      const props: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(s.properties as Record<string, unknown>)) {
        const converted = convert(value);
        props[key] = required.has(key) ? converted : nullable(converted);
      }
      out.properties = props;
      out.required = Object.keys(props);
      out.additionalProperties = false;
    }
    return out;
  }

  function nullable(node: unknown): unknown {
    if (!node || typeof node !== 'object') return node;
    const s = { ...(node as Record<string, unknown>) };
    if (typeof s.type === 'string') s.type = [s.type, 'null'];
    else if (Array.isArray(s.type) && !s.type.includes('null')) s.type = [...s.type, 'null'];
    else if (Array.isArray(s.anyOf)) return { ...s, anyOf: [...s.anyOf, { type: 'null' }] };
    if (Array.isArray(s.enum) && !s.enum.includes(null)) s.enum = [...s.enum, null];
    return s;
  }
}

/**
 * Claude の構造化出力は配列の maxItems（と 2 以上の minItems）を受け付けない（400）。送る前に外し、
 * 返ってきた JSON は capArrays で元のスキーマの maxItems に切り詰める（多すぎる分は捨てる）
 */
export function withoutArrayLimits(schema: JsonSchema): JsonSchema {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'maxItems') continue;
      if (k === 'minItems' && typeof v === 'number' && v > 1) continue;
      // properties の下は項目名なので、名前が maxItems でも落とさない
      out[k] = k === 'properties' && v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([name, child]) => [name, walk(child)])) : walk(v);
    }
    return out;
  };
  return walk(schema) as JsonSchema;
}

/** スキーマの maxItems を超える配列を切り詰める（入れ子も） */
export function capArrays(value: unknown, schema: unknown): unknown {
  const s = schema && typeof schema === 'object' ? (schema as Record<string, unknown>) : {};
  if (Array.isArray(value)) {
    const items = value.map((v) => capArrays(v, s.items));
    return typeof s.maxItems === 'number' ? items.slice(0, s.maxItems) : items;
  }
  if (value && typeof value === 'object') {
    const props = s.properties && typeof s.properties === 'object' ? (s.properties as Record<string, unknown>) : {};
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, capArrays(v, props[k])]));
  }
  return value;
}

/** オブジェクトの null の項目を（入れ子も）外す。toStrictSchema で null を許した「省略」を元に戻す */
export function stripNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNulls);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== null) out[k] = stripNulls(v);
    return out;
  }
  return value;
}

/** 接続を試すときに使う、いちばん小さい構造化出力 */
export const PING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: { ok: { type: 'boolean' }, note: { type: 'string' } },
} as const;

/** 接続を試す: キー・モデル名・構造化出力が通るかを安い 1 回で確かめる */
export async function pingProvider(provider: AiProvider): Promise<void> {
  const res = await provider.structured({
    system: t('接続の確認です。指示どおりの JSON だけを返してください。'),
    text: t('ok に true を入れて返してください。'),
    schema: PING_SCHEMA,
    maxTokens: 2000,
  });
  if (res.refused) throw new Error(t('AI の接続「{label}」が確認の依頼を拒否しました', { label: provider.label }));
  let ok: unknown;
  try {
    ok = (JSON.parse(res.text) as { ok?: unknown }).ok;
  } catch {
    throw new Error(t('AI の接続「{label}」の返事が JSON になっていません。構造化出力に対応したモデルか確かめてください', { label: provider.label }));
  }
  if (ok !== true) throw new Error(t('AI の接続「{label}」の返事がスキーマに沿っていません', { label: provider.label }));
}
