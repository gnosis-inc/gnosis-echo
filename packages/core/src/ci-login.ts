import { blockedSite } from './blocked-sites';
import { t } from './i18n';
import { toOrigin } from './secrets';

/**
 * CI でのログイン（#1073）。人がアプリで保存したログインの無い環境で、環境変数だけでアカウントとしてログインする。
 *
 * - アカウントの値は `GNOSIS_ECHO_ACCOUNT_<アカウント>_USERNAME` / `_PASSWORD` / `_TOTP` / `_ORIGIN`。
 *   `GNOSIS_ECHO_` で始まるので、テストの valueFrom からは引けない（予約名。secrets.ts）
 * - 値を入れてよいページは `_ORIGIN` に書いたものだけ。無ければどこにも入れない（テストの秘密と同じ決まり。
 *   project.yaml は受け取ったものでもありうるので baseUrl を既定にしない）
 * - Clerk（`--clerk`）: CLI が Testing Token を 1 回もらい、ランナーへ GNOSIS_ECHO_CLERK で渡す。ランナーは Frontend API への
 *   通信に Testing Token を付け、アカウントのブラウザを開いたらその場で sign-in ticket でサインインする（@clerk/testing と同じ）
 */

const ACCOUNT_PREFIX = 'GNOSIS_ECHO_ACCOUNT_';
/** CLI → ランナーの Clerk の設定（JSON の ClerkTesting）。echo の内部の名前で、付けるのは CLI の --clerk だけ */
export const CLERK_ENV = 'GNOSIS_ECHO_CLERK';
export const CLERK_TESTING_TOKEN_PARAM = '__clerk_testing_token';
const CLERK_API = 'https://api.clerk.com';

type Env = Record<string, string | undefined>;

/** アカウントの id → 環境変数の名前の部分（大文字、英数字以外は _） */
export function accountEnvKey(accountId: string): string {
  return accountId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

export const accountEnvName = (accountId: string, field: 'USERNAME' | 'PASSWORD' | 'TOTP' | 'ORIGIN' | 'LOGIN_URL' | 'COOKIES'): string =>
  `${ACCOUNT_PREFIX}${accountEnvKey(accountId)}_${field}`;

/** 環境変数で渡したアカウントの値。origins = 値を入れてよいページ（空なら入れない） */
/** loginUrl = ログイン画面の場所（_LOGIN_URL。https://… か / で始まるパス。トップが公開のページのサービス用） */
/** cookies = ログインの前に入れる Cookie（_COOKIES。`名前=値; 名前=値`。端末やテナントを Cookie で覚えるサービス用。origins のページにだけ入れる） */
export type EnvLogin = { username?: string; password?: string; totp?: string; loginUrl?: string; cookies?: EnvCookie[]; origins: string[] };
export type EnvCookie = { name: string; value: string };

/** `名前=値; 名前=値` を読む。名前に使えない文字・= の無いものは捨てる（値は ; と改行を含めない） */
export function parseEnvCookies(text: string | undefined): EnvCookie[] {
  const out: EnvCookie[] = [];
  for (const part of (text ?? '').split(/[;\n]/)) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !out.some((c) => c.name === name)) out.push({ name, value });
  }
  return out;
}

export function envLoginFor(accountId: string, env: Env = process.env): EnvLogin | null {
  const get = (f: 'USERNAME' | 'PASSWORD' | 'TOTP' | 'ORIGIN' | 'LOGIN_URL' | 'COOKIES') => env[accountEnvName(accountId, f)]?.trim() || undefined;
  const username = get('USERNAME');
  // パスワードは前後の空白も値のうち（削ると通らない）
  const password = env[accountEnvName(accountId, 'PASSWORD')] || undefined;
  const totp = get('TOTP');
  const rawLogin = get('LOGIN_URL');
  const loginUrl = rawLogin && (/^\/(?!\/)/.test(rawLogin) || /^https?:\/\//i.test(rawLogin)) ? rawLogin : undefined;
  if (!username && !password) return null;
  const origins: string[] = [];
  for (const x of (get('ORIGIN') ?? '').split(/[\s,]+/)) {
    const o = x ? toOrigin(x) : null;
    if (o && /^https?:/.test(o) && !origins.includes(o)) origins.push(o);
  }
  const cookies = parseEnvCookies(get('COOKIES'));
  return { ...(username ? { username } : {}), ...(password ? { password } : {}), ...(totp ? { totp } : {}), ...(loginUrl ? { loginUrl } : {}), ...(cookies.length ? { cookies } : {}), origins };
}

// ---- Clerk ----

/**
 * ランナーに渡す Clerk の設定。fapi = Frontend API のホスト（xxx.clerk.accounts.dev など）。
 * signIn: false = Testing Token だけ付けて、その場でのサインインはしない（run --no-login）
 */
export type ClerkTesting = { fapi: string; token: string; apiUrl?: string; signIn?: false };

/** 開かせないサイト（金融機関など。blocked-sites）には Clerk の口でも送らない */
function refuseBlocked(url: string, what: string): void {
  const site = blockedSite(url);
  if (site) throw new Error(t('{what} が開かせないサイトです（{site}）', { what, site: site.name }));
}

/** publishable key（pk_test_<base64("ホスト$")>）から Frontend API のホストを読む */
export function clerkFrontendApi(publishableKey: string): string | null {
  const m = /^pk_(test|live)_(.+)$/.exec(publishableKey.trim());
  if (!m) return null;
  let text: string;
  try {
    text = Buffer.from(m[2], 'base64').toString('utf8');
  } catch {
    return null;
  }
  if (!text.endsWith('$')) return null;
  const host = text.slice(0, -1);
  return /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? host.toLowerCase() : null;
}

/** よく使われる名前の publishable key（@clerk/testing と同じ並び） */
export function clerkPublishableKey(env: Env = process.env): string | undefined {
  for (const k of ['CLERK_PUBLISHABLE_KEY', 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'VITE_CLERK_PUBLISHABLE_KEY', 'REACT_APP_CLERK_PUBLISHABLE_KEY', 'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY']) {
    const v = env[k]?.trim();
    if (v) return v;
  }
  return undefined;
}

const apiOf = (env: Env) => (env.CLERK_API_URL?.trim() || CLERK_API).replace(/\/+$/, '');

async function clerkApi<T>(secretKey: string, apiUrl: string, pathname: string, init: { method: 'GET' | 'POST'; body?: unknown }, fetcher: typeof fetch): Promise<T> {
  // 混み合い（429・5xx）は少し待って試し直す。秘密の鍵は送り先（Backend API）にだけ渡し、エラーにも出さない
  for (let attempt = 0; ; attempt++) {
    // 転送はたどらない（転送先が開かせないサイトでも届いてしまう。Backend API は転送しない）
    const res = await fetcher(apiUrl + pathname, {
      redirect: 'error',
      method: init.method,
      headers: { Authorization: `Bearer ${secretKey}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
    if (res.ok) return (await res.json()) as T;
    if (attempt < 3 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      continue;
    }
    const body = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(t('Clerk の Backend API が {status} を返しました（{path}）: {body}', { status: res.status, path: pathname.split('?')[0], body }));
  }
}

/**
 * CI の環境変数から Clerk の Testing Token の設定を作る（CLI の --clerk）。
 * CLERK_TESTING_TOKEN があればそれを使い、無ければ CLERK_SECRET_KEY で Backend API からもらう。
 * Frontend API は CLERK_FAPI か publishable key から
 */
export async function prepareClerkTesting(env: Env = process.env, fetcher: typeof fetch = fetch): Promise<ClerkTesting> {
  const pk = clerkPublishableKey(env);
  const fapi = (env.CLERK_FAPI?.trim() || (pk ? clerkFrontendApi(pk) : null))?.toLowerCase();
  if (!fapi) throw new Error(t('Clerk の publishable key がありません（CLERK_PUBLISHABLE_KEY か CLERK_FAPI を渡す）'));
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(fapi)) throw new Error(t('Clerk の Frontend API の場所が読めません（{fapi}）', { fapi }));
  refuseBlocked(`https://${fapi}/`, 'CLERK_FAPI');
  const apiUrl = apiOf(env);
  refuseBlocked(apiUrl, 'CLERK_API_URL');
  let token = env.CLERK_TESTING_TOKEN?.trim();
  if (!token) {
    const secret = env.CLERK_SECRET_KEY?.trim();
    if (!secret) throw new Error(t('Clerk の秘密の鍵がありません（CLERK_SECRET_KEY か CLERK_TESTING_TOKEN を渡す）'));
    token = (await clerkApi<{ token?: string }>(secret, apiUrl, '/v1/testing_tokens', { method: 'POST' }, fetcher)).token;
    if (!token) throw new Error(t('Clerk の Testing Token をもらえませんでした'));
  }
  return { fapi, token, ...(apiUrl !== CLERK_API ? { apiUrl } : {}) };
}

/** ランナーの側: CLI が渡した Clerk の設定。無い・壊れていれば null（--clerk を付けていない） */
export function clerkTestingFromEnv(env: Env = process.env): ClerkTesting | null {
  const raw = env[CLERK_ENV];
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ClerkTesting>;
    return typeof v.fapi === 'string' && v.fapi && typeof v.token === 'string' && v.token
      ? { fapi: v.fapi, token: v.token, ...(typeof v.apiUrl === 'string' ? { apiUrl: v.apiUrl } : {}), ...(v.signIn === false ? { signIn: false as const } : {}) }
      : null;
  } catch {
    return null;
  }
}

/** Testing Token を付ける通信か（Frontend API の https://<fapi>/v1/...） */
export function isClerkFapiRequest(url: string, fapi: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host.toLowerCase() === fapi.toLowerCase() && u.pathname.startsWith('/v1/');
  } catch {
    return false;
  }
}

export function withTestingToken(url: string, token: string): string {
  const u = new URL(url);
  u.searchParams.set(CLERK_TESTING_TOKEN_PARAM, token);
  return u.toString();
}

/** Frontend API の返事の captcha_bypass を true にする（Bot 対策の画面を出させない）。変えたら true */
export function bypassCaptcha(json: unknown): boolean {
  let changed = false;
  if (json && typeof json === 'object') {
    for (const k of ['response', 'client'] as const) {
      const v = (json as Record<string, unknown>)[k];
      if (v && typeof v === 'object' && (v as Record<string, unknown>).captcha_bypass === false) {
        (v as Record<string, unknown>).captcha_bypass = true;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * メールアドレスのユーザーの sign-in ticket を作る（5 分で切れる）。秘密の鍵は CI の CLERK_SECRET_KEY。
 * ticket はそのユーザーとしてサインインできる値なので、渡すのは呼ぶ側が origin を確かめたページだけ
 */
export async function clerkSignInTicket(email: string, env: Env = process.env, fetcher: typeof fetch = fetch, apiUrl = apiOf(env)): Promise<string> {
  const secret = env.CLERK_SECRET_KEY?.trim();
  if (!secret) throw new Error(t('Clerk の秘密の鍵がありません（CLERK_SECRET_KEY を渡す）'));
  refuseBlocked(apiUrl, 'CLERK_API_URL');
  const users = await clerkApi<Array<{ id?: string }> | { data?: Array<{ id?: string }> }>(secret, apiUrl, `/v1/users?email_address=${encodeURIComponent(email)}&limit=2`, { method: 'GET' }, fetcher);
  const list = Array.isArray(users) ? users : (users.data ?? []);
  const id = list[0]?.id;
  if (!id) throw new Error(t('Clerk にこのメールアドレスのユーザーがいません'));
  const made = await clerkApi<{ token?: string }>(secret, apiUrl, '/v1/sign_in_tokens', { method: 'POST', body: { user_id: id, expires_in_seconds: 300 } }, fetcher);
  if (!made.token) throw new Error(t('Clerk の sign-in ticket を作れませんでした'));
  return made.token;
}
