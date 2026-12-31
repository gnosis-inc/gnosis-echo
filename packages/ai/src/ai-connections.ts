import { randomUUID } from 'node:crypto';
import { openAiKey, type KeyCrypt } from './ai-key-seal.ts';
import { ClaudeProvider } from './ai-claude.ts';
import { bedrockEndpoint, bedrockProvider, checkBedrockModel, checkVertexModel, parseGoogleKey, vertexEndpoint, vertexFamily, vertexProvider } from './ai-cloud.ts';
import { isAwsRole, parseAwsRole } from './ai-google-aws.ts';
import { ChatCompletionsProvider, compatibleBaseUrl } from './ai-chat-completions.ts';
import { OpenAiProvider, azureBaseUrl } from './ai-openai.ts';
import { echoAiFetch, echoBaseUrl, echoModelApi, type EchoAiModel } from './echo-ai.ts';
import type { AgentUsage, AiProvider } from './ai-provider.ts';
import { t } from './i18n.ts';

/**
 * AI の接続（どこの、どのモデルを、どのキーで使うか）。
 *
 * 接続はいくつでも登録でき、並びが使う順番（いちばん上が「既定」）。切り替えを入れていれば、既定が上限に達したら次の接続へ切り替える（ai-fallback.ts、#1499）。アプリ設定（userData）に置き、
 * プロジェクトのファイル（共有される資産）には決して入れない。renderer にはキーを渡さない（view）。
 * electron に依存しない（node:test でそのまま走る）。
 */

/**
 * compatible: OpenAI 互換の任意の URL（Chat Completions）。Sarashina などを試すための口
 * bedrock: Amazon Bedrock の Claude。キーは Bedrock の API キーか、AWS のロールの設定の JSON（ai-google-aws.ts）
 * vertex: Google Cloud の Vertex AI の Claude・Gemini。キーの代わりに認証の JSON を入れる（ai-cloud.ts）
 * chatgpt: ChatGPT のプラン（Plus / Pro）でログインして使う。キーの代わりにログイン情報（chatgpt-plan.ts）を指す
 * echo: echo のサーバーが用意する AI（protocol の ai.md）。キーの代わりにサインインのトークンで、ワークスペースのクレジットで使う。
 *       サーバーの一覧がモデルを返すワークスペースでだけ、アプリが自動で作る（echo-ai.ts）
 */
export type AiKind = 'anthropic' | 'openai' | 'azure' | 'compatible' | 'bedrock' | 'vertex' | 'chatgpt' | 'echo';

export type AiConnection = {
  id: string;
  /** 一覧とエラーの文言に出す名前（「社内 Azure」など） */
  label: string;
  kind: AiKind;
  apiKey: string;
  /** Azure ではデプロイ名 */
  model: string;
  /** azure: https://<resource>.openai.azure.com（/openai/v1/ は echo が足す）。compatible: …/v1 までの base URL。bedrock・vertex: リージョン（とプロジェクト）を URL にしたもの */
  endpoint?: string;
  /** chatgpt: ログイン情報の id（中身は userData/chatgpt-plan に暗号化して置く） */
  credential?: string;
  /** chatgpt: ログインしたアカウントのメール（一覧に出すだけ） */
  account?: string;
  /** echo: ワークスペースの id */
  workspace?: string;
  /** echo: サーバーが出しているモデル（読み直すたびに置き換える）。モデルごとの話し方をここで決める */
  models?: EchoAiModel[];
  /** echo: サーバーに断られている理由（今は no_credits だけ。一覧に出してプランへ導く） */
  blocked?: 'no_credits';
};

/** renderer に渡す形（キーの値は渡さない） */
export type AiConnectionView = Omit<AiConnection, 'apiKey'> & { hasKey: boolean; isDefault: boolean };

/** 保存・試すときに renderer から届く形。apiKey が空なら、編集中の接続の今のキーを使う */
export type AiConnectionDraft = { id?: string; label?: string; kind?: string; apiKey?: string; model?: string; endpoint?: string; credential?: string };

/** echo の接続を呼ぶのに要るもの（main が渡す）。トークンは呼ぶたびに読む（期限で替わる） */
export type EchoAiDeps = { server: () => string; token: () => Promise<string | null>; fetch?: typeof fetch };

export type AiSettings = {
  /** 旧形式（Claude のキー 1 本）。読み込み時に接続へ移す */
  aiApiKey?: string;
  aiConnections?: AiConnection[];
  aiDefaultConnection?: string;
  /**
   * 上限に達したら順番の次の接続へ切り替える。true のときだけ（既定は切り替えない）。
   * 切り替えると、人が既定に選んでいない接続（別の会社・別の料金）へ画面や会話が送られるので、人が入れたときだけにする
   */
  aiFallback?: boolean;
};

export const AI_KINDS: Record<AiKind, { label: string; defaultModel?: string }> = {
  anthropic: { label: 'Claude API', defaultModel: 'claude-opus-5-5' },
  openai: { label: 'OpenAI API' },
  azure: { label: 'Azure OpenAI' },
  compatible: { label: t('OpenAI 互換 API') },
  bedrock: { label: 'Amazon Bedrock' },
  vertex: { label: 'Vertex AI' },
  chatgpt: { label: t('ChatGPT プラン') },
  echo: { label: t('echo の AI') },
};

/** 旧形式のキーを「Claude」の接続に移す。移すものが無ければ null（書き込まない） */
export function migrateAiSettings(s: AiSettings): AiSettings | null {
  if (!s.aiApiKey) return null;
  const list = s.aiConnections ?? [];
  const conn: AiConnection = { id: randomUUID(), label: 'Claude', kind: 'anthropic', apiKey: s.aiApiKey, model: AI_KINDS.anthropic.defaultModel! };
  return {
    aiApiKey: undefined,
    aiConnections: [...list, conn],
    aiDefaultConnection: s.aiDefaultConnection && list.some((c) => c.id === s.aiDefaultConnection) ? s.aiDefaultConnection : conn.id,
  };
}

/** 使う接続。既定が消えていたら先頭を使う。1 つも無ければ null */
export function defaultConnection(s: AiSettings): AiConnection | null {
  const list = s.aiConnections ?? [];
  return list.find((c) => c.id === s.aiDefaultConnection) ?? list[0] ?? null;
}

/** 使う順番: 既定がいちばん上、残りは並べた順。first を渡すとそれを先頭に（会話で選んだ接続） */
export function connectionOrder(s: AiSettings, first?: string): AiConnection[] {
  const list = s.aiConnections ?? [];
  const head = list.find((c) => c.id === first) ?? defaultConnection(s);
  return head ? [head, ...list.filter((c) => c.id !== head.id)] : [];
}

/** 既定より下の順番で、id を 1 つ上（delta -1）か下（+1）へ。既定の位置（いちばん上）には動かさない（既定にするのは setDefaultConnection） */
export function moveConnection(s: AiSettings, id: string, delta: -1 | 1): AiSettings {
  const order = connectionOrder(s);
  const i = order.findIndex((c) => c.id === id);
  if (i < 0) throw new Error(t('この接続は見つかりません（消されたかもしれません）'));
  const j = i + delta;
  if (i === 0 || j < 1 || j >= order.length) return { aiConnections: order };
  [order[i], order[j]] = [order[j]!, order[i]!];
  return { aiConnections: order };
}

export function connectionsView(s: AiSettings): AiConnectionView[] {
  const def = defaultConnection(s);
  return connectionOrder(s).map(({ apiKey, ...rest }) => ({ ...rest, hasKey: Boolean(apiKey || rest.credential || rest.kind === 'echo'), isDefault: rest.id === def?.id }));
}

/** renderer から届いた下書きを確かめて接続にする。id があれば、その接続の編集（キーが空なら今のキーのまま） */
export function resolveDraft(s: AiSettings, draft: AiConnectionDraft): AiConnection {
  const existing = draft.id ? (s.aiConnections ?? []).find((c) => c.id === draft.id) : undefined;
  if (draft.id && !existing) throw new Error(t('この接続は見つかりません（消されたかもしれません）'));
  const kind = String(draft.kind ?? existing?.kind ?? '') as AiKind;
  if (!(kind in AI_KINDS)) throw new Error(t('接続の種類を選んでください'));
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const model = str(draft.model) || AI_KINDS[kind].defaultModel || '';
  const label = (str(draft.label) || AI_KINDS[kind].label).slice(0, 60);
  if (kind === 'echo') {
    // echo の接続はアプリが作る。直せるのは名前とモデル（サーバーが出しているものから）だけ
    if (!existing || existing.kind !== 'echo') throw new Error(t('echo の AI は、使えるワークスペースでサインインすると自動で出ます'));
    const picked = str(draft.model) || existing.model;
    if (!(existing.models ?? []).some((m) => m.id === picked)) throw new Error(t('モデルを選んでください'));
    return { ...existing, label: str(draft.label).slice(0, 60) || existing.label, model: picked };
  }
  if (kind === 'chatgpt') {
    const credential = str(draft.credential) || existing?.credential || '';
    if (!credential) throw new Error(t('「ChatGPT で続ける」を押してログインしてください'));
    if (!model) throw new Error(t('モデルを選んでください'));
    return { id: existing?.id ?? randomUUID(), label, kind, apiKey: '', model, credential, ...(existing?.account ? { account: existing.account } : {}) };
  }
  const apiKey = str(draft.apiKey) || existing?.apiKey || '';
  if (!apiKey) throw new Error(kind === 'vertex' ? t('Vertex AI の認証の JSON を貼ってください（サービスアカウントのキーか、gcloud auth application-default login が作るファイルの中身）') : t('API キーを入れてください'));
  if (!model) throw new Error(kind === 'azure' ? t('デプロイ名を入れてください') : t('モデル名を入れてください'));
  const conn: AiConnection = { id: existing?.id ?? randomUUID(), label, kind, apiKey, model };
  if (kind === 'azure') {
    const endpoint = str(draft.endpoint);
    if (!endpoint) throw new Error(t('Azure のエンドポイントを入れてください（例: https://xxx.openai.azure.com）'));
    try {
      azureBaseUrl(endpoint);
    } catch (e) {
      throw new Error(e instanceof Error && /https/.test(e.message) ? e.message : t('Azure のエンドポイントが URL になっていません'));
    }
    conn.endpoint = endpoint;
  }
  if (kind === 'compatible') {
    const endpoint = str(draft.endpoint);
    if (!endpoint) throw new Error(t('エンドポイントを入れてください（例: https://api.example.com/v1）'));
    try {
      compatibleBaseUrl(endpoint);
    } catch (e) {
      throw new Error(e instanceof Error && /https/.test(e.message) ? e.message : t('エンドポイントが URL になっていません'));
    }
    conn.endpoint = endpoint;
  }
  if (kind === 'bedrock') {
    checkBedrockModel(model);
    conn.endpoint = bedrockEndpoint(str(draft.endpoint));
    if (isAwsRole(str(draft.apiKey))) parseAwsRole(apiKey);
  }
  if (kind === 'vertex') {
    checkVertexModel(model);
    conn.endpoint = vertexEndpoint(str(draft.endpoint));
    // 入れ直したときだけ読む（保存済みのものは封がしてある）
    if (str(draft.apiKey)) parseGoogleKey(apiKey);
  }
  return conn;
}

/**
 * CLI・MCP から保存済みの接続を直す・試すときの下書き。変える項目だけが届くので、省いた項目は今の値のまま引き継ぐ。
 * 種類かエンドポイント（= キーの送り先）を変えるなら、保存済みのキーは引き継がずに入れ直してもらう
 * （外から頼まれた編集で、保存済みのキーを知らない宛先へ送らない）
 */
export function editDraft(cur: AiConnection, patch: AiConnectionDraft): AiConnectionDraft {
  const next: AiConnectionDraft = { label: cur.label, kind: cur.kind, model: cur.model, ...(cur.endpoint ? { endpoint: cur.endpoint } : {}), ...patch, id: cur.id };
  const moved = next.kind !== cur.kind || sameForm(next.kind, next.endpoint) !== (cur.endpoint ?? '');
  if (moved && !patch.apiKey?.trim() && cur.kind !== 'chatgpt' && cur.kind !== 'echo') {
    throw new Error(t('エンドポイントや種類を変えるときは、API キーも入れ直してください（保存済みのキーを新しい送り先へ送らないため）'));
  }
  return next;
}

/** bedrock・vertex はリージョンの短い書き方でも届くので、保存する形（URL）にそろえて比べる。読めなければそのまま（resolveDraft が断る） */
function sameForm(kind: string | undefined, endpoint: string | undefined): string {
  const v = (endpoint ?? '').trim();
  try {
    return kind === 'bedrock' ? bedrockEndpoint(v) : kind === 'vertex' ? vertexEndpoint(v) : v;
  } catch {
    return v;
  }
}

/** 会話の履歴の形。同じ種類でも Vertex AI と echo の AI は、モデル（Claude か Gemini か）で形が違う（ai-history.ts） */
export function historyFormat(conn: Pick<AiConnection, 'kind' | 'model' | 'models'>): string {
  if (conn.kind === 'echo') return `echo-${echoModelApi(conn)}`;
  return conn.kind === 'vertex' ? `vertex-${vertexFamily(conn.model)}` : conn.kind;
}

/** 接続を足すか置き換える。最初の 1 つは既定にする */
export function saveConnection(s: AiSettings, conn: AiConnection): AiSettings {
  const list = s.aiConnections ?? [];
  const next = list.some((c) => c.id === conn.id) ? list.map((c) => (c.id === conn.id ? conn : c)) : [...list, conn];
  return { aiConnections: next, aiDefaultConnection: defaultConnection(s)?.id ?? conn.id };
}

export function deleteConnection(s: AiSettings, id: string): AiSettings {
  const next = (s.aiConnections ?? []).filter((c) => c.id !== id);
  const def = s.aiDefaultConnection === id ? next[0]?.id : s.aiDefaultConnection;
  return { aiConnections: next, aiDefaultConnection: def };
}

export function setDefaultConnection(s: AiSettings, id: string): AiSettings {
  if (!(s.aiConnections ?? []).some((c) => c.id === id)) throw new Error(t('この接続は見つかりません（消されたかもしれません）'));
  return { aiDefaultConnection: id };
}

/**
 * planToken: ChatGPT のログイン情報からアクセストークンをもらう（main の ChatGptPlan）
 * onUsage: 呼び出しごとの使った量（接続の id とモデルを添えて、main の AiUsageLog へ）
 * fetch: Bedrock・Vertex AI を呼ぶ fetch（アプリは OS のプロキシ設定に乗る Electron の net）。省くと Node の fetch
 * googleToken: Bedrock のロールに入るための Google のアクセストークン。省くと PC の gcloud に聞く（ai-google-aws.ts）
 * crypt: 封をした API キーを開く（ai-key-seal）。開けないキーはここで止める
 */
export function createProvider(
  conn: AiConnection,
  deps: { planToken?: (credential: string) => Promise<string>; onUsage?: (connection: string, model: string, u: AgentUsage) => void; crypt?: KeyCrypt; echo?: EchoAiDeps; fetch?: typeof fetch; googleToken?: () => Promise<string> } = {},
): AiProvider {
  const { onUsage: record } = deps;
  const onUsage = record ? (u: AgentUsage) => record(conn.id, conn.model, u) : undefined;
  if (conn.kind === 'echo') {
    const { echo } = deps;
    if (!echo || !conn.workspace) throw new Error(t('echo の AI はこの画面からは使えません'));
    const api = echoModelApi(conn);
    const baseURL = echoBaseUrl(echo.server(), conn.workspace, api);
    const f = echoAiFetch(echo.token, echo.fetch);
    // キーは送らない（サーバーは x-api-key を見ない）。SDK が求める値だけ埋め、Authorization は f が差し込む
    if (api === 'openai') return new ChatCompletionsProvider({ label: conn.label, apiKey: 'echo', model: conn.model, baseURL, fetch: f, echo: true, onUsage });
    return new ClaudeProvider({ label: conn.label, apiKey: 'echo', model: conn.model, baseURL, fetch: f, echo: true, onUsage });
  }
  const apiKey = openAiKey(conn.apiKey, deps.crypt, conn.label);
  switch (conn.kind) {
    case 'anthropic':
      return new ClaudeProvider({ label: conn.label, apiKey, model: conn.model, onUsage });
    case 'openai':
      return new OpenAiProvider({ label: conn.label, apiKey, model: conn.model, onUsage });
    case 'azure':
      return new OpenAiProvider({ label: conn.label, apiKey, model: conn.model, baseURL: azureBaseUrl(conn.endpoint ?? ''), azure: true, onUsage });
    case 'compatible':
      return new ChatCompletionsProvider({ label: conn.label, apiKey, model: conn.model, baseURL: compatibleBaseUrl(conn.endpoint ?? ''), onUsage });
    case 'bedrock':
      return bedrockProvider({ label: conn.label, apiKey, model: conn.model, endpoint: conn.endpoint ?? '', fetch: deps.fetch, googleToken: deps.googleToken, onUsage });
    case 'vertex':
      return vertexProvider({ label: conn.label, apiKey, model: conn.model, endpoint: conn.endpoint ?? '', fetch: deps.fetch, onUsage });
    case 'chatgpt': {
      const { planToken } = deps;
      const credential = conn.credential ?? '';
      if (!planToken) throw new Error(t('ChatGPT プランの接続はこの画面からは使えません'));
      return new OpenAiProvider({ label: conn.label, model: conn.model, plan: () => planToken(credential), onUsage });
    }
  }
  throw new Error(t('接続の種類を選んでください'));
}

/** 提供元の利用状況の画面（金額・残りはそちらで見る）。Azure・互換・Bedrock・Vertex AI は契約ごとに違うので持たない */
export const USAGE_PAGES: Partial<Record<AiKind, string>> = {
  anthropic: 'https://platform.claude.com/settings/usage',
  openai: 'https://platform.openai.com/usage',
  chatgpt: 'https://chatgpt.com/settings/usage',
};

/** AI の接続が無いときの文言（会話・修正・生成で揃える） */
export const NO_AI_CONNECTION = t('AI の接続が登録されていません。「設定」→「AI の接続」で追加してください');

/** この接続でモデルだけ替えたもの（会話・仕事ごとに選んだモデル）。空なら接続に登録したモデルのまま */
export function withModel(conn: AiConnection, model?: string): AiConnection {
  const m = typeof model === 'string' ? model.trim() : '';
  return m && m !== conn.model ? { ...conn, model: m } : conn;
}

/** OpenAI の /v1/models から、会話に使えるもの（gpt・o 系）だけ。音声・画像・埋め込みなどは外す */
export function chatModelsFromOpenAi(ids: string[]): string[] {
  return ids.filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id) && !/(audio|realtime|tts|transcribe|search|image|embedding|instruct|moderation)/.test(id)).sort().reverse();
}

/** {data:[{id}]} の形（Anthropic・OpenAI・互換で共通）から id を取り出す */
export function modelIdsFrom(body: unknown): string[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return data.map((m) => (m as { id?: unknown })?.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * この接続で選べるモデルの一覧を提供元に聞く。先頭は接続に登録したモデル。
 * 取れない（キーが無効・通信できない・口が無い・Azure・Bedrock・Vertex AI）ときは登録したモデルだけ（エラーにしない）。
 * plan: ChatGPT プランのモデル一覧（main の ChatGptPlan.models）
 */
export async function listModels(
  conn: AiConnection,
  deps: { crypt?: KeyCrypt; fetch?: typeof fetch; planModels?: (credential: string) => Promise<Array<{ slug: string }>> } = {},
): Promise<string[]> {
  const f = deps.fetch ?? fetch;
  const get = async (url: string, headers: Record<string, string>): Promise<string[]> => {
    const res = await f(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return [];
    return modelIdsFrom(await res.json());
  };
  let found: string[] = [];
  try {
    switch (conn.kind) {
      case 'anthropic': {
        const apiKey = openAiKey(conn.apiKey, deps.crypt, conn.label);
        found = await get('https://api.anthropic.com/v1/models?limit=100', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' });
        break;
      }
      case 'openai': {
        const apiKey = openAiKey(conn.apiKey, deps.crypt, conn.label);
        found = chatModelsFromOpenAi(await get('https://api.openai.com/v1/models', { authorization: `Bearer ${apiKey}` }));
        break;
      }
      case 'compatible': {
        const apiKey = openAiKey(conn.apiKey, deps.crypt, conn.label);
        found = await get(`${compatibleBaseUrl(conn.endpoint ?? '')}/models`, { authorization: `Bearer ${apiKey}` });
        break;
      }
      case 'chatgpt':
        if (deps.planModels && conn.credential) found = (await deps.planModels(conn.credential)).map((m) => m.slug);
        break;
      case 'echo':
        found = (conn.models ?? []).map((m) => m.id);
        break;
      case 'azure':
      case 'bedrock':
      case 'vertex':
        break;
    }
  } catch {
    found = [];
  }
  return [conn.model, ...found.filter((m) => m !== conn.model)].filter(Boolean);
}
