import { blockedSite, mergePasskeys, readPasskeys, writePasskeys, type Passkey, type PasskeyCodec } from '@gnosis-echo/core';
import type { SecretSource } from '../app/vault.ts';

/**
 * 共通のセッションのパスキー（<共通のセッション>.passkeys.json、秘密鍵入り）を、同じアカウントの端末へ運ぶ（vault.ts がサーバーに読めない形で運ぶ）。
 * 項目は 1 鍵ずつ `k:<credentialId>`。同じ鍵が両方で使われたら署名の回数が多い方を取る（mergePasskeys）。
 * 届いたものは受け取る側でも確かめ直す: 名前と中身の id が同じ・rpId はドメインの形で開かせないサイトでない・形と大きさ。
 * テスト先ごとのアカウントのパスキーは運ばない（テスト先の置き場が端末ごとに違う）。
 */

const K = 'k:';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const optStr = (v: unknown, max: number): boolean => v === undefined || (typeof v === 'string' && v.length <= max);
const optBool = (v: unknown): boolean => v === undefined || typeof v === 'boolean';
const b64 = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9+/_=-]+$/.test(v);

/** ドメインの形で、開かせないサイトでない rpId */
export function okRpId(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 253 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(v)) return false;
  return !blockedSite(`https://${v}/`);
}

/** 届いたパスキーを受け取るか */
export function acceptPasskeyItem(key: string, value: unknown): boolean {
  if (!key.startsWith(K) || !b64(key.slice(K.length), 1024)) return false;
  if (value === undefined) return true;
  if (!isObj(value) || value.credentialId !== key.slice(K.length)) return false;
  if (!b64(value.privateKey, 8192) || typeof value.isResidentCredential !== 'boolean' || !okRpId(value.rpId)) return false;
  if (typeof value.signCount !== 'number' || !Number.isInteger(value.signCount) || value.signCount < 0 || value.signCount > 0xffffffff) return false;
  return optStr(value.userHandle, 1024) && optStr(value.largeBlob, 16384) && optStr(value.userName, 512) && optStr(value.userDisplayName, 512) && optBool(value.backupEligibility) && optBool(value.backupState);
}

/** 決まった項目だけで組み立てる */
function pick(v: Passkey): Passkey {
  const out: Passkey = { credentialId: v.credentialId, isResidentCredential: v.isResidentCredential, rpId: v.rpId, privateKey: v.privateKey, signCount: v.signCount };
  for (const k of ['userHandle', 'largeBlob', 'userName', 'userDisplayName'] as const) if (typeof v[k] === 'string') out[k] = v[k];
  for (const k of ['backupEligibility', 'backupState'] as const) if (typeof v[k] === 'boolean') out[k] = v[k];
  return out;
}

/**
 * file = 共通のセッションのパスキーの保存（passkeysPath(commonSessionPath(...))）。
 * applied = 当てたあとに、開いているタブへ写す（removed = 消えた鍵の id）
 */
export function passkeySecretSource(o: { file: () => string; codec: () => PasskeyCodec | undefined; applied: (removed: string[]) => void | Promise<void> }): SecretSource {
  const read = (): Passkey[] => {
    const list = readPasskeys(o.file(), o.codec());
    // 開けない保存を「鍵が無い」として送ると、ほかの端末の鍵まで消してしまう
    if (list === null) throw new Error('passkeys are locked');
    return list;
  };
  return {
    kind: 'passkeys',
    read: () => {
      const out: Record<string, unknown> = {};
      for (const p of read()) if (p.rpId) out[K + p.credentialId] = p;
      return out;
    },
    apply: async (patch) => {
      const removed: string[] = [];
      const incoming: Passkey[] = [];
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) removed.push(k.slice(K.length));
        else incoming.push(pick(v as Passkey));
      }
      const current = read().filter((p) => !removed.includes(p.credentialId));
      writePasskeys(o.file(), mergePasskeys(current, incoming), o.codec());
      await o.applied(removed);
    },
    accept: acceptPasskeyItem,
  };
}
