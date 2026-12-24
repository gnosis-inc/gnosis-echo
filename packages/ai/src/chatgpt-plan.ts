import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { AiError } from './ai-provider.ts';
import { t } from './i18n.ts';

/**
 * ChatGPT のプラン（Plus / Pro）で AI を使う（Sign in with ChatGPT の「オープンソースのクライアント」向けの流れ）。
 *
 * - 既定のブラウザで OpenAI の画面を開き、127.0.0.1 の受信口で認可コードを受け取る（PKCE。client secret は無い）
 * - 最初のログインで echo の client が登録され、発行された client_id を以後のログインで使い回す
 * - トークンは OS のキーチェーンで暗号化して userData に置く。アクセストークン（1 時間）が切れたらリフレッシュする
 * - 呼び出しは Responses API（https://api.openai.com/v1）に Bearer で送る（ai-openai.ts の plan）
 *
 * 公式: https://developers.openai.com/siwc/token-sharing-open-source
 * electron に依存しない（node:test でそのまま走る）。
 */

export const CHATGPT_ISSUER = 'https://auth.openai.com';
export const CHATGPT_API = 'https://api.openai.com/v1';
const AUTHORIZE = `${CHATGPT_ISSUER}/api/accounts/authorize`;
const TOKEN = `${CHATGPT_ISSUER}/api/accounts/oauth/token`;
const REVOKE = `${CHATGPT_ISSUER}/api/accounts/oauth/revoke`;
const JWKS = `${CHATGPT_ISSUER}/.well-known/jwks.json`;
/** 最初の登録の入口（保存する client_id ではない） */
const DYNAMIC_CLIENT = 'dynamic_agent_client';
/** ChatGPT の設定に出る名前（利用者が承認の画面で変えられる） */
const AGENT_NAME = 'gnosis-echo';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const CALLBACK_PATH = '/auth/callback';
/** 公式の例と同じ受信口。使われていれば空いている口にする（変えてよいのはポートだけ） */
const PREFERRED_PORT = 1455;
const PENDING_MS = 10 * 60 * 1000;
const EXPIRY_SKEW_MS = 60 * 1000;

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

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>;

export type PlanDeps = {
  /** userData/chatgpt-plan（資格情報 1 つにつき 1 ファイルと、この PC の host id） */
  dir: string;
  encrypt: (plain: string) => Buffer | null;
  decrypt: (data: Buffer) => string | null;
  openExternal: (url: string) => Promise<void>;
  fetch: Fetch;
  now?: () => number;
};

/** ログインし直しが要る（取り消された・リフレッシュが切れた・プランの利用が許可されていない） */
export class PlanSignInError extends AiError {
  constructor(message: string) {
    super(message, false);
    this.name = 'PlanSignInError';
  }
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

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

type Jwk = crypto.JsonWebKey & { kid?: string };

/**
 * ID トークンを確かめて中身を返す（署名・発行元・宛先・期限・nonce）。
 * 署名は OpenAI が公開している鍵（JWKS）で確かめる。
 */
export function verifyIdToken(token: string, keys: Jwk[], expect: { clientId: string; nonce?: string; now: number }): { sub: string; email?: string } {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error(t('ChatGPT の ID トークンが読めません'));
  const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as { alg?: string; kid?: string };
  const jwk = keys.find((k) => k.kid === header.kid) ?? (keys.length === 1 ? keys[0] : undefined);
  if (!jwk) throw new MissingKeyError(t('ChatGPT の ID トークンの鍵が見つかりません'));
  const alg = header.alg ?? '';
  const hash = { RS256: 'sha256', ES256: 'sha256', PS256: 'sha256', RS384: 'sha384', RS512: 'sha512' }[alg];
  if (!hash) throw new Error(t('ChatGPT の ID トークンの署名方式に対応していません（{alg}）', { alg }));
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify(
    hash,
    Buffer.from(`${h}.${p}`),
    alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : alg === 'PS256' ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING } : key,
    Buffer.from(s, 'base64url'),
  );
  if (!ok) throw new Error(t('ChatGPT の ID トークンの署名が合いません'));
  const c = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Record<string, unknown>;
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (c.iss !== CHATGPT_ISSUER) throw new Error(t('ChatGPT の ID トークンの発行元が違います'));
  if (!aud.includes(expect.clientId)) throw new Error(t('ChatGPT の ID トークンの宛先が違います'));
  if (typeof c.exp !== 'number' || c.exp * 1000 < expect.now - EXPIRY_SKEW_MS) throw new Error(t('ChatGPT の ID トークンが期限切れです'));
  if (expect.nonce !== undefined && c.nonce !== expect.nonce) throw new Error(t('ChatGPT の ID トークンが今回のログインのものではありません'));
  if (typeof c.sub !== 'string' || !c.sub) throw new Error(t('ChatGPT の ID トークンにアカウントがありません'));
  return { sub: c.sub, ...(typeof c.email === 'string' && c.email ? { email: c.email } : {}) };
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

const scopesOf = (v: unknown) => (typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
/** リフレッシュトークンが使えなくなった印（ログインし直し） */
const DEAD_REFRESH = /invalid_grant|invalid_refresh_token|token_expired|refresh_token_expired|refresh_token_invalidated|refresh_token_reused/;

export class ChatGptPlan {
  private readonly deps: PlanDeps;
  private readonly cache = new Map<string, PlanCredential>();
  private readonly refreshing = new Map<string, Promise<string>>();
  private pending: { server: http.Server; reject: (e: Error) => void } | null = null;
  private keys: Jwk[] | null = null;

  constructor(deps: PlanDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** この PC の印（ext_agent_host_id）。最初に作って使い回す。秘密ではない */
  hostId(): string {
    const file = path.join(this.deps.dir, 'host.json');
    try {
      const id = (JSON.parse(fs.readFileSync(file, 'utf8')) as { id?: unknown }).id;
      if (typeof id === 'string' && id) return id;
    } catch {
      // 無ければ作る
    }
    const id = `urn:uuid:${crypto.randomUUID()}`;
    fs.mkdirSync(this.deps.dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id }), 'utf8');
    return id;
  }

  has(id: string): boolean {
    return this.load(id) !== null;
  }

  /** 表示用（メールと、ログインし直しが要るか） */
  account(id: string): { email?: string; signedIn: boolean; planAllowed: boolean } | null {
    const c = this.load(id);
    return c ? { email: c.email, signedIn: Boolean(c.refreshToken || c.accessToken), planAllowed: c.scopes.includes(PLAN_SCOPE) } : null;
  }

  /**
   * ログインする（既定のブラウザで OpenAI の画面を開き、戻りを待つ）。
   * id があればそのアカウントのログインし直し（同じ client_id を使い、別のアカウントなら断る）。
   */
  async signIn(opts: { id?: string; consent?: boolean } = {}): Promise<SignInResult> {
    this.cancel();
    const prev = opts.id ? this.load(opts.id) : null;
    const { verifier, challenge } = pkcePair();
    const state = crypto.randomBytes(16).toString('base64url');
    const nonce = crypto.randomBytes(16).toString('base64url');
    const { server, port, callback } = await this.listen(state);
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    try {
      await this.deps.openExternal(
        authorizeUrl({
          clientId: prev?.clientId,
          hostId: this.hostId(),
          redirectUri,
          state,
          nonce,
          challenge,
          idTokenHint: prev?.idToken,
          loginHint: prev?.email,
          consent: opts.consent,
        }),
      );
      const cb = await callback;
      if (cb.error) {
        throw new Error(cb.error === 'access_denied' ? t('ChatGPT でのログインがやめられました') : t('ChatGPT にログインできませんでした: {error}', { error: cb.error }));
      }
      if (!cb.code) throw new Error(t('ChatGPT のログインの戻りにコードがありません'));
      // 最初の登録は戻りで client_id が届く。ログインし直しで違う client_id が来たら、別の登録なので使わない
      if (prev && cb.clientId && cb.clientId !== prev.clientId) throw new Error(t('ChatGPT のログインの戻りが、この接続の登録と違います'));
      const clientId = prev?.clientId ?? cb.clientId;
      if (!clientId || clientId === DYNAMIC_CLIENT) throw new Error(t('ChatGPT への echo の登録が終わっていません。もう一度ログインしてください'));
      const body = (await this.post(TOKEN, {
        grant_type: 'authorization_code',
        client_id: clientId,
        code: cb.code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource: CHATGPT_API,
      })) as Record<string, unknown>;
      if (typeof body.id_token !== 'string' || typeof body.access_token !== 'string') throw new Error(t('ChatGPT のログインの応答にトークンがありません'));
      const who = await this.verify(body.id_token, { clientId, nonce, now: this.now() });
      if (prev && prev.subject !== who.sub) throw new Error(t('この接続とは別の ChatGPT アカウントでログインしました。同じアカウントでログインしてください'));
      const cred: PlanCredential = {
        subject: who.sub,
        email: who.email ?? prev?.email,
        clientId,
        scopes: scopesOf(body.scope),
        idToken: body.id_token,
        accessToken: body.access_token,
        refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
        expiresAt: this.now() + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000,
      };
      const id = opts.id ?? crypto.randomUUID();
      this.save(id, cred);
      return { credentialId: id, email: cred.email, planAllowed: cred.scopes.includes(PLAN_SCOPE) };
    } finally {
      server.close();
      if (this.pending?.server === server) this.pending = null;
    }
  }

  /** 待っているログインをやめる */
  cancel(): void {
    const p = this.pending;
    this.pending = null;
    if (p) {
      p.reject(new Error(t('ChatGPT でのログインをやめました')));
      p.server.close();
    }
  }

  /** 呼び出しに付けるアクセストークン（切れていればリフレッシュ。同じ資格情報のリフレッシュは 1 本にまとめる） */
  async accessToken(id: string): Promise<string> {
    const c = this.load(id);
    if (!c) throw new PlanSignInError(t('ChatGPT のログイン情報が見つかりません。設定 → 接続 でログインし直してください'));
    if (!c.scopes.includes(PLAN_SCOPE)) throw new PlanSignInError(t('ChatGPT プランの利用が許可されていません。設定 → 接続 でログインし直して許可してください'));
    if (c.accessToken && c.expiresAt - EXPIRY_SKEW_MS > this.now()) return c.accessToken;
    let p = this.refreshing.get(id);
    if (!p) {
      p = this.refresh(id, c).finally(() => this.refreshing.delete(id));
      this.refreshing.set(id, p);
    }
    return p;
  }

  private async refresh(id: string, c: PlanCredential): Promise<string> {
    const again = t('ChatGPT のログインが切れました。設定 → 接続 でログインし直してください');
    if (!c.refreshToken) throw new PlanSignInError(again);
    let body: Record<string, unknown>;
    try {
      body = (await this.post(TOKEN, { grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.refreshToken, resource: CHATGPT_API })) as Record<string, unknown>;
    } catch (e) {
      // 断られた（取り消し・期限切れ）ならトークンを捨ててログインし直し。通信できないだけなら保存はそのまま
      if (e instanceof RejectedError && DEAD_REFRESH.test(e.code)) {
        this.save(id, { ...c, accessToken: undefined, refreshToken: undefined, expiresAt: 0 });
        throw new PlanSignInError(again);
      }
      throw e instanceof RejectedError ? new AiError(e.message, false) : new AiError(t('ChatGPT のログインを更新できませんでした（{error}）', { error: (e as Error).message }), true);
    }
    if (typeof body.access_token !== 'string') throw new AiError(t('ChatGPT のログインの応答にトークンがありません'), false);
    // アクセストークン・期限・スコープ・入れ替わったリフレッシュトークンは一緒に置き換える
    const next: PlanCredential = {
      ...c,
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : c.refreshToken,
      idToken: typeof body.id_token === 'string' ? body.id_token : c.idToken,
      scopes: typeof body.scope === 'string' ? scopesOf(body.scope) : c.scopes,
      expiresAt: this.now() + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000,
    };
    this.save(id, next);
    return body.access_token;
  }

  /** このアカウントで使えるモデル */
  async models(id: string): Promise<PlanModel[]> {
    const token = await this.accessToken(id);
    const res = await this.deps.fetch(`${CHATGPT_API}/models`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    if (!res.ok) throw new Error(t('ChatGPT のモデルの一覧を読めませんでした（{status}）', { status: res.status }));
    return modelsFrom(await res.json());
  }

  /** 接続を消すとき: リフレッシュトークンを取り消して、手元から消す */
  async remove(id: string): Promise<void> {
    const c = this.load(id);
    this.cache.delete(id);
    fs.rmSync(this.file(id), { force: true });
    if (!c?.refreshToken) return;
    try {
      await this.post(REVOKE, { token: c.refreshToken, token_type_hint: 'refresh_token', client_id: c.clientId });
    } catch {
      // 取り消せなくても手元からは消えている（ChatGPT の設定からも切れる）
    }
  }

  // ---- 受信口（127.0.0.1） ----

  private async listen(state: string): Promise<{ server: http.Server; port: number; callback: Promise<{ code?: string; error?: string; clientId?: string }> }> {
    let resolve!: (v: { code?: string; error?: string; clientId?: string }) => void;
    let reject!: (e: Error) => void;
    const callback = new Promise<{ code?: string; error?: string; clientId?: string }>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // 呼び出し元が待つ前に断られても、未処理の拒否にしない
    callback.catch(() => {});
    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.pathname !== CALLBACK_PATH) {
        res.writeHead(404).end();
        return;
      }
      // state が合わない戻りは捨てる（別のところから送られたコードを使わない）
      if (u.searchParams.get('state') !== state) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(t('このログインは echo が始めたものではありません'));
        return;
      }
      const error = u.searchParams.get('error') ?? undefined;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(callbackPage(error ? t('ログインできませんでした。echo に戻ってください') : t('ログインしました。echo に戻ってください')));
      resolve({ code: u.searchParams.get('code') ?? undefined, error, clientId: u.searchParams.get('client_id') ?? undefined });
    });
    const port = await new Promise<number>((res, rej) => {
      const tryListen = (p: number) => {
        server.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' && p !== 0 ? tryListen(0) : rej(e)));
        server.listen(p, '127.0.0.1', () => res((server.address() as AddressInfo).port));
      };
      tryListen(PREFERRED_PORT);
    });
    const timer = setTimeout(() => reject(new Error(t('ChatGPT のログインが時間切れになりました。もう一度押してください'))), PENDING_MS);
    timer.unref?.();
    server.on('close', () => clearTimeout(timer));
    this.pending = { server, reject };
    return { server, port, callback };
  }

  // ---- 通信 ----

  private async verify(idToken: string, expect: { clientId: string; nonce: string; now: number }): Promise<{ sub: string; email?: string }> {
    const keys = (this.keys ??= await this.jwks());
    try {
      return verifyIdToken(idToken, keys, expect);
    } catch (e) {
      // 鍵が入れ替わったかもしれないので一度だけ読み直す
      if (!(e instanceof MissingKeyError)) throw e;
      this.keys = await this.jwks();
      return verifyIdToken(idToken, this.keys, expect);
    }
  }

  private async jwks(): Promise<Jwk[]> {
    const res = await this.deps.fetch(JWKS, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(t('OpenAI の公開鍵を読めませんでした（{status}）', { status: res.status }));
    const keys = ((await res.json()) as { keys?: unknown }).keys;
    return Array.isArray(keys) ? (keys as Jwk[]) : [];
  }

  private async post(url: string, body: Record<string, string>): Promise<unknown> {
    const res = await this.deps.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form(body),
    });
    if (res.ok) {
      const text = await res.text();
      return text ? (JSON.parse(text) as unknown) : {};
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

  // ---- 保存（OS のキーチェーンで暗号化） ----

  private file(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(t('ChatGPT のログイン情報の名前が不正です'));
    return path.join(this.deps.dir, `${id}.json`);
  }

  private load(id: string): PlanCredential | null {
    const hit = this.cache.get(id);
    if (hit) return hit;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(id), 'utf8')) as { data?: unknown };
      const plain = typeof raw.data === 'string' ? this.deps.decrypt(Buffer.from(raw.data, 'base64')) : null;
      const c = plain ? (JSON.parse(plain) as PlanCredential) : null;
      if (!c || typeof c.clientId !== 'string' || typeof c.subject !== 'string') return null;
      this.cache.set(id, c);
      return c;
    } catch {
      return null;
    }
  }

  private save(id: string, c: PlanCredential): void {
    this.cache.set(id, c);
    const data = this.deps.encrypt(JSON.stringify(c));
    // 暗号化できない（キーチェーンが使えない）なら書かない = 次に起動したらログインし直し
    if (!data) return;
    const file = this.file(id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ data: data.toString('base64') }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
}

/** ID トークンの kid が手元の公開鍵に無い（鍵が入れ替わったかもしれない） */
class MissingKeyError extends Error {}

class RejectedError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

function callbackPage(text: string): string {
  const esc = text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  return `<!doctype html><meta charset="utf-8"><title>gnosis-echo</title><body style="font-family:system-ui;display:grid;place-items:center;height:90vh;margin:0"><p>${esc}</p><script>setTimeout(()=>window.close(),800)</script></body>`;
}
