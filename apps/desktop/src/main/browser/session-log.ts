import fs from 'node:fs';
import path from 'node:path';

/**
 * アプリの中のブラウザのログイン状態の出入り（保存を読んだ・Cookie を入れた・書き戻した／書かなかった理由）を
 * userData/logs/browser-sessions.log に 1 行ずつ残す。「開き直したらログインが消えた」を後から追うため。
 * Cookie の値・URL のクエリは書かない（名前と件数、URL は origin とパスだけ）
 */
const MAX_BYTES = 2_000_000;

let dir: string | null = null;

export function initSessionLog(userData: string): void {
  dir = path.join(userData, 'logs');
}

export function sessionLog(message: string): void {
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'browser-sessions.log');
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.1`);
    } catch {
      // まだ無い
    }
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, 'utf8');
  } catch {
    // 記録できなくてもブラウザは動かす
  }
}

/** URL を origin とパスだけに（クエリ・ハッシュにトークンが乗ることがある） */
export function logUrl(url: string): string {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.origin}${u.pathname}` : u.protocol;
  } catch {
    return '?';
  }
}
