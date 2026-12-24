/**
 * echo-mail（機能 `mail`）: サーバーが配るテスト用の受信箱。規約は README.md の「echo-mail」。
 *
 * アドレスは `<code>+<任意>@<domain>`。code はワークスペースごとに 1 つで、推測できず、管理者が作り直せる。
 * 受け取る時も読む時も、そのたびにサーバーが契約を確かめる（トークンの中の値では開けない）。
 * 契約が無ければ inbox / messages の GET は 403 `not_available`（`detail: no_contract`）。消すのは契約が無くてもできる。
 * 預かるのは宛先・送り主・件名・本文の文字・SPF / DKIM / DMARC の結果だけ。添付と生の MIME は持たない。
 * コード（4〜8 桁）の取り出しはデスクトップがする。サーバーは本文を読み解かない。
 */

/** 1 回の GET で返す上限（既定 50） */
export const MAIL_MAX_LIMIT = 200;
export const MAIL_DEFAULT_LIMIT = 50;
/** 預かる日数の上限（既定 7。管理者が 1〜7 に縮められる） */
export const MAIL_MAX_RETENTION_DAYS = 7;

/** その月（UTC の YYYY-MM）に受け取った量。dropped は上限で捨てた通数 */
export type MailUsage = { month: string; messages: number; bytes: number; dropped: number };
/** 0 は上限なし */
export type MailLimits = { messages: number; bytes: number };
/** GET /v1/workspaces/:id/mail/inbox（無ければ作って返す） */
export type MailInbox = { address: string; code: string; domain: string; retentionDays: number; limits: MailLimits; usage: MailUsage };
/** Cloudflare が付けた Authentication-Results の先頭だけ。pass / fail / none など、サーバーが見た語をそのまま */
export type MailAuthResults = { spf: string; dkim: string; dmarc: string };
/**
 * 預かったメール 1 通。id と receivedAt はサーバーが付ける（送り手の Date ヘッダーではない）。
 * receivedAt は RFC 3339（秒未満あり）。同じ時刻なら id 順。
 */
export type MailMessage = {
  id: string; to: string; from: string; subject: string; text: string; truncated?: boolean;
  auth: MailAuthResults; size: number; receivedAt: string; expiresAt: string;
};
/**
 * GET /v1/workspaces/:id/mail/messages?since=&limit=
 * since より**厳密に後**を古い順に limit 件まで。返った数が limit なら残りがあるかもしれない（ページの続きは無い）。
 * dropped はその月に上限で捨てた通数。
 */
export type MailMessageList = { items: MailMessage[]; dropped: number };
/** PATCH /v1/workspaces/:id/mail/inbox（管理者） */
export type MailInboxPatch = { retentionDays: number };

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const time = (v: unknown) => typeof v === 'string' && v.length <= 64 && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));
const short = (v: unknown, max = 998) => typeof v === 'string' && v.length <= max;

/** 受信箱の返事の形の問題（無ければ null）。受け取った値はエラーに写さない */
export function mailInboxProblem(v: unknown): string | null {
  if (!isObject(v)) return 'inbox must be an object';
  if (typeof v.code !== 'string' || !/^[a-z0-9]{6,64}$/.test(v.code)) return 'code must be lowercase letters and digits';
  if (typeof v.domain !== 'string' || !/^[a-z0-9.-]{1,253}$/i.test(v.domain) || !v.domain.includes('.')) return 'domain must be a host name';
  if (v.address !== `${v.code}@${v.domain}`) return 'address must be <code>@<domain>';
  if (!count(v.retentionDays) || (v.retentionDays as number) < 1 || (v.retentionDays as number) > MAIL_MAX_RETENTION_DAYS) return `retentionDays must be 1..${MAIL_MAX_RETENTION_DAYS}`;
  if (!isObject(v.limits) || !count(v.limits.messages) || !count(v.limits.bytes)) return 'limits must have messages and bytes';
  const u = v.usage;
  if (!isObject(u) || typeof u.month !== 'string' || !/^\d{4}-\d{2}$/.test(u.month) || !count(u.messages) || !count(u.bytes) || !count(u.dropped)) return 'usage must have month, messages, bytes and dropped';
  return null;
}

/** 1 通の形の問題（無ければ null） */
export function mailMessageProblem(v: unknown): string | null {
  if (!isObject(v)) return 'message must be an object';
  if (typeof v.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(v.id)) return 'id must be a short token';
  for (const k of ['to', 'from', 'subject'] as const) if (!short(v[k])) return `${k} must be a string`;
  if (!short(v.text, 1 << 20)) return 'text must be a string';
  if (v.truncated !== undefined && typeof v.truncated !== 'boolean') return 'truncated must be a boolean';
  if (!isObject(v.auth) || !['spf', 'dkim', 'dmarc'].every((k) => short((v.auth as Record<string, unknown>)[k], 64))) return 'auth must have spf, dkim and dmarc';
  if (!count(v.size)) return 'size must be a count';
  if (!time(v.receivedAt) || !time(v.expiresAt)) return 'receivedAt and expiresAt must be RFC 3339';
  return null;
}

/** 一覧の返事の形の問題（無ければ null）。古い順（同じ時刻は id 順）であることも確かめる */
export function mailMessageListProblem(v: unknown, limit = MAIL_MAX_LIMIT): string | null {
  if (!isObject(v) || !Array.isArray(v.items)) return 'list must have items';
  if (!count(v.dropped)) return 'dropped must be a count';
  if (v.items.length > limit) return `items must be at most ${limit}`;
  for (const [i, m] of v.items.entries()) {
    const p = mailMessageProblem(m);
    if (p) return `items[${i}]: ${p}`;
  }
  const items = v.items as MailMessage[];
  for (let i = 1; i < items.length; i++) {
    const a = Date.parse(items[i - 1].receivedAt), b = Date.parse(items[i].receivedAt);
    if (a > b || (a === b && items[i - 1].id >= items[i].id)) return 'items must be oldest first (same time: id order)';
  }
  return null;
}
