import { t } from './i18n.ts';

/**
 * AI の接続の API キーを settings.json に平文で置かないための封。中身は OS の鍵（Electron の safeStorage）で暗号化し、
 * 印を付けた文字列にして apiKey にそのまま入れる（読むのは AI を呼ぶ直前の createProvider だけで、ほかの処理は値を運ぶだけ）。
 * 印の無い値は平文として読む（前の版の保存・暗号化が使えない環境・開発起動）。
 */
export type KeyCrypt = {
  /** 暗号化できなければ null */
  encrypt: (plain: string) => Buffer | null;
  /** 開けなければ null */
  decrypt: (data: Buffer) => string | null;
};

const MARK = 'gnosis-echo-sealed:v1:';

export function isSealedKey(stored: string): boolean {
  return stored.startsWith(MARK);
}

/** 封をする。開けることを確かめてから返し、暗号化が使えないときは平文のまま（キーを失うよりよい） */
export function sealAiKey(plain: string, crypt: KeyCrypt): string {
  if (!plain || isSealedKey(plain)) return plain;
  try {
    const data = crypt.encrypt(plain);
    return data && crypt.decrypt(data) === plain ? MARK + data.toString('base64') : plain;
  } catch {
    return plain;
  }
}

/** AI を呼ぶ直前に開く。開けないキーは偽のキーとして送らず、入れ直すよう知らせる */
export function openAiKey(stored: string, crypt: KeyCrypt | undefined, label: string): string {
  if (!isSealedKey(stored)) return stored;
  let plain: string | null = null;
  try {
    plain = crypt?.decrypt(Buffer.from(stored.slice(MARK.length), 'base64')) ?? null;
  } catch {
    // 下で知らせる
  }
  if (plain === null) throw new Error(t('AI の接続「{label}」の API キーを読めません。設定 → AI の接続 で入れ直してください', { label }));
  return plain;
}

/** 平文のキーが残っているか（ChatGPT プランはキーを持たない） */
export function hasPlainKey(list: Array<{ apiKey: string }> | undefined): boolean {
  return (list ?? []).some((c) => c.apiKey && !isSealedKey(c.apiKey));
}

/** 平文のキーが残っていれば封をした一覧を返す。変わるものが無ければ null（書き込まない）。断られたら残りは試さない（確認を繰り返さない） */
export function sealConnections<C extends { apiKey: string }>(list: C[] | undefined, crypt: KeyCrypt): C[] | null {
  if (!list) return null;
  let refused = false;
  const next = list.map((c) => {
    if (refused || !c.apiKey || isSealedKey(c.apiKey)) return c;
    const apiKey = sealAiKey(c.apiKey, crypt);
    refused = apiKey === c.apiKey;
    return { ...c, apiKey };
  });
  return next.some((c, i) => c.apiKey !== list[i].apiKey) ? next : null;
}
