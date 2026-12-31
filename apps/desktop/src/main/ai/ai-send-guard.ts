import { remoteService } from '@gnosis-echo/core';
import type { AiAttachment } from '@gnosis-echo/ai';
import type { AiConnection } from '@gnosis-echo/ai';
import { bedrockEndpoint, vertexEndpoint, type AiProvider } from '@gnosis-echo/ai';
import { t } from '../i18n.ts';

/**
 * Google のログインで読んだ資料（添付）を、どの AI に送ってよいか。
 *
 * 資料だけを外して送ると、資料の名前や、資料をもとに書いた AI の返事が会話の記録で届いてしまう。
 * なので一度でも資料が入った会話は、送れないあいだ会話ごと AI を呼ばない（差し替えても印は残る）。送るたびに確かめる
 * （接続は途中で切られることがあり、仕事は同じ添付を往復ごとに送り続ける）。
 */

const AZURE_HOSTS = ['.openai.azure.com', '.cognitiveservices.azure.com', '.services.ai.azure.com'];

/**
 * この接続に送ってよいか。学習に使われない契約の API だけ。chatgpt は個人のプラン（既定で学習に使われることがある）、
 * compatible と Azure 以外の URL を指す azure は、echo から送り先の扱いが分からない
 */
export function allowsGoogleData(conn: Pick<AiConnection, 'kind' | 'endpoint'>): boolean {
  if (conn.kind === 'anthropic' || conn.kind === 'openai') return true;
  // 送り先が AWS・Google の決まったホストのときだけ（読めなければ送らない）
  if (conn.kind === 'bedrock' || conn.kind === 'vertex') {
    try {
      return Boolean((conn.kind === 'bedrock' ? bedrockEndpoint : vertexEndpoint)(conn.endpoint ?? ''));
    } catch {
      return false;
    }
  }
  if (conn.kind !== 'azure') return false;
  try {
    const url = new URL(conn.endpoint ?? '');
    return url.protocol === 'https:' && AZURE_HOSTS.some((h) => url.hostname.toLowerCase().endsWith(h));
  } catch {
    return false;
  }
}

/** 会話を止めた理由。そのまま会話に出す */
export class GoogleSendBlocked extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleSendBlocked';
  }
}

/** Google のログインで読んだ資料か。URL が読めなければ、そうだとして扱う */
export function readWithGoogleLogin(a: AiAttachment): boolean {
  if (!a.source || a.readWith === 'service-account') return false;
  try {
    return remoteService(a.source) === 'gdrive';
  } catch {
    return true;
  }
}

/** 送れない理由。送ってよければ null */
export async function googleSendBlock(hasGoogleData: boolean, allowed: boolean, connected: () => Promise<boolean>): Promise<string | null> {
  if (!hasGoogleData) return null;
  if (!allowed) {
    return t('この会話には Google でログインして読んだ資料があるので、この AI の接続には送りません。Claude・OpenAI・Azure・Bedrock・Vertex AI の接続に切り替えるか、新しい会話で続けてください。');
  }
  const on = await connected().catch(() => false);
  if (!on) {
    return t('この会話には Google でログインして読んだ資料があり、Google ドライブの接続が切れているので AI に送りません。「設定 → Notion・Google Drive」で接続し直すか、新しい会話で続けてください。');
  }
  return null;
}

/** AI へ送る前に毎回 googleSendBlock を確かめる provider にする。止めるときは GoogleSendBlocked を投げる */
export function guardedProvider(provider: AiProvider, hasGoogleData: boolean, allowed: boolean, connected: () => Promise<boolean>): AiProvider {
  const check = async () => {
    const reason = await googleSendBlock(hasGoogleData, allowed, connected);
    if (reason) throw new GoogleSendBlocked(reason);
  };
  return {
    // 上限で次の接続へ切り替わると変わる（ai-fallback.ts）ので、その時の値を読む
    get label() {
      return provider.label;
    },
    get model() {
      return provider.model;
    },
    structured: async (req) => {
      await check();
      return provider.structured(req);
    },
    turn: async (req) => {
      await check();
      return provider.turn(req);
    },
  };
}
