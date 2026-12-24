/**
 * echo-mail をこの端末で読んでよいという、人の許可（#587）。
 *
 * project.yaml は他人が書ける（clone したリポジトリ）。そこに自分のワークスペースを書かれ、
 * 届いたコードを相手のサイトへ入れるテストを流されないように、有料 Gmail の接続と同じ守りにする:
 * - 読めるのは、人がこの端末の画面で「接続する」を押した受信口（プロジェクトのフォルダ × 受信口の id）だけ
 * - 押したときに確かめたサイト（origins）にだけ、メールから取り出した値を入れる
 * - project.yaml の受信口（ワークスペース）が書き換わったら使わない（つなぎ直す）
 * 許可は端末の秘密の置き場に置き、project.yaml・AI・CLI からは作れない（CLI は状態を見る・外すだけ）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { readInternalSecretStrict, setInternalSecret, deleteInternalSecret } from './secrets';
import { mailDestination, type MailOAuthStore } from './mail-oauth';
import type { Inbox } from './schema';

type EchoMailInboxConfig = Extract<Inbox, { kind: 'echo-mail' }>;
type Grant = { binding: string; origins: string[] };

const bindingOf = (inbox: EchoMailInboxConfig) => JSON.stringify(['echo-mail', inbox.workspace]);

function keyOf(inbox: EchoMailInboxConfig, projectRoot: string): string {
  if (!projectRoot) throw new Error('echo-mail requires a project context');
  return `GNOSIS_ECHO_ECHOMAIL_${crypto.createHash('sha256').update(JSON.stringify([fs.realpathSync(projectRoot), inbox.id])).digest('hex')}`;
}

export function createEchoMailGrants(store: Pick<MailOAuthStore, 'read' | 'write' | 'remove'>) {
  const read = (key: string): Grant | null => {
    const raw = store.read(key);
    if (!raw) return null;
    try {
      const g = JSON.parse(raw);
      return typeof g?.binding === 'string' && Array.isArray(g.origins) && g.origins.every((o: unknown) => typeof o === 'string') ? g : null;
    } catch {
      return null;
    }
  };
  return {
    /** connected = 読める / stale = 受信口が書き換わった（つなぎ直す）/ none = まだ */
    status(inbox: EchoMailInboxConfig, root: string): { status: 'connected' | 'stale' | 'none'; origins: string[] } {
      const g = read(keyOf(inbox, root));
      if (!g) return { status: 'none', origins: [] };
      return g.binding === bindingOf(inbox) && g.origins.length ? { status: 'connected', origins: [...g.origins] } : { status: 'stale', origins: [] };
    },
    /** 取り出した値を入れてよいサイト。許可が無い・古ければ投げる */
    allowedOrigins(inbox: EchoMailInboxConfig, root: string): string[] {
      const s = this.status(inbox, root);
      if (s.status !== 'connected') throw new Error('Connect this echo-mail inbox in the echo app with an explicitly allowed application origin');
      return s.origins;
    },
    /** 人が画面で確かめたサイトだけを持って許可する（画面の「接続する」から呼ぶ） */
    connect(inbox: EchoMailInboxConfig, root: string, origins: string[]): void {
      const list = [...new Set(origins.map(mailDestination))];
      if (!list.length) throw new Error('Choose at least one application origin');
      store.write(keyOf(inbox, root), JSON.stringify({ binding: bindingOf(inbox), origins: list } satisfies Grant));
    },
    disconnect(inbox: EchoMailInboxConfig, root: string): void {
      store.remove(keyOf(inbox, root));
    },
  };
}

export const echoMailGrants = createEchoMailGrants({ read: readInternalSecretStrict, write: setInternalSecret, remove: deleteInternalSecret });
