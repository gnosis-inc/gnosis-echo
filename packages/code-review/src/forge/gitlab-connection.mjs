import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import { fetch, ProxyAgent } from 'undici';
import { reviewRemote } from '../shared.mjs';

export function savedGitlabEnv(input) {
  return Object.fromEntries(Object.entries({ ...input, NO_COLOR: '1' }).filter(([key]) =>
    !/^(GITLAB_|GLAB_|CI_|OAUTH_TOKEN$)/i.test(key) || /^GLAB_CONFIG_DIR$/i.test(key)));
}

export function parseRepository(remote) {
  const scp = /^[^/@\s]+@([^/:\s]+):(.+)$/.exec(remote);
  let url;
  try { url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : remote); } catch { throw new Error('remote の接続先を読み取れません'); }
  if (!['https:', 'ssh:'].includes(url.protocol) || url.password || (url.protocol === 'https:' && url.username) || url.search || url.hash || url.port) throw new Error('HTTPS または SSH の remote が必要です');
  const project = url.pathname.slice(1).replace(/\.git$/, '');
  if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(project) || project.split('/').some((p) => p === '.' || p === '..')) throw new Error('remote の project を読み取れません');
  return { host: url.hostname, project, provider: url.hostname === 'github.com' ? 'github' : 'gitlab' };
}

export function repositoryFor(root, ref, run = execFileSync) {
  const git = (...args) => run('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const remote = reviewRemote(root, run);
  const repo = { ...parseRepository(git('remote', 'get-url', remote)), remote };
  if (/^[1-9]\d*$/.test(ref)) return { ...repo, number: Number(ref) };
  let url;
  try { url = new URL(ref); } catch { throw new Error('番号または PR / MR の URL を指定してください'); }
  const suffix = repo.provider === 'github' ? '/pull/' : '/-/merge_requests/';
  const expected = `/${repo.project}${suffix}`;
  if (url.protocol !== 'https:' || url.host !== repo.host || url.username || url.password || url.search || url.hash || !url.pathname.startsWith(expected) || !/^[1-9]\d*$/.test(url.pathname.slice(expected.length))) throw new Error('PR / MR の接続先と project が remote と一致しません');
  return { ...repo, number: Number(url.pathname.slice(expected.length)) };
}

/** Never log raw glab output or transport errors, which can contain credentials. */
export async function connectGitlab(host, { run = promisify(execFile), request = fetch, makeProxy = (url) => new ProxyAgent(url), env = process.env } = {}) {
  const glab = (...args) => run('glab', args, { cwd: os.homedir(), env: savedGitlabEnv(env), encoding: 'utf8', timeout: 30_000, maxBuffer: 1_000_000 });
  let token, proxy;
  try {
    const status = JSON.parse((await glab('auth', 'status', '--hostname', host, '--output', 'json')).stdout);
    const auth = status.hosts?.find((h) => h.host === host && h.state === 'success');
    if (!auth || auth.api_protocol !== 'https' || auth.api_endpoint !== `https://${host}/api/v4/`) throw new Error();
    // glab writes human auth status to stderr on some versions. Capture both without exposing either.
    const output = await glab('auth', 'status', '--hostname', host, '--show-token');
    token = /Token found[^\r\n]*: (\S+)/i.exec(output.stdout + output.stderr)?.[1];
    if (!token) throw new Error();
    const configured = (await glab('config', 'get', 'proxy', '--host', host)).stdout.trim();
    if (configured) {
      if (!['http:', 'https:'].includes(new URL(configured).protocol)) throw new Error();
      proxy = makeProxy(configured);
    }
  } catch { throw new Error('この GitLab の HTTPS 接続を glab で確認してください'); }
  return {
    close: async () => proxy?.close(),
    request: async (method, route, body) => {
      try {
        const response = await request(`https://${host}/api/v4/${route}`, {
          method, headers: { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: 'error', dispatcher: proxy, signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) throw new Error();
        const text = await response.text();
        if (text.length > 8_000_000) throw new Error();
        return text ? JSON.parse(text) : null;
      } catch { throw new Error('GitLab の操作に失敗しました。接続先・認証・MR の状態を確認してください'); }
    },
  };
}
