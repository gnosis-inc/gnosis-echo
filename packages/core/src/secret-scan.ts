/**
 * 外へ出す文（Issue の題・本文など）の中の、秘密らしい値を形で見つけて伏せる（gitleaks の規則に倣う）。
 * 鍵の形（AWS・GitHub・GitLab・Slack・Stripe・Google・OpenAI/Anthropic・秘密鍵・JWT）と、
 * 名前が秘密らしい「名前=値」「"名前": "値"」「Authorization: Bearer 値」、URL の中のユーザー:パスワードを見る。
 * 伏せた所は [REDACTED:規則名] にする（何が伏せられたかは分かり、値は残らない。言語によらない印）
 */

export type SecretHit = { rule: string; count: number };

type Rule = { id: string; re: RegExp; /** 伏せるのは何番目の括弧か（無ければ一致全体） */ group?: number };

const RULES: Rule[] = [
  { id: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'aws-access-key', re: /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[A-Z0-9]{16}\b/g },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g },
  { id: 'gitlab-token', re: /\bgl(?:pat|dt|ptt|rt|cbt|soat|ft|imt|agent)-[A-Za-z0-9_-]{20,}/g },
  { id: 'slack-token', re: /\bxox[abposre]-[A-Za-z0-9-]{10,}/g },
  { id: 'slack-webhook', re: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_+-]{20,}/g },
  { id: 'stripe-key', re: /\b(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{10,}/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'ai-api-key', re: /\bsk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { id: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g },
  { id: 'authorization', re: /\b(?:authorization|proxy-authorization)\s*[:=]\s*["']?(?:Bearer|Basic|Token|Bot)\s+([A-Za-z0-9._~+/=-]{8,})/gi, group: 1 },
  { id: 'bearer', re: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g, group: 1 },
  { id: 'url-credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`<>]+:([^\s/@"'`<>]+)@/gi, group: 1 },
  // 名前が秘密らしい代入（password=… / "api_key": "…" / token: …）。値が短いもの・伏せ済みは見ない
  {
    id: 'secret-assignment',
    re: /\b[\w.-]*(?:passw(?:or)?d|passwd|pwd|secret|token|api[-_]?key|apikey|access[-_]?key|private[-_]?key|client[-_]?secret|credential|session[-_]?id)[\w.-]*["']?\s*[:=]\s*["']?([^\s"'`,;&<>)}\]]{6,})/gi,
    group: 1,
  },
];

const mark = (rule: string) => `[REDACTED:${rule}]`;

/** 文の中の秘密らしい値を伏せる。hits は規則ごとの数（伏せていなければ空） */
export function maskSecrets(text: string): { text: string; hits: SecretHit[] } {
  const counts = new Map<string, number>();
  let out = text;
  for (const r of RULES) {
    out = out.replace(r.re, (m: string, ...args: unknown[]) => {
      const g = r.group ? (args[r.group - 1] as string | undefined) : undefined;
      const target = r.group ? g : m;
      if (!target || target.startsWith('[REDACTED') || /^\*+$/.test(target)) return m;
      counts.set(r.id, (counts.get(r.id) ?? 0) + 1);
      if (!r.group) return mark(r.id);
      const at = m.lastIndexOf(target);
      return `${m.slice(0, at)}${mark(r.id)}${m.slice(at + target.length)}`;
    });
  }
  return { text: out, hits: [...counts].map(([rule, count]) => ({ rule, count })) };
}

/** 伏せた数の合計 */
export const maskedCount = (hits: SecretHit[]): number => hits.reduce((n, h) => n + h.count, 0);
