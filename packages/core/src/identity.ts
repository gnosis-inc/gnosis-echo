/**
 * この PC の「誰が・どこで」（設計書「実行記録のデータモデル」の actor / host）。
 *
 * サインインが無い間の「誰が」は、この PC で作ったランダムな id ＋ 設定の「あなたの名前」。
 * 「どこで」はインストールごとのランダムな id ＋ 人が付ける名前（既定はホスト名）。
 *
 * settings.json とは別ファイル（userData/identity.json）にするのは、アプリと CLI が同じものを
 * 読み書きするため（CLI はアプリの設定ファイルには触らない）。
 * テレメトリの匿名 ID とは別物: あれは外に出すもの、これは記録に残すもの。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Actor, Host } from './records';

export type LocalIdentity = {
  /** この PC の利用者を指すランダム値。サインインしたらユーザー id に紐づける。 */
  actorId: string;
  /** 設定の「あなたの名前」。空なら表には PC の名前が出る。 */
  name?: string;
  /** インストールごとのランダム値。 */
  hostId: string;
  /** PC の名前。既定はホスト名で、人が変えられる。 */
  hostLabel?: string;
};

export const IDENTITY_FILE = 'identity.json';

/** 読む。無ければ作って保存する（アプリと CLI のどちらが先に動いても同じ id になる）。 */
export function loadOrCreateIdentity(userDataDir: string): LocalIdentity {
  const file = path.join(userDataDir, IDENTITY_FILE);
  let current: Partial<LocalIdentity> = {};
  try {
    current = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LocalIdentity>;
  } catch {
    /* 無い・壊れている → 作り直す */
  }
  const next: LocalIdentity = {
    actorId: typeof current.actorId === 'string' && current.actorId ? current.actorId : crypto.randomUUID(),
    hostId: typeof current.hostId === 'string' && current.hostId ? current.hostId : crypto.randomUUID(),
    ...(typeof current.name === 'string' && current.name.trim() ? { name: current.name.trim() } : {}),
    hostLabel:
      typeof current.hostLabel === 'string' && current.hostLabel.trim()
        ? current.hostLabel.trim()
        : safeHostname(),
  };
  if (JSON.stringify(current) !== JSON.stringify(next)) {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
    } catch {
      /* 書けなくても今回は next を使う */
    }
  }
  return next;
}

export function saveIdentity(userDataDir: string, patch: Partial<Pick<LocalIdentity, 'name' | 'hostLabel'>>): LocalIdentity {
  const current = loadOrCreateIdentity(userDataDir);
  const next: LocalIdentity = { ...current };
  if ('name' in patch) {
    const v = patch.name?.trim();
    if (v) next.name = v;
    else delete next.name;
  }
  if ('hostLabel' in patch) {
    const v = patch.hostLabel?.trim();
    next.hostLabel = v || safeHostname();
  }
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(userDataDir, IDENTITY_FILE), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function actorOf(identity: LocalIdentity): Actor {
  return { kind: 'local', id: identity.actorId, ...(identity.name ? { name: identity.name } : {}) };
}

export function hostOf(identity: LocalIdentity, kind: 'desktop' | 'cli'): Host {
  return { kind, id: identity.hostId, ...(identity.hostLabel ? { label: identity.hostLabel } : {}) };
}

function safeHostname(): string {
  try {
    // "sotas-MacBook-Pro.local" → "sotas-MacBook-Pro"
    return os.hostname().replace(/\.local$/i, '');
  } catch {
    return '';
  }
}

/**
 * アプリ（Electron）の userData と同じ場所。CLI がログイン状態・記録 DB・identity を
 * アプリと共有するために使う。GNOSIS_ECHO_USER_DATA で明示もできる。
 */
export function appUserDataDir(): string {
  if (process.env.GNOSIS_ECHO_USER_DATA) return process.env.GNOSIS_ECHO_USER_DATA;
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
  const base =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'))
        : (process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'));
  return path.join(base, '@gnosis-echo', 'desktop');
}
