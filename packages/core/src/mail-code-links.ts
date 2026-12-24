import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Inbox } from './schema';

/**
 * ログインのメールのコードを読む受信口の結びつけ（#845）。認証アプリの鍵（authenticators.ts）と同じく「サイト（origin）× ログイン ID」に 1 つ。
 * - 置き場は端末（userData/mail-codes.json）だけ。project.yaml には書かないので、受け取ったプロジェクトが結びつけを足すことはできない
 * - 受信口そのものは project.yaml の inboxes にあるので、id と「結びつけたときの設定の指紋」を持つ。設定が変わったら使わない
 *   （受け取った project.yaml で同じ id の受信口を別のサーバーに向け、そこが返す数字を入れさせない）。同じ設定なら別の worktree でも使える
 * - コードの値・メールの中身は持たない
 */

export type MailCodeLink = {
  id: string;
  /** コードを入れてよいページの origin（保存したログインの origin） */
  origin: string;
  /** ログイン ID。分からなければ無し */
  user?: string;
  /** project.yaml の inboxes の id */
  inbox: string;
  /** 結びつけたときの受信口の設定の指紋（inboxFingerprint） */
  fingerprint: string;
  /** 結びつけたアカウント（アカウントの画面の行に出すため。探すときは使わない） */
  account?: string;
  addedAt: string;
  /** 入れたコードが通らなかった。人がログインするか結び直すまでメールでは入れない（再起動しても残す） */
  held?: boolean;
};

/** コードを読める受信口の種類（Slack はコードの用途に使わない） */
export function codeInbox(inbox: Inbox): boolean {
  return inbox.kind === 'mailpit' || inbox.kind === 'imap' || inbox.kind === 'gmail' || inbox.kind === 'echo-mail';
}

const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)])) : v;

/** 受信口の設定の指紋（キーの順番に依らない） */
export function inboxFingerprint(inbox: Inbox): string {
  return crypto.createHash('sha256').update(JSON.stringify(stable(inbox))).digest('hex');
}

export function mailCodeLinksFile(dir: string): string {
  return path.join(dir, 'mail-codes.json');
}

const originOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
};

const sameUser = (a?: string, b?: string): boolean => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

function okLink(v: unknown): v is MailCodeLink {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' && /^[0-9a-f]{24}$/.test(e.id) &&
    typeof e.origin === 'string' && originOf(e.origin) === e.origin &&
    typeof e.inbox === 'string' && /^[A-Za-z0-9_.-]+$/.test(e.inbox) &&
    typeof e.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(e.fingerprint) &&
    typeof e.addedAt === 'string' &&
    (e.user === undefined || typeof e.user === 'string') &&
    (e.account === undefined || typeof e.account === 'string') &&
    (e.held === undefined || typeof e.held === 'boolean')
  );
}

export function listMailCodeLinks(dir: string): MailCodeLink[] {
  try {
    const v = JSON.parse(fs.readFileSync(mailCodeLinksFile(dir), 'utf8')) as { items?: unknown };
    return Array.isArray(v?.items) ? v.items.filter(okLink) : [];
  } catch {
    return [];
  }
}

function writeLinks(dir: string, items: MailCodeLink[]): void {
  fs.mkdirSync(dir, { recursive: true });
  const file = mailCodeLinksFile(dir);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, items }, null, 2), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

/** そのサイト × ログイン ID の結びつけ（ID が分からないもの同士も同じとみなす） */
export function mailCodeLinkFor(dir: string, origin: string, user?: string): MailCodeLink | undefined {
  const o = originOf(origin);
  return o ? listMailCodeLinks(dir).find((l) => l.origin === o && sameUser(l.user, user)) : undefined;
}

/** 結びつける（同じサイト × ID の前の結びつけは置き換える）。コードを読めない受信口・origin でないものは throw */
export function setMailCodeLink(dir: string, input: { origin: string; user?: string; inbox: Inbox; account?: string }, now = new Date()): MailCodeLink {
  const origin = originOf(input.origin);
  if (!origin) throw new Error('Invalid site');
  if (!codeInbox(input.inbox)) throw new Error('This inbox cannot be used for login codes');
  const user = input.user?.trim() || undefined;
  const items = listMailCodeLinks(dir).filter((l) => !(l.origin === origin && sameUser(l.user, user)));
  const link: MailCodeLink = {
    id: crypto.randomBytes(12).toString('hex'),
    origin,
    ...(user ? { user } : {}),
    inbox: input.inbox.id,
    fingerprint: inboxFingerprint(input.inbox),
    ...(input.account ? { account: input.account } : {}),
    addedAt: now.toISOString(),
  };
  writeLinks(dir, [...items, link]);
  return link;
}

/** 通らなかった印を付ける・外す */
export function holdMailCodeLink(dir: string, id: string, held: boolean): void {
  const items = listMailCodeLinks(dir);
  const link = items.find((l) => l.id === id);
  if (!link || Boolean(link.held) === held) return;
  writeLinks(dir, items.map((l) => (l.id !== id ? l : held ? { ...l, held: true } : (({ held: _h, ...rest }) => rest)(l))));
}

export function removeMailCodeLink(dir: string, id: string): void {
  const items = listMailCodeLinks(dir);
  if (items.some((l) => l.id === id)) writeLinks(dir, items.filter((l) => l.id !== id));
}

/** 結びつけの受信口を、いまのプロジェクトの受信口から探す。無い・コードを読めない・設定が変わったときは理由 */
export function linkedInbox(link: MailCodeLink, inboxes: Inbox[]): { ok: true; inbox: Inbox } | { ok: false; reason: 'missing' | 'changed' } {
  const inbox = inboxes.find((b) => b.id === link.inbox);
  if (!inbox || !codeInbox(inbox)) return { ok: false, reason: 'missing' };
  return inboxFingerprint(inbox) === link.fingerprint ? { ok: true, inbox } : { ok: false, reason: 'changed' };
}
