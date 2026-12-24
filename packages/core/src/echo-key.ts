import crypto from 'node:crypto';
import { openItem, sealItem } from './vault-crypto';

/**
 * echo の鍵（アプリ無しで回す。設計: Notion「アプリ無しで回す: echo の鍵 1 本で秘密を取る」）。
 *
 * アプリは CI の鍵ごとに「箱」（サーバーの vault/ci/<box>/box.json）を作り、テスト先ごとに選んだ秘密だけを、
 * その箱だけの鍵で暗号化して置く。CI に渡すのは 1 本の文字列（echo の鍵）で、中身はサーバーの URL・アカウント（sub）・
 * その箱を読むだけのトークン（protocol の vault-tokens）・箱の名前と鍵。CI は共有の本体（ほかの秘密）を暗号文も取れない。
 *
 * **この文字列は秘密そのもの。** ログ・結果・画面の記録に出さない。漏れたらアプリで外す（トークンと箱が消える）。
 */
export const ECHO_KEY_PREFIX = 'gek2.';
/** CI に echo の鍵を渡す環境変数 */
export const ECHO_KEY_ENV = 'GNOSIS_ECHO_KEY';

export type EchoKey = {
  v: 2;
  /** サーバーの URL */
  server: string;
  /** アカウント（サインインの sub） */
  user: string;
  /** 箱を読むだけのトークン（echo_vault_…） */
  token: string;
  /** 箱の名前（vault/ci/<box>/）と、箱だけの鍵（32 バイト、base64url） */
  box: string;
  key: string;
};

/** 箱に入れる AI の接続（共有の AI の項目と同じ形。ChatGPT プランは入れない） */
export type CiBoxAi = { id: string; label: string; kind: 'anthropic' | 'openai' | 'azure' | 'compatible' | 'bedrock' | 'vertex'; apiKey: string; model: string; endpoint?: string };

/**
 * 箱の中身。テスト先 1 つ分。種類は作るときに選んだものだけが入る。
 *   ai:      選んだ AI の接続
 *   secrets: そのテスト先で登録したテストの秘密（fill の valueFrom が指す名前 → 値と使えるページ）
 */
export type CiBox = {
  v: 1;
  /** テスト先の名前（画面に出す名前。確かめ用） */
  target: string;
  /** アプリが置いた時刻 */
  at: string;
  ai?: CiBoxAi[];
  secrets?: Record<string, { value: string; origins: string[] }>;
};

/** 箱の置き場 */
export const ciBoxName = (box: string) => `vault/ci/${box}/box.json`;

const B64URL = /^[A-Za-z0-9_-]+$/;
const BOX = /^[A-Za-z0-9_-]{1,64}$/;

export function newCiBox(): { box: string; key: Buffer } {
  return { box: crypto.randomBytes(12).toString('base64url'), key: crypto.randomBytes(32) };
}

export function encodeEchoKey(k: EchoKey): string {
  return ECHO_KEY_PREFIX + Buffer.from(JSON.stringify(k)).toString('base64url');
}

/** 形が違えば null（どこが違うかは言わない。値を出さないため） */
export function decodeEchoKey(text: string | undefined): EchoKey | null {
  const s = text?.trim();
  if (!s?.startsWith(ECHO_KEY_PREFIX)) return null;
  const body = s.slice(ECHO_KEY_PREFIX.length);
  if (!B64URL.test(body)) return null;
  let k: Partial<EchoKey>;
  try {
    k = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<EchoKey>;
  } catch {
    return null;
  }
  const str = (v: unknown, re: RegExp = B64URL) => typeof v === 'string' && v.length > 0 && v.length <= 4096 && re.test(v);
  let server: URL | null = null;
  try {
    server = typeof k.server === 'string' ? new URL(k.server) : null;
  } catch {
    server = null;
  }
  const ok =
    k.v === 2 &&
    !!server &&
    (server.protocol === 'https:' || (server.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname))) &&
    str(k.user) &&
    str(k.token) &&
    k.token!.startsWith('echo_vault_') &&
    str(k.box, BOX) &&
    str(k.key) &&
    Buffer.from(k.key!, 'base64url').length === 32;
  return ok ? (k as EchoKey) : null;
}

/** 箱の中身を暗号化した形（サーバーに置くもの）。seq は置くたびに増やす */
export function sealCiBox(key: Buffer, user: string, box: string, seq: number, content: CiBox): Buffer {
  const data = sealItem(key, user, 0, seq, ciBoxName(box), Buffer.from(JSON.stringify(content)));
  return Buffer.from(JSON.stringify({ v: 1, seq, data }));
}

/** サーバーから取った箱を開く。開けない・形が違えば null */
export function openCiBox(key: Buffer, user: string, box: string, raw: Buffer): { seq: number; content: CiBox } | null {
  try {
    const env = JSON.parse(raw.toString('utf8')) as { v?: unknown; seq?: unknown; data?: unknown };
    if (env.v !== 1 || !Number.isSafeInteger(env.seq) || typeof env.data !== 'string') return null;
    const plain = openItem(key, user, 0, env.seq as number, ciBoxName(box), env.data);
    if (!plain) return null;
    const content = JSON.parse(plain.toString('utf8')) as CiBox;
    return content && content.v === 1 && typeof content.target === 'string' ? { seq: env.seq as number, content } : null;
  } catch {
    return null;
  }
}
