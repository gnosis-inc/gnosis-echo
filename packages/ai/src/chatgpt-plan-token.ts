import { AiError } from './ai-provider.ts';
import { CHATGPT_ISSUER, planForm, planScopesOf, type PlanCredential } from './chatgpt-plan-protocol.ts';
import { t } from './i18n.ts';

/**
 * ChatGPT のログインの鍵（トークン）の受け取り方。PC（chatgpt-plan.ts）とスマホ版（chatgpt-plan-web.ts）で同じ確かめをする。
 * node に依存しない。署名の計算だけは、それぞれの側が持つ。
 */

export const EXPIRY_SKEW_MS = 60 * 1000;

export type PlanFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>;

/** ログインし直しが要る（取り消された・リフレッシュが切れた・プランの利用が許可されていない） */
export class PlanSignInError extends AiError {
  constructor(message: string) {
    super(message, false);
    this.name = 'PlanSignInError';
  }
}

/** ID トークンの kid が手元の公開鍵に無い（鍵が入れ替わったかもしれない） */
export class MissingKeyError extends Error {}

/** 窓口に断られた（4xx）。code は OAuth の error */
export class RejectedError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

export type IdTokenExpect = { clientId: string; nonce?: string; now: number };

/** 署名を確かめた後の ID トークンの中身を確かめる（発行元・宛先・期限・nonce） */
export function checkIdClaims(c: Record<string, unknown>, expect: IdTokenExpect): { sub: string; email?: string } {
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (c.iss !== CHATGPT_ISSUER) throw new Error(t('ChatGPT の ID トークンの発行元が違います'));
  if (!aud.includes(expect.clientId)) throw new Error(t('ChatGPT の ID トークンの宛先が違います'));
  if (typeof c.exp !== 'number' || c.exp * 1000 < expect.now - EXPIRY_SKEW_MS) throw new Error(t('ChatGPT の ID トークンが期限切れです'));
  if (expect.nonce !== undefined && c.nonce !== expect.nonce) throw new Error(t('ChatGPT の ID トークンが今回のログインのものではありません'));
  if (typeof c.sub !== 'string' || !c.sub) throw new Error(t('ChatGPT の ID トークンにアカウントがありません'));
  return { sub: c.sub, ...(typeof c.email === 'string' && c.email ? { email: c.email } : {}) };
}

/** 認可の窓口へフォームで送る */
export async function planPost(fetch: PlanFetch, url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: planForm(body),
  });
  if (res.ok) {
    const text = await res.text();
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }
  const text = await res.text().catch(() => '');
  let code = '';
  let reason = text.slice(0, 200);
  try {
    const j = JSON.parse(text) as { error?: string | { code?: string; message?: string }; error_description?: string };
    code = typeof j.error === 'string' ? j.error : (j.error?.code ?? '');
    reason = j.error_description ?? (typeof j.error === 'string' ? j.error : j.error?.message) ?? reason;
  } catch {
    // JSON でなければそのまま
  }
  if (res.status >= 400 && res.status < 500) throw new RejectedError(t('ChatGPT のログインが断られました（{detail}）', { detail: `${res.status}${reason ? `: ${reason}` : ''}` }), code);
  throw new Error(t('ChatGPT のログインの窓口につながりませんでした（{status}）', { status: res.status }));
}

const expiry = (body: Record<string, unknown>, now: number) => now + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000;

/** コードと引き換えた応答から、保存する形を作る */
export function firstCredential(body: Record<string, unknown>, who: { sub: string; email?: string }, clientId: string, now: number): PlanCredential {
  return {
    subject: who.sub,
    email: who.email,
    clientId,
    scopes: planScopesOf(body.scope),
    idToken: String(body.id_token),
    accessToken: String(body.access_token),
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
    expiresAt: expiry(body, now),
  };
}

/** 更新の応答で置き換える。アクセストークン・期限・スコープ・入れ替わったリフレッシュトークンは一緒に替える */
export function nextCredential(c: PlanCredential, body: Record<string, unknown>, now: number): PlanCredential {
  return {
    ...c,
    accessToken: String(body.access_token),
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : c.refreshToken,
    idToken: typeof body.id_token === 'string' ? body.id_token : c.idToken,
    scopes: typeof body.scope === 'string' ? planScopesOf(body.scope) : c.scopes,
    expiresAt: expiry(body, now),
  };
}
