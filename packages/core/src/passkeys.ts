import fs from 'node:fs';
import path from 'node:path';

/**
 * アプリの中のブラウザ（echo-browser）のパスキー。
 *
 * Electron の Chromium は Mac の Touch ID / iCloud キーチェーンにつながらず（Windows Hello は未確認）、
 * そのままでは navigator.credentials.create / get が返ってこない。そこで CDP の仮想の認証器を
 * タブごとに付け、そこで作られた鍵（秘密鍵を含む）をアカウントごとに保存して持ち回す。
 * 人にとっては「echo のブラウザに入っているパスキー」で、本物の端末のパスキーとは別物
 * （対象のサービスには echo 用のパスキーとして別に登録する）。作る・使うたびに人の確認（Touch ID・Mac のパスワード）を挟む。
 *
 * 保存は Cookie と同じくアプリ設定領域のログイン状態の隣（<account>.passkeys.json）。プロジェクトには置かない。
 * 中身は秘密鍵なので、アプリ側が渡す codec（OS のキーチェーンの鍵で暗号化）を通して書く。
 * 形は CDP の WebAuthn.Credential のまま（addCredential にそのまま戻せるように）。
 */
export type Passkey = {
  /** base64 */
  credentialId: string;
  isResidentCredential: boolean;
  rpId?: string;
  /** PKCS#8 の秘密鍵（base64） */
  privateKey: string;
  userHandle?: string;
  signCount: number;
  largeBlob?: string;
  backupEligibility?: boolean;
  backupState?: boolean;
  userName?: string;
  userDisplayName?: string;
};

/** 保存の暗号化（アプリ側が OS のキーチェーンで実装する）。無ければ平文で書く */
export type PasskeyCodec = { encrypt: (plain: string) => Buffer; decrypt: (data: Buffer) => string };

export function passkeysPath(storageState: string): string {
  return storageState.replace(/\.json$/, '') + '.passkeys.json';
}

/**
 * 保存を読む。無ければ空。あるのに開けない（暗号の鍵が違う・壊れている）ときは null
 * （呼ぶ側は上書きしない。消すと対象に登録した鍵を失う）。平文（JSON の配列）のまま書かれたものも読む
 */
export function readPasskeys(file: string, codec?: PasskeyCodec): Passkey[] | null {
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch {
    return [];
  }
  try {
    const text = data[0] === 0x5b /* [ */ || !codec ? data.toString('utf8') : codec.decrypt(data);
    const raw = JSON.parse(text) as unknown;
    return Array.isArray(raw) ? raw.filter(isPasskeyLike) : null;
  } catch {
    return null;
  }
}

/** 保存を書く（隣に書いてから置き換える）。空なら消す */
export function writePasskeys(file: string, list: Passkey[], codec?: PasskeyCodec): void {
  if (list.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const text = JSON.stringify(list, null, 2);
  fs.writeFileSync(tmp, codec ? codec.encrypt(text) : text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * 2 つの並びを credentialId で合わせる。同じ鍵は署名の回数が多い方（同じなら後ろ）を取る
 * （回数が戻るとサービスが複製された鍵とみなして弾くことがある）。並びは先に出た順
 */
export function mergePasskeys(base: Passkey[], incoming: Passkey[]): Passkey[] {
  const out = new Map<string, Passkey>();
  for (const p of [...base, ...incoming]) {
    const prev = out.get(p.credentialId);
    out.set(p.credentialId, prev && prev.signCount > p.signCount ? { ...p, ...prev } : { ...prev, ...p });
  }
  return [...out.values()];
}

/** このホストのページが使ってよい rpId か（ホストそのもの、またはその親のドメイン） */
export function rpIdAllowed(rpId: string, host: string): boolean {
  const r = rpId.toLowerCase();
  const h = host.toLowerCase();
  return r !== '' && (h === r || h.endsWith(`.${r}`));
}

/** このページ（host）が rpId で頼んだときに渡す鍵の id。rpId がこのページのものでなければ空 */
export function passkeyIdsFor(list: Passkey[], rpId: string, host: string): string[] {
  if (!rpIdAllowed(rpId, host)) return [];
  return list.filter((p) => p.rpId === rpId).map((p) => p.credentialId);
}

/** このホストのページから見えるパスキー（右タブ「データ」に出す） */
export function passkeysForHost(list: Passkey[], host: string): Passkey[] {
  return list.filter((p) => p.rpId !== undefined && rpIdAllowed(p.rpId, host));
}

/** 一覧に出す要約（秘密鍵は出さない） */
export type PasskeyInfo = { id: string; rpId: string; userName: string };

export function passkeyInfos(list: Passkey[]): PasskeyInfo[] {
  return list.filter((p) => p.rpId).map((p) => ({ id: p.credentialId, rpId: p.rpId ?? '', userName: p.userName || p.userDisplayName || '' }));
}

/**
 * 保存から 1 つ消す（設定の「保存したログイン」から。ブラウザを開いていないとき）。消したら true。
 * 開けない保存は上書きしない（ほかの鍵を失う）ので throw
 */
export function removePasskey(file: string, id: string, codec?: PasskeyCodec): boolean {
  const list = readPasskeys(file, codec);
  if (list === null) throw new Error('passkeys locked');
  const next = list.filter((p) => p.credentialId !== id);
  if (next.length === list.length) return false;
  writePasskeys(file, next, codec);
  return true;
}

function isPasskeyLike(p: unknown): p is Passkey {
  return typeof p === 'object' && p !== null && typeof (p as Passkey).credentialId === 'string' && typeof (p as Passkey).privateKey === 'string' && typeof (p as Passkey).signCount === 'number';
}
