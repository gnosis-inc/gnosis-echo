import { authorizeMailAccess, type MailProviderConfig, type MailAccessRequest } from './mail-access';
/** Mail-only OAuth. No Drive tokens, project-supplied endpoints, or tokens in YAML. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readInternalSecretStrict, setInternalSecret, deleteInternalSecret } from './secrets';
import { withMailOAuthLock } from './mail-oauth-lock';
import type { Inbox } from './schema';
import { blockedSite } from './blocked-sites';

type Mailbox = Extract<Inbox, { kind: 'imap' | 'gmail' }>;
export type MailOAuthConfig = { clientId: string; clientSecret?: string; tenant?: string };
type Credential = MailOAuthConfig & { refreshToken: string };
type State = { generation: string; revision?: string; binding: string; origins?: string[]; credential?: Credential };
export type MailOAuthStore = { read(key: string): string | null; write(key: string, value: string): void; remove(key: string): unknown; atomic?<T>(key: string, fn: () => T): T };
const endpoints = (provider: string, tenant = 'common') => {
  if (!/^(common|organizations|consumers|[a-fA-F0-9-]{36})$/.test(tenant)) throw new Error('Invalid Microsoft tenant');
  return provider === 'google'
    ? { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/gmail.readonly' }
    : { authorize: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`, token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, scope: 'https://outlook.office.com/IMAP.AccessAsUser.All offline_access' };
};

function bindingOf(inbox: Mailbox): string {
  if (inbox.kind === 'gmail') return JSON.stringify(['google', 'gmail.readonly', inbox.user, inbox.label, inbox.workspace]);
  const host = inbox.oauth === 'microsoft' ? 'outlook.office365.com' : '';
  if (!host || inbox.host.toLowerCase() !== host || (inbox.port ?? 993) !== 993 || (inbox.tls && inbox.tls !== 'tls') || inbox.passwordFrom) throw new Error('OAuth requires the provider IMAP host, TLS on port 993, and no passwordFrom');
  return JSON.stringify([inbox.oauth, host, inbox.user, inbox.mailbox ?? 'INBOX', inbox.workspace]);
}

function connectionKey(inbox: Mailbox, projectRoot: string): string {
  if (!projectRoot) throw new Error('OAuth requires a project context');
  return `GNOSIS_ECHO_MAIL_${crypto.createHash('sha256').update(JSON.stringify([fs.realpathSync(projectRoot), inbox.id])).digest('hex')}`;
}

async function within<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Mail authorization timed out')), timeoutMs); })]); }
  finally { clearTimeout(timer!); }
}
const sameConfig = (a: MailOAuthConfig, b: MailOAuthConfig) => a.clientId === b.clientId && (a.clientSecret ?? '') === (b.clientSecret ?? '') && (a.tenant ?? 'common') === (b.tenant ?? 'common');

export class MailDestinationError extends Error {
  constructor(message: string, readonly code: 'invalid' | 'blocked') { super(message); }
}
/** The site a person allows to receive values taken from mail: an HTTP(S) URL reduced to its origin, never a blocked site (#252). */
export function mailDestination(value: string): string {
  let url: URL;
  try { url = new URL(String(value).trim()); } catch { throw new MailDestinationError('Invalid mail destination origin', 'invalid'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new MailDestinationError('Mail destination must be an HTTP(S) site', 'invalid');
  if (blockedSite(url.origin)) throw new MailDestinationError('Values from mail cannot be sent to this site', 'blocked');
  return url.origin;
}

/** Dependencies are injected for protocol tests; production endpoints remain fixed. */
export function createMailOAuth(store: MailOAuthStore, fetcher: typeof fetch = fetch, authorize: (request: MailAccessRequest) => Promise<MailProviderConfig | void> = authorizeMailAccess) {
  const cache = new Map<string, { generation: string; token: string; until: number }>();
  const atomic = <T>(key: string, fn: () => T): T => store.atomic ? store.atomic(key, fn) : fn();
  const state = (key: string): State | null => {
    const raw = store.read(key);
    if (!raw) return null;
    try { const s = JSON.parse(raw) as State; if (!s.generation || typeof s.binding !== 'string') throw new Error(); return s; }
    catch { throw new Error('Mail OAuth state cannot be read; reconnect'); }
  };
  const refreshing = new Map<string, Promise<string>>();
  const pending = new Map<string, AbortController>();
  async function token(provider: string, config: MailOAuthConfig, params: Record<string, string>, signal?: AbortSignal) {
    try {
      const ep = endpoints(provider, config.tenant);
      const res = await fetcher(ep.token, {
        method: 'POST', redirect: 'error', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: config.clientId, ...(config.clientSecret ? { client_secret: config.clientSecret } : {}), ...params }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
      });
      const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
      if (!res.ok || typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(data.expires_in) || Number(data.expires_in) <= 0) throw new Error();
      const required = ep.scope.split(' ')[0];
      if (data.scope && !data.scope.split(' ').includes(required)) throw new Error();
      return data;
    } catch { throw new Error('Mail OAuth token exchange failed; reconnect or check the mail app registration and consent'); }
  }
  function save(key: string, expected: State, config: MailOAuthConfig, result: Awaited<ReturnType<typeof token>>, refreshToken: string, reconnect = false, origins?: string[]) {
    atomic(key, () => {
      const live = state(key);
      if (live?.generation !== expected.generation || (!reconnect && live?.revision !== expected.revision)) throw new Error('Mail OAuth connection changed; reconnect');
      const next: State = { generation: reconnect ? crypto.randomUUID() : expected.generation, revision: crypto.randomUUID(), binding: expected.binding, origins: reconnect ? origins : expected.origins, credential: { ...config, refreshToken } };
      store.write(key, JSON.stringify(next));
      cache.set(key, { generation: next.generation, token: result.access_token!, until: Date.now() + Math.max(0, Number(result.expires_in) - 60) * 1000 });
    });
  }
  return {
    /**
     * One read for display. stale = a credential exists for this project and inbox id, but project.yaml now describes a
     * different mailbox (edited outside echo), or it was connected without an allowed site. A moved folder reads as none.
     */
    status(inbox: Mailbox, root: string): { status: 'connected' | 'stale' | 'none'; origins: string[] } {
      const key = connectionKey(inbox, root); const binding = bindingOf(inbox);
      return atomic(key, () => {
        const s = state(key);
        if (!s?.credential) return { status: 'none' as const, origins: [] };
        return s.binding === binding && s.origins?.length ? { status: 'connected' as const, origins: [...s.origins] } : { status: 'stale' as const, origins: [] };
      });
    },
    connected(inbox: Mailbox, root: string): boolean {
      const key = connectionKey(inbox, root); const binding = bindingOf(inbox);
      return atomic(key, () => { const s = state(key); return s?.binding === binding && Boolean(s.credential); });
    },
    allowedOrigins(inbox: Mailbox, root: string): string[] {
      const key = connectionKey(inbox, root); const binding = bindingOf(inbox);
      return atomic(key, () => {
        const s = state(key);
        if (!s?.credential || s.binding !== binding || !s.origins?.length) throw new Error('Reconnect mail with an explicitly allowed application origin');
        return [...s.origins];
      });
    },
    /** Stops waiting for consent in this process. An earlier connection with the same binding stays usable. */
    cancel(inbox: Mailbox, root: string): void {
      pending.get(connectionKey(inbox, root))?.abort();
    },
    disconnect(inbox: Mailbox, root: string): void {
      const key = connectionKey(inbox, root);
      pending.get(key)?.abort(); pending.delete(key); cache.delete(key);
      // Keep a secret-free tombstone so a different process cannot finish an older connect/refresh.
      atomic(key, () => store.write(key, JSON.stringify({ generation: crypto.randomUUID(), binding: '' })));
    },
    async connect(inbox: Mailbox, root: string, config: MailOAuthConfig, open: (url: string) => Promise<void> | void, timeoutMs = 600_000, allowedOrigins: string[] = []): Promise<void> {
      const key = connectionKey(inbox, root);
      const binding = bindingOf(inbox);
      const approved = await authorize({ workspace: inbox.workspace ?? '', provider: inbox.oauth! });
      if (approved) config = approved;
      const origins = [...new Set(allowedOrigins.map(mailDestination))];
      if (!config.clientId.trim()) throw new Error('A mail OAuth client ID is required');
      const ep = endpoints(inbox.oauth!, config.tenant);
      const expected: State = atomic(key, () => {
        const previous = state(key);
        const next: State = { generation: crypto.randomUUID(), binding, ...(previous?.binding === binding ? { credential: previous.credential, origins: previous.origins } : {}) };
        store.write(key, JSON.stringify(next));
        return next;
      });
      cache.delete(key);
      pending.get(key)?.abort();
      const flow = new AbortController(); pending.set(key, flow);
      const verifier = crypto.randomBytes(32).toString('base64url');
      const oauthState = crypto.randomBytes(32).toString('base64url');
      let accept!: (code: string) => void; let reject!: (e: Error) => void;
      const code = new Promise<string>((yes, no) => { accept = yes; reject = no; });
      code.catch(() => {});
      let consumed = false;
      const server = http.createServer((req, res) => {
        let url: URL;
        try { url = new URL(req.url ?? '/', 'http://localhost'); }
        catch { return void res.writeHead(400).end(); }
        if (req.method !== 'GET' || url.pathname !== '/mail/callback' || url.searchParams.get('state') !== oauthState || consumed) return void res.writeHead(400).end();
        consumed = true;
        const value = url.searchParams.get('code');
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end(value ? 'Return to echo to complete the mail connection.' : 'Mail connection was cancelled. Return to echo.');
        if (value) accept(value); else reject(new Error('Mail OAuth consent was not granted'));
      });
      const abort = () => reject(new Error('Mail OAuth connection cancelled or timed out'));
      flow.signal.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => flow.abort(), timeoutMs); timer.unref();
      try {
        await new Promise<void>((resolve, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', resolve); });
        const redirect = `http://${inbox.oauth === 'microsoft' ? 'localhost' : '127.0.0.1'}:${(server.address() as AddressInfo).port}/mail/callback`;
        const url = new URL(ep.authorize);
        url.search = new URLSearchParams({ client_id: config.clientId, response_type: 'code', redirect_uri: redirect, scope: ep.scope, state: oauthState,
          code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', login_hint: inbox.user,
          ...(inbox.oauth === 'google' ? { access_type: 'offline', prompt: 'consent' } : { prompt: 'select_account' }),
        }).toString();
        await open(url.toString());
        const result = await token(inbox.oauth!, config, { grant_type: 'authorization_code', code: await code, code_verifier: verifier, redirect_uri: redirect }, flow.signal);
        if (flow.signal.aborted || pending.get(key) !== flow) throw new Error('Mail OAuth connection cancelled');
        if (typeof result.refresh_token !== 'string' || !result.refresh_token) throw new Error('Mail OAuth did not grant offline access; reconnect and consent');
        save(key, expected, config, result, result.refresh_token, true, origins);
      } finally {
        clearTimeout(timer); flow.signal.removeEventListener('abort', abort);
        server.closeAllConnections(); server.close();
        if (pending.get(key) === flow) pending.delete(key);
      }
    },
    async accessToken(inbox: Mailbox, root: string, timeoutMs = 15_000): Promise<string> {
      const key = connectionKey(inbox, root);
      const binding = bindingOf(inbox);
      const started = Date.now();
      const approved = await within(authorize({ workspace: inbox.workspace ?? '', provider: inbox.oauth! }), timeoutMs);
      timeoutMs = Math.max(1, timeoutMs - (Date.now() - started));
      const current = atomic(key, () => state(key));
      if (!current?.credential || current.binding !== binding) throw new Error('Mail OAuth is not connected for this project and inbox; use inbox connect');
      if (approved && !sameConfig(current.credential, approved)) throw new Error('Mail provider registration changed; reconnect');
      const hit = cache.get(key);
      if (hit?.generation === current.generation && hit.until > Date.now()) return hit.token;
      const existing = refreshing.get(key);
      const bounded = async (work: Promise<string>) => {
        let timer: ReturnType<typeof setTimeout>;
        try { return await Promise.race([work, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Mail OAuth refresh timed out')), timeoutMs); })]); }
        finally { clearTimeout(timer!); }
      };
      if (existing) return bounded(existing);
      const work = (async () => {
        const config = current.credential!;
        if (!config.clientId || !config.refreshToken) throw new Error('Mail OAuth credential cannot be read; reconnect');
        const result = await token(inbox.oauth!, config, { grant_type: 'refresh_token', refresh_token: config.refreshToken });
        save(key, current, { clientId: config.clientId, clientSecret: config.clientSecret, tenant: config.tenant }, result, result.refresh_token || config.refreshToken);
        return result.access_token!;
      })();
      refreshing.set(key, work);
      void work.finally(() => refreshing.delete(key)).catch(() => {});
      return bounded(work);
    },
  };
}

export const mailOAuth = createMailOAuth({ read: readInternalSecretStrict, write: setInternalSecret, remove: deleteInternalSecret, atomic: withMailOAuthLock });
