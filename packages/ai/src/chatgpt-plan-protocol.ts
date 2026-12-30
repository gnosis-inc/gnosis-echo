/**
 * ChatGPT のプランで AI を使うときの、OpenAI との約束（URL・権限・ログインの画面・応答の読み方）。
 * node に依存しない（PC の chatgpt-plan.ts と、スマホ版の両方が使う）。
 */

export const CHATGPT_ISSUER = 'https://auth.openai.com';
export const CHATGPT_API = 'https://api.openai.com/v1';
const AUTHORIZE = `${CHATGPT_ISSUER}/api/accounts/authorize`;
export const PLAN_TOKEN = `${CHATGPT_ISSUER}/api/accounts/oauth/token`;
export const PLAN_REVOKE = `${CHATGPT_ISSUER}/api/accounts/oauth/revoke`;
export const PLAN_JWKS = `${CHATGPT_ISSUER}/.well-known/jwks.json`;
/** 最初の登録の入口（保存する client_id ではない） */
export const DYNAMIC_CLIENT = 'dynamic_agent_client';
/** ChatGPT の設定に出る名前（利用者が承認の画面で変えられる） */
const AGENT_NAME = 'gnosis-echo';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;

export type PlanCredential = {
  subject: string;
  email?: string;
  /** 発行された client_id（oaiapp_…） */
  clientId: string;
  scopes: string[];
  /** 次のログインの id_token_hint にも使う */
  idToken: string;
  /** リフレッシュが断られたら消す（= ログインし直し） */
  accessToken?: string;
  refreshToken?: string;
  expiresAt: number;
};

export type PlanModel = { slug: string; name: string };

export type SignInResult = { credentialId: string; email?: string; planAllowed: boolean };

export function authorizeUrl(p: {
  clientId?: string;
  hostId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  challenge: string;
  idTokenHint?: string;
  loginHint?: string;
  consent?: boolean;
}): string {
  const u = new URL(AUTHORIZE);
  const set = (k: string, v: string | undefined) => v && u.searchParams.set(k, v);
  set('client_id', p.clientId ?? DYNAMIC_CLIENT);
  // 名前は最初の登録のときだけ送る
  if (!p.clientId) set('agent_name_hint', AGENT_NAME);
  set('ext_agent_host_id', p.hostId);
  set('id_token_hint', p.idTokenHint);
  set('login_hint', p.loginHint);
  set('response_type', 'code');
  set('redirect_uri', p.redirectUri);
  set('scope', SCOPES);
  set('resource', CHATGPT_API);
  set('state', p.state);
  set('nonce', p.nonce);
  set('code_challenge_method', 'S256');
  set('code_challenge', p.challenge);
  // 一度断ったプランの利用を、設定から改めて許可するとき
  if (p.consent) set('prompt', 'consent');
  return u.toString();
}

/** モデルの一覧（GET /v1/models）。表示用のもの（visibility: list）だけを、サーバーの並びのまま */
export function modelsFrom(body: unknown): PlanModel[] {
  const b = (body ?? {}) as { models?: unknown; data?: unknown };
  const out: PlanModel[] = [];
  if (Array.isArray(b.models)) {
    for (const m of b.models as Array<Record<string, unknown>>) {
      if (typeof m?.slug !== 'string' || (m.visibility !== undefined && m.visibility !== 'list')) continue;
      out.push({ slug: m.slug, name: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug });
    }
  } else if (Array.isArray(b.data)) {
    for (const m of b.data as Array<Record<string, unknown>>) if (typeof m?.id === 'string') out.push({ slug: m.id, name: m.id });
  }
  return out;
}

export const planScopesOf = (v: unknown) => (typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
export const planForm = (o: Record<string, string>) => new URLSearchParams(o).toString();
/** リフレッシュトークンが使えなくなった印（ログインし直し） */
export const DEAD_REFRESH = /invalid_grant|invalid_refresh_token|token_expired|refresh_token_expired|refresh_token_invalidated|refresh_token_reused/;
