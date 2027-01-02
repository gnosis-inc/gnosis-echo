/**
 * この PC の glab（GitLab CLI）のログインを読む。GitHub が gh のログインに乗るのと同じく、
 * 自前ホストの GitLab も glab auth login 済みなら追加設定なしで届くようにする。
 *
 * - トークンは glab がログインしたホストにだけ付ける（URL やプロジェクトから来たホストには付けない）
 * - シェルや CI の GITLAB_TOKEN 等は読まない。glab に保存されたログインだけを使う
 * - CLI の出力もトークンも、ログやエラー文に出さない
 */
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cliLoginAllowed, findServiceCli } from './service-cli';

const run = promisify(execFile);

/** glab に渡す環境。保存されたログイン以外（環境変数のトークン・CI の値）を混ぜない */
export function glabEnv(input: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...input, NO_COLOR: '1' };
  for (const key of Object.keys(env)) {
    if (/^(GITLAB_|GLAB_|CI_|OAUTH_TOKEN$)/i.test(key) && !/^GLAB_CONFIG_DIR$/i.test(key)) delete env[key];
  }
  return env;
}

type Status = { hosts?: Array<{ host?: string; state?: string; api_protocol?: string; api_endpoint?: string }> };

/** `glab auth status --output json` の中で、HTTPS の API にログインできているホスト */
export function glabHostsFromStatus(status: Status): string[] {
  return (status.hosts ?? [])
    .filter((h) => typeof h.host === 'string' && h.state === 'success' && h.api_protocol === 'https' && h.api_endpoint === `https://${h.host}/api/v4/`)
    .map((h) => h.host!.toLowerCase());
}

/** `glab auth status --show-token` の出力からトークンを取り出す（無ければ空） */
export function glabTokenFromStatus(output: string): string {
  return /Token found[^\r\n]*: (\S+)/i.exec(output)?.[1] ?? '';
}

const glabRun = async (args: string[], timeout = 30_000) => {
  const glab = findServiceCli('glab');
  if (!glab) return null;
  const out = await run(glab, args, { cwd: os.homedir(), env: glabEnv(process.env), timeout, maxBuffer: 1_000_000 });
  return { stdout: String(out.stdout), stderr: String(out.stderr) };
};

/** JSON 非対応の glab。別ホストのログイン・API 設定を混ぜないよう見出しごとに判定する */
export function glabHostsFromText(output: string): string[] {
  const hosts: string[] = [];
  for (const block of output.split(/(?=^\S)/m)) {
    const [host, ...lines] = block.split(/\r?\n/);
    if (!host || !/^[\w.-]+(?::\d+)?$/.test(host)) continue;
    const checks = lines.map((line) => line.trim());
    if (checks.some((line) => line.startsWith(`✓ Logged in to ${host} as `)) &&
        checks.includes(`✓ API calls for ${host} are made over https protocol.`) &&
        checks.includes(`✓ REST API Endpoint: https://${host}/api/v4/`)) {
      hosts.push(host.toLowerCase());
    }
  }
  return hosts;
}

/** glab で HTTPS の API にログイン済みのホスト。glab が無い・読めない・timeout（ミリ秒）までに答えないとき、glab のログインを使わない設定のときは空 */
export async function glabHosts(host?: string, timeout?: number): Promise<string[]> {
  return cliLoginAllowed('gitlab') ? findGlabHosts(host, timeout) : [];
}

/** 使わない設定でも見る。「glab のログインを使う」を出すかを決めるときだけに使う */
export async function findGlabHosts(host?: string, timeout?: number): Promise<string[]> {
  const args = ['auth', 'status', ...(host ? ['--hostname', host] : ['--all'])];
  const status = async (json: boolean) => {
    try {
      return await glabRun(json ? [...args, '--output', 'json'] : args, timeout);
    } catch (error) {
      const result = error as { code?: number; stdout?: string; stderr?: string };
      if (json && /unknown flag: --output/i.test(result.stderr ?? '')) return null;
      // --all は 1 件でも認証に失敗すると終了コード 1。トークン取得前には単独で再確認する。
      if (host || result.code !== 1) throw error;
      return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    }
  };
  try {
    const json = await status(true);
    if (json) return glabHostsFromStatus(JSON.parse(json.stdout) as Status);
    const text = await status(false);
    return text ? glabHostsFromText(text.stdout + '\n' + text.stderr) : [];
  } catch {
    return [];
  }
}

/** glab に保存されたそのホストのトークン。ログインしていなければ null */
export async function glabToken(host: string): Promise<string | null> {
  if (!(await glabHosts(host)).includes(host.toLowerCase())) return null;
  try {
    const out = await glabRun(['auth', 'status', '--hostname', host, '--show-token']);
    return (out && glabTokenFromStatus(out.stdout + out.stderr)) || null;
  } catch {
    return null;
  }
}

/** glab に設定したそのホスト向けのプロキシ（http / https だけ）。無ければ null、読めなければ例外 */
export async function glabProxy(host: string): Promise<string | null> {
  const out = await glabRun(['config', 'get', 'proxy', '--host', host], 10_000);
  const configured = out?.stdout.trim() ?? '';
  if (!configured) return null;
  if (!['http:', 'https:'].includes(new URL(configured).protocol)) throw new Error('unsupported proxy');
  return configured;
}
