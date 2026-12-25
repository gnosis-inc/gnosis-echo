import { spawn } from 'node:child_process';
import { t } from './i18n.ts';

/**
 * 長期のキーを持たずに Bedrock を呼ぶ。PC の gcloud のログインでサービスアカウントの身元証明（ID トークン）をもらい、
 * それで AWS のロールに入って、短い期限の権限を受け取る。
 *
 * 接続のキーの欄には、どのロールに入るかを書いた JSON（AwsRole）を入れる。JSON に秘密は無い。
 * Google のログインは echo に保存しない。証明と権限はメモリにだけ置き、決まった Google・AWS のホストにだけ送る。
 */
export type AwsRole = { type: 'google_aws_role'; service_account: string; role_arn: string; audience: string };
export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: Date };

/** キーの欄の値が、ロールの設定か（`{` で始まる。Bedrock の API キーは `{` で始まらない） */
export function isAwsRole(key: string): boolean {
  return key.trimStart().startsWith('{');
}

export function parseAwsRole(json: string): AwsRole {
  let k: Partial<Record<keyof AwsRole, unknown>> | null = null;
  try {
    k = JSON.parse(json) as Partial<Record<keyof AwsRole, unknown>> | null;
  } catch {
    // 下で知らせる
  }
  const ok = (v: unknown, re: RegExp) => typeof v === 'string' && re.test(v);
  if (
    k?.type !== 'google_aws_role' ||
    !ok(k.service_account, /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/) ||
    !ok(k.role_arn, /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/) ||
    !ok(k.audience, /^[\w:./-]{1,255}$/)
  ) {
    throw new Error(t('AWS のロールの設定の JSON を読めません。type・service_account・role_arn・audience を確かめてください'));
  }
  return { type: 'google_aws_role', service_account: String(k.service_account), role_arn: String(k.role_arn), audience: String(k.audience) };
}

const MARK = '__echo_gcloud__';
const GCLOUD_TIMEOUT_MS = 30_000;

/**
 * gcloud のログインのアクセストークン。Mac・Linux ではログインシェルで呼ぶ
 * （Finder から起動したアプリには gcloud の PATH も、会社のプロキシの環境変数も無いため）
 */
export function gcloudToken(): Promise<string> {
  const win = process.platform === 'win32';
  const command = 'gcloud auth print-access-token --quiet';
  return new Promise((resolve, reject) => {
    const child = win
      ? spawn(command, { shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: GCLOUD_TIMEOUT_MS })
      : spawn(process.env.SHELL || '/bin/sh', ['-ilc', `printf %s ${MARK}; ${command}`], { stdio: ['ignore', 'pipe', 'pipe'], timeout: GCLOUD_TIMEOUT_MS });
    let out = '';
    let err = '';
    child.stdout!.setEncoding('utf8').on('data', (s: string) => (out += s));
    child.stderr!.setEncoding('utf8').on('data', (s: string) => (err += s));
    child.on('error', () => reject(new Error(gcloudProblem(''))));
    child.on('close', (code) => {
      // シェルの設定が何か表示しても混ざらないよう、印より後ろの 1 行目だけを読む
      const token = (win ? out : (out.split(MARK).pop() ?? '')).trim().split(/\s/)[0];
      if (code === 0 && token) resolve(token);
      else reject(new Error(gcloudProblem(err)));
    });
  });
}

/** gcloud が失敗した理由を、次にすることが分かる文にする */
export function gcloudProblem(stderr: string): string {
  if (/gcloud auth login|reauth|refreshing your current auth tokens/i.test(stderr)) return t('Google のログインが切れています。ターミナルで gcloud auth login を実行してから、もう一度試してください');
  return t('gcloud を使えませんでした。Google Cloud CLI を入れて、ターミナルで gcloud auth login を実行してください');
}

type Deps = { fetch: typeof fetch; token?: () => Promise<string>; now?: () => number };

/** 切れる 5 分前に取り直す */
const EARLY_MS = 5 * 60_000;
const cache = new Map<string, { creds: Promise<AwsCredentials>; until: number }>();

/** ロールの権限。接続は呼ぶたびに作られるので、同じロールの権限は使い回す（同時に呼ばれても 1 回だけ取る） */
export async function awsRoleCredentials(role: AwsRole, region: string, deps: Deps): Promise<AwsCredentials> {
  const now = deps.now ?? Date.now;
  const key = [role.service_account, role.role_arn, role.audience, region].join('\n');
  const hit = cache.get(key);
  if (hit && hit.until > now()) return hit.creds;
  const entry = { creds: assume(role, region, deps), until: Infinity };
  cache.set(key, entry);
  try {
    const creds = await entry.creds;
    entry.until = creds.expiration.getTime() - EARLY_MS;
    return creds;
  } catch (e) {
    if (cache.get(key) === entry) cache.delete(key);
    throw e;
  }
}

async function assume(role: AwsRole, region: string, deps: Deps): Promise<AwsCredentials> {
  const access = await (deps.token ?? gcloudToken)();
  const google = await send(deps.fetch, `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${role.service_account}:generateIdToken`, {
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ audience: role.audience }),
  });
  const idToken = (google.json as { token?: unknown } | null)?.token;
  if (!google.ok || typeof idToken !== 'string') {
    throw new Error(t('Google がサービスアカウントの身元証明を出しませんでした（{status}）。gcloud のアカウントに権限があるか、使えるネットワークかを確かめてください: {raw}', { status: google.status, raw: reason(google.json) }));
  }
  const aws = await send(deps.fetch, `https://sts.${region}.amazonaws.com/`, {
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ Action: 'AssumeRoleWithWebIdentity', Version: '2011-06-15', RoleArn: role.role_arn, RoleSessionName: 'gnosis-echo', WebIdentityToken: idToken }).toString(),
  });
  const c = (aws.json as StsAnswer | null)?.AssumeRoleWithWebIdentityResponse?.AssumeRoleWithWebIdentityResult?.Credentials;
  if (!aws.ok || !c?.AccessKeyId || !c.SecretAccessKey || !c.SessionToken || !c.Expiration) {
    throw new Error(t('AWS のロールに入れませんでした（{status}）。ロールの設定を確かめてください: {raw}', { status: aws.status, raw: reason(aws.json) }));
  }
  // JSON の答えの期限は秒の数字
  const expiration = new Date(typeof c.Expiration === 'number' ? c.Expiration * 1000 : c.Expiration);
  return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken, expiration };
}

type StsAnswer = {
  AssumeRoleWithWebIdentityResponse?: { AssumeRoleWithWebIdentityResult?: { Credentials?: { AccessKeyId?: string; SecretAccessKey?: string; SessionToken?: string; Expiration?: number | string } } };
};

async function send(f: typeof fetch, url: string, init: { headers: Record<string, string>; body: string }): Promise<{ ok: boolean; status: number; json: unknown }> {
  const req = (): Promise<Response> => f(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000), ...init });
  // 会社のプロキシが接続を切ることがあるので、つながらなかったときだけ 1 回やり直す
  const res = await req().catch(req);
  return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
}

/** 断られた理由の文だけを取り出す（Google は error.message、AWS は Error.Message） */
function reason(json: unknown): string {
  const j = json as { error?: { message?: string }; Error?: { Message?: string } } | null;
  return (j?.error?.message ?? j?.Error?.Message ?? '').slice(0, 300);
}
