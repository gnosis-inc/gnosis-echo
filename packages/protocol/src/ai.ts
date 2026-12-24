/**
 * ai: サーバーが用意する AI の受付。規約は ai.md。
 * 利用者は自分の API キーを持たず、サインインのトークンでワークスペースの契約の AI を使う。
 * 本文はモデルの提供元の形のまま（Anthropic Messages / OpenAI Chat Completions）で、SDK の base URL を差し替えるだけで話せる。
 */

/** モデルの話し方。anthropic = Messages API、openai = Chat Completions */
export const AI_APIS = ['anthropic', 'openai'] as const;
export type AiApi = (typeof AI_APIS)[number];

/** 1 回の要求の本文の上限（画像・PDF を含む）。サーバーはこれより大きいものを受けなくてよい（413 too_large） */
export const MAX_AI_REQUEST_BYTES = 32 * 1024 * 1024;

/** ワークスペースの AI の受付の根。id は URL の 1 段として符号化する */
export function aiBasePath(workspace: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspace)}/ai`;
}
/**
 * SDK に渡す base URL の末尾。Anthropic SDK は <base>/v1/messages、OpenAI SDK は <base>/chat/completions を足す。
 *   anthropic: POST /v1/workspaces/:id/ai/anthropic/v1/messages
 *   openai:    POST /v1/workspaces/:id/ai/openai/chat/completions
 */
export function aiSdkBasePath(workspace: string, api: AiApi): string {
  return `${aiBasePath(workspace)}/${api}`;
}
export const AI_ENDPOINTS: Record<AiApi, string> = { anthropic: '/v1/messages', openai: '/chat/completions' };

/** モデルの 1 件。id はサーバーが決める不透明な名前で、要求の model にそのまま入れる */
export type AiModel = { id: string; api: AiApi; label: string };

/**
 * 今月の使用量。used と limit は同じ単位（サーバーが決める。デスクトップは割合と resetsAt だけを出す）。
 * limit が null なら上限なし。resetsAt は次に 0 に戻る時刻（UTC の ISO 8601）
 */
export type AiUsage = { used: number; limit: number | null; resetsAt: string };

/** GET /v1/workspaces/:id/ai（Cache-Control: no-store） */
export type AiInfo = { models: AiModel[]; usage: AiUsage };

/**
 * 403 not_available の detail。
 *   no_contract:   ワークスペースに AI の契約が無い・切れた
 *   limit_reached: 今月の上限に達した（resetsAt まで使えない。サーバーは勝手に追加の請求をしない）
 *   no_credits:    ワークスペースのクレジット（使った分の機能をまかなう残り）が無い。足されるまで使えない
 *                  （クレジットでまかなうサーバーは、上限の代わりにこれを返す。usage.limit は「今月使った分 + 残り」）
 */
export const AI_UNAVAILABLE = ['no_contract', 'limit_reached', 'no_credits'] as const;
export type AiUnavailable = (typeof AI_UNAVAILABLE)[number];

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/;

export function validAiModelId(id: unknown): id is string {
  return typeof id === 'string' && MODEL_ID.test(id);
}

/** GET の返事の形の検査。合わなければ何が違うか、合えば null */
export function aiInfoProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.models)) return 'models must be an array';
  const bad = b.models.findIndex((m) => !m || typeof m !== 'object' || !validAiModelId(m.id) || !AI_APIS.includes(m.api) || typeof m.label !== 'string' || !m.label);
  if (bad >= 0) return `models[${bad}] must have id, api (${AI_APIS.join(' / ')}) and label`;
  if (new Set(b.models.map((m: AiModel) => m.id)).size !== b.models.length) return 'model ids must be distinct';
  const u = b.usage as Record<string, unknown> | undefined;
  if (!u || typeof u !== 'object' || Array.isArray(u)) return 'usage must be an object';
  if (typeof u.used !== 'number' || !Number.isFinite(u.used) || u.used < 0) return 'usage.used must be a number >= 0';
  if (u.limit !== null && (typeof u.limit !== 'number' || !Number.isFinite(u.limit) || u.limit < 0)) return 'usage.limit must be a number >= 0 or null';
  if (typeof u.resetsAt !== 'string' || !Number.isFinite(Date.parse(u.resetsAt))) return 'usage.resetsAt must be an ISO 8601 time';
  return null;
}

/**
 * POST の本文の検査（サーバーが上流に送る前に通す）。合わなければ 400 bad_request の detail、合えば null。
 * 見るのは「JSON の object であること・model が api の合う提供中のモデルであること・stream が真偽値であること」だけ。
 * それ以外の項目はモデルの提供元の決まりのまま（サーバーが扱えない項目は 400 で断ってよい）
 */
export function aiRequestProblem(api: AiApi, body: unknown, models: readonly AiModel[]): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const b = body as Record<string, unknown>;
  if (!models.some((m) => m.api === api && m.id === b.model)) return 'unknown_model';
  if (b.stream !== undefined && typeof b.stream !== 'boolean') return 'stream must be a boolean';
  return null;
}
