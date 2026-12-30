import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { t } from '../i18n.ts';

/**
 * gnosis-echo そのものへのサインイン（対象サービスの「アカウント」とは別）。
 * 発行元は Clerk（OAuth 2.0 の public client + PKCE。client secret を持たない）。
 *
 * - 既定のブラウザで発行元の画面を開き、`gnosis-echo://auth/callback` のディープリンクで認可コードを受け取る
 *   （埋め込みの WebView では開かない・受信ポートを開かない）
 * - トークンは OS のキーチェーンで暗号化して userData/auth.json に置く。アクセストークンが切れたらリフレッシュする
 * - 発行元は OIDC の discovery で読むので、Clerk 以外（セルフホストの OIDC）にも差し替えられる
 * - 何人分でもサインインしておけて、そのうち 1 人が「使っているアカウント」。サーバーへの要求は全部その人のトークン（#1252）
 *
 * 設計: Notion「設計書 / サインインと課金の設計」3 章
 */

/** ディープリンクのスキーム（electron-builder の protocols と揃える） */
export const AUTH_SCHEME = 'gnosis-echo';
export const AUTH_REDIRECT_URI = `${AUTH_SCHEME}://auth/callback`;
const SCOPES = 'openid profile email offline_access';
/** サインインを始めてから戻ってくるまで待つ時間 */
const PENDING_MS = 10 * 60 * 1000;
/** 期限の少し前にリフレッシュする */
const EXPIRY_SKEW_MS = 60 * 1000;

export type AuthConfig = { issuer: string; clientId: string };

export type AuthUser = { id: string; name?: string; email?: string; picture?: string };

/** user = 使っているアカウント。accounts = サインインしてある全員（サインインした順） */
export type AuthStatus = { configured: boolean; signedIn: boolean; pending: boolean; user: AuthUser | null; accounts: AuthUser[] };

type Tokens = { accessToken: string; refreshToken?: string; idToken?: string; expiresAt: number };

/** issuer・clientId はトークンを出した発行元とクライアント。今の設定と違えば読まない（別の発行元へトークンを送らない） */
type Saved = Tokens & { user: AuthUser; issuer?: string; clientId?: string };

const issuerKey = (issuer: string) => issuer.trim().replace(/\/+$/, '');

/** auth.json の中身（暗号化する前）。前の版は Saved 1 人分をそのまま置いていた */
type Store = { v: 2; active: string | null; accounts: Saved[] };

const validSaved = (s: unknown): s is Saved => {
  const x = s as Partial<Saved> | null;
  return !!x && typeof x.accessToken === 'string' && !!x.user && typeof x.user.id === 'string';
};

type Discovery = { authorization_endpoint: string; token_endpoint: string; userinfo_endpoint?: string; revocation_endpoint?: string };

export type AuthDeps = {
  config: () => AuthConfig | null;
  /** userData/auth.json */
  file: string;
  /** OS のキーチェーンでの暗号化（Electron の safeStorage）。使えなければ保存しない */
  encrypt: (plain: string) => Buffer | null;
  decrypt: (data: Buffer) => string | null;
  /** 鍵を使えるようになったか（Electron の safeStorage は app の ready より前は必ず失敗する）。それまでは保存を読みに行かない */
  ready: () => boolean;
  openExternal: (url: string) => Promise<void>;
  fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>;
  onChange: (status: AuthStatus) => void;
  now?: () => number;
};

/** PKCE の code_verifier と S256 の code_challenge */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** 発行元の画面の URL。login = ブラウザに残っているサインインで戻らず、選び直させる（アカウントの追加） */
export function authorizeUrl(endpoint: string, p: { clientId: string; challenge: string; state: string; login?: boolean }): string {
  const u = new URL(endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', p.clientId);
  u.searchParams.set('redirect_uri', AUTH_REDIRECT_URI);
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('code_challenge', p.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', p.state);
  if (p.login) u.searchParams.set('prompt', 'login');
  return u.toString();
}

/** ディープリンクのうちサインインの戻りなら code・state・error を返す。ほかの URL は null */
export function parseCallback(url: string): { code?: string; state?: string; error?: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${AUTH_SCHEME}:` || `${u.host}${u.pathname}` !== 'auth/callback') return null;
  const get = (k: string) => u.searchParams.get(k) ?? undefined;
  const error = get('error');
  return { code: get('code'), state: get('state'), error: error ? (get('error_description') ?? error) : undefined };
}

/** トークン端点の応答を保存の形へ。access_token が無ければ throw */
export function tokensFrom(body: unknown, now: number, prev?: Tokens): Tokens {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.access_token !== 'string' || !b.access_token) throw new Error(t('サインインの応答にトークンがありません'));
  const expiresIn = typeof b.expires_in === 'number' ? b.expires_in : 3600;
  return {
    accessToken: b.access_token,
    // リフレッシュの応答に新しいリフレッシュトークンが無ければ前のを使い続ける
    refreshToken: typeof b.refresh_token === 'string' ? b.refresh_token : prev?.refreshToken,
    idToken: typeof b.id_token === 'string' ? b.id_token : prev?.idToken,
    expiresAt: now + expiresIn * 1000,
  };
}

/** userinfo（または ID トークンの中身）からユーザーを */
export function userFrom(claims: unknown): AuthUser | null {
  const c = (claims ?? {}) as Record<string, unknown>;
  if (typeof c.sub !== 'string' || !c.sub) return null;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const name = str(c.name) ?? ([str(c.given_name), str(c.family_name)].filter(Boolean).join(' ') || undefined) ?? str(c.preferred_username);
  return { id: c.sub, ...(name ? { name } : {}), ...(str(c.email) ? { email: str(c.email) } : {}), ...(str(c.picture) ? { picture: str(c.picture) } : {}) };
}

/** JWT の中身（署名は確かめない。確かめるのはサーバー） */
function jwtClaims(token: string | undefined): unknown {
  const part = token?.split('.')[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

export class AuthService {
  private store: Store = { v: 2, active: null, accounts: [] };
  private loaded = false;
  private pending: { state: string; verifier: string; config: AuthConfig; at: number } | null = null;
  private discovery = new Map<string, Promise<Discovery>>();
  /** アカウントごとのリフレッシュ（同じ人のリフレッシュを重ねない） */
  private refreshing = new Map<string, Promise<Saved | null>>();
  private expiry: ReturnType<typeof setTimeout> | null = null;

  private readonly deps: AuthDeps;

  constructor(deps: AuthDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  status(): AuthStatus {
    const s = this.load();
    return { configured: this.deps.config() !== null, signedIn: s !== null, pending: this.isPending(), user: s?.user ?? null, accounts: this.store.accounts.map((a) => a.user) };
  }

  private isPending(): boolean {
    return this.pending !== null && this.now() - this.pending.at < PENDING_MS;
  }

  private emit(): void {
    this.deps.onChange(this.status());
  }

  /**
   * サインインを始める（既定のブラウザで発行元の画面を開く）。戻りは handleCallback。
   * add = 別のアカウントを足す（発行元に選び直させる）。戻った人がもういれば、その人のトークンを新しくして使う
   */
  async signIn(opts: { add?: boolean } = {}): Promise<void> {
    const config = this.deps.config();
    if (!config) throw new Error(t('サインインの発行元が設定されていません'));
    const d = await this.discover(config.issuer);
    const { verifier, challenge } = pkcePair();
    const state = crypto.randomBytes(16).toString('base64url');
    this.setPending({ state, verifier, config, at: this.now() });
    const login = !!opts.add && this.store.accounts.length > 0;
    await this.deps.openExternal(authorizeUrl(d.authorization_endpoint, { clientId: config.clientId, challenge, state, login }));
  }

  /** 待ちを付け替えて知らせる。時間切れになったら外して知らせる（画面が「サインイン中」のまま残らない） */
  private setPending(p: AuthService['pending']): void {
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = null;
    this.pending = p;
    if (p) {
      this.expiry = setTimeout(() => this.pending === p && this.setPending(null), PENDING_MS);
      this.expiry.unref?.();
    }
    this.emit();
  }

  /** やめる（ブラウザで閉じた等。待ちを外すだけ） */
  cancel(): void {
    if (this.pending) this.setPending(null);
  }

  /**
   * ディープリンクを受け取った。サインインの戻りでなければ false。
   * state が合わない・待っていない戻りは捨てる（別のところから送られたコードを使わない）
   */
  async handleCallback(url: string): Promise<boolean> {
    const cb = parseCallback(url);
    if (!cb) return false;
    const p = this.pending;
    if (!p || !this.isPending() || !cb.state || cb.state !== p.state) {
      throw new Error(t('サインインの戻りが合いません。もう一度サインインしてください'));
    }
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = null;
    this.pending = null;
    try {
      if (cb.error) throw new Error(t('サインインできませんでした: {error}', { error: cb.error }));
      if (!cb.code) throw new Error(t('サインインの戻りにコードがありません'));
      const d = await this.discover(p.config.issuer);
      const body = await this.post(d.token_endpoint, {
        grant_type: 'authorization_code',
        code: cb.code,
        redirect_uri: AUTH_REDIRECT_URI,
        client_id: p.config.clientId,
        code_verifier: p.verifier,
      });
      const tokens = tokensFrom(body, this.now());
      const user = (await this.userInfo(d, tokens)) ?? userFrom(jwtClaims(tokens.idToken));
      if (!user) throw new Error(t('サインインしたユーザーを読めませんでした'));
      this.load();
      const next: Saved = { ...tokens, user, issuer: issuerKey(p.config.issuer), clientId: p.config.clientId };
      const accounts = this.store.accounts.some((a) => a.user.id === user.id) ? this.store.accounts.map((a) => (a.user.id === user.id ? next : a)) : [...this.store.accounts, next];
      this.save({ v: 2, active: user.id, accounts });
      return true;
    } finally {
      this.emit();
    }
  }

  /** 使うアカウントを替える。サインインしていない人なら throw */
  switchTo(id: string): AuthStatus {
    this.load();
    if (!this.store.accounts.some((a) => a.user.id === id)) throw new Error(t('そのアカウントはサインインしていません'));
    if (this.store.active !== id) {
      this.save({ ...this.store, active: id });
      this.emit();
    }
    return this.status();
  }

  /**
   * サインアウト（発行元にリフレッシュトークンの取り消しを頼み、手元の保存から外す）。
   * id を省くと使っているアカウント。使っている人を外したら、残りの先頭を使う
   */
  async signOut(id?: string): Promise<void> {
    this.load();
    const target = id ?? this.store.active;
    const s = this.store.accounts.find((a) => a.user.id === target);
    if (!s) return;
    const config = this.deps.config();
    this.drop(s.user.id, true);
    this.emit();
    if (!s?.refreshToken || !config) return;
    try {
      const d = await this.discover(config.issuer);
      if (d.revocation_endpoint) await this.post(d.revocation_endpoint, { token: s.refreshToken, token_type_hint: 'refresh_token', client_id: config.clientId });
    } catch {
      // 取り消しに失敗しても手元からは消えている
    }
  }

  /**
   * サーバーへの要求に付けるアクセストークン（id を省くと使っているアカウントの。切れていればリフレッシュ）。
   * サインインしていなければ null。id = この PC でサインインしているほかのアカウント（端末どうしの共有は共有を入れた人で続ける）
   */
  async accessToken(id?: string): Promise<string | null> {
    const active = this.load();
    const s = id === undefined ? active : (this.store.accounts.find((a) => a.user.id === id) ?? null);
    if (!s) return null;
    if (s.expiresAt - EXPIRY_SKEW_MS > this.now()) return s.accessToken;
    const uid = s.user.id;
    let p = this.refreshing.get(uid);
    if (!p) {
      p = this.refresh(s).finally(() => this.refreshing.delete(uid));
      this.refreshing.set(uid, p);
    }
    return (await p)?.accessToken ?? null;
  }

  /**
   * 一覧から外す。next = 使っている人を外したら残りの先頭を使う（人がサインアウトしたとき）。
   * false なら誰も使っていない状態にする（トークンが断られたとき。知らないうちに別の人として要求しない）
   */
  private drop(id: string, next: boolean): void {
    const accounts = this.store.accounts.filter((a) => a.user.id !== id);
    const active = this.store.active === id ? (next ? (accounts[0]?.user.id ?? null) : null) : this.store.active;
    this.save({ v: 2, active, accounts });
  }

  private async refresh(s: Saved): Promise<Saved | null> {
    const config = this.deps.config();
    if (!config || !s.refreshToken) {
      this.drop(s.user.id, false);
      this.emit();
      return null;
    }
    const d = await this.discover(config.issuer);
    let body: unknown;
    try {
      body = await this.post(d.token_endpoint, { grant_type: 'refresh_token', refresh_token: s.refreshToken, client_id: config.clientId });
    } catch (e) {
      // 発行元が断った（取り消された等）ならサインアウト。通信できないだけなら保存はそのまま
      if (e instanceof RejectedError) {
        this.drop(s.user.id, false);
        this.emit();
        return null;
      }
      throw e;
    }
    const next: Saved = { ...tokensFrom(body, this.now(), s), user: s.user, issuer: s.issuer, clientId: s.clientId };
    // リフレッシュの間にサインアウトされた人は戻さない
    if (!this.store.accounts.some((a) => a.user.id === s.user.id)) return null;
    this.save({ ...this.store, accounts: this.store.accounts.map((a) => (a.user.id === s.user.id ? next : a)) });
    return next;
  }

  private async userInfo(d: Discovery, t: Tokens): Promise<AuthUser | null> {
    if (!d.userinfo_endpoint) return null;
    try {
      const res = await this.deps.fetch(d.userinfo_endpoint, { headers: { authorization: `Bearer ${t.accessToken}`, accept: 'application/json' } });
      return res.ok ? userFrom(await res.json()) : null;
    } catch {
      return null;
    }
  }

  private discover(issuer: string): Promise<Discovery> {
    const base = issuer.replace(/\/+$/, '');
    let p = this.discovery.get(base);
    if (!p) {
      p = this.readDiscovery(base);
      p.catch(() => this.discovery.delete(base));
      this.discovery.set(base, p);
    }
    return p;
  }

  private async readDiscovery(base: string): Promise<Discovery> {
    // OIDC の場所を先に、無ければ OAuth の場所（Clerk はどちらも出す）
    for (const wk of ['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server']) {
      const res = await this.deps.fetch(`${base}${wk}`, { headers: { accept: 'application/json' } }).catch(() => null);
      if (!res?.ok) continue;
      const d = (await res.json()) as Partial<Discovery>;
      if (typeof d.authorization_endpoint === 'string' && typeof d.token_endpoint === 'string') return d as Discovery;
    }
    throw new Error(t('サインインの発行元に接続できませんでした'));
  }

  private async post(url: string, body: Record<string, string>): Promise<unknown> {
    const res = await this.deps.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let reason = text.slice(0, 200);
      try {
        const j = JSON.parse(text) as { error?: string; error_description?: string };
        reason = j.error_description ?? j.error ?? reason;
      } catch {
        // JSON でなければそのまま
      }
      if (res.status >= 400 && res.status < 500) throw new RejectedError(t('サインインの発行元が断りました（{detail}）', { detail: `${res.status}${reason ? `: ${reason}` : ''}` }));
      throw new Error(t('サインインの発行元に接続できませんでした（{status}）', { status: res.status }));
    }
    return res.json();
  }

  // ---- 保存（OS のキーチェーンで暗号化） ----

  /**
   * 使っているアカウント（いなければ null）。初回はファイルから読む。
   * 鍵を使える前に聞かれたら「いない」と答えるだけで、読んだことにしない（覚えると、その起動の間ずっとサインアウトに見える。#1615）
   */
  private load(): Saved | null {
    if (!this.loaded && this.deps.ready()) this.read();
    return this.store.accounts.find((a) => a.user.id === this.store.active) ?? null;
  }

  private read(): void {
    this.loaded = true;
    this.store = { v: 2, active: null, accounts: [] };
    try {
      if (!fs.existsSync(this.deps.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.deps.file, 'utf8')) as { data?: unknown };
      const plain = typeof raw.data === 'string' ? this.deps.decrypt(Buffer.from(raw.data, 'base64')) : null;
      const parsed = plain ? (JSON.parse(plain) as unknown) : null;
      // 前の版は 1 人分をそのまま置いていた。その人を使っているアカウントとして読む
      const old = validSaved(parsed) ? parsed : null;
      const list = old ? [old] : Array.isArray((parsed as Partial<Store> | null)?.accounts) ? (parsed as Store).accounts.filter(validSaved) : [];
      // 別の発行元・クライアント（開発の Clerk から本番へ替えた等）のトークンと、どこの物か分からない前の形式は、
      // 今の発行元へリフレッシュ・取り消しで送らずに手元から消す（その人は入り直しになる）
      const config = this.deps.config();
      const ok = list.filter((a) => config && a.issuer === issuerKey(config.issuer) && a.clientId === config.clientId);
      const unique = ok.filter((a, i) => ok.findIndex((b) => b.user.id === a.user.id) === i);
      const want = old ? old.user.id : (parsed as Store).active;
      const active = unique.some((a) => a.user.id === want) ? want : null;
      this.store = { v: 2, active, accounts: unique };
      if (unique.length !== list.length) this.save(this.store);
    } catch {
      this.store = { v: 2, active: null, accounts: [] };
    }
  }

  private save(store: Store): void {
    this.store = store;
    this.loaded = true;
    if (!store.accounts.length) {
      fs.rmSync(this.deps.file, { force: true });
      return;
    }
    const data = this.deps.encrypt(JSON.stringify(store));
    // 暗号化できない（キーチェーンが使えない）なら書かない = 次に起動したらサインインし直し
    if (!data) return;
    fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
    fs.writeFileSync(`${this.deps.file}.tmp`, JSON.stringify({ data: data.toString('base64') }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(`${this.deps.file}.tmp`, this.deps.file);
  }
}

/** 発行元が要求を断った（4xx）。リフレッシュでこれならサインアウトにする */
class RejectedError extends Error {}
