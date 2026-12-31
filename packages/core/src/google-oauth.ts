/**
 * Google ドライブへの「Google でログイン」と、ファイルを選ぶ流れ（OAuth、デスクトップアプリ種別・ループバック・PKCE）。
 *
 * - スコープは drive.file だけ（利用者がピッカーで選んだファイルしか読めない）
 * - ログインは既定のブラウザで行う。Google は組み込みの WebView での OAuth を断るため
 * - ファイルを選ぶのは、同じ認可の URL に trigger_onepick を付けたデスクトップ向けのピッカー。
 *   同意のあとに Google の画面でファイルを選ぶと、戻り（redirect_uri）に選んだファイルの id とコードが返る。
 *   コードを交換したアクセストークンは main の中に置き、選んだファイルを読むのにだけ使う（リフレッシュトークンは求めない・保存しない）
 * - リフレッシュトークンは接続と同じ OS キーチェーンに置く
 * - デスクトップ種別の client secret は秘密として扱われない（Google の前提）のでコードに置いてよい
 *
 * クライアントの管理は docs/google-oauth.md。
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { t } from './i18n';
import { deleteInternalSecret, resolveInternalSecret, setInternalSecret } from './secrets';

export const GDRIVE_OAUTH_SECRET = 'GNOSIS_ECHO_GDRIVE_OAUTH';
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const CALLBACK_PATH = '/oauth/callback';
/** ログインの戻りを待つ上限 */
const PENDING_MS = 10 * 60_000;
/** ファイルを選ぶ戻りを待つ上限（同意を読む・探す時間がある） */
const PICK_PENDING_MS = 30 * 60_000;

export type GoogleOAuthConfig = { clientId: string; clientSecret: string };

/**
 * gnosis の OAuth クライアント（docs/google-oauth.md）。公開して配る前提の値。
 * デスクトップ種別の secret は Google が秘密として扱わない。
 */
const BUILT_IN: GoogleOAuthConfig = {
  clientId: '843997489977-umtijt5n2kq6o3p9gk6uh1ivukektibe.apps.googleusercontent.com',
  clientSecret: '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', // gitleaks:allow
};

/** 使うクライアント。環境変数で差し替えられる。無ければ null（ログインの入口を出さない） */
export function googleOAuthConfig(): GoogleOAuthConfig | null {
  const env = process.env;
  const c: GoogleOAuthConfig = {
    clientId: env.ECHO_GOOGLE_CLIENT_ID || BUILT_IN.clientId,
    clientSecret: env.ECHO_GOOGLE_CLIENT_SECRET || BUILT_IN.clientSecret,
  };
  return c.clientId && c.clientSecret ? c : null;
}

export type GoogleLogin = { refreshToken: string; email?: string };

export type GoogleLoginStore = { read: () => string | null; write: (v: string) => void; remove: () => boolean };

const keychainStore: GoogleLoginStore = {
  read: () => resolveInternalSecret(GDRIVE_OAUTH_SECRET)?.value ?? null,
  write: (v) => setInternalSecret(GDRIVE_OAUTH_SECRET, v),
  remove: () => deleteInternalSecret(GDRIVE_OAUTH_SECRET),
};
let store = keychainStore;

/** 保存先を差し替える（テストが本物のキーチェーンに触らないように）。null で元に戻す */
export function useGoogleLoginStore(s: GoogleLoginStore | null): void {
  store = s ?? keychainStore;
  access = null;
  picked = null;
}

export function googleLogin(): GoogleLogin | null {
  const raw = store.read();
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<GoogleLogin>;
    return typeof v.refreshToken === 'string' && v.refreshToken ? { refreshToken: v.refreshToken, email: v.email } : null;
  } catch {
    return null;
  }
}

/** ログインの認可の URL。リフレッシュトークンを必ず受け取る */
export function googleAuthUrl(p: { clientId: string; redirectUri: string; state: string; challenge: string; loginHint?: string }): string {
  return authorizeUrl(p, { access_type: 'offline', prompt: 'consent' });
}

/**
 * ファイルを選ぶ認可の URL（デスクトップ向けのピッカー）。同意のあとに Google の画面でファイルを選び、戻りに picked_file_ids が付く。
 * prompt=consent と trigger_onepick は必須。access_type は付けない（毎回のコードからリフレッシュトークンを作らない）
 */
export function googlePickUrl(p: { clientId: string; redirectUri: string; state: string; challenge: string; loginHint?: string }): string {
  return authorizeUrl(p, { prompt: 'consent', trigger_onepick: 'true', allow_multiple: 'true' });
}

function authorizeUrl(p: { clientId: string; redirectUri: string; state: string; challenge: string; loginHint?: string }, extra: Record<string, string>): string {
  const u = new URL(AUTHORIZE);
  u.search = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    scope: GOOGLE_DRIVE_SCOPE,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    ...extra,
    ...(p.loginHint ? { login_hint: p.loginHint } : {}),
  }).toString();
  return u.toString();
}

async function postToken(body: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: string }> {
  const res = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok && !json.error) json.error = String(res.status);
  return json;
}

type Flow = { reject: (e: Error) => void; cancelled: boolean };
let pending: Flow | null = null;
let access: { refreshToken: string; token: string; until: number } | null = null;
/** 選ぶ流れで得たアクセストークン。そのとき選ばれたファイルを読むのにだけ使い、切れたら捨てる */
let picked: { token: string; until: number; ids: Set<string> } | null = null;

/** 人が Google の画面でやめた・echo がやめた。失敗ではないので、選ぶ流れでは「何も選ばれなかった」として扱う */
export class GoogleAuthCancelled extends Error {}

/** 待っているログイン・ファイルの選択をやめる */
export function cancelGoogleSignIn(): void {
  const p = pending;
  pending = null;
  if (!p) return;
  // 戻りを受けた後（トークンの交換中）でも、保存の前にこの印を見て止める
  p.cancelled = true;
  p.reject(new GoogleAuthCancelled(t('Google でのログインをやめました')));
}

type TokenBody = Awaited<ReturnType<typeof postToken>>;

/**
 * 認可の流れ 1 回分: 127.0.0.1 の受信口を開き、URL を開いてもらい、state の合う戻りのコードをトークンに交換して then に渡す。
 * 戻りに picked_file_ids があれば（ファイルを選ぶ流れ）それも渡す。やめたら GoogleAuthCancelled。
 * then が終わるまでこの流れが「待っているもの」のままなので、その間のやめる（ログアウト）は flow.cancelled で見える
 */
async function authorize<T>(
  deps: {
    url: (p: { clientId: string; redirectUri: string; state: string; challenge: string; loginHint?: string }) => string;
    /** URL を開く。cancel はこの流れだけをやめる（別の流れが始まっていれば何もしない） */
    open: (url: string, cancel: () => void) => Promise<void> | void;
    /** 戻りを受けたときに出す文（戻りを受けたタブ・ブラウザに見える） */
    page: (ok: boolean) => string;
    pendingMs: number;
  },
  then: (r: { body: TokenBody; pickedIds: string[]; flow: Flow }) => Promise<T>,
): Promise<T> {
  const config = googleOAuthConfig();
  if (!config) throw new Error(t('Google でのログインは、この版では使えません'));
  cancelGoogleSignIn();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('base64url');

  let server!: http.Server;
  const mine: Flow = { reject: (_e: Error) => {}, cancelled: false };
  const back = new Promise<{ code: string; pickedIds: string[] }>((resolve, reject) => {
    mine.reject = reject;
    pending = mine;
    server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.pathname !== CALLBACK_PATH) return void res.writeHead(404).end();
      // state が合わない戻りは捨てる（別のところから送られたコードを使わない）
      if (u.searchParams.get('state') !== state) return void res.writeHead(400).end();
      const c = u.searchParams.get('code');
      const error = u.searchParams.get('error');
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(`<!doctype html><meta charset="utf-8"><title>gnosis-echo</title><p>${deps.page(Boolean(c))}</p>`);
      if (c) resolve({ code: c, pickedIds: (u.searchParams.get('picked_file_ids') ?? '').split(',').map((v) => v.trim()).filter(Boolean) });
      else if (error === 'access_denied') reject(new GoogleAuthCancelled(t('Google でのログインがやめられました')));
      else reject(new Error(t('Google にログインできませんでした: {error}', { error: error ?? '' })));
    });
  });
  back.catch(() => {});
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const cancelMine = () => {
    if (pending === mine) cancelGoogleSignIn();
  };
  const timer = setTimeout(cancelMine, deps.pendingMs);
  timer.unref?.();
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK_PATH}`;
  try {
    await deps.open(deps.url({ clientId: config.clientId, redirectUri, state, challenge, loginHint: googleLogin()?.email }), cancelMine);
    const { code, pickedIds } = await back;
    const body = await postToken({
      grant_type: 'authorization_code',
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });
    return await then({ body, pickedIds, flow: mine });
  } finally {
    clearTimeout(timer);
    if (pending === mine) pending = null;
    server.close();
  }
}

/** 既定のブラウザで Google の画面を開き、127.0.0.1 の受信口で戻りを受けて保存する */
export async function signInGoogleDrive(deps: {
  openExternal: (url: string) => Promise<void> | void;
}): Promise<GoogleLogin> {
  return authorize(
    {
      url: googleAuthUrl,
      open: (url) => deps.openExternal(url),
      page: (ok) => (ok ? t('ログインしました。echo に戻ってください') : t('ログインできませんでした。echo に戻ってください')),
      pendingMs: PENDING_MS,
    },
    async ({ body, flow }) => {
      if (!body.refresh_token || !body.access_token) throw new Error(t('Google にログインできませんでした: {error}', { error: body.error ?? '' }));
      const login: GoogleLogin = { refreshToken: body.refresh_token, email: await emailOf(body.access_token) };
      if (flow.cancelled) {
        // やめたログインの権限は残さない
        await revoke(login.refreshToken);
        throw new GoogleAuthCancelled(t('Google でのログインをやめました'));
      }
      // 別のアカウントに替えたときだけ、古いアカウントの許可を取り消す。
      // 同じアカウントで取り消すと、許可ごと消えて新しいトークンまで使えなくなる
      const prev = googleLogin();
      store.write(JSON.stringify(login));
      if (prev && prev.refreshToken !== login.refreshToken && prev.email && login.email && prev.email !== login.email) await revoke(prev.refreshToken);
      access = { refreshToken: login.refreshToken, token: body.access_token, until: Date.now() + Math.max(0, (body.expires_in ?? 3600) - 60) * 1000 };
      return login;
    },
  );
}

/**
 * Google の画面でファイルを選んでもらう（デスクトップ向けのピッカー）。open で認可の URL を開く（echo のタブでも既定のブラウザでもよい。
 * cancel はこの流れだけをやめる: タブを閉じた・別のページへ移ったときに呼ぶ）。
 * 選んだファイルの id を返す（やめたら null、何も選ばずに同意だけしたら空）。得たアクセストークンは覚えておき、
 * その id を fetchDriveFile で読むときに先に使う。保存はしない（ログインの保存はそのまま）
 */
export async function pickGoogleDriveFiles(deps: { open: (url: string, cancel: () => void) => Promise<void> | void }): Promise<string[] | null> {
  try {
    return await authorize(
      {
        url: googlePickUrl,
        open: deps.open,
        page: (ok) => (ok ? t('ファイルを選びました。echo に戻ってください') : t('ファイルを選べませんでした。echo に戻ってください')),
        pendingMs: PICK_PENDING_MS,
      },
      async ({ body, pickedIds, flow }) => {
        if (!body.access_token) throw new Error(t('Google ドライブのファイルを選べませんでした: {error}', { error: body.error ?? '' }));
        if (flow.cancelled) return null;
        // この流れのリフレッシュトークンは使わない（access_type を付けないので普通は来ない。来ても保存しない）
        picked = { token: body.access_token, until: Date.now() + Math.max(0, (body.expires_in ?? 3600) - 60) * 1000, ids: new Set(pickedIds) };
        return pickedIds;
      },
    );
  } catch (e) {
    if (e instanceof GoogleAuthCancelled) return null;
    throw e;
  }
}

/** 選ぶ流れで得たトークンで読める id なら、そのトークン。それ以外・切れていれば null */
export function googlePickedToken(id: string): string | null {
  if (!picked || picked.until <= Date.now()) {
    picked = null;
    return null;
  }
  return picked.ids.has(id) ? picked.token : null;
}

async function emailOf(token: string): Promise<string | undefined> {
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user', { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  if (!res?.ok) return undefined;
  return ((await res.json()) as { user?: { emailAddress?: string } }).user?.emailAddress;
}

/** ログイン済みならアクセストークン（切れていれば更新）。未ログインなら null */
export async function googleAccessToken(): Promise<string | null> {
  const login = googleLogin();
  if (!login) return null;
  if (access?.refreshToken === login.refreshToken && access.until > Date.now()) return access.token;
  const config = googleOAuthConfig();
  if (!config) throw new Error(t('Google でのログインは、この版では使えません'));
  const body = await postToken({
    grant_type: 'refresh_token',
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: login.refreshToken,
  });
  if (!body.access_token) {
    // 取り消された・期限切れ。通信の失敗はここに来ない（fetch が throw する）
    if (body.error === 'invalid_grant') {
      // 更新の間に入り直していたら、新しいログインは消さない
      if (googleLogin()?.refreshToken === login.refreshToken) store.remove();
      if (access?.refreshToken === login.refreshToken) access = null;
      throw new Error(t('Google のログインが切れました。「設定 → Notion・Google Drive」でログインし直してください'));
    }
    throw new Error(t('Google のログインを更新できませんでした（{error}）', { error: body.error ?? '' }));
  }
  access = { refreshToken: login.refreshToken, token: body.access_token, until: Date.now() + Math.max(0, (body.expires_in ?? 3600) - 60) * 1000 };
  return access.token;
}

async function revoke(token: string): Promise<boolean> {
  const res = await fetch(REVOKE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }).toString(),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  return res?.ok ?? false;
}

/** ログアウト: 手元から消し、Google 側のトークンも取り消す。removed は保存があったか、revoked は取り消せたか */
export async function signOutGoogleDrive(): Promise<{ removed: boolean; revoked: boolean }> {
  cancelGoogleSignIn();
  const login = googleLogin();
  access = null;
  picked = null;
  const removed = store.remove();
  return { removed, revoked: login ? await revoke(login.refreshToken) : true };
}
