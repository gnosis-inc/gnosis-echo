/**
 * 受信口の入力（右タブ「テストの材料」）の純粋な扱い。画面の種類 ↔ project.yaml の inboxes の形。
 * 画面の種類は 6 つ: 無料の mailpit / imap / slack と、有料の echo-mail / gmail / microsoft（= imap ＋ oauth: microsoft）。
 * 新しく選べるのは slack と echo-mail / gmail / microsoft だけ（mailpit・パスワードの imap は既にある受信口を直すときだけ出す。#1256）。
 */

export type InboxRow = {
  id: string;
  kind: 'mailpit' | 'imap' | 'gmail' | 'slack' | 'echo-mail';
  url?: string;
  host?: string;
  port?: number;
  tls?: 'tls' | 'starttls' | 'plain';
  mailbox?: string;
  user?: string;
  passwordFrom?: string;
  workspace?: string;
  label?: string;
  oauth?: 'google' | 'microsoft';
  channel?: string;
  tokenFrom?: string;
  secret?: { name: string; source: string | null };
  /** 有料のメールだけ。stale = 受信口の中身かフォルダが変わって、つなぎ直しが要る */
  connection?: { status: 'connected' | 'stale' | 'none'; origins: string[] };
};

export type InboxKind = 'mailpit' | 'imap' | 'slack' | 'echo-mail' | 'gmail' | 'microsoft';
// echo は実際に動いているサービスを確かめる道具なので、手元・開発環境でしか成り立たない受け口は選択肢に出さない（#1256）。
// - Mailpit: テスト先の送信先を自分で Mailpit に向けられる環境（手元・開発環境）でしか届かない
// - パスワードの IMAP: 会社の Microsoft 365・Google Workspace はパスワードの IMAP を止めていて、多くの人はつながらない
// コードと project.yaml の kind: mailpit / imap は残し、既にあるその受信口を直すときだけ選択肢に戻す
export const FREE_KINDS: InboxKind[] = ['slack'];
/** echo-mail = echo のサーバーが配るテスト用の受信箱（#587）。アドレスはサーバーから引く */
export const PAID_KINDS: InboxKind[] = ['echo-mail', 'gmail', 'microsoft'];

/** echo-mail の受信箱をサーバーに聞いた結果（読み込み中・使えないわけ・アドレスと今月の量） */
export type EchoMailBox = { ok: true; inbox: { address: string; usage: { messages: number; dropped: number } } } | { ok: false } | 'loading' | undefined;

/** 受信口の行に出す echo-mail のアドレスと今月の量。echo-mail でない・まだ聞けていない・使えないときは出さない */
export function echoMailShown(kind: InboxKind, box: EchoMailBox): { address: string; messages: number; dropped: number } | null {
  if (kind !== 'echo-mail' || !box || box === 'loading' || !box.ok) return null;
  return { address: box.inbox.address, messages: box.inbox.usage.messages, dropped: box.inbox.usage.dropped };
}

/** 行の「コピー」: 配られたアドレスをそのままクリップボードへ。書けたら true（「コピーしました」に変える） */
export async function copyEchoMailAddress(shown: { address: string } | null, clipboard: { writeText(text: string): Promise<void> }): Promise<boolean> {
  if (!shown?.address) return false;
  try {
    await clipboard.writeText(shown.address);
    return true;
  } catch {
    return false;
  }
}

/** 種類の選択肢。既にある Mailpit・IMAP の受信口を直すときだけ、その種類を足す */
export const freeKindsFor = (d: Pick<InboxDraft, 'original'>): InboxKind[] => {
  const was = d.original ? kindOf(d.original) : undefined;
  return was === 'mailpit' || was === 'imap' ? [was, ...FREE_KINDS] : FREE_KINDS;
};
export const INBOX_KIND: Record<InboxKind, string> = {
  mailpit: 'Mailpit',
  imap: 'IMAP',
  slack: 'Slack',
  'echo-mail': 'echo-mail',
  gmail: 'Gmail',
  microsoft: 'Microsoft',
};
const MICROSOFT_HOST = 'outlook.office365.com';

export const kindOf = (b: Pick<InboxRow, 'kind' | 'oauth'>): InboxKind => (b.kind === 'imap' && b.oauth === 'microsoft' ? 'microsoft' : b.kind);
export const providerOf = (k: InboxKind): 'google' | 'microsoft' | null => (k === 'gmail' ? 'google' : k === 'microsoft' ? 'microsoft' : null);

export type InboxDraft = {
  original?: InboxRow;
  /** 名前を変えるときの元の id */
  was?: string;
  id: string;
  kind: InboxKind;
  url: string;
  host: string;
  port: string;
  user: string;
  passwordFrom: string;
  channel: string;
  tokenFrom: string;
  /** 有料のワークスペースの ID（画面では名前で選ぶ） */
  workspace: string;
  label: string;
};

export const draftOf = (b?: InboxRow): InboxDraft => ({
  original: b,
  was: b?.id,
  id: b?.id ?? '',
  kind: b ? kindOf(b) : FREE_KINDS[0],
  url: b?.url ?? 'http://localhost:8025',
  host: b?.host ?? '',
  port: b?.port ? String(b.port) : '',
  user: b?.user ?? '',
  passwordFrom: b?.passwordFrom ?? '',
  channel: b?.channel ?? '',
  tokenFrom: b?.tokenFrom ?? '',
  workspace: b?.workspace ?? '',
  label: b?.label ?? 'INBOX',
});

/** 保存する形。種類を替えたときは前の種類にしか無い値（パスワードの参照など）を持ち越さない */
export function inboxOf(d: InboxDraft): Record<string, unknown> {
  const id = d.id.trim();
  const same = d.original && kindOf(d.original) === d.kind ? d.original : undefined;
  switch (d.kind) {
    case 'mailpit':
      return {
        ...(same ? { user: same.user, passwordFrom: same.passwordFrom } : {}),
        id,
        kind: 'mailpit',
        url: d.url.trim(),
      };
    case 'imap':
      return {
        ...(same ? { tls: same.tls, mailbox: same.mailbox } : {}),
        id,
        kind: 'imap',
        host: d.host.trim(),
        ...(d.port.trim() ? { port: Number(d.port) } : {}),
        user: d.user.trim(),
        passwordFrom: d.passwordFrom.trim(),
      };
    case 'echo-mail':
      return { id, kind: 'echo-mail', workspace: d.workspace.trim() };
    case 'gmail':
      return {
        id,
        kind: 'gmail',
        oauth: 'google',
        user: d.user.trim(),
        workspace: d.workspace.trim(),
        label: d.label.trim() || 'INBOX',
      };
    case 'microsoft':
      // 接続先は固定（OAuth は outlook.office365.com の 993・TLS だけ通る）
      return {
        ...(same ? { mailbox: same.mailbox } : {}),
        id,
        kind: 'imap',
        oauth: 'microsoft',
        host: MICROSOFT_HOST,
        port: 993,
        tls: 'tls',
        user: d.user.trim(),
        workspace: d.workspace.trim(),
      };
    default:
      return {
        id,
        kind: 'slack',
        channel: d.channel.trim(),
        tokenFrom: d.tokenFrom.trim(),
      };
  }
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

export const originOf = (url?: string): string => {
  try {
    return url ? new URL(url).origin : '';
  } catch {
    return '';
  }
};

/**
 * 取り出した値を入れてよいサイトとして人が確かめるときの注意。
 * differs = 手元の上書き（localBaseUrl）と origin が違う
 * shared = 手元の上書きが無く、他人が書ける project.yaml のテスト先のまま（clone したリポジトリの値かもしれない）
 * plain = localhost 以外への http
 */
export function destinationWarnings(origin: string, target: { baseUrl?: string; localBaseUrl?: string } = {}): Array<'differs' | 'shared' | 'plain'> {
  let url: URL;
  try {
    url = new URL(origin.trim());
  } catch {
    return [];
  }
  const out: Array<'differs' | 'shared' | 'plain'> = [];
  if (target.localBaseUrl) {
    if (originOf(target.localBaseUrl) !== url.origin) out.push('differs');
  } else if (target.baseUrl && originOf(target.baseUrl) === url.origin) out.push('shared');
  if (url.protocol === 'http:' && !LOOPBACK.includes(url.hostname)) out.push('plain');
  return out;
}
