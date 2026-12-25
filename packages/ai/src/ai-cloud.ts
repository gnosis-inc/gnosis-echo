import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import { AnthropicVertex } from '@anthropic-ai/vertex-sdk';
import { JWT, UserRefreshClient, type AuthClient } from 'google-auth-library';
import { ChatCompletionsProvider } from './ai-chat-completions.ts';
import { ClaudeProvider } from './ai-claude.ts';
import { awsRoleCredentials, isAwsRole, parseAwsRole } from './ai-google-aws.ts';
import { AI_TIMEOUT_MS, type AiProvider, type UsageSink } from './ai-provider.ts';
import { t } from './i18n.ts';

/**
 * クラウドの上の AI（Amazon Bedrock と Google Cloud の Vertex AI）につなぐ。
 *
 * リージョン（Vertex はプロジェクトも）は、送り先の URL にして接続の endpoint に置く。送り先が変わればキーを入れ直してもらう
 * 今の決まり（editDraft）と、端末の間の共有・CI の鍵の形が、そのまま使える。
 * 送り先は AWS・Google の決まったホストだけ。キーをほかへ送らない。
 * 会社のプロキシの出口の IP に絞ったキーがあるので、アプリでは OS のプロキシ設定に乗る fetch を渡す。
 */

const REGION = /^[a-z]{2,}(-[a-z]+)+-?\d+$/;
const BEDROCK_HOST = /^bedrock-runtime\.([a-z0-9-]+)\.amazonaws\.com$/;

/** リージョン（ap-northeast-1）か URL を、送り先の URL にする */
export function bedrockEndpoint(input: string): string {
  const v = input.trim();
  let region = v.toLowerCase();
  if (/^https:\/\//i.test(v)) region = BEDROCK_HOST.exec(hostOf(v))?.[1] ?? '';
  if (!REGION.test(region)) throw new Error(t('Bedrock のリージョンを入れてください（例: ap-northeast-1）'));
  return `https://bedrock-runtime.${region}.amazonaws.com`;
}

const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const VERTEX_PATH = /^\/v1\/projects\/([^/]+)\/locations\/([^/]+)\/?$/;

/** 「プロジェクト/リージョン」か URL を、送り先の URL にする。リージョンを省くと global */
export function vertexEndpoint(input: string): string {
  const v = input.trim();
  let [project = '', region = ''] = v.split('/');
  if (/^https:\/\//i.test(v)) {
    const m = VERTEX_PATH.exec(new URL(v).pathname);
    [project, region] = [m?.[1] ?? '', m?.[2] ?? ''];
    // ホストはリージョンで決まる。合わない URL（ほかのホスト）は受け取らない
    if (hostOf(v) !== vertexHost(region)) project = '';
  } else if (v.split('/').length > 2) project = '';
  region = region || 'global';
  if (!PROJECT.test(project) || !(['global', 'us', 'eu'].includes(region) || REGION.test(region))) {
    throw new Error(t('Vertex AI のプロジェクト ID とリージョンを入れてください（例: my-project/global）'));
  }
  return `https://${vertexHost(region)}/v1/projects/${project}/locations/${region}`;
}

function vertexHost(region: string): string {
  if (region === 'global') return 'aiplatform.googleapis.com';
  if (region === 'us' || region === 'eu') return `aiplatform.${region}.rep.googleapis.com`;
  return `${region}-aiplatform.googleapis.com`;
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.port || u.username || u.password ? '' : u.hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Bedrock で呼べるのは Claude だけ（推論プロファイルの ARN は名前からは分からないので通す） */
export function checkBedrockModel(model: string): void {
  if (!/(^|\.)anthropic\.claude-/.test(model) && !/^arn:aws:bedrock:/.test(model)) {
    throw new Error(t('Bedrock のモデル ID を入れてください。使えるのは Claude です（例: jp.anthropic.claude-opus-5-5）'));
  }
}

/** Vertex AI のモデルの話し方。Claude と Gemini だけ */
export function vertexFamily(model: string): 'claude' | 'gemini' | null {
  if (/^claude-/.test(model)) return 'claude';
  return /^(google\/)?gemini-/.test(model) ? 'gemini' : null;
}

export function checkVertexModel(model: string): void {
  if (!vertexFamily(model)) throw new Error(t('Vertex AI のモデル名を入れてください。使えるのは Claude と Gemini です（例: claude-opus-5-5、gemini-3.1-pro-preview）'));
}

type GoogleKey = { type: 'service_account'; client_email: string; private_key: string } | { type: 'authorized_user'; client_id: string; client_secret: string; refresh_token: string };

/**
 * Vertex AI の認証の JSON を読む。サービスアカウントのキーと、gcloud auth application-default login が作るファイルだけ。
 * ほかの種類（外部の認証など）は、中に書かれた URL へ認証の情報を送れてしまうので受け取らない
 */
export function parseGoogleKey(json: string): GoogleKey {
  let k: Record<string, unknown> | null = null;
  try {
    k = JSON.parse(json) as Record<string, unknown>;
  } catch {
    // 下で知らせる
  }
  const has = (...names: string[]) => names.every((n) => typeof k?.[n] === 'string' && k[n]);
  if (k?.type === 'service_account' && has('client_email', 'private_key')) return k as GoogleKey;
  if (k?.type === 'authorized_user' && has('client_id', 'client_secret', 'refresh_token')) return k as GoogleKey;
  throw new Error(t('Vertex AI の認証の JSON を貼ってください（サービスアカウントのキーか、gcloud auth application-default login が作るファイルの中身）'));
}

function googleClient(json: string, f: typeof fetch): AuthClient {
  const k = parseGoogleKey(json);
  const transporterOptions = { fetchImplementation: f };
  if (k.type === 'service_account') {
    return new JWT({ email: k.client_email, key: k.private_key, scopes: ['https://www.googleapis.com/auth/cloud-platform'], transporterOptions });
  }
  return new UserRefreshClient({ clientId: k.client_id, clientSecret: k.client_secret, refreshToken: k.refresh_token, transporterOptions });
}

type CloudOptions = { label: string; apiKey: string; model: string; endpoint: string; fetch?: typeof fetch; onUsage?: UsageSink; googleToken?: () => Promise<string> };

/** 転送（3xx）には従わない（キーと本文を別の送り先へ渡さない） */
const noRedirect = (f: typeof fetch): typeof fetch => ((input: Parameters<typeof fetch>[0], init?: RequestInit) => f(input, { ...init, redirect: 'error' })) as typeof fetch;

/**
 * AWS の署名が付ける host ヘッダーを外す。アプリの fetch（Electron の net.fetch）は host を自分で付け、
 * 渡されると送らずに断る（net::ERR_INVALID_ARGUMENT）。送り先の URL から付く値は署名したものと同じ
 */
const withoutHost = (f: typeof fetch): typeof fetch =>
  ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.delete('host');
    return f(input, { ...init, headers });
  }) as typeof fetch;

/** apiKey: Bedrock の API キー（AWS_BEARER_TOKEN_BEDROCK に入れる値）か、ロールの設定の JSON（ai-google-aws.ts） */
export function bedrockProvider(o: CloudOptions): AiProvider {
  checkBedrockModel(o.model);
  const baseURL = bedrockEndpoint(o.endpoint);
  const region = BEDROCK_HOST.exec(hostOf(baseURL))![1]!;
  const f = noRedirect(o.fetch ?? fetch);
  const role = isAwsRole(o.apiKey) ? parseAwsRole(o.apiKey) : null;
  const client = new AnthropicBedrock({
    // ロールのときの null は「環境変数のキーも使わず、もらった権限で署名する」
    apiKey: role ? null : o.apiKey,
    ...(role && {
      providerChainResolver: async () => {
        const creds = await awsRoleCredentials(role, region, { fetch: f, token: o.googleToken });
        return async () => creds;
      },
    }),
    awsRegion: region,
    baseURL,
    timeout: AI_TIMEOUT_MS,
    maxRetries: 1,
    fetch: role ? withoutHost(f) : f,
  });
  return new ClaudeProvider({ label: o.label, model: o.model, client, onUsage: o.onUsage });
}

/** apiKey: 認証の JSON（parseGoogleKey） */
export function vertexProvider(o: CloudOptions): AiProvider {
  checkVertexModel(o.model);
  const url = vertexEndpoint(o.endpoint);
  const f = noRedirect(o.fetch ?? fetch);
  const auth = googleClient(o.apiKey, f);
  if (vertexFamily(o.model) === 'gemini') {
    // Gemini は Vertex AI の OpenAI 互換の口で呼ぶ。トークンは 1 時間で切れるので、呼ぶたびにもらう（切れるまでは同じものが返る）
    const withToken = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      (await auth.getRequestHeaders()).forEach((v, k) => headers.set(k, v));
      return f(input, { ...init, headers });
    }) as typeof fetch;
    const model = o.model.startsWith('google/') ? o.model : `google/${o.model}`;
    return new ChatCompletionsProvider({ label: o.label, apiKey: 'vertex', model, baseURL: `${url}/endpoints/openapi`, fetch: withToken, cloud: true, onUsage: o.onUsage });
  }
  const [, projectId, region] = VERTEX_PATH.exec(new URL(url).pathname)!;
  const client = new AnthropicVertex({ projectId, region, baseURL: `${new URL(url).origin}/v1`, authClient: auth, timeout: AI_TIMEOUT_MS, maxRetries: 1, fetch: f });
  return new ClaudeProvider({ label: o.label, model: o.model, client, onUsage: o.onUsage });
}
