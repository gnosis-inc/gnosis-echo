import { AiError } from './ai-provider.ts';
import {
  CHATGPT_API,
  DEAD_REFRESH,
  DYNAMIC_CLIENT,
  PLAN_REVOKE,
  PLAN_SCOPE,
  PLAN_TOKEN,
  authorizeUrl,
  modelsFrom,
  type PlanCredential,
  type PlanModel,
} from './chatgpt-plan-protocol.ts';
import { EXPIRY_SKEW_MS, MissingKeyError, PlanSignInError, RejectedError, checkIdClaims, firstCredential, nextCredential, planPost, type IdTokenExpect, type PlanFetch } from './chatgpt-plan-token.ts';
import { t } from './i18n.ts';

/**
 * ChatGPT のプランで AI を使うためのログイン（スマホ版）。流れは PC の chatgpt-plan.ts と同じ。
 * 受け取り口（127.0.0.1）・ブラウザ・保存・公開鍵の読み取りはアプリ側が渡す。つなぐアカウントは 1 つ。
 */

export type PlanCallback = { state?: string; code?: string; error?: string; clientId?: string };

export type WebPlanDeps = {
  /** 保存した鍵（暗号化はアプリ側）。無ければ null */
  load: () => Promise<PlanCredential | null>;
  save: (c: PlanCredential | null) => Promise<void>;
  /** この端末の印（ext_agent_host_id）。秘密ではない */
  hostId: () => Promise<string>;
  /** 受け取り口を開ける。callback は戻り。画面を閉じた・やめたときは断る */
  listen: (state: string) => Promise<{ redirectUri: string; callback: Promise<PlanCallback>; close: () => Promise<void> }>;
  open: (url: string) => Promise<void>;
  fetch: PlanFetch;
  /** OpenAI の公開鍵（JWKS）。画面からは読めない（CORS）ので、アプリ側の通信で取る */
  jwks: () => Promise<unknown>;
  now?: () => number;
};

const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytesOf = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const random = (n: number) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const jsonOf = (s: string) => JSON.parse(new TextDecoder().decode(bytesOf(s))) as Record<string, unknown>;

const ALGS: Record<string, { importAs: { name: string; hash?: string; namedCurve?: string }; verifyAs: { name: string; hash?: string; saltLength?: number } }> = {
  RS256: { importAs: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, verifyAs: { name: 'RSASSA-PKCS1-v1_5' } },
  RS384: { importAs: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-384' }, verifyAs: { name: 'RSASSA-PKCS1-v1_5' } },
  RS512: { importAs: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' }, verifyAs: { name: 'RSASSA-PKCS1-v1_5' } },
  PS256: { importAs: { name: 'RSA-PSS', hash: 'SHA-256' }, verifyAs: { name: 'RSA-PSS', saltLength: 32 } },
  ES256: { importAs: { name: 'ECDSA', namedCurve: 'P-256' }, verifyAs: { name: 'ECDSA', hash: 'SHA-256' } },
};

type Jwk = { kid?: string; kty?: string; n?: string; e?: string; crv?: string; x?: string; y?: string };

/** ID トークンを、公開鍵（JWKS）の署名と中身で確かめる（chatgpt-plan.ts の verifyIdToken の WebCrypto 版） */
export async function verifyIdTokenWeb(token: string, keys: Jwk[], expect: IdTokenExpect): Promise<{ sub: string; email?: string }> {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error(t('ChatGPT の ID トークンが読めません'));
  const header = jsonOf(h) as { alg?: string; kid?: string };
  const jwk = keys.find((k) => k.kid === header.kid) ?? (keys.length === 1 ? keys[0] : undefined);
  if (!jwk) throw new MissingKeyError(t('ChatGPT の ID トークンの鍵が見つかりません'));
  const name = header.alg ?? '';
  const alg = Object.hasOwn(ALGS, name) ? ALGS[name] : undefined;
  if (!alg) throw new Error(t('ChatGPT の ID トークンの署名方式に対応していません（{alg}）', { alg: name }));
  const { kty, n, e, crv, x, y } = jwk;
  const key = await crypto.subtle.importKey('jwk', { kty, n, e, crv, x, y }, alg.importAs, false, ['verify']);
  if (!(await crypto.subtle.verify(alg.verifyAs, key, bytesOf(s), new TextEncoder().encode(`${h}.${p}`)))) throw new Error(t('ChatGPT の ID トークンの署名が合いません'));
  return checkIdClaims(jsonOf(p), expect);
}

export class WebPlan {
  private readonly deps: WebPlanDeps;
  private cred: PlanCredential | null = null;
  private refreshing: Promise<string> | null = null;
  /** つながった・切ったときに増える（前の鍵の更新を書き戻さない印） */
  private turn = 0;
  /** 保存は頼んだ順に 1 つずつ（切った後に、前の保存が後から書かれないように） */
  private saving: Promise<unknown> = Promise.resolve();

  private constructor(deps: WebPlanDeps, cred: PlanCredential | null) {
    this.deps = deps;
    this.cred = cred;
  }

  static async start(deps: WebPlanDeps): Promise<WebPlan> {
    return new WebPlan(deps, await deps.load());
  }

  private write(c: PlanCredential | null): Promise<void> {
    const p = this.saving.then(() => this.deps.save(c));
    this.saving = p.catch(() => {});
    return p;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** 表示用（メールと、つなぎ直しが要るか） */
  account(): { email?: string; signedIn: boolean; planAllowed: boolean } | null {
    const c = this.cred;
    return c ? { email: c.email, signedIn: Boolean(c.refreshToken || c.accessToken), planAllowed: c.scopes.includes(PLAN_SCOPE) } : null;
  }

  /** ログインする。つないだことがあれば同じ登録を使う（別のアカウントなら断る。替えるときは先に remove） */
  async signIn(opts: { consent?: boolean } = {}): Promise<void> {
    const prev = this.cred;
    const turn = this.turn;
    const verifier = random(32);
    const challenge = b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const state = random(16);
    const nonce = random(16);
    const hostId = await this.deps.hostId();
    const { redirectUri, callback, close } = await this.deps.listen(state);
    // 待つ前に断られても、未処理の拒否にしない
    callback.catch(() => {});
    let cb: PlanCallback;
    try {
      await this.deps.open(authorizeUrl({ clientId: prev?.clientId, hostId, redirectUri, state, nonce, challenge, idTokenHint: prev?.idToken, loginHint: prev?.email, consent: opts.consent }));
      cb = await callback;
    } finally {
      await close().catch(() => {});
    }
    if (cb.state !== state) throw new Error(t('このログインは echo が始めたものではありません'));
    if (cb.error) throw new Error(cb.error === 'access_denied' ? t('ChatGPT でのログインがやめられました') : t('ChatGPT にログインできませんでした: {error}', { error: cb.error }));
    if (!cb.code) throw new Error(t('ChatGPT のログインの戻りにコードがありません'));
    // 最初の登録は戻りで client_id が届く。つなぎ直しで違う client_id が来たら、別の登録なので使わない
    if (prev && cb.clientId && cb.clientId !== prev.clientId) throw new Error(t('ChatGPT のログインの戻りが、この接続の登録と違います'));
    const clientId = prev?.clientId ?? cb.clientId;
    if (!clientId || clientId === DYNAMIC_CLIENT) throw new Error(t('ChatGPT への echo の登録が終わっていません。もう一度ログインしてください'));
    const body = await planPost(this.deps.fetch, PLAN_TOKEN, { grant_type: 'authorization_code', client_id: clientId, code: cb.code, code_verifier: verifier, redirect_uri: redirectUri, resource: CHATGPT_API });
    if (typeof body.id_token !== 'string' || typeof body.access_token !== 'string') throw new Error(t('ChatGPT のログインの応答にトークンがありません'));
    const who = await this.verify(body.id_token, { clientId, nonce, now: this.now() });
    if (prev && prev.subject !== who.sub) throw new Error(t('この接続とは別の ChatGPT アカウントでログインしました。同じアカウントでログインしてください'));
    const stopped = () => new Error(t('ChatGPT でのログインをやめました'));
    if (turn !== this.turn) throw stopped();
    // ここから先は新しい鍵。前の鍵の更新が後から届いても書き戻さない
    const mine = ++this.turn;
    const next = firstCredential(body, { ...who, email: who.email ?? prev?.email }, clientId, this.now());
    await this.write(next);
    if (mine !== this.turn) throw stopped();
    this.cred = next;
  }

  /** 呼び出しに付けるアクセストークン（切れていれば更新する。更新は 1 本にまとめる） */
  async accessToken(): Promise<string> {
    const c = this.cred;
    if (!c) throw new PlanSignInError(t('ChatGPT につながっていません'));
    if (!c.scopes.includes(PLAN_SCOPE)) throw new PlanSignInError(t('ChatGPT プランの利用が許可されていません。つなぎ直して許可してください'));
    if (c.accessToken && c.expiresAt - EXPIRY_SKEW_MS > this.now()) return c.accessToken;
    const p = (this.refreshing ??= this.refresh(c).finally(() => {
      if (this.refreshing === p) this.refreshing = null;
    }));
    return p;
  }

  private async refresh(c: PlanCredential): Promise<string> {
    const turn = this.turn;
    const again = t('ChatGPT のログインが切れました。つなぎ直してください');
    if (!c.refreshToken) throw new PlanSignInError(again);
    const replace = async (next: PlanCredential) => {
      if (turn !== this.turn) throw new PlanSignInError(again);
      this.cred = next;
      // 書けなくても今の鍵は使える（次に開いたときにつなぎ直しになる）
      await this.write(next).catch(() => {});
    };
    let body: Record<string, unknown>;
    try {
      body = await planPost(this.deps.fetch, PLAN_TOKEN, { grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.refreshToken, resource: CHATGPT_API });
    } catch (e) {
      // 断られた（取り消し・期限切れ）なら鍵を捨ててつなぎ直し。通信できないだけなら保存はそのまま
      if (e instanceof RejectedError && DEAD_REFRESH.test(e.code)) {
        await replace({ ...c, accessToken: undefined, refreshToken: undefined, expiresAt: 0 });
        throw new PlanSignInError(again);
      }
      throw e instanceof RejectedError ? new AiError(e.message, false) : new AiError(t('ChatGPT のログインを更新できませんでした（{error}）', { error: (e as Error).message }), true);
    }
    if (typeof body.access_token !== 'string') throw new AiError(t('ChatGPT のログインの応答にトークンがありません'), false);
    await replace(nextCredential(c, body, this.now()));
    return body.access_token;
  }

  /** このアカウントで使えるモデル */
  async models(): Promise<PlanModel[]> {
    const token = await this.accessToken();
    const res = await this.deps.fetch(`${CHATGPT_API}/models`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    if (!res.ok) throw new Error(t('ChatGPT のモデルの一覧を読めませんでした（{status}）', { status: res.status }));
    return modelsFrom(await res.json());
  }

  /** 切る: 手元から消して、鍵を取り消す */
  async remove(): Promise<void> {
    const c = this.cred;
    // 先に印を進める。消している間に届いた更新は書かれない
    this.turn++;
    await this.write(null);
    this.cred = null;
    this.refreshing = null;
    if (!c?.refreshToken) return;
    // 取り消せなくても手元からは消えている（ChatGPT の設定からも切れる）
    await planPost(this.deps.fetch, PLAN_REVOKE, { token: c.refreshToken, token_type_hint: 'refresh_token', client_id: c.clientId }).catch(() => {});
  }

  private async verify(idToken: string, expect: IdTokenExpect): Promise<{ sub: string; email?: string }> {
    const keys = ((await this.deps.jwks()) as { keys?: unknown } | null)?.keys;
    return verifyIdTokenWeb(idToken, Array.isArray(keys) ? (keys as Jwk[]) : [], expect);
  }
}
