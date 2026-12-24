import crypto from 'node:crypto';
import {
  blockedSite,
  holdMailCodeLink,
  codeInbox,
  echoMailGrants,
  isLoopback,
  linkedInbox,
  mailCodeLinkFor,
  mailOAuth,
  readInbox,
  waitLoginCode,
  type Inbox,
  type InboxMessage,
  type MailCodeLink,
} from '@gnosis-echo/core';
import { t } from '../i18n.ts';

/**
 * ログインのメールのコードを、結びつけた受信口から取って入れる（#845）。テスト先のアカウントの自動ログインで、
 * 認証アプリの鍵が無くコードの欄に来たときに使う。値は呼ぶ側（login-autofill）がページに入れるだけで、ログ・履歴・会話に出さない。
 *
 * - 入れてよいのは、保存したログインの origin = 結びつけの origin のページだけ。有料の受信口は、さらに接続のときに人が許可したサイト
 * - 候補はログイン ID 宛て（To の本当のアドレスが一致）のメールだけ。ID がメールアドレスでなければこの経路は使わない（共有の受信口で他人のコードを拾わない）
 * - 入れるのは 1 回だけ。弾かれたら、人がログインし直すか結び直すまでメールでは入れない
 * - 同じサイト × ID のログインは順番待ち（パスワードを送ってからコードを入れるまで）。並べて走るログイン同士でコードを取り合わない
 */

export type MailCodeReason = 'none' | 'ambiguous' | 'unreadable' | 'rejected' | 'moved' | 'changed' | 'missing' | 'reconnect' | 'held';

/** 人に渡すときに枠へ出す一言 */
export function mailCodeWhy(reason: MailCodeReason): string {
  switch (reason) {
    case 'ambiguous':
      return t('確認コードのメールが複数あり、どれか決められませんでした');
    case 'unreadable':
      return t('受信口を読めませんでした');
    case 'rejected':
      return t('メールのコードを入れましたが通りませんでした');
    case 'moved':
      return t('コードの欄に入れられませんでした（ページが変わりました）');
    case 'changed':
      return t('受信口の設定が変わりました。結び直してください');
    case 'missing':
      return t('結びつけた受信口がこのテスト先にありません');
    case 'reconnect':
      return t('このテスト先で受信口をつなぎ直してください');
    case 'held':
      return t('前にメールのコードが通らなかったので、人が入れてください');
    default:
      return t('確認コードのメールが 2 分待っても届きませんでした（迷惑メールも確かめてください）');
  }
}

export type MailCodeSource = {
  /** 受信口の id（帯に出す） */
  inbox: string;
  get: (cancelled: () => boolean) => Promise<{ ok: true; code: string } | { ok: false; reason: MailCodeReason }>;
  /** 入れた（同じメールを二度使わない） */
  typed: () => void;
  /** 入れたコードが通らなかった */
  rejected: () => void;
};

const isEmail = (s?: string): s is string => Boolean(s && /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(s.trim()));

/** メールのコードを任せてよいサイト（https か手元・開かせないサイトでない）と ID（メールアドレス） */
export function mailCodeAllowed(origin: string, user?: string): boolean {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  return isEmail(user) && !blockedSite(origin) && (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopback(u.hostname)));
}

/** その受信口をそのサイトのコードに使えるか。有料は接続済みで、接続のときにそのサイトを許可したものだけ */
export function inboxUsableFor(inbox: Inbox, origin: string, root: string): 'ok' | 'kind' | 'reconnect' {
  if (!codeInbox(inbox)) return 'kind';
  if (inbox.kind === 'gmail' || (inbox.kind === 'imap' && inbox.oauth)) {
    try {
      if (!mailOAuth.connected(inbox, root) || !mailOAuth.allowedOrigins(inbox, root).includes(origin)) return 'reconnect';
    } catch {
      return 'reconnect';
    }
  }
  // echo-mail も、人がこの端末で接続して、このサイトを入れてよいと確かめた受信口だけ（#587）
  if (inbox.kind === 'echo-mail') {
    try {
      if (!echoMailGrants.allowedOrigins(inbox, root).includes(origin)) return 'reconnect';
    } catch {
      return 'reconnect';
    }
  }
  return 'ok';
}

const keyOf = (origin: string, user: string) => `${origin}\n${user.trim().toLowerCase()}`;
const markOf = (m: InboxMessage) => crypto.createHash('sha256').update(JSON.stringify([m.at.getTime(), m.from, m.to, m.subject, m.text])).digest('hex');

/** サイト × ID ごとの、最後に入れた時刻・使ったメール（この起動の間だけ。弾かれた印は結びつけの方に残す） */
const memo = new Map<string, { typedAt: number; used: Set<string> }>();
const memoOf = (key: string) => {
  let m = memo.get(key);
  if (!m) memo.set(key, (m = { typedAt: 0, used: new Set() }));
  return m;
};

/** 人がログインできた: 弾かれた印を消す（次からまたメールで入れる） */
export function clearMailCodeHold(dir: string, origin: string, user?: string): void {
  const link = user ? mailCodeLinkFor(dir, origin, user) : undefined;
  if (link?.held) holdMailCodeLink(dir, link.id, false);
}

const locks = new Map<string, Promise<void>>();

/** 同じサイト × ID の間で順番に流す */
export async function withMailCodeLock<T>(origin: string, user: string, fn: () => Promise<T>): Promise<T> {
  const key = keyOf(origin, user);
  const prev = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const mine = prev.then(() => gate);
  locks.set(key, mine);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === mine) locks.delete(key);
  }
}

type Read = (since: Date) => Promise<InboxMessage[]>;

/**
 * 結びつけを探して、使えればコードの取り先を作る。結びつけが無ければ null（今までどおり人に渡す）。
 * resumeFrom = 止まった所から続ける: 既に届いているコードを拾うため、その時刻（止まった流れを始めた時刻）から見る。
 * 無ければ、流し始める前に受信口を読み、そのとき既にあるメールは使わない
 */
export async function mailCodeSourceFor(input: {
  dir: string;
  root: string;
  inboxes: Inbox[];
  origin: string;
  user?: string;
  resumeFrom?: number;
  read?: (inbox: Inbox) => Read;
  waitMs?: number;
  pollMs?: number;
}): Promise<{ link: MailCodeLink; source: MailCodeSource } | { link: MailCodeLink; reason: MailCodeReason } | null> {
  const { origin, user } = input;
  if (!user || !mailCodeAllowed(origin, user)) return null;
  const link = mailCodeLinkFor(input.dir, origin, user);
  if (!link) return null;
  const found = linkedInbox(link, input.inboxes);
  if (!found.ok) return { link, reason: found.reason };
  if (inboxUsableFor(found.inbox, origin, input.root) !== 'ok') return { link, reason: 'reconnect' };
  const key = keyOf(origin, user);
  if (link.held) return { link, reason: 'held' };
  const read = (input.read ?? ((inbox: Inbox): Read => (since) => readInbox(inbox, since, 30, { projectRoot: input.root })))(found.inbox);
  const seen = new Set<string>();
  // 送り手とサーバーの時計のずれを見込んで広めに見て、流し始める前からあったメールは印で外す
  let since = Date.now() - 60_000;
  if (input.resumeFrom !== undefined) since = input.resumeFrom - 30_000;
  else {
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const before = await Promise.race([read(new Date(since)), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), 8_000)))]).finally(() => clearTimeout(timer));
      for (const m of before) seen.add(markOf(m));
    } catch {
      // 読めなければ手元の時刻から（待つ間に読めなければ unreadable で人に渡る）
      since = Date.now() - 5_000;
    }
  }
  let last: InboxMessage | null = null;
  return {
    link,
    source: {
      inbox: found.inbox.id,
      get: async (cancelled) => {
        const m = memoOf(key);
        const floor = Math.max(since, m.typedAt);
        const fresh = (x: InboxMessage) => x.at.getTime() >= floor && !seen.has(markOf(x)) && !m.used.has(markOf(x));
        const r = await waitLoginCode(() => read(new Date(floor)), { to: user }, fresh, input.waitMs ?? 120_000, cancelled, input.pollMs);
        if (!r.ok) return r;
        last = r.message;
        return { ok: true, code: r.code };
      },
      typed: () => {
        const m = memoOf(key);
        m.typedAt = Date.now();
        if (last) m.used.add(markOf(last));
      },
      rejected: () => holdMailCodeLink(input.dir, link.id, true),
    },
  };
}
