/**
 * 通信の細工: アプリの中のブラウザで、決めた要求だけを失敗させる・つながらなくする・遅らせる・止めておく・応答を差し替える。
 * 特定の API が落ちる・遅い環境（社内プロキシ・遮断・復元より先に操作）でだけ起きる不具合を手元で作るため。
 * ここは形と照合と見せ方だけ（純粋。renderer も使う）。当てるのは main（CDP の Fetch）、置き場は net-rules-store。
 */
import { t } from './i18n';

export type NetAction =
  /** 状態コード（と本文）で返す。本物へは流さない */
  | { kind: 'fail'; status: number; body?: string }
  /** つながらない（CDP の Network.ErrorReason） */
  | { kind: 'error'; reason: NetErrorReason }
  /** ms 待ってから本物へ流す */
  | { kind: 'delay'; ms: number }
  /** 人が「通す」「失敗させる」を押すまで止める */
  | { kind: 'hold' }
  /** 指定の応答を返す。本物へは流さない */
  | { kind: 'replace'; status: number; body: string; contentType: string };

export type NetErrorReason = 'ConnectionReset' | 'TimedOut' | 'NameNotResolved' | 'BlockedByClient' | 'ConnectionRefused';

export const NET_ERROR_REASONS: ReadonlyArray<{ id: NetErrorReason; label: string }> = [
  { id: 'ConnectionReset', label: t('切断') },
  { id: 'TimedOut', label: t('時間切れ') },
  { id: 'NameNotResolved', label: t('名前解決できない') },
  { id: 'ConnectionRefused', label: t('接続拒否') },
  { id: 'BlockedByClient', label: t('遮断') },
];

export const NET_ACTION_LABELS: Record<NetAction['kind'], string> = {
  fail: t('失敗させる'),
  error: t('つながらない'),
  delay: t('遅らせる'),
  hold: t('止めておく'),
  replace: t('応答を差し替える'),
};

export type NetRule = {
  id: string;
  enabled: boolean;
  /** '*' = すべて。それ以外は大文字のメソッド名 */
  method: string;
  /** URL 全体に当てるパターン。`*` は何にでも合う（CDP の Fetch の urlPattern と同じ書き方） */
  pattern: string;
  action: NetAction;
  /** 残りの回数。undefined = ずっと。0 になったら切れる */
  times?: number;
  /** 当たった回数 */
  hits: number;
};

/** 通信の一覧の 1 行（main がメモリに持つ。値は伏せずに持つので外へ書かない） */
export type NetEntry = {
  id: string;
  tabId: string;
  /** 始まった時刻（ISO） */
  t: string;
  method: string;
  url: string;
  /** Document / XHR / Fetch / Script / Image / … （CDP の ResourceType） */
  type: string;
  status?: number;
  /** 失敗の理由（net::ERR_… など） */
  error?: string;
  /** 終わるまでの ms */
  ms?: number;
  /** 受け取った大きさ（byte） */
  size?: number;
  mimeType?: string;
  /** 当たった細工の id */
  rule?: string;
  /** 止めた計測・広告の送信の送り先（trackers）。失敗ではない */
  tracker?: string;
  /** 内部トラフィックの印を付けて送った GA の送信（trackers の mark）。送り先の名前 */
  marked?: string;
  /** 止めている（「止めておく」の細工） */
  held?: boolean;
  /** 画面の移動の区切り（この行は要求ではない） */
  nav?: boolean;
};

/** 行を開いたときの中身 */
export type NetDetail = {
  entry: NetEntry;
  requestHeaders: Array<{ name: string; value: string }>;
  requestBody?: string;
  responseHeaders: Array<{ name: string; value: string }>;
  /** テキストの本文（上限で切る）。取れなければ undefined */
  responseBody?: string;
  /** 本文が上限で切れた・画像などで出さない */
  bodyNote?: string;
};

/** 本文を見せる上限（文字） */
export const NET_BODY_LIMIT = 200_000;

/** 値を伏せるヘッダー（押すまで見せない） */
export function isSecretHeader(name: string): boolean {
  return /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)$/i.test(name.trim());
}

/** API の呼び出し（XHR / Fetch / EventSource） */
export const isNetApi = (e: NetEntry): boolean => e.type === 'XHR' || e.type === 'Fetch' || e.type === 'EventSource';

/** 失敗した要求（4xx・5xx・つながらない）。止めた計測・広告の送信は数えない */
export const isNetFailed = (e: NetEntry): boolean => !e.tracker && (Boolean(e.error) || (e.status !== undefined && e.status >= 400));

/** 値を伏せる名前（本文の JSON・フォームの項目、問い合わせ） */
const SECRET_FIELD = /passw|secret|token|otp|credential|api[-_]?key|private[-_]?key|session/i;
/** 秘密らしい名前か（パスワード・トークン・セッション等） */
export const isSecretField = (name: string): boolean => SECRET_FIELD.test(name);
/** 伏せた値の代わり */
export const NET_REDACTED = '***';

const redactValue = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(redactValue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_FIELD.test(k) ? NET_REDACTED : redactValue(x)]));
  return v;
};

/** 本文の秘密（パスワード・トークン）を伏せる。JSON・フォームは項目の名前で、読めない JSON（上限で切れた等）は "名前": "値" の形で */
export function redactNetBody(body: string): string {
  const s = body.trim();
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      return JSON.stringify(redactValue(JSON.parse(s)), null, 2);
    } catch {
      return body.replace(/("([^"\\]|\\.)*"\s*:\s*)("([^"\\]|\\.)*"|[^,}\]\s]+)/g, (m, key: string) => (SECRET_FIELD.test(key) ? `${key}"${NET_REDACTED}"` : m));
    }
  }
  if (/^[^=&\s]+=[^&\s]*(&[^=&\s]+=[^&\s]*)*$/.test(s)) {
    const params = new URLSearchParams(s);
    for (const k of new Set(params.keys())) if (SECRET_FIELD.test(k)) params.set(k, NET_REDACTED);
    return params.toString();
  }
  return body;
}

/** URL の問い合わせの秘密を伏せる */
export function redactNetUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  let hit = false;
  for (const k of new Set(u.searchParams.keys())) {
    if (SECRET_FIELD.test(k)) {
      u.searchParams.set(k, NET_REDACTED);
      hit = true;
    }
  }
  return hit ? u.toString() : url;
}

/**
 * 画面の外（CLI・AI）に渡す通信の中身。資格情報のヘッダー・本文と問い合わせのパスワード・トークンを伏せる
 * （画面は押せば見えるが、外には出さない）
 */
export function redactNetDetail(d: NetDetail): NetDetail {
  const headers = (list: NetDetail['requestHeaders']) => list.map((h) => (isSecretHeader(h.name) || SECRET_FIELD.test(h.name) ? { ...h, value: NET_REDACTED } : h));
  return {
    ...d,
    entry: { ...d.entry, url: redactNetUrl(d.entry.url) },
    requestHeaders: headers(d.requestHeaders),
    responseHeaders: headers(d.responseHeaders),
    ...(d.requestBody !== undefined ? { requestBody: redactNetBody(d.requestBody) } : {}),
    ...(d.responseBody !== undefined ? { responseBody: redactNetBody(d.responseBody) } : {}),
  };
}

const escapeRe = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');

/** パターン（`*` と `?`）を正規表現に。全体一致 */
export function patternToRegExp(pattern: string): RegExp {
  const body = pattern
    .split('')
    .map((c) => (c === '*' ? '.*' : c === '?' ? '.' : escapeRe(c)))
    .join('');
  return new RegExp(`^${body}$`);
}

export function ruleMatches(rule: NetRule, method: string, url: string): boolean {
  if (!rule.enabled || rule.times === 0) return false;
  if (rule.method !== '*' && rule.method.toUpperCase() !== method.toUpperCase()) return false;
  return patternToRegExp(rule.pattern).test(url);
}

/** 最初に合う細工（並びの上が勝つ） */
export function matchRule(rules: readonly NetRule[], method: string, url: string): NetRule | null {
  return rules.find((r) => ruleMatches(r, method, url)) ?? null;
}

/** CDP の Fetch.enable に渡すパターン（on の細工だけ。同じものは 1 つに）。空なら Fetch を止める */
export function fetchPatterns(rules: readonly NetRule[]): string[] {
  return [...new Set(rules.filter((r) => r.enabled && r.times !== 0).map((r) => r.pattern))];
}

const ID_SEGMENT = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,}|[A-Za-z0-9_-]{20,})$/i;

/**
 * 一覧の行から作るときのパターンの初期値: スキームとホストは `*` で始め、パスの番号・UUID・長い id は `*`、
 * 問い合わせは落として `*`（同じ API の別の呼び出しにも当たるように）
 */
export function suggestPattern(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const path = u.pathname
    .split('/')
    .map((seg) => (ID_SEGMENT.test(seg) ? '*' : seg))
    .join('/');
  return `*${u.host}${path}${u.search && !path.endsWith('*') ? '*' : ''}`;
}

/** 細工の短い文（札・一覧・報告） */
export function describeAction(a: NetAction): string {
  switch (a.kind) {
    case 'fail':
      return t('{status} で失敗', { status: a.status });
    case 'error':
      return t('つながらない（{reason}）', { reason: NET_ERROR_REASONS.find((r) => r.id === a.reason)?.label ?? a.reason });
    case 'delay':
      return t('{s} 秒遅らせる', { s: Math.round(a.ms / 100) / 10 });
    case 'hold':
      return t('止めておく');
    case 'replace':
      return t('{status} の応答に差し替え', { status: a.status });
  }
}

export function describeRule(r: NetRule): string {
  const times = r.times === undefined ? '' : t('（残り {n} 回）', { n: r.times });
  return `${r.method === '*' ? '' : `${r.method} `}${r.pattern} → ${describeAction(r.action)}${times}`;
}

/** 有効な細工の数（枠の下の札） */
export function activeRuleCount(rules: readonly NetRule[] | null | undefined): number {
  return (rules ?? []).filter((r) => r.enabled && r.times !== 0).length;
}

const clampStatus = (n: unknown, fallback: number): number => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) && v >= 100 && v <= 599 ? v : fallback;
};

/** 外から来た形（ファイル・IPC）を確かめて直す。読めないものは null */
export function normalizeRule(raw: unknown): NetRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const pattern = typeof r.pattern === 'string' ? r.pattern.trim() : '';
  if (!pattern) return null;
  const a = (r.action && typeof r.action === 'object' ? r.action : {}) as Record<string, unknown>;
  let action: NetAction;
  switch (a.kind) {
    case 'fail':
      action = { kind: 'fail', status: clampStatus(a.status, 500), ...(typeof a.body === 'string' && a.body ? { body: a.body } : {}) };
      break;
    case 'error': {
      const reason = NET_ERROR_REASONS.find((x) => x.id === a.reason)?.id ?? 'ConnectionReset';
      action = { kind: 'error', reason };
      break;
    }
    case 'delay': {
      const ms = Math.round(Number(a.ms));
      action = { kind: 'delay', ms: Number.isFinite(ms) && ms > 0 ? Math.min(ms, 600_000) : 3000 };
      break;
    }
    case 'hold':
      action = { kind: 'hold' };
      break;
    case 'replace':
      action = {
        kind: 'replace',
        status: clampStatus(a.status, 200),
        body: typeof a.body === 'string' ? a.body : '',
        contentType: typeof a.contentType === 'string' && a.contentType.trim() ? a.contentType.trim() : 'application/json',
      };
      break;
    default:
      return null;
  }
  const method = typeof r.method === 'string' && /^[A-Za-z]+$/.test(r.method.trim()) ? r.method.trim().toUpperCase() : '*';
  const timesN = Math.round(Number(r.times));
  const times = r.times === undefined || r.times === null || !Number.isFinite(timesN) ? undefined : Math.max(0, timesN);
  const hits = Math.max(0, Math.round(Number(r.hits)) || 0);
  return {
    id: typeof r.id === 'string' && r.id ? r.id : newRuleId(),
    enabled: r.enabled !== false,
    method,
    pattern,
    action,
    ...(times === undefined ? {} : { times }),
    hits,
  };
}

let ruleSeq = 0;
export function newRuleId(): string {
  return `r${Date.now().toString(36)}${(++ruleSeq).toString(36)}`;
}
