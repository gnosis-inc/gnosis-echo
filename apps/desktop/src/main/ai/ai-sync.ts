import type { SecretSource } from '../app/vault.ts';
import { t } from '../i18n.ts';
import type { AiConnection, AiKind, AiSettings } from '@gnosis-echo/ai';

/**
 * AI の接続を、キーと一緒に同じアカウントの端末へ運ぶ（vault.ts がサーバーに読めない形で運ぶ）。
 * 項目は接続ごと（`c:<id>`）。一覧を丸ごと置き換えず、接続ごとに新しい方に合わせるので、
 * その端末にしかない接続は消えない（別の端末で消したものだけ消える）。
 * 既定の接続は運ばない（端末ごとに選ぶ。ほかの端末の操作で、この端末のテストを回す AI が替わらないように）。
 * ChatGPT プランの接続はこの端末のログイン情報を指すので運ばない。echo のサーバーの AI の接続も運ばない（キーが無く、ワークスペースごとに自動で出る）。届いたキーは今と同じく OS の鍵で封をして置く。
 */

const KINDS: readonly AiKind[] = ['anthropic', 'openai', 'azure', 'compatible', 'bedrock', 'vertex'];
const C = 'c:';
const ID = /^[A-Za-z0-9_-]{1,100}$/;

type Shared = { label: string; kind: AiKind; apiKey: string; model: string; endpoint?: string };

const str = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;

/** 届いた項目を受け取るか */
export function acceptAiItem(key: string, value: unknown): boolean {
  if (!key.startsWith(C) || !ID.test(key.slice(C.length))) return false;
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  return (
    str(c.label, 200) &&
    KINDS.includes(c.kind as AiKind) &&
    str(c.apiKey, 4096) &&
    str(c.model, 200) &&
    (c.endpoint === undefined || (str(c.endpoint, 2048) && /^https?:\/\//i.test(c.endpoint as string)))
  );
}

// echo のサーバーの AI はキーが無く、ワークスペースごとにアプリが作るので運ばない（#1397）
const shared = (c: AiConnection) => c.kind !== 'chatgpt' && c.kind !== 'echo' && ID.test(c.id);

export function aiSecretSource(o: {
  read: () => AiSettings;
  write: (patch: AiSettings) => void;
  /** 封をしたキーを開く。開けなければ null */
  open: (stored: string) => string | null;
  /** 置くキーの形にする（封をする） */
  seal: (plain: string) => string;
}): SecretSource {
  return {
    kind: 'ai',
    read: () => {
      const s = o.read();
      const out: Record<string, unknown> = {};
      for (const c of s.aiConnections ?? []) {
        if (!shared(c)) continue;
        const apiKey = o.open(c.apiKey);
        // 読めないキーを「無い」として送ると、ほかの端末の接続を消してしまうので、この回はやめる
        if (apiKey === null) throw new Error(t('AI の接続「{label}」の API キーを読めないため、共有できませんでした', { label: c.label }));
        const v: Shared = { label: c.label, kind: c.kind, apiKey, model: c.model, ...(c.endpoint ? { endpoint: c.endpoint } : {}) };
        out[C + c.id] = v;
      }
      return out;
    },
    apply: (patch) => {
      const s = o.read();
      let list = [...(s.aiConnections ?? [])];
      for (const [k, v] of Object.entries(patch)) {
        if (!k.startsWith(C)) continue;
        const id = k.slice(C.length);
        const cur = list.find((c) => c.id === id);
        if (cur && !shared(cur)) continue;
        if (v === undefined) {
          list = list.filter((c) => c.id !== id);
          continue;
        }
        const r = v as Shared;
        // 決まった項目だけで組み立てる。キーが同じなら今の封をそのまま使う（封をし直さない）
        const apiKey = cur && o.open(cur.apiKey) === r.apiKey ? cur.apiKey : o.seal(r.apiKey);
        const next: AiConnection = { id, label: r.label, kind: r.kind, apiKey, model: r.model, ...(r.endpoint ? { endpoint: r.endpoint } : {}) };
        list = cur ? list.map((c) => (c.id === id ? next : c)) : [...list, next];
      }
      // 既定はこの端末のまま（消えたときは、手で消したときと同じく先頭）
      const def = s.aiDefaultConnection;
      o.write({ aiConnections: list, aiDefaultConnection: list.some((c) => c.id === def) ? def : list[0]?.id });
    },
    accept: acceptAiItem,
  };
}
