import { t, tc } from './i18n';
import { ImapFlow } from 'imapflow';
import PostalMime from 'postal-mime';
import { imapOrigin, resolveSecretFor, toOrigin } from './secrets';
import { mailOAuth } from './mail-oauth';
import { MailAccessError, readEchoMail, type EchoMailMessage, type MailAccessReason } from './mail-access';

/** echo-mail を一度に読む頁の上限（200 通 × 10。サーバーの月の上限より多い） */
const ECHO_MAIL_PAGES = 10;
import { echoMailGrants } from './echo-mail-grant';
import { blockedSite } from './blocked-sites';
import { isIP } from 'node:net';
import type { Inbox, Take, UrlTake } from './schema';

/**
 * 受信口（project.yaml の inboxes）を読む。expectMessage が「テストが始まった後に届いた、条件に合うもの」を待つのと、
 * AI の道具 inbox_read が最近のものを見るのに使う。
 * - mailpit: 開発・検証環境の Mailpit の API（認証なしか、user ＋ passwordFrom の Basic）
 * - imap: 普通のメールボックス。パスワードはシークレット（passwordFrom）から。Microsoft 365 は oauth: microsoft（有料）
 * - gmail: Gmail API（oauth: google、有料）。トークンは mail-oauth.ts が OS の秘密の置き場から出す
 * - echo-mail: echo のサーバーが配るテスト用の受信箱（有料）。アプリのサインインでサーバーに聞く。秘密は持たない
 * - slack: チャンネルの履歴。ボットのトークンはシークレット（tokenFrom）から
 * パスワード・トークンの値はここでしか触らず、ログ・エラー文・証跡に出さない。
 * 送り先（メールサーバー・Slack の API）は秘密の「使えるページ」にあるものだけ。project.yaml は受け取ったものなので、
 * host を自分のサーバーにして手元の秘密を送らせることができないようにする。
 */

/** Slack の API の場所（テストでは偽物に向ける） */
const SLACK_API = process.env.GNOSIS_ECHO_SLACK_API ?? 'https://slack.com/api';

export type InboxMessage = { from: string; to: string; subject: string; at: Date; text: string };

export type InboxReadOptions = { timeoutMs?: number; projectRoot?: string };

export type MessageQuery = { to?: string; from?: string; subject?: string; contains?: string };

/** 受信口が秘密を送る先。秘密の使えるページにこれがあるときだけ送る */
export function inboxDestination(inbox: Inbox): string | null {
  if (inbox.kind === 'mailpit' && inbox.passwordFrom) return toOrigin(inbox.url);
  if (inbox.kind === 'imap') return imapOrigin(inbox.host, inbox.port);
  if (inbox.kind === 'slack') return toOrigin(SLACK_API);
  return null;
}

const secretOf = (name: string, what: string, destination: string | null): string => {
  if (!destination) throw new Error(t('{what}の送り先が読めません', { what }));
  const s = resolveSecretFor(name, destination);
  if (!s) throw new Error(t('{what}のシークレット「{name}」が登録されていません（右タブ「テストの材料」で値を入れてください）', { what, name }));
  return s.value;
};

/** HTML のメールを文字に（リンクは「文字 URL」の形で残す。取り出しでリンクを拾えるように） */
export function mailHtmlText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, body: string) => `${body} ${href}`)
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => { const code = Number(n); return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD'; })
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const addr = (a: { address?: string; name?: string } | undefined): string => (a ? (a.name ? `${a.name} <${a.address ?? ''}>` : (a.address ?? '')) : '');

async function inboxJSON(response: Response): Promise<unknown> {
  try {
    const reader = response.body?.getReader();
    if (!reader) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 4 * 1024 * 1024) { await reader.cancel(); throw new Error(); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw new Error('Inbox returned an invalid or oversized response'); }
}

async function readMailpit(inbox: Extract<Inbox, { kind: 'mailpit' }>, since: Date, limit: number, options: InboxReadOptions = {}): Promise<InboxMessage[]> {
  const base = inbox.url.replace(/\/+$/, '');
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid Mailpit URL');
  const headers: Record<string, string> = {};
  if (inbox.passwordFrom) {
    if (url.protocol !== 'https:' && !isLoopback(url.hostname)) throw new Error('Mailpit authentication requires HTTPS (HTTP is allowed only on loopback)');
    const pass = secretOf(inbox.passwordFrom, 'Mailpit', inboxDestination(inbox));
    headers.Authorization = `Basic ${Buffer.from(`${inbox.user}:${pass}`).toString('base64')}`;
  }
  const request: RequestInit = { headers, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? 15_000) };
  const requestURL = (suffix: string) => {
    const target = `${base}${suffix}`;
    if (blockedSite(target)) throw new Error('This inbox destination is blocked');
    return target;
  };
  const list = await fetch(requestURL(`/api/v1/messages?limit=${limit}`), request);
  if (!list.ok) throw new Error(t('Mailpit（{base}）が {status} を返しました', { base, status: list.status }));
  const body = (await inboxJSON(list)) as { messages?: Array<{ ID: string; From?: { Address?: string; Name?: string }; To?: Array<{ Address?: string; Name?: string }>; Subject?: string; Created: string }> };
  if (!body || !Array.isArray(body.messages) || body.messages.some((m) => !m || typeof m.ID !== 'string' || typeof m.Created !== 'string' || !Number.isFinite(new Date(m.Created).getTime()))) throw new Error('Inbox returned an invalid message list');
  const out: InboxMessage[] = [];
  for (const m of body.messages ?? []) {
    if ((m.Subject !== undefined && typeof m.Subject !== 'string') || (m.To !== undefined && !Array.isArray(m.To))) throw new Error('Inbox returned an invalid message');
    const at = new Date(m.Created);
    if (!Number.isFinite(at.getTime()) || at < since) continue;
    const one = await fetch(requestURL(`/api/v1/message/${encodeURIComponent(m.ID)}`), request);
    if (!one.ok) throw new Error(`Mailpit HTTP ${one.status}`);
    const full = (await inboxJSON(one)) as { Text?: string; HTML?: string };
    if (!full || (full.Text !== undefined && typeof full.Text !== 'string') || (full.HTML !== undefined && typeof full.HTML !== 'string')) throw new Error('Inbox returned an invalid message');
    const pit = (a?: { Address?: string; Name?: string }) => addr(a ? { address: a.Address, name: a.Name } : undefined);
    out.push({ from: pit(m.From), to: (m.To ?? []).map((a) => pit(a)).join(', '), subject: m.Subject ?? '', at, text: full.Text?.trim() || mailHtmlText(full.HTML ?? '') });
  }
  return out;
}

/** メール（RFC 822 の生の形）を読む。日本語（ISO-2022-JP・quoted-printable・base64）・HTML だけのメールも */
export async function parseMail(source: Uint8Array | string): Promise<Omit<InboxMessage, 'at'>> {
  const mail = await PostalMime.parse(source);
  return {
    from: addr(mail.from ?? undefined),
    to: (mail.to ?? []).map((a) => addr(a as { address?: string; name?: string })).join(', '),
    subject: mail.subject ?? '',
    text: mail.text?.trim() || mailHtmlText(mail.html ?? ''),
  };
}

/** Gmail only uses the read-only API; listing/getting never changes read state. */
export async function readGmail(inbox: Extract<Inbox, { kind: 'gmail' }>, since: Date, limit: number, options: InboxReadOptions = {}, dependencies = { fetcher: fetch, accessToken: mailOAuth.accessToken }): Promise<InboxMessage[]> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 15_000);
  const token = await dependencies.accessToken(inbox, options.projectRoot ?? '', options.timeoutMs);
  const get = async (suffix: string): Promise<any> => {
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/${suffix}`;
    if (blockedSite(url)) throw new Error('This inbox destination is blocked');
    try {
      const res = await dependencies.fetcher(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal });
      if (!res.ok) throw new Error();
      return await inboxJSON(res);
    } catch { throw new Error('Gmail read failed; check the paid workspace, consent and connection'); }
  };
  const profile = await get('profile');
  if (typeof profile?.emailAddress !== 'string' || profile.emailAddress.toLowerCase() !== inbox.user.toLowerCase()) throw new Error('Gmail account does not match the configured inbox; reconnect with the intended account');
  const query = new URLSearchParams({ maxResults: String(limit), labelIds: inbox.label ?? 'INBOX', q: `after:${Math.max(0, Math.floor(since.getTime() / 1000) - 1)}` });
  const list = await get(`messages?${query}`);
  if (!list || (list.messages !== undefined && (!Array.isArray(list.messages) || list.messages.length > limit))) throw new Error('Invalid Gmail message list');
  const out: InboxMessage[] = [];
  for (const message of list.messages ?? []) {
    if (typeof message?.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(message.id)) throw new Error('Invalid Gmail message ID');
    const full = await get(`messages/${message.id}?format=raw`);
    if (typeof full?.internalDate !== 'string' || !/^\d+$/.test(full.internalDate) || typeof full.raw !== 'string' || !/^[A-Za-z0-9_=-]*$/.test(full.raw)) throw new Error('Invalid Gmail message');
    const at = new Date(Number(full.internalDate));
    if (!Number.isFinite(at.getTime())) throw new Error('Invalid Gmail message date');
    if (at < since) continue;
    try { out.push({ ...(await parseMail(Buffer.from(full.raw, 'base64url'))), at }); }
    catch { throw new Error('Gmail message could not be parsed'); }
  }
  return out;
}

/** Cleartext is an explicit local-test option, never a remote authentication fallback. */
export function isLoopback(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || (isIP(h) === 4 && h.startsWith('127.'));
}

async function readImap(inbox: Extract<Inbox, { kind: 'imap' }>, since: Date, limit: number, options: InboxReadOptions = {}): Promise<InboxMessage[]> {
  const started = Date.now();
  const tls = inbox.tls ?? ((inbox.port ?? 993) === 993 ? 'tls' : 'starttls');
  if (tls === 'plain' && !isLoopback(inbox.host)) throw new Error('Plain IMAP is allowed only on loopback; use TLS or STARTTLS');
  const receivedSince = new Date(Math.floor(since.getTime() / 1000) * 1000);
  const client = new ImapFlow({
    host: inbox.host,
    port: inbox.port ?? 993,
    secure: tls === 'tls',
    doSTARTTLS: tls === 'starttls',
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 15_000,
    auth: inbox.oauth
      ? { user: inbox.user, accessToken: await mailOAuth.accessToken(inbox, options.projectRoot ?? '', options.timeoutMs) }
      : { user: inbox.user, pass: secretOf(inbox.passwordFrom!, t('受信口「{id}」のパスワード', { id: inbox.id }), inboxDestination(inbox)) },
    logger: false,
  });
  // Protocol errors may contain server responses or credentials; never forward them.
  client.on('error', () => {});
  const timer = setTimeout(() => client.close(), Math.max(1, (options.timeoutMs ?? 15_000) - (Date.now() - started)));
  timer.unref();
  try {
    await client.connect();
    const lock = await client.getMailboxLock(inbox.mailbox ?? 'INBOX', { readOnly: true });
    try {
      // SINCE は日付の粒度なので、前の日から探して届いた時刻で絞る
      const day = new Date(since.getTime() - 24 * 3600 * 1000);
      const found = await client.search({ since: day }, { uid: true });
      const uids = (Array.isArray(found) ? found : []).slice(-limit);
      const out: InboxMessage[] = [];
      if (uids.length === 0) return out;
      for await (const m of client.fetch(uids, { source: true, internalDate: true }, { uid: true })) {
        const at = m.internalDate instanceof Date ? m.internalDate : new Date(String(m.internalDate ?? 0));
        if (at < receivedSince || !m.source) continue;
        out.push({ ...(await parseMail(m.source)), at });
      }
      return out;
    } finally {
      lock.release();
    }
  } catch {
    throw new Error('IMAP connection, authentication or mailbox access failed; check host, TLS, credentials and mailbox');
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

async function readSlack(inbox: Extract<Inbox, { kind: 'slack' }>, since: Date, limit: number, options: InboxReadOptions = {}): Promise<InboxMessage[]> {
  const token = secretOf(inbox.tokenFrom, t('受信口「{id}」のトークン', { id: inbox.id }), inboxDestination(inbox));
  const url = `${SLACK_API}/conversations.history?channel=${encodeURIComponent(inbox.channel)}&oldest=${since.getTime() / 1000}&limit=${limit}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? 15_000) });
  const body = (await inboxJSON(res)) as { ok: boolean; error?: string; messages?: Array<{ ts: string; text?: string; user?: string; username?: string; bot_id?: string; blocks?: unknown[]; attachments?: Array<{ text?: string; fallback?: string }> }> };
  if (!body.ok) throw new Error(t('Slack が「{error}」を返しました（チャンネル {channel}）', { error: ['not_authed', 'invalid_auth', 'missing_scope', 'channel_not_found', 'not_in_channel', 'ratelimited'].includes(body.error ?? '') ? body.error! : String(res.status), channel: inbox.channel }));
  const blockText = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.flatMap(blockText);
    if (!v || typeof v !== 'object') return [];
    const o = v as Record<string, unknown>;
    // text は文字のこともあれば { type, text } の入れ子のこともある
    return [...(typeof o.text === 'string' ? [o.text] : []), ...(typeof o.url === 'string' ? [o.url] : []), ...Object.values(o).filter((x) => typeof x === 'object').flatMap(blockText)];
  };
  return (body.messages ?? []).map((m) => ({
    from: m.username ?? m.user ?? m.bot_id ?? '',
    to: inbox.channel,
    subject: '',
    at: new Date(Number(m.ts) * 1000),
    text: [m.text ?? '', ...blockText(m.blocks ?? []), ...(m.attachments ?? []).map((a) => a.text ?? a.fallback ?? '')].filter(Boolean).join('\n'),
  }));
}

/**
 * echo-mail の、since より後に届いたもの。サーバーは古い順に 1 回 200 通まで返すので、最後まで頁をめくって新しい方から limit 件にする。
 * 頁の境目は最後の 1 通の時刻の少し前から読み直し、id で重ねない（同じ時刻のメールを落とさない）。
 * 時刻はサーバーが受け取った時刻（送り手の Date ではない）
 */
export async function readEchoMailInbox(inbox: Extract<Inbox, { kind: 'echo-mail' }>, since: Date, limit: number, projectRoot = ''): Promise<InboxMessage[]> {
  // 人がこの端末で「接続する」を押した受信口だけ読む（project.yaml だけで自分のワークスペースを読ませない。echo-mail-grant.ts）
  let connected = false;
  try { connected = Boolean(projectRoot) && echoMailGrants.status(inbox, projectRoot).status === 'connected'; } catch { connected = false; }
  if (!connected) throw new MailAccessError('Connect this echo-mail inbox in the echo app first', 'not_connected');
  const got = new Map<string, EchoMailMessage>();
  let from = since;
  for (let page = 0; page < ECHO_MAIL_PAGES; page++) {
    const r = await readEchoMail({ what: 'messages', workspace: inbox.workspace, since: from.toISOString(), limit: 200 });
    if (r.what !== 'messages') throw new MailAccessError('Invalid echo-mail messages response', 'invalid');
    const before = got.size;
    for (const m of r.items) got.set(m.id, m);
    const last = r.items.at(-1);
    if (r.items.length < 200 || !last || got.size === before) break;
    from = new Date(Math.max(since.getTime(), new Date(last.receivedAt).getTime() - 1));
  }
  return [...got.values()]
    .sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt))
    .slice(-limit)
    .map((m) => ({ from: m.from, to: m.to, subject: m.subject, at: new Date(m.receivedAt), text: m.text }));
}

/** echo-mail を読めないわけ（待っても変わらないもの）。届かない・一時的な不調は null（待ち続ける） */
export function echoMailWhy(e: unknown): string | null {
  if (!(e instanceof MailAccessError)) return null;
  const why: Partial<Record<MailAccessReason, string>> = {
    no_contract: t('この受信口は有料です（ワークスペースに echo-mail の契約がありません）'),
    no_credits: t('ワークスペースのクレジットが足りません（設定 → プラン でプランを変えてください）'),
    not_connected: t('この端末でまだ接続していません（右タブ「テストの材料」の受信口で「接続する」）'),
    provider_unavailable: t('echo-mail はまだ使えません（準備中）'),
    signin: t('echo にサインインしていません'),
    not_member: t('このワークスペースに所属していません'),
    invalid: t('echo のサーバーの返事が読めません'),
  };
  return why[e.reason] ?? null;
}

/** 受信口の、since より後に届いたもの（新しい順） */
export async function readInbox(inbox: Inbox, since: Date, limit = 30, options: InboxReadOptions = {}): Promise<InboxMessage[]> {
  if (inbox.kind === 'echo-mail') {
    if (!Number.isFinite(since.getTime()) || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Invalid inbox read range');
    return (await readEchoMailInbox(inbox, since, limit, options.projectRoot)).sort((a, b) => b.at.getTime() - a.at.getTime());
  }
  const destination = inbox.kind === 'mailpit' ? inbox.url : inbox.kind === 'imap' ? `https://${inbox.host}/` : inbox.kind === 'gmail' ? 'https://gmail.googleapis.com/' : SLACK_API;
  if (blockedSite(destination)) throw new Error('This inbox destination is blocked');
  if (!Number.isFinite(since.getTime()) || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Invalid inbox read range');
  const got = inbox.kind === 'mailpit' ? await readMailpit(inbox, since, limit, options) : inbox.kind === 'imap' ? await readImap(inbox, since, limit, options) : inbox.kind === 'gmail' ? await readGmail(inbox, since, limit, options) : await readSlack(inbox, since, limit, options);
  return got.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** Connection diagnostics deliberately contain no message, address or raw server error. */
export async function probeInbox(inbox: Inbox, options: InboxReadOptions = {}): Promise<{ ok: boolean; inbox: string; kind: Inbox['kind']; code: string; next: string }> {
  if (inbox.kind === 'echo-mail') {
    try {
      await readInbox(inbox, new Date(), 1, options);
      return { ok: true, inbox: inbox.id, kind: inbox.kind, code: 'connected', next: 'Register <address>+<anything> on the target account (inbox address shows it), then use expectMessage or inbox wait.' };
    } catch (e) {
      const reason = e instanceof MailAccessError ? e.reason : 'unreachable';
      const next: Record<string, string> = {
        no_contract: 'This workspace has no echo-mail subscription. Subscribe in echo Settings → Plan.',
        no_credits: 'This workspace is out of credits. Change the plan in echo Settings → Plan.',
        not_connected: 'Ask a person to connect this inbox in the echo app (Test materials → Inboxes → Connect) and confirm the application origin.',
        provider_unavailable: 'echo-mail is not available on this echo server yet.',
        signin: 'Sign in to echo in the app.',
        not_member: 'Choose a workspace you belong to.',
      };
      return { ok: false, inbox: inbox.id, kind: inbox.kind, code: next[reason] ? reason : 'connection_failed', next: next[reason] ?? 'Check the network and the echo server, then try again.' };
    }
  }
  if (inbox.kind === 'gmail' || (inbox.kind === 'imap' && inbox.oauth)) {
    try {
      if (!mailOAuth.connected(inbox, options.projectRoot ?? '')) return { ok: false, inbox: inbox.id, kind: inbox.kind, code: 'authorization_required', next: `Ask a person to run inbox connect ${inbox.id} and consent in the system browser.` };
    } catch { return { ok: false, inbox: inbox.id, kind: inbox.kind, code: 'oauth_configuration', next: 'Check the paid workspace, provider configuration, project context and local credential store.' }; }
  }
  try {
    await readInbox(inbox, new Date(), 1, options);
    return { ok: true, inbox: inbox.id, kind: inbox.kind, code: 'connected', next: 'Send a test message from the target application, then use expectMessage or inbox wait.' };
  } catch {
    return { ok: false, inbox: inbox.id, kind: inbox.kind, code: 'connection_failed', next: inbox.kind === 'mailpit'
      ? 'Check the Mailpit HTTP(S) URL, server availability and secret permission. Authentication requires HTTPS except on loopback.'
      : inbox.kind === 'gmail' ? 'Check your echo sign-in, paid workspace, Gmail account and consent. Run inbox connect again if needed.'
      : inbox.kind === 'imap' ? 'Check host/port, TLS or STARTTLS, mailbox, credentials and the secret destination permission.'
      : 'Check the Slack token, destination permission and channel membership.' };
  }
}

const has = (hay: string, needle: string | undefined) => !needle || hay.normalize('NFC').toLowerCase().includes(needle.normalize('NFC').toLowerCase());

export function matchMessage(m: InboxMessage, q: MessageQuery): boolean {
  return has(m.to, q.to) && has(m.from, q.from) && has(m.subject, q.subject) && has(`${m.subject}\n${m.text}`, q.contains);
}

/** take の pattern に最初に合った部分（括弧があれば 1 つ目の括弧）。合わなければ null */
export function takeValue(text: string, take: Take): string | null {
  const m = new RegExp(take.pattern).exec(text);
  if (!m) return null;
  return m[1] ?? m[0];
}

/**
 * URL から値を取り出す（expectUrl の take、#1181）。query はクエリの値（デコード済み・空なら取れない扱い）、
 * pattern は URL 全体への正規表現（takeValue と同じく括弧があれば 1 つ目）。取れなければ null
 */
export function takeFromUrl(url: string, take: UrlTake): string | null {
  if (take.query !== undefined) {
    let v: string | null = null;
    try {
      v = new URL(url).searchParams.get(take.query);
    } catch {
      return null;
    }
    return v ? v : null;
  }
  return take.pattern === undefined ? null : takeValue(url, { name: take.name, pattern: take.pattern });
}

/** 条件に合うものが届くまで待つ。失敗には無関係なメールの内容を含めない。 */
export async function waitMessage(
  inbox: Inbox,
  q: MessageQuery,
  since: Date,
  timeoutMs: number,
  isCancelled: () => boolean = () => false,
  options: InboxReadOptions = {},
  pollMs = 3000, // 読み出しの間隔（テストで縮める）
): Promise<InboxMessage> {
  const deadline = Date.now() + timeoutMs;
  let seen: InboxMessage[] = [];
  let lastError: string | null = null;
  let readStart = 0;
  let readLimit = 0;
  let readLimited = false; // 直近の読み出しの上限が、残り時間で縮められていたか
  let everRead = false; // 1 回でも読めたか（最後の読み出しが残り時間の短さで時間切れになっても「届かなかった」を読み違えない）
  for (;;) {
    if (Date.now() >= deadline || isCancelled()) break;
    try {
      readStart = Date.now();
      readLimit = Math.max(1, Math.min(15_000, deadline - readStart));
      seen = await readInbox(inbox, since, 30, { ...options, timeoutMs: readLimit });
      lastError = null;
      everRead = true;
      const hit = seen.find((m) => matchMessage(m, q));
      if (hit) return hit;
    } catch (e) {
      // echo-mail の契約が無い・サインインしていないは待っても変わらない。時間切れを待たずにそのわけで失敗する（ほかの受信口は今までどおり待つ）
      const why = inbox.kind === 'echo-mail' ? echoMailWhy(e) : null;
      if (why) throw new Error(t('受信口「{id}」を読めませんでした: {error}', { id: inbox.id, error: why }));
      lastError = e instanceof Error ? e.message : String(e);
      // 残り時間で縮んだ上限いっぱいまで待って切れたものだけは、サービスの不調と言い切れない（読み出し側がエラーの文を置き換えても分かるよう、文面でなく経過時間で見る）
      readLimited = readLimit < 15_000 && Date.now() - readStart >= readLimit * 0.8;
    }
    if (Date.now() >= deadline || isCancelled()) break;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
  }
  if (lastError && !(everRead && readLimited)) throw new Error(t('受信口「{id}」を読めませんでした: {error}', { id: inbox.id, error: lastError }));
  const cond = [q.to && t('宛先「{v}」', { v: q.to }), q.from && t('送り主「{v}」', { v: q.from }), q.subject && t('件名「{v}」', { v: q.subject }), q.contains && t('本文「{v}」', { v: q.contains })].filter(Boolean).join(tc('list', '・'));
  throw new Error(
    (cond
      ? t('受信口「{id}」に {s} 秒待っても {cond} のメッセージが届きませんでした', { id: inbox.id, s: Math.round(timeoutMs / 1000), cond })
      : t('受信口「{id}」に {s} 秒待ってもメッセージが届きませんでした', { id: inbox.id, s: Math.round(timeoutMs / 1000) })) +
      (seen.length ? '' : t('（テストが始まってから何も届いていません）')),
  );
}

// ---- ログインのメールのコードの取り出し ----
// ログインの手がコードの欄に来て、認証アプリの鍵（TOTP）が無く、そのサイト×ログイン ID に受信口が結びついているとき
// （端末の mail-codes.json。mail-code-links.ts）、受信口に届いたメールから「コードらしい 4〜8 桁」を取り出す。入れるのは候補が 1 つのときだけ。
// 値はここで文字列として返すだけで、ログ・履歴・証跡には出さない（呼ぶ側も同じ扱いにする）。

/** コードらしい語（この近くの数字だけを候補にする） */
const CODE_WORDS =
  /(?:one[\s-]?time|passcode|pass\s?code|verification|verify|security|confirm(?:ation)?|authentication|\bauth\b|\botp\b|\bpin\b|\bcode\b|コード|ワンタイム|パスコード|暗証|認証|確認|本人確認|セキュリティ)/i;

/** すぐ前にこれがあれば、4 桁が西暦でもコードとして扱う（「code: 2026」など） */
const STRONG_BEFORE = /(?:one[\s-]?time|passcode|verification|\botp\b|\bpin\b|\bcode\b|コード|ワンタイム|パスコード|暗証|認証(?:コード)?|確認(?:コード)?)\s*(?:is|:|=)?\s*#?\s*$/i;

/**
 * 本文から「コードらしい 4〜8 桁」を、新しく見つかった順の重複なしで返す。
 * - URL・日付・時刻・電話番号っぽい長い数字列は先に消して、その中の数字を拾わない
 * - 空白・ハイフン区切り（「123 456」「12-34-56」）も 1 つの候補にまとめる
 * - コードらしい語が前 48 文字か後ろ 24 文字にあるものだけ
 * - 4 桁で西暦（1990〜2099）らしいものは、すぐ前に強いコード語が無ければ外す
 */
export function extractLoginCodes(text: string): string[] {
  const cleaned = text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ') // 2026-01-02
    .replace(/\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/g, ' ') // 01/02/2026
    .replace(/\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/g, ' ')
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ') // 12:34(:56)
    .replace(/[+(]?\d[\d\s().-]{9,}\d/g, ' '); // 電話番号っぽい長い数字列（合計 11 桁以上）
  const out: string[] = [];
  const re = /\d+(?:[ -]\d+)*/g;
  for (let m = re.exec(cleaned); m; m = re.exec(cleaned)) {
    const raw = m[0];
    const digits = raw.replace(/[ -]/g, '');
    if (digits.length < 4 || digits.length > 8) continue;
    const before = cleaned.slice(Math.max(0, m.index - 48), m.index);
    const after = cleaned.slice(m.index + raw.length, m.index + raw.length + 24);
    if (!CODE_WORDS.test(before) && !CODE_WORDS.test(after)) continue;
    if (digits.length === 4) {
      const n = Number(digits);
      if (n >= 1990 && n <= 2099 && !STRONG_BEFORE.test(before)) continue;
    }
    if (!out.includes(digits)) out.push(digits);
  }
  return out;
}

export type PickedCode =
  | { ok: true; code: string; message: InboxMessage }
  | { ok: false; reason: 'none' | 'ambiguous'; candidates: string[] };

/**
 * from / to の本当のアドレス（小文字）。表示名に別のアドレスを書くなりすましを避けるため、<…> の中を優先して読む。
 * カンマ区切りの複数宛先は全部
 */
export function realAddrs(field: string): string[] {
  return field
    .split(',')
    .map((part) => {
      const ang = /<([^>]+)>/.exec(part);
      return /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(ang ? ang[1] : part)?.[0].toLowerCase();
    })
    .filter((a): a is string => Boolean(a));
}

/** ログインのコードのメールの照合。from / to がメールアドレスなら本当のアドレスの完全一致、そうでなければ部分一致 */
export function matchLoginMessage(m: InboxMessage, q: MessageQuery): boolean {
  const addr = (field: string, want?: string): boolean => {
    if (!want) return true;
    const w = want.normalize('NFC').toLowerCase().trim();
    return w.includes('@') ? realAddrs(field).includes(w) : has(field, w);
  };
  return addr(m.to, q.to) && addr(m.from, q.from) && has(m.subject, q.subject) && has(`${m.subject}\n${m.text}`, q.contains);
}

/**
 * 条件に合うメール（新しい順に渡す）から、入れるコードを 1 つ決める。
 * 候補（分離記号を除いた数字列）がちょうど 1 つのときだけ ok。0 なら none、2 つ以上なら ambiguous。
 * 呼ぶ側は ok 以外なら人に渡す（理由を枠に出す）。
 */
export function pickLoginCode(messages: InboxMessage[], q: MessageQuery = {}): PickedCode {
  const codes: string[] = [];
  let first: InboxMessage | undefined;
  for (const m of messages) {
    if (!matchLoginMessage(m, q)) continue;
    for (const c of extractLoginCodes(`${m.subject}\n${m.text}`)) {
      if (!codes.includes(c)) {
        codes.push(c);
        if (!first) first = m;
      }
    }
  }
  if (codes.length === 1 && first) return { ok: true, code: codes[0], message: first };
  return { ok: false, reason: codes.length === 0 ? 'none' : 'ambiguous', candidates: codes };
}

export type CodeWait = { ok: true; code: string; message: InboxMessage } | { ok: false; reason: 'none' | 'ambiguous' | 'unreadable' };

/**
 * 届いたメールからログインのコードを待つ（#845）。候補がちょうど 1 つになったら ok。
 * - read: 受信口を読む（新しい順）。1 回ごとに上限を設け、受信口が固まっても待ち続けない
 * - fresh: 流し始めた後に届いたものだけ true（基準の時刻・既に見たメールは呼ぶ側が持つ）
 * - 時間切れで 2 つ以上 → ambiguous、0 → none、読めないまま → unreadable（呼ぶ側は人に渡す）
 * コードの値も読めなかった詳細も外に出さない（呼ぶ側は決まった文言を出す）
 */
export async function waitLoginCode(
  read: () => Promise<InboxMessage[]>,
  q: MessageQuery,
  fresh: (m: InboxMessage) => boolean,
  timeoutMs: number,
  isCancelled: () => boolean = () => false,
  pollMs = 3000,
): Promise<CodeWait> {
  const deadline = Date.now() + timeoutMs;
  let last: 'none' | 'ambiguous' = 'none';
  let unreadable = false;
  for (;;) {
    if (isCancelled()) break;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const msgs = await Promise.race([
        read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), Math.max(1, Math.min(20_000, deadline - Date.now()))); }),
      ]).finally(() => clearTimeout(timer));
      unreadable = false;
      const pick = pickLoginCode(msgs.filter(fresh), q);
      if (pick.ok) return { ok: true, code: pick.code, message: pick.message };
      last = pick.reason;
      // 2 つ以上は待っても 1 つに減らない
      if (last === 'ambiguous') break;
    } catch {
      unreadable = true;
    }
    if (Date.now() >= deadline || isCancelled()) break;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(50, deadline - Date.now()))));
  }
  return { ok: false, reason: unreadable ? 'unreadable' : last };
}

/**
 * AI に見せる本文で、コードらしい 4〜8 桁を伏せる（桁数ぶんの ● に。日付・時刻・URL の中の数字は触らない）。
 * inbox_read が AI にコードそのものを見せないため。
 */
export function maskCodes(text: string): string {
  let out = text;
  for (const c of extractLoginCodes(text)) {
    const sep = c.split('').join('[ -]?');
    out = out.replace(new RegExp(sep, 'g'), '●'.repeat(c.length));
  }
  return out;
}


/** Email previews are external input: retain shape, never verification codes or sign-in links. */
export function redactMailText(text: string): string {
  return maskCodes(text).replace(/https?:\/\/[^\s<>"']+/gi, '[link]').replace(/\b\d(?:[ -]?\d){3,7}\b/g, (m) => '●'.repeat(m.replace(/[ -]/g, '').length));
}

export function inboxPreview(message: InboxMessage, inbox?: Inbox): { from: string; to: string; subject: string; at: string; excerpt: string } {
  if (inbox?.kind === 'gmail' || (inbox?.kind === 'imap' && inbox.oauth)) return { from: '[mail]', to: '[mail]', subject: '[mail]', excerpt: '[mail]', at: message.at.toISOString() };
  return { from: redactMailText(message.from), to: redactMailText(message.to), subject: redactMailText(message.subject), at: message.at.toISOString(), excerpt: redactMailText(message.text).slice(0, 200) };
}


/** Keep extracted mail values usable inside the runner, but out of text records and AI replies. */
export function createMailRedactor() {
  const secrets = new Map<string, string | undefined>();
  // Only content fields can contain substituted mail values. Protocol tags, IDs,
  // statuses and evidence filenames must remain intact even when a value matches them.
  const contentFields = new Set(['title', 'describe', 'error', 'reason', 'message', 'subject', 'from', 'to', 'text', 'excerpt', 'aria', 'url', 'path', 'value', 'expected', 'actual', 'question', 'answer', 'label', 'selector', 'why', 'note', 'claim', 'impression']);
  const contentMaps = new Set(['values', 'took', 'errors']);
  const visit = (input: unknown, content = false, references = false): unknown => {
    if (typeof input === 'string') {
      if (!content) return input;
      // {{名前}} の参照は値と一致しても残す。ただし秘密そのものが {{ }} を含むときは、参照に見えても伏せる（素通りさせない）
      const braced = [...secrets.keys()].some((secret) => /\{\{|\}\}/.test(secret) && input.includes(secret));
      return (braced ? [input] : input.split(/(\{\{[^{}]+\}\})/g)).map((part) => {
        if (!braced && part.startsWith('{{') && part.endsWith('}}')) return part;
        const replacements = new Map<string, string>();
        for (const [secret, name] of secrets) for (const form of [secret, encodeURIComponent(secret)]) replacements.set(form, references && name ? `{{${name}}}` : '[redacted]');
        if (!replacements.size) return part;
        const pattern = [...replacements.keys()].sort((a, b) => b.length - a.length).map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        return part.replace(new RegExp(pattern, 'g'), (value) => replacements.get(value)!);
      }).join('');
    }
    if (Array.isArray(input)) return input.map((value) => visit(value, content, references));
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([key, value]) => [key,
      visit(value, content || contentMaps.has(key) || (typeof value === 'string' && (contentFields.has(key) || (key === 'name' && ('action' in input || 'role' in input)))), references),
    ]));
    return input;
  };
  return { capture: (value: string, name?: string) => { if (value) secrets.set(value, name); }, values: () => [...secrets.keys()], redact: <T>(input: T): T => visit(input) as T, references: <T>(input: T): T => visit(input, false, true) as T };
}
