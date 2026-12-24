import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { probeInternalSecret, setInternalSecret, type SecretProbe } from './secrets';
import { deriveVaultKey, setVaultKeySource, VAULT_EXEMPT } from './secret-vault';

/**
 * ログイン状態の保存（storageState）の暗号化。Cookie・localStorage はそのまま「ログイン済みの本人」なので、
 * 同じユーザーで動く別のプロセスがファイルを読むだけで成りすませないようにする。
 *
 * 鍵は OS のキーチェーン（ツール自身の秘密 GNOSIS_ECHO_SESSION_KEY）に 1 つ。Electron の safeStorage を使わないのは、
 * 同じファイルをランナー（ELECTRON_RUN_AS_NODE の子プロセス）と CLI（ふつうの Node）も読み書きするため。
 * 中身は AES-256-GCM（先頭に印・IV・認証タグ）。印の無いファイルは平文として読む（前の版の保存・人が渡した --storage）。
 *
 * キーチェーンを見るかは環境変数で決める（ライブラリとして読み込んだだけではキーチェーンに触らない。試験が本物の鍵を作らないように）:
 *   - `GNOSIS_ECHO_SESSION_KEYCHAIN=create` 鍵が無ければ作る。**単一起動の権利を取った配布版のアプリ本体が起動時に 1 回だけ**使う（prepareSessionKey）
 *   - `GNOSIS_ECHO_SESSION_KEYCHAIN=read` 鍵があれば使う（開発起動・CLI・子のランナー）
 *   - `GNOSIS_ECHO_SESSION_KEY=<base64 32 バイト>` 鍵を直接渡す（CI・キーチェーンの無い環境。キーチェーンより先に見る）
 * mac のキーチェーンの項目は作ったアプリ（の署名）に結び付き、ほかのアプリは許可なしでは読めない。開発起動や CLI（node）に
 * 作らせると、配布版がその鍵を読めず平文で書き続ける（2026-10-31 に起きた）ので、作るのは配布版だけにする。
 * あるのに読めない鍵は作り直さない（上書きすると、それで暗号化した保存がすべて開けなくなる）。
 * 鍵が無い・読めないときは平文で書く（0600）。状態は sessionKeyState で見る。
 */

const KEY_NAME = VAULT_EXEMPT;
const MODE_ENV = 'GNOSIS_ECHO_SESSION_KEYCHAIN';
const MAGIC = Buffer.from('GNOSIS-ECHO-SESSION/1\n');
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * 鍵の状態。env = 環境変数の鍵 / keychain = キーチェーンの鍵 / none = 鍵が無い（作らない設定） / unreadable = あるのに読めない・壊れている /
 * off = キーチェーンを見ない設定・キーチェーンが使えない
 */
export type SessionKeyState = 'env' | 'keychain' | 'none' | 'unreadable' | 'off';

let cached: { mode: string; key: Buffer | null; state: SessionKeyState } | null = null;

function decodeKey(text: string | undefined): Buffer | null {
  if (!text) return null;
  const key = Buffer.from(text.trim(), 'base64');
  return key.length === 32 ? key : null;
}

/** 鍵の置き場（キーチェーン。試験は代役を渡す） */
export type SessionKeyStore = { probe: () => SecretProbe; create: (value: string) => void };

const keychainStore: SessionKeyStore = {
  probe: () => probeInternalSecret(KEY_NAME),
  create: (value) => setInternalSecret(KEY_NAME, value),
};

type KeyResult = { key: Buffer | null; state: SessionKeyState };

/** 置き場から鍵を取る。create のときは、項目が無いと分かった場合に限って作る（読めない・壊れている鍵は上書きしない） */
export function loadSessionKey(mode: 'create' | 'read', store: SessionKeyStore): KeyResult {
  let found = store.probe();
  if (found.state === 'none' && mode === 'create') {
    try {
      store.create(crypto.randomBytes(32).toString('base64'));
    } catch {
      // 作れなければ平文のまま
    }
    // 同時に作った別のプロセスがあれば、キーチェーンに残った方に揃える
    found = store.probe();
  }
  if (found.state === 'ok') {
    const key = decodeKey(found.value);
    return key ? { key, state: 'keychain' } : { key: null, state: 'unreadable' };
  }
  return { key: null, state: found.state === 'unavailable' ? 'off' : found.state };
}

/**
 * アプリ本体が起動時に呼ぶ。mayCreate（配布版で、単一起動の権利を取った本体）なら鍵が無ければ作り、環境変数を read にする。
 * 子プロセス（ランナー・CLI）は起動の仕方によらず環境変数を受け継ぐので、read で動き、鍵を作らない。
 * 権利を取ってから作るのは、同時に起動した 2 つが別々の鍵を作り、後の方が上書きして先の方の保存を開けなくしないため
 */
export function prepareSessionKey(mayCreate: boolean, store: SessionKeyStore = keychainStore): void {
  if (mayCreate && !decodeKey(process.env[KEY_NAME])) cached = { mode: 'read', ...loadSessionKey('create', store) };
  process.env[MODE_ENV] = 'read';
}

/** いまの鍵と状態 */
function resolveKey(): KeyResult {
  const fromEnv = decodeKey(process.env[KEY_NAME]);
  if (fromEnv) return { key: fromEnv, state: 'env' };
  const mode = process.env[MODE_ENV] ?? '';
  if (cached && cached.mode === mode) return cached;
  const result: KeyResult = mode === 'create' || mode === 'read' ? loadSessionKey(mode, keychainStore) : { key: null, state: 'off' };
  cached = { mode, ...result };
  return result;
}

function sessionKey(): Buffer | null {
  return resolveKey().key;
}

// 秘密（保存したログインなど）も同じ鍵から作った鍵で 1 つのファイルにまとめる（secret-vault.ts、#1362）。
// キーチェーンの項目を鍵の 1 つにして、確認のダイアログを件数の分だけ出さないため
setVaultKeySource(() => {
  const key = sessionKey();
  return key ? deriveVaultKey(key) : null;
});

/** ログイン状態の保存の暗号の鍵の状態（起動時の記録・画面の表示用。鍵そのものは返さない） */
export function sessionKeyState(): SessionKeyState {
  return resolveKey().state;
}

/** 暗号化された保存か（中身は見ない） */
export function isSealedSession(data: Buffer): boolean {
  return data.length >= MAGIC.length && data.subarray(0, MAGIC.length).equals(MAGIC);
}

/** 書く中身にする。鍵があれば暗号化、無ければ平文のまま */
export function sealSession(text: string): Buffer {
  const key = sessionKey();
  if (!key) return Buffer.from(text, 'utf8');
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

/** 読んだ中身を文字列に戻す。暗号化されていて開けない（鍵が無い・違う・壊れている）ときは null */
export function openSession(data: Buffer): string | null {
  if (!isSealedSession(data)) return data.toString('utf8');
  const key = sessionKey();
  if (!key) return null;
  try {
    const iv = data.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
    const tag = data.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data.subarray(MAGIC.length + IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** ログイン状態の保存ではない隣のファイル（保存したログイン・ログイン画面の見立て・パスキー・タブの並び） */
const NOT_STATE = /\.(login|meta|passkeys)\.json$|^(layout|index)\.json$/;

/**
 * 前の版が平文で書いたログイン状態の保存を暗号化し直す（アプリの起動時に 1 回）。鍵が無ければ何もしない。
 * ログイン状態の形（cookies と origins の並び）をしている .json だけを書き換える。書き換えた数を返す
 */
export function sealStoredSessions(dirs: string[]): number {
  if (!sessionKey()) return 0;
  let count = 0;
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(file);
        continue;
      }
      if (!e.isFile() || !e.name.endsWith('.json') || NOT_STATE.test(e.name)) continue;
      try {
        const data = fs.readFileSync(file);
        if (isSealedSession(data)) continue;
        const raw = JSON.parse(data.toString('utf8')) as { cookies?: unknown; origins?: unknown };
        if (!Array.isArray(raw.cookies) || !Array.isArray(raw.origins)) continue;
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, sealSession(data.toString('utf8')), { mode: 0o600 });
        fs.renameSync(tmp, file);
        count++;
      } catch {
        // 読めない・形の違うファイルは触らない
      }
    }
  };
  for (const d of dirs) walk(d);
  return count;
}
