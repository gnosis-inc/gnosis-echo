/**
 * 1 件に収まらない値を、キーチェーンの複数の項目に分けて置く（Windows の資格情報は 1 件 UTF-16 で 1280 文字まで）。
 *
 * 元の名前の項目には目印（組・件数・照合用のハッシュ）だけを置き、中身は別の項目に置く。目印を書き換えるのは中身を
 * 全部書いた後なので、途中で失敗しても前の値が残る。中身の項目名は 2 組 × 件数の上限の固定の並びで、キーチェーンを
 * 列挙できなくても残骸まで必ず消せる。上限を超えない値は今までどおり 1 件に置く。
 * アプリと CLI が同じ項目を同時に書いても壊れないよう、書き換えと削除はプロセスをまたいで順番にする。
 * 上限が無い OS（limit が Infinity）では分けず、目印も解釈しない。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from './i18n';

export const WINDOWS_CREDENTIAL_CHARS = 1280;
/** ページが作った長い値で、1 回の保存から大量の項目を作らせない。Windows で約 4 万文字（JSON キーは約 2,400 文字） */
const MAX_PIECES = 32;

const MARK_PREFIX = 'gnosis-echo-chunks:';
const MARK = /^gnosis-echo-chunks:v1:([ab]):([1-9][0-9]?):([0-9a-f]{16})$/;

type Group = 'a' | 'b';

/** キーチェーンの出し入れ。get は無ければ null か throw */
export interface KeychainSlots {
  get(service: string, account: string): string | null;
  set(service: string, account: string, value: string): void;
  remove(service: string, account: string): boolean;
}

/** 分けて置いた値が読めない（欠け・食い違い）。「無い」と取り違えると作り直しや別の資格情報への切り替えが起きるので分ける */
export class KeychainValueBroken extends Error {
  constructor() {
    super(t('キーチェーンの値の一部が読めません。保存し直してください'));
    this.name = 'KeychainValueBroken';
  }
}

/** 消せなかった項目が残っている。「無かった」とは別で、呼び出し側は名前を残してやり直せるようにする */
export class KeychainRemoveFailed extends Error {
  constructor(message = t('キーチェーンの値の一部を消せませんでした')) {
    super(message);
    this.name = 'KeychainRemoveFailed';
  }
}

const LOCK_WAIT_MS = 10_000;
/** これより古いロックは、持ち主が落ちた跡とみなす（1 回の書き換えは項目数 × 数ミリ秒）。待つ時間より短くして、落ちた跡で失敗させない */
const LOCK_STALE_MS = 5_000;

function withKeychainLock<T>(service: string, account: string, fn: () => T): T {
  const id = createHash('sha256').update(`${service}|${account}`.toLowerCase()).digest('hex').slice(0, 32);
  const file = path.join(os.tmpdir(), `gnosis-echo-keychain-${id}.lock`);
  const giveUpAt = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(file, 'wx'));
      break;
    } catch (e) {
      // Windows は消している途中のファイルに EPERM / EACCES / EBUSY を返す
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) fs.rmSync(file, { force: true });
    } catch {
      // 持ち主が消した直後なら、次の周で取れる
    }
    if (Date.now() > giveUpAt) throw new Error(t('キーチェーンを別の処理が使っています。少し待ってやり直してください'));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  try {
    return fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

export const isNoEntryError = (e: unknown): boolean => /no matching entry|not found/i.test(e instanceof Error ? e.message : String(e));

const digest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

// `#` は秘密の名前に使えないので、テスト資産から中身の項目は引けない
const pieceAccount = (account: string, group: Group, i: number): string => `${account}#${group}#${i}`;
const pieceService = (service: string): string => `${service}-chunks`;

/** 文字を壊さないよう、サロゲートペアの間では切らない */
export function splitForKeychain(value: string, limit: number): string[] {
  const out: string[] = [];
  for (let at = 0; at < value.length; ) {
    let end = Math.min(at + limit, value.length);
    const last = value.charCodeAt(end - 1);
    if (end < value.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    out.push(value.slice(at, end));
    at = end;
  }
  return out;
}

/** 組の中身を全部消す。消せないものが残れば false。もともと無い項目は消せた扱い */
function sweep(slots: KeychainSlots, service: string, account: string, group: Group): boolean {
  let clean = true;
  for (let i = 0; i < MAX_PIECES; i++) {
    try {
      slots.remove(pieceService(service), pieceAccount(account, group, i));
    } catch (e) {
      if (!isNoEntryError(e)) clean = false;
    }
  }
  return clean;
}

function readHead(slots: KeychainSlots, service: string, account: string): string | null {
  try {
    return slots.get(service, account);
  } catch (e) {
    if (isNoEntryError(e)) return null;
    throw e;
  }
}

export function writeKeychainValue(slots: KeychainSlots, service: string, account: string, value: string, limit: number): void {
  if (limit === Infinity) {
    slots.set(service, account, value);
    return;
  }
  withKeychainLock(service, account, () => writeSplit(slots, service, account, value, limit));
}

function writeSplit(slots: KeychainSlots, service: string, account: string, value: string, limit: number): void {
  // 読めないまま書くと、今の値が使っている組を壊しうるので止める
  const active = MARK.exec(readHead(slots, service, account) ?? '')?.[1] as Group | undefined;
  // 目印と同じ形で始まる値は、そのまま置くと目印と読み違えるので短くても分ける
  if (value.length <= limit && !value.startsWith(MARK_PREFIX)) {
    slots.set(service, account, value);
    const clean = [sweep(slots, service, account, 'a'), sweep(slots, service, account, 'b')];
    if (clean.includes(false)) throw new KeychainRemoveFailed(t('保存しましたが、前の値の一部を消せませんでした。もう一度保存してください'));
    return;
  }
  const chunks = splitForKeychain(value, limit);
  if (chunks.length > MAX_PIECES) throw new Error(t('値が長すぎてキーチェーンに保存できません'));
  const group: Group = active === 'a' ? 'b' : 'a';
  // 前の残骸を消せないまま進むと残っていることを誰も知らないので、今の値を保ったまま止める
  if (!sweep(slots, service, account, group)) throw new KeychainRemoveFailed();
  try {
    chunks.forEach((chunk, i) => slots.set(pieceService(service), pieceAccount(account, group, i), chunk));
    slots.set(service, account, `${MARK_PREFIX}v1:${group}:${chunks.length}:${digest(value)}`);
  } catch (e) {
    sweep(slots, service, account, group);
    throw e;
  }
  if (!sweep(slots, service, account, group === 'a' ? 'b' : 'a')) {
    throw new KeychainRemoveFailed(t('保存しましたが、前の値の一部を消せませんでした。もう一度保存してください'));
  }
}

function readPieces(slots: KeychainSlots, service: string, account: string, head: string): string {
  const m = MARK.exec(head);
  if (!m || Number(m[2]) > MAX_PIECES) throw new KeychainValueBroken();
  let joined = '';
  for (let i = 0; i < Number(m[2]); i++) {
    let part: string | null;
    try {
      part = slots.get(pieceService(service), pieceAccount(account, m[1] as Group, i));
    } catch {
      throw new KeychainValueBroken();
    }
    if (!part) throw new KeychainValueBroken();
    joined += part;
  }
  if (digest(joined) !== m[3]) throw new KeychainValueBroken();
  return joined;
}

/**
 * 値を読む。無ければ null。分けた値が読めなければ KeychainValueBroken（欠けたままの値は返さない）。
 * 読んでいる間に別のプロセスが書き換えると古い中身が消えるので、書き換えが終わるのを待って目印から読み直す
 */
export function readKeychainValue(slots: KeychainSlots, service: string, account: string, limit: number): string | null {
  const head = slots.get(service, account);
  if (limit === Infinity || !head?.startsWith(MARK_PREFIX)) return head;
  try {
    return readPieces(slots, service, account, head);
  } catch (e) {
    if (!(e instanceof KeychainValueBroken)) throw e;
    try {
      return withKeychainLock(service, account, () => {
        const again = slots.get(service, account);
        return again?.startsWith(MARK_PREFIX) ? readPieces(slots, service, account, again) : again;
      });
    } catch (e2) {
      throw e2 instanceof KeychainValueBroken ? e2 : e;
    }
  }
}

/** 消す。中身を消せなければ目印を残して throw し、やり直せるようにする（残ったことを隠さない） */
export function removeKeychainValue(slots: KeychainSlots, service: string, account: string, limit: number): boolean {
  if (limit === Infinity) return slots.remove(service, account);
  try {
    return withKeychainLock(service, account, () => {
      const swept = [sweep(slots, service, account, 'a'), sweep(slots, service, account, 'b')];
      if (swept.includes(false)) throw new KeychainRemoveFailed();
      return slots.remove(service, account);
    });
  } catch (e) {
    if (isNoEntryError(e)) return false;
    // ロックを取れない・目印を消せないのも、残っているのに「無かった」とは言わない
    throw e instanceof KeychainRemoveFailed ? e : new KeychainRemoveFailed(e instanceof Error ? e.message : undefined);
  }
}
