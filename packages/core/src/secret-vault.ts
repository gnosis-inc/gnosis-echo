import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { editionHome } from './edition';
import { t } from './i18n';

/**
 * 秘密の置き場（1 つの暗号化したファイル）。#1362
 *
 * 前の版は秘密を 1 件ずつ OS のキーチェーンの別の項目に置いていた。mac のキーチェーンは「どのアプリが読んでよいか」を
 * 項目ごとに覚えるので、保存したログインの件数の分だけ確認のダイアログが出ていた。
 * ここでは、キーチェーンには鍵を 1 つだけ置き（ログイン状態の暗号化と同じ GNOSIS_ECHO_SESSION_KEY。session-crypt.ts）、
 * 値はその鍵から作った鍵で暗号化した 1 つのファイルにまとめる。確認は鍵の 1 回だけになる。
 *
 * - 中身は「service + account → 値」の表を AES-256-GCM で暗号化したもの（先頭に印・IV・認証タグ）。ファイルは 0600
 * - 鍵が無いとき（鍵を作らない開発起動・鍵が読めない）は使わない。呼ぶ側が前の版どおりキーチェーンに 1 件ずつ置く
 * - 開けないファイル（鍵が変わった・壊れた）は「空」と取り違えて上書きしない。書くときは理由つきで失敗する
 * - アプリ・ランナー・CLI が同時に書いても消し合わないよう、ロックを取ってから読み直して書き、rename で置き換える
 *
 * 置き場は ~/.gnosis-echo/secrets.sealed（開発版は ~/.gnosis-echo-dev。edition.ts）。試験は GNOSIS_ECHO_SECRETS_VAULT でほかのパスに向ける。
 * このファイルは core の index から export しない（鍵の取り方を差し替えられないように）
 */

/** キーチェーンに残す鍵の名前。これ自身はファイルに入れない */
export const VAULT_EXEMPT = 'GNOSIS_ECHO_SESSION_KEY';

const MAGIC = Buffer.from('GNOSIS-ECHO-SECRETS/1\n');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PATH_ENV = 'GNOSIS_ECHO_SECRETS_VAULT';

let keySource: (() => Buffer | null) | null = null;

/** 鍵の取り方（session-crypt.ts が読み込まれたときに 1 回だけ渡す） */
export function setVaultKeySource(fn: () => Buffer | null): void {
  keySource = fn;
}

export function vaultPath(): string {
  return process.env[PATH_ENV] || path.join(editionHome(), 'secrets.sealed');
}

/** ログイン状態の暗号の鍵から、秘密の置き場の鍵を作る（同じ鍵をそのまま別の用途に使わない） */
export function deriveVaultKey(sessionKey: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', sessionKey, Buffer.alloc(0), 'gnosis-echo secrets vault v1', 32));
}

/** いま使える鍵。無ければ null（呼ぶ側は前の版どおりキーチェーンを使う） */
export function vaultKey(): Buffer | null {
  try {
    return keySource?.() ?? null;
  } catch {
    return null;
  }
}

export class VaultUnreadable extends Error {
  constructor(file: string) {
    super(t('秘密の置き場（{file}）が開けません。鍵が変わったか、ファイルが壊れています。上書きしないので、要らなければファイルを消してください', { file }));
    this.name = 'VaultUnreadable';
  }
}

type Entries = Record<string, string>;

const slot = (service: string, account: string): string => `${service}\u0000${account}`;

function seal(key: Buffer, entries: Entries): Buffer {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(JSON.stringify({ v: 1, entries }), 'utf8'), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

function open(key: Buffer, data: Buffer): Entries | null {
  if (data.length < MAGIC.length + IV_BYTES + TAG_BYTES || !data.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  try {
    const iv = data.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
    const tag = data.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    const text = Buffer.concat([decipher.update(data.subarray(MAGIC.length + IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    const v = JSON.parse(text) as { entries?: unknown };
    if (!v || typeof v.entries !== 'object' || v.entries === null) return null;
    const out: Entries = {};
    for (const [k, x] of Object.entries(v.entries as Record<string, unknown>)) if (typeof x === 'string') out[k] = x;
    return out;
  } catch {
    return null;
  }
}

/** 表を読む。ファイルが無ければ空、あるのに開けなければ throw */
function readEntries(key: Buffer, file: string): Entries {
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
  const entries = open(key, data);
  if (!entries) throw new VaultUnreadable(file);
  return entries;
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** 書き換えのあいだだけ取るロック。持ち主のプロセスが居なくなっていたら取り直す（落ちたあとに保存できなくならないように） */
function withLock<T>(file: string, action: () => T): T {
  const lock = file + '.lock';
  const mine = JSON.stringify({ pid: process.pid, nonce: crypto.randomUUID() });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, mine);
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let owner = 0;
    try {
      owner = Number((JSON.parse(fs.readFileSync(lock, 'utf8')) as { pid?: unknown }).pid) || 0;
    } catch {
      // 書いている途中。少し待つ
    }
    if (owner && !pidAlive(owner)) {
      fs.rmSync(lock, { force: true });
      continue;
    }
    if (Date.now() >= deadline) throw new Error(t('秘密の置き場を別のプロセスが書き換え中です: {file}', { file: lock }));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  try {
    return action();
  } finally {
    try {
      if (fs.readFileSync(lock, 'utf8') === mine) fs.rmSync(lock, { force: true });
    } catch {
      // 消えている
    }
  }
}

function update(key: Buffer, change: (entries: Entries) => boolean): boolean {
  const file = vaultPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return withLock(file, () => {
    const entries = readEntries(key, file);
    if (!change(entries)) return false;
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, seal(key, entries), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  });
}

/** 値。置き場に無ければ undefined。開けなければ throw */
export function vaultGet(key: Buffer, service: string, account: string): string | undefined {
  return readEntries(key, vaultPath())[slot(service, account)];
}

export function vaultSet(key: Buffer, service: string, account: string, value: string): void {
  update(key, (entries) => {
    if (entries[slot(service, account)] === value) return false;
    entries[slot(service, account)] = value;
    return true;
  });
}

/** 消す。あったら true */
export function vaultRemove(key: Buffer, service: string, account: string): boolean {
  return update(key, (entries) => {
    if (!(slot(service, account) in entries)) return false;
    delete entries[slot(service, account)];
    return true;
  });
}
