/**
 * 「GitHub でログイン」（OAuth のデバイスフロー）。
 *
 * - デバイスフローにするのは、client secret が要らないため（ブラウザから戻る方式は、GitHub では配るアプリに秘密を入れることになる）
 * - 得たトークンは、貼り付けた Personal Access Token と同じ場所（OS キーチェーン）に置く。使う側はどちらかを見分けない
 * - OAuth アプリのトークンは期限が無く、更新も要らない（アプリの Token expiration をオフにしているため）。1 年使わない・人が許可を外すと無効になる
 *
 * クライアントの管理は docs/github-oauth.md。
 */
import { t } from './i18n';

const DEVICE_CODE = 'https://github.com/login/device/code';
const TOKEN = 'https://github.com/login/oauth/access_token';
/** コードを入れる画面。応答の URL は使わず、いつもここを開く */
export const GITHUB_DEVICE_PAGE = 'https://github.com/login/device';
/** 非公開のリポジトリを読み、Issue・PR を書く */
const SCOPE = 'repo';
/** OAuth アプリが出すトークンの頭（Personal Access Token は ghp_ / github_pat_） */
const OAUTH_PREFIX = 'gho_';

/** gnosis の OAuth アプリの Client ID（公開してよい値）。空にすると、ログインの入口を出さない */
const BUILT_IN_CLIENT_ID = 'Ov23liVpeCCuW87Yzb7z';

export function githubClientId(): string | null {
  return process.env.ECHO_GITHUB_CLIENT_ID || BUILT_IN_CLIENT_ID || null;
}

export const isGithubLoginToken = (token: string): boolean => token.startsWith(OAUTH_PREFIX);

export class GithubAuthCancelled extends Error {}

type Reply = { device_code?: string; user_code?: string; expires_in?: number; interval?: number; access_token?: string; error?: string };

async function post(url: string, body: Record<string, string>, signal: AbortSignal): Promise<Reply> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  const json = (await res.json().catch(() => ({}))) as Reply;
  return res.ok || json.error ? json : { error: String(res.status) };
}

const failed = (error?: string) => new Error(t('GitHub にログインできませんでした: {error}', { error: error ?? '' }));

let pending: AbortController | null = null;

/** 待っているログインをやめる */
export function cancelGithubSignIn(): void {
  pending?.abort();
  pending = null;
}

const defaultWait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => (clearTimeout(timer), reject(new Error('aborted')));
    const timer = setTimeout(() => (signal.removeEventListener('abort', stop), resolve()), ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/**
 * コードをもらって show に渡し（人に見せて GITHUB_DEVICE_PAGE を開く）、許可されるまで待ってトークンを返す。保存は呼ぶ側。
 * やめたら GithubAuthCancelled
 */
export async function signInGithub(deps: {
  show: (code: string) => Promise<void> | void;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}): Promise<string> {
  const clientId = githubClientId();
  if (!clientId) throw new Error(t('GitHub でのログインは、この版では使えません'));
  cancelGithubSignIn();
  const mine = (pending = new AbortController());
  const wait = deps.wait ?? defaultWait;
  try {
    const start = await post(DEVICE_CODE, { client_id: clientId, scope: SCOPE }, mine.signal);
    if (!start.device_code || !start.user_code) throw failed(start.error);
    const until = Date.now() + (start.expires_in ?? 900) * 1000;
    let interval = start.interval ?? 5;
    await deps.show(start.user_code);
    while (Date.now() < until) {
      await wait(interval * 1000, mine.signal);
      let r: Reply;
      try {
        r = await post(TOKEN, { client_id: clientId, device_code: start.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, mine.signal);
      } catch (e) {
        // 通信が一度切れただけでは、人が許可している途中のログインを捨てない
        if (mine.signal.aborted) throw e;
        continue;
      }
      // やめた後に届いたトークンは使わない
      if (mine.signal.aborted) break;
      if (r.access_token) return r.access_token;
      if (r.error === 'authorization_pending') continue;
      if (r.error === 'slow_down') {
        interval = Math.max(interval + 5, r.interval ?? 0);
        continue;
      }
      if (r.error === 'access_denied') throw new GithubAuthCancelled(t('GitHub でのログインをやめました'));
      if (r.error === 'expired_token') break;
      throw failed(r.error);
    }
    if (mine.signal.aborted) throw new GithubAuthCancelled(t('GitHub でのログインをやめました'));
    throw new Error(t('GitHub のコードの期限が切れました。もう一度ログインしてください'));
  } catch (e) {
    if (mine.signal.aborted && !(e instanceof GithubAuthCancelled)) throw new GithubAuthCancelled(t('GitHub でのログインをやめました'));
    throw e;
  } finally {
    if (pending === mine) pending = null;
  }
}
