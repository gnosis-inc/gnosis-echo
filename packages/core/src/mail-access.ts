import { callApp, listRunningApps } from './app-control';

export type MailAccessRequest = { workspace: string; provider: 'google' | 'microsoft' };
export type MailProviderConfig = { clientId: string; clientSecret?: string; tenant?: string };
export type MailWorkspace = { id: string; name: string; role: string };
export type MailAuthorizer = (request: MailAccessRequest) => Promise<MailProviderConfig>;
/** echo のサーバー（本番）。環境変数 ECHO_SERVER_URL で差し替えられる（手元で動かすサーバー・dev・セルフホスト） */
export const DEFAULT_ECHO_SERVER = 'https://api.gnosis-echo.com';

/** Why paid mail cannot be used right now. The desktop shows each one as a state with its own next action. */
export type MailAccessReason = 'signin' | 'no_contract' | 'no_credits' | 'provider_unavailable' | 'not_member' | 'not_connected' | 'unreachable' | 'cancelled' | 'invalid';
export class MailAccessError extends Error {
  constructor(message: string, readonly reason: MailAccessReason) { super(message); }
}
export const mailAccessReason = (e: unknown): MailAccessReason =>
  e instanceof MailAccessError ? e.reason : e instanceof Error && /^Mail OAuth (consent was not granted|connection cancelled)/.test(e.message) ? 'cancelled' : 'invalid';

async function readBounded(res: Response, maxBytes = 65536): Promise<any> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new Error(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** URL and sign-in token come from trusted app/runner configuration, never project.yaml. */
async function requestServer(route: string, server: string, token: string | null, fetcher: typeof fetch, maxBytes = 65536): Promise<any> {
  if (!token) throw new MailAccessError('Sign in to echo to use paid mail', 'signin');
  let base: URL;
  try { base = new URL(server); } catch { throw new MailAccessError('Invalid echo server URL', 'invalid'); }
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) || base.username || base.password || base.search || base.hash) throw new MailAccessError('Invalid echo server URL', 'invalid');
  let res: Response;
  try { res = await fetcher(`${base.href.replace(/\/$/, '')}${route}`, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10000) }); }
  catch { throw new MailAccessError('Mail authorization server could not be reached', 'unreachable'); }
  if (!res.ok) {
    // Only the documented detail values are read; nothing else from the server reaches the message.
    const detail = res.status === 403 ? await readBounded(res).then((d) => d?.detail, () => undefined) : undefined;
    if (detail === 'provider_unavailable') throw new MailAccessError('This mail provider is not available yet', 'provider_unavailable');
    if (detail === 'no_contract') throw new MailAccessError('This workspace has no active subscription for paid mail', 'no_contract');
    if (detail === 'no_credits') throw new MailAccessError('This workspace is out of credits', 'no_credits');
    if (res.status === 403) throw new MailAccessError('Paid mail is unavailable: check the workspace subscription and provider availability', 'invalid');
    if (res.status === 401) throw new MailAccessError('Sign in to echo again', 'signin');
    if (res.status === 404) throw new MailAccessError('You are not a member of this workspace', 'not_member');
    throw new MailAccessError('Mail workspace could not be authorized', 'unreachable');
  }
  try { return await readBounded(res, maxBytes); }
  catch { throw new MailAccessError('Invalid mail authorization response', 'invalid'); }
}

export async function fetchMailAccess(request: MailAccessRequest, server: string, token: string | null, fetcher: typeof fetch = fetch): Promise<MailProviderConfig> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(request.workspace) || !['google', 'microsoft'].includes(request.provider)) throw new Error('Invalid mail workspace or provider');
  const data = await requestServer(`/v1/workspaces/${request.workspace}/mail/connectors/${request.provider}`, server, token, fetcher);
  if (!data || typeof data.clientId !== 'string' || !data.clientId.trim() || (data.clientSecret !== undefined && typeof data.clientSecret !== 'string') || (data.tenant !== undefined && typeof data.tenant !== 'string')) throw new Error('Invalid mail authorization response');
  return { clientId: data.clientId, clientSecret: data.clientSecret, tenant: data.tenant };
}

export async function fetchMailWorkspaces(server: string, token: string | null, fetcher: typeof fetch = fetch): Promise<MailWorkspace[]> {
  const data = await requestServer('/v1/workspaces', server, token, fetcher);
  if (!Array.isArray(data?.items) || data.items.some((w: MailWorkspace) => !w || typeof w.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(w.id) || typeof w.name !== 'string' || typeof w.role !== 'string')) throw new Error('Invalid workspace response');
  return data.items.map((w: MailWorkspace) => ({ id: w.id, name: w.name, role: w.role }));
}
/**
 * echo-mail（サーバーが配るテスト用の受信箱。protocol の機能 mail）。
 * 符号（アドレスの前半）は project.yaml に書かず、サインインしたワークスペースからサーバーに聞く。
 * 受け取る時も読む時もサーバーが契約を確かめる。契約が無ければ MailAccessError（no_contract）。
 */
export type EchoMailInbox = { address: string; code: string; domain: string; retentionDays: number; limits: { messages: number; bytes: number }; usage: { month: string; messages: number; bytes: number; dropped: number } };
/** サーバーが付けた id と受け取った時刻（送り手の Date ではない） */
export type EchoMailMessage = { id: string; to: string; from: string; subject: string; text: string; receivedAt: string };
export type EchoMailRequest = { what: 'inbox'; workspace: string } | { what: 'messages'; workspace: string; since: string; limit: number };
export type EchoMailResult = { what: 'inbox'; inbox: EchoMailInbox } | { what: 'messages'; items: EchoMailMessage[]; dropped: number };

const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const str = (v: unknown, max = 1 << 20) => typeof v === 'string' && v.length <= max;
const checkWorkspace = (w: string) => { if (!/^[A-Za-z0-9_-]{1,128}$/.test(w)) throw new Error('Invalid mail workspace'); };

export async function fetchEchoMail(request: EchoMailRequest, server: string, token: string | null, fetcher: typeof fetch = fetch): Promise<EchoMailResult> {
  checkWorkspace(request.workspace);
  try {
    return await fetchEchoMailFrom(request, server, token, fetcher);
  } catch (e) {
    // echo-mail を置いていないサーバーは道ごと無いので 404 になる。「所属していない」と言わず、申告を見て「準備中」にする
    if (e instanceof MailAccessError && e.reason === 'not_member' && !(await serverHasMail(server, fetcher))) throw new MailAccessError('echo-mail is not available on this server yet', 'provider_unavailable');
    throw e;
  }
}

/** サーバーが echo-mail（機能 mail）を申告しているか。確かめられなければ true（所属していない方を信じる） */
async function serverHasMail(server: string, fetcher: typeof fetch): Promise<boolean> {
  try {
    const res = await fetcher(`${server.replace(/\/$/, '')}/.well-known/gnosis-echo`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!res.ok) return true;
    const d = await readBounded(res);
    return !Array.isArray(d?.features) || d.features.includes('mail');
  } catch {
    return true;
  }
}

async function fetchEchoMailFrom(request: EchoMailRequest, server: string, token: string | null, fetcher: typeof fetch): Promise<EchoMailResult> {
  if (request.what === 'inbox') {
    const d = await requestServer(`/v1/workspaces/${request.workspace}/mail/inbox`, server, token, fetcher);
    const ok = d && typeof d.code === 'string' && /^[a-z0-9]{6,64}$/.test(d.code) && typeof d.domain === 'string' && /^[a-z0-9.-]{1,253}$/i.test(d.domain)
      && d.address === `${d.code}@${d.domain}` && count(d.retentionDays) && count(d.limits?.messages) && count(d.limits?.bytes)
      && typeof d.usage?.month === 'string' && count(d.usage?.messages) && count(d.usage?.bytes) && count(d.usage?.dropped);
    if (!ok) throw new MailAccessError('Invalid echo-mail inbox response', 'invalid');
    return { what: 'inbox', inbox: { address: d.address, code: d.code, domain: d.domain, retentionDays: d.retentionDays, limits: { messages: d.limits.messages, bytes: d.limits.bytes }, usage: { month: d.usage.month, messages: d.usage.messages, bytes: d.usage.bytes, dropped: d.usage.dropped } } };
  }
  if (!Number.isFinite(Date.parse(request.since)) || !Number.isInteger(request.limit) || request.limit < 1 || request.limit > 200) throw new Error('Invalid echo-mail read range');
  const d = await requestServer(`/v1/workspaces/${request.workspace}/mail/messages?since=${encodeURIComponent(request.since)}&limit=${request.limit}`, server, token, fetcher, 4 << 20);
  const good = (m: any) => m && typeof m.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(m.id) && str(m.to, 998) && str(m.from, 998) && str(m.subject, 998) && str(m.text) && Number.isFinite(Date.parse(m.receivedAt));
  if (!Array.isArray(d?.items) || d.items.length > request.limit || !d.items.every(good) || !count(d.dropped)) throw new MailAccessError('Invalid echo-mail messages response', 'invalid');
  return { what: 'messages', items: d.items.map((m: any) => ({ id: m.id, to: m.to, from: m.from, subject: m.subject, text: m.text, receivedAt: m.receivedAt })), dropped: d.dropped };
}

function selectedApp() {
  const apps = listRunningApps().filter((app) => !process.env.ECHO_MAIL_APP_PID || app.pid === Number(process.env.ECHO_MAIL_APP_PID));
  if (apps.length !== 1) throw new Error('Open and sign in to echo for paid mail; if multiple apps are open, select ECHO_MAIL_APP_PID');
  return apps[0];
}
let authorize: MailAuthorizer = async (request) => {
  if (process.env.ECHO_SERVER_TOKEN) return fetchMailAccess(request, process.env.ECHO_SERVER_URL || DEFAULT_ECHO_SERVER, process.env.ECHO_SERVER_TOKEN);
  const reply = await callApp(selectedApp(), { op: 'mail-access', ...request }, 12000);
  if (!reply.ok || reply.op !== 'mail-access') throw new Error('Mail workspace could not be authorized; check echo sign-in and subscription');
  // アプリ側で分かった理由（契約なし・サインイン・所属なし）は、そのまま同じ理由で返す
  if ('reason' in reply) throw new MailAccessError(reply.reason === 'no_contract' ? 'This workspace has no active subscription for paid mail' : `Mail workspace could not be authorized (${reply.reason})`, reply.reason);
  return reply.config;
};
let echoMail = async (request: EchoMailRequest): Promise<EchoMailResult> => {
  if (process.env.ECHO_SERVER_TOKEN) return fetchEchoMail(request, process.env.ECHO_SERVER_URL || DEFAULT_ECHO_SERVER, process.env.ECHO_SERVER_TOKEN);
  const reply = await callApp(selectedApp(), { op: 'echo-mail', request }, 20000);
  if (!reply.ok || reply.op !== 'echo-mail') throw new MailAccessError('echo-mail could not be read; open and sign in to echo', 'unreachable');
  // アプリ側で分かった理由（契約なし・サインイン）は、そのまま同じ理由で返す
  if ('reason' in reply) throw new MailAccessError(reply.reason === 'no_contract' ? 'This workspace has no active subscription for echo-mail' : reply.reason === 'no_credits' ? 'This workspace is out of credits' : 'echo-mail is unavailable', reply.reason);
  return reply.result;
};
let workspaces = async (): Promise<MailWorkspace[]> => {
  if (process.env.ECHO_SERVER_TOKEN) return fetchMailWorkspaces(process.env.ECHO_SERVER_URL || DEFAULT_ECHO_SERVER, process.env.ECHO_SERVER_TOKEN);
  const reply = await callApp(selectedApp(), { op: 'mail-workspaces' }, 12000);
  if (!reply.ok || reply.op !== 'mail-workspaces') throw new Error('Mail workspaces could not be listed; sign in to echo');
  return reply.items;
};
export const authorizeMailAccess: MailAuthorizer = (request) => authorize(request);
export const listMailWorkspaces = (): Promise<MailWorkspace[]> => workspaces();
export const readEchoMail = (request: EchoMailRequest): Promise<EchoMailResult> => echoMail(request);
/** echo-mail の受信箱（アドレス・保存日数・上限・今月の量）。無ければサーバーが作る */
export const echoMailInbox = async (workspace: string): Promise<EchoMailInbox> => {
  const r = await echoMail({ what: 'inbox', workspace });
  if (r.what !== 'inbox') throw new MailAccessError('Invalid echo-mail inbox response', 'invalid');
  return r.inbox;
};
export function setEchoMailReader(value: (request: EchoMailRequest) => Promise<EchoMailResult>): void { echoMail = value; }
/** Desktop installs authenticated handlers; child runners use its local control socket. */
export function setMailAuthorizer(value: MailAuthorizer): void { authorize = value; }
export function setMailWorkspaceLister(value: () => Promise<MailWorkspace[]>): void { workspaces = value; }
