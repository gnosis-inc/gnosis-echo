/**
 * 接続（connections）= 参照が private なサービスの中身を読むための認証。
 *
 * 現実には、テスト対象のソースコードやドキュメントは private 運用が普通。
 * サービスごとの認証をここで一元管理する。方針:
 *
 * - トークンは **OS キーチェーン**（secrets と同じ基盤）。資産ファイル・設定ファイルには書かない
 * - GitHub は保存トークンが無くても、この PC の `gh` CLI のログインに自動で乗る
 *   （多くの開発機では追加設定ゼロで private が読める）。GitLab も `glab` CLI のログインに乗る（glab.ts）
 * - アプリに新しく入れた人では、本人が「使う」を選ぶまで gh・glab のログインに乗らない（service-cli.ts の cliLoginAllowed）
 * - git の clone/pull 自体は常にこの PC の git 設定（SSH 鍵 / credential helper）が
 *   最優先。トークンはそれで届かない場合の補助
 */
import { t } from './i18n';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { githubClientId, isGithubLoginToken } from './github-oauth';
import { googleAccessToken, googleLogin, googleOAuthConfig } from './google-oauth';
import { deleteInternalSecret, KeychainValueBroken, resolveInternalSecret, setInternalSecret } from './secrets';
import { findGlabHosts, glabHosts } from './glab';
import { cliLoginAllowed, findServiceCli } from './service-cli';

const execFileP = promisify(execFile);

export type ConnectionService = 'github' | 'gitlab' | 'notion' | 'gdrive';

/** キーチェーン上の予約名。テスト資産の valueFrom と衝突しないよう接頭辞を付ける。 */
export const CONNECTION_SECRET_NAMES: Record<ConnectionService, string> = {
  github: 'GNOSIS_ECHO_GITHUB_TOKEN',
  gitlab: 'GNOSIS_ECHO_GITLAB_TOKEN',
  notion: 'GNOSIS_ECHO_NOTION_TOKEN',
  gdrive: 'GNOSIS_ECHO_GDRIVE_SERVICE_ACCOUNT',
};

export const CONNECTION_LABELS: Record<ConnectionService, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  notion: 'Notion',
  gdrive: 'Google Drive',
};

export function setConnectionToken(service: ConnectionService, value: string): void {
  setInternalSecret(CONNECTION_SECRET_NAMES[service], value);
}

export function clearConnectionToken(service: ConnectionService): boolean {
  return deleteInternalSecret(CONNECTION_SECRET_NAMES[service]);
}

function keychainToken(service: ConnectionService): string | null {
  return resolveInternalSecret(CONNECTION_SECRET_NAMES[service])?.value ?? null;
}

/** gh CLI のトークン（ログイン済みなら）。無ければ null。 */
async function ghCliToken(): Promise<string | null> {
  const gh = findServiceCli('gh');
  if (!gh) return null;
  try {
    const { stdout } = await execFileP(gh, ['auth', 'token'], { timeout: 10_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** サービスのトークンを解決する。github は キーチェーン → gh CLI の順。 */
export async function connectionToken(service: ConnectionService): Promise<{
  token: string;
  via: 'keychain' | 'gh-cli' | 'env';
} | null> {
  const stored = resolveInternalSecret(CONNECTION_SECRET_NAMES[service]);
  if (stored) return { token: stored.value, via: stored.source === 'keyring' ? 'keychain' : 'env' };
  if (service === 'github' && cliLoginAllowed('github')) {
    const gh = await ghCliToken();
    if (gh) return { token: gh, via: 'gh-cli' };
  }
  return null;
}

export type ConnectionStatus = {
  service: ConnectionService;
  connected: boolean;
  /** glab-cli は、保存したトークンが無く glab のログインで届く GitLab（トークンはホストごとに glab.ts が読む） */
  via: 'keychain' | 'gh-cli' | 'glab-cli' | 'env' | null;
  /** この PC の gh・glab でログイン済みだが、まだ使うと選んでいない */
  cliLogin?: 'gh' | 'glab';
  /** キーチェーンに項目はあるが読めない（保存し直すか消す） */
  broken?: boolean;
  /** 未接続時に人が次に何をすればいいか。 */
  hint: string;
  /** gdrive だけ。Google でログイン（OAuth）とサービスアカウントの状態 */
  google?: { available: boolean; signedIn: boolean; email?: string; serviceAccount: boolean };
  /** github だけ。GitHub でログイン（OAuth）を使えるか・保存してあるのがそのトークンか */
  github?: { available: boolean; signedIn: boolean };
};

/** 状態を見るだけのときに glab を待つ上限（過ぎたら glab ごと止める）。届かない社内の GitLab があっても、接続の一覧を止めない */
const GLAB_STATUS_WAIT_MS = 5_000;

const hints = (): Record<ConnectionService, string> => ({
  github: githubClientId()
    ? t('「GitHub でログイン」を押す（CLI は connect login github）。gh CLI のログインや Personal Access Token（repo 読み取り）も使える')
    : t('gh CLI でログインする（gh auth login）か、Personal Access Token（repo 読み取り）を保存する。SSH 鍵で clone できる場合は接続不要'),
  gitlab: t('glab CLI でログインする（glab auth login。自前の GitLab もそのまま使える）か、Personal Access Token（read_repository / read_api）を保存する。SSH 鍵で clone できる場合は接続不要'),
  notion:
    t('notion.so/my-integrations で Internal Integration を作りトークンを保存する。読みたいページに Integration を招待（コネクト追加）しておく'),
  gdrive:
    googleOAuthConfig()
      ? t('「Google でログイン」を押す。CLI や自動実行では、サービスアカウントの JSON キーも使える')
      : t('GCP でサービスアカウントを作り JSON キーを保存する。読みたいフォルダをサービスアカウントのメールアドレスに共有しておく'),
});

export async function connectionStatus(service: ConnectionService): Promise<ConnectionStatus> {
  const login = service === 'gdrive' ? googleLogin() : null;
  const google = (serviceAccount: boolean) =>
    service === 'gdrive'
      ? { google: { available: googleOAuthConfig() !== null, signedIn: login !== null, email: login?.email, serviceAccount } }
      : {};
  const github = (signedIn: boolean) => (service === 'github' ? { github: { available: githubClientId() !== null, signedIn } } : {});
  let tok: Awaited<ReturnType<typeof connectionToken>>;
  try {
    tok = await connectionToken(service);
  } catch (e) {
    // 読めない 1 件で接続の一覧ごと落とさず、入れ直せるように理由を出す。ログインの状態はそのまま見せる
    if (e instanceof KeychainValueBroken) return { service, connected: false, via: null, broken: true, hint: e.message, ...google(false), ...github(false) };
    throw e;
  }
  const glab = service === 'gitlab' && !tok && (await glabHosts(undefined, GLAB_STATUS_WAIT_MS)).length > 0;
  const connected = tok !== null || login !== null || glab;
  const unused = async (): Promise<'gh' | 'glab' | null> => {
    if (connected) return null;
    if (service === 'github' && !cliLoginAllowed('github')) return (await ghCliToken()) ? 'gh' : null;
    if (service === 'gitlab' && !cliLoginAllowed('gitlab')) return (await findGlabHosts(undefined, GLAB_STATUS_WAIT_MS)).length > 0 ? 'glab' : null;
    return null;
  };
  const cliLogin = await unused();
  return {
    service,
    connected,
    ...(cliLogin ? { cliLogin } : {}),
    via: tok?.via ?? (login ? 'keychain' : glab ? 'glab-cli' : null),
    hint: hints()[service],
    ...google(tok !== null),
    ...github(tok?.via === 'keychain' && isGithubLoginToken(tok.token)),
  };
}

export async function allConnectionStatuses(): Promise<ConnectionStatus[]> {
  return Promise.all(
    (Object.keys(CONNECTION_SECRET_NAMES) as ConnectionService[]).map(connectionStatus),
  );
}

// ---- 接続テスト（実際に API を叩いて誰として繋がったかを返す）----

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  init?: RequestInit,
): Promise<Record<string, unknown>> {
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

/**
 * Google サービスアカウントの JSON キーからアクセストークンを得る（JWT Bearer フロー）。
 * 依存を足さないため Node の crypto で RS256 署名する。
 */
export async function gdriveAccessToken(saJson: string): Promise<string> {
  const { createSign } = await import('node:crypto');
  let sa: { client_email?: string; private_key?: string };
  try {
    sa = JSON.parse(saJson);
  } catch {
    throw new Error(t('サービスアカウントの JSON キーとして読めません'));
  }
  if (!sa.client_email || !sa.private_key) {
    throw new Error(t('JSON キーに client_email / private_key がありません'));
  }
  const b64url = (s: string | Buffer) =>
    Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/drive.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const jwt = `${header}.${claims}.${b64url(signer.sign(sa.private_key))}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
  });
  if (!res.ok) throw new Error(t('トークン取得に失敗: {status} {body}', { status: res.status, body: await res.text() }));
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) throw new Error(t('アクセストークンが返りませんでした'));
  return data.access_token;
}

let saAccess: { key: string; token: string; until: number } | null = null;

/** サービスアカウントのアクセストークン。鍵が無ければ null */
export async function driveServiceAccountToken(): Promise<string | null> {
  const tok = await connectionToken('gdrive');
  if (!tok) return null;
  // 1 時間有効。開くたびに取り直さないよう、少し手前まで使い回す
  if (saAccess?.key !== tok.token || saAccess.until < Date.now()) {
    saAccess = { key: tok.token, token: await gdriveAccessToken(tok.token), until: Date.now() + 50 * 60_000 };
  }
  return saAccess.token;
}

/** 接続テスト。成功なら「誰として繋がったか」を返し、失敗なら理由を throw する。 */
export async function testConnection(service: ConnectionService): Promise<string> {
  if (service === 'gdrive' && googleLogin()) {
    const access = await googleAccessToken();
    const about = await fetchJson('https://www.googleapis.com/drive/v3/about?fields=user', { Authorization: `Bearer ${access}` });
    const user = (about as { user?: { emailAddress?: string } }).user;
    return t('Google Drive に {user} としてログインしています', { user: user?.emailAddress ?? 'Google' });
  }
  const tok = await connectionToken(service);
  if (!tok && service === 'gitlab') {
    // glab のログインは、glab 自身がホストごとに API で確かめる
    const hosts = await glabHosts();
    if (hosts.length > 0) return t('glab CLI のログインで GitLab に接続できました（{hosts}）', { hosts: hosts.join(', ') });
  }
  if (!tok) throw new Error(t('未接続です。{hint}', { hint: hints()[service] }));
  switch (service) {
    case 'github': {
      const me = await fetchJson('https://api.github.com/user', {
        Authorization: `Bearer ${tok.token}`,
        'User-Agent': 'gnosis-echo',
      });
      return t('GitHub に {login} として接続できました（{via}）', { login: String(me.login), via: String(tok.via) });
    }
    case 'gitlab': {
      const me = await fetchJson('https://gitlab.com/api/v4/user', {
        'PRIVATE-TOKEN': tok.token,
      });
      return t('GitLab に {user} として接続できました', { user: String(me.username) });
    }
    case 'notion': {
      const me = await fetchJson('https://api.notion.com/v1/users/me', {
        Authorization: `Bearer ${tok.token}`,
        'Notion-Version': '2022-06-28',
      });
      const name = (me as { name?: string; bot?: { owner?: unknown } }).name ?? 'integration';
      return t('Notion に「{name}」として接続できました。読みたいページに Integration を招待するのを忘れずに', { name });
    }
    case 'gdrive': {
      const access = await gdriveAccessToken(tok.token);
      const about = await fetchJson('https://www.googleapis.com/drive/v3/about?fields=user', {
        Authorization: `Bearer ${access}`,
      });
      const user = (about as { user?: { emailAddress?: string } }).user;
      return t('Google Drive に {user} として接続できました。読みたいフォルダをこのアドレスに共有してください', { user: user?.emailAddress ?? t('サービスアカウント') });
    }
  }
}
