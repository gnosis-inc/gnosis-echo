import { safeStorage, systemPreferences } from 'electron';
import type { PasskeyCodec } from '@gnosis-echo/core';

/**
 * echo-browser のパスキーの守り（OS に頼る部分）。
 * - 保存の暗号化: OS のキーチェーン（Mac）/ DPAPI（Windows）の鍵で暗号化する（safeStorage）。使えない OS では平文（0600）
 * - 人の確認: 作る・使うたびに Touch ID（指が無い Mac・断ったときは Mac のパスワード）。Electron に確認の手段が無い OS では通す
 */
export function passkeyCodec(): PasskeyCodec | undefined {
  if (!safeStorage.isEncryptionAvailable()) return undefined;
  return {
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (data) => safeStorage.decryptString(data),
  };
}

/** reason は OS の確認の画面に出る（「echo が〜しようとしています」の〜） */
export async function confirmPasskey(reason: string): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  try {
    await systemPreferences.promptTouchID(reason);
    return true;
  } catch {
    return false;
  }
}
