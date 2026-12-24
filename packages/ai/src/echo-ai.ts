import type { AiConnection, AiSettings } from './ai-connections.ts';
import { t } from './i18n.ts';

/**
 * echo のサーバーが用意する AI（protocol の ai.md、#1397）。
 *
 * サーバーの一覧（GET /v1/workspaces/:id/ai）がモデルを返すワークスペースでだけ、AI の接続「echo」を自動で作る。
 * 料金プランはアプリで判断しない（一覧が返るかで決める）。キーは持たず、サインインのトークンで呼ぶ。
 * ここは electron に依存しない（読む・決めるだけ。ダイアログと保存は main）。
 */

export type EchoAiApi = 'anthropic' | 'openai';
export type EchoAiModel = { id: string; api: EchoAiApi; label: string };

/** 一覧を読んだ結果。unknown は「分からない」（通信できない・サインインの確かめ直し・サーバーの障害）で、何も変えない */
export type EchoAiState = { state: 'ok'; models: EchoAiModel[] } | { state: 'no_credits' } | { state: 'gone' } | { state: 'unknown' };

/** 設定に残すもの。asked: ワークスペースごとに切り替えを聞いた答え。prevDefault: echo を既定にする前の既定（使えなくなったら戻す） */
export type EchoAiSettings = AiSettings & { aiEchoAsked?: Record<string, 'yes' | 'no'>; aiEchoPrevDefault?: string };

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/;
const TIMEOUT_MS = 15_000;

export const echoConnectionId = (workspace: string) => `echo-${workspace}`;

/** SDK に渡す base URL（Anthropic SDK は /v1/messages、OpenAI SDK は /chat/completions を足す） */
export function echoBaseUrl(server: string, workspace: string, api: EchoAiApi): string {
  let base: URL;
  try {
    base = new URL(server);
  } catch {
    throw new Error(t('サーバーの URL が正しくありません'));
  }
  return `${base.href.replace(/\/$/, '')}/v1/workspaces/${encodeURIComponent(workspace)}/ai/${api}`;
}

/** 接続のモデルの話し方。一覧に無いモデル（会話で選んだ古い名前など）は名前で見当を付ける */
export function echoModelApi(conn: Pick<AiConnection, 'model' | 'models'>): EchoAiApi {
  const found = conn.models?.find((m) => m.id === conn.model);
  if (found) return found.api;
  return /^claude-/.test(conn.model) ? 'anthropic' : 'openai';
}

/**
 * SDK に渡す fetch。呼ぶたびにサインインのトークンを読んで Authorization に入れる（SDK が付けるキーの見出しは消す）。
 * 転送（3xx）には従わない。
 * サインインしていなければ送らずに止める
 */
export function echoAiFetch(token: () => Promise<string | null>, f: typeof fetch = fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const tok = await token().catch(() => null);
    if (!tok) throw Object.assign(new Error(t('echo にサインインし直してください')), { status: 401 });
    const headers = new Headers(init?.headers);
    headers.delete('x-api-key');
    headers.set('authorization', `Bearer ${tok}`);
    // 転送には従わない（サーバーが転送を返しても、トークンと本文を別の送り先へ渡さない）
    return f(input, { ...init, headers, redirect: 'error' });
  }) as typeof fetch;
}

/** GET の返事のモデルの一覧。形の合わないものは外す */
export function echoModelsFrom(body: unknown): EchoAiModel[] | null {
  const models = (body as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return null;
  const out: EchoAiModel[] = [];
  for (const m of models) {
    const r = m as Record<string, unknown> | null;
    if (!r || typeof r.id !== 'string' || !MODEL_ID.test(r.id) || (r.api !== 'anthropic' && r.api !== 'openai')) continue;
    if (out.some((x) => x.id === r.id)) continue;
    out.push({ id: r.id, api: r.api, label: typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 100) : r.id });
  }
  return out;
}

type Res = { ok: boolean; status: number; json: () => Promise<unknown> };

/** ワークスペースの AI の一覧を読む。断りの形（ai.md）で「使えない」と「分からない」を分ける */
export async function readEchoAi(o: {
  server: string;
  token: string | null;
  workspace: string | null;
  fetch: (url: string, init: { headers: Record<string, string>; redirect: 'error'; signal: AbortSignal }) => Promise<Res>;
}): Promise<EchoAiState> {
  if (!o.token || !o.workspace) return { state: 'gone' };
  let base: string;
  try {
    base = new URL(o.server).href.replace(/\/$/, '');
  } catch {
    return { state: 'unknown' };
  }
  let res: Res;
  try {
    res = await o.fetch(`${base}/v1/workspaces/${encodeURIComponent(o.workspace)}/ai`, {
      headers: { Authorization: `Bearer ${o.token}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { state: 'unknown' };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.ok) {
    const models = echoModelsFrom(body);
    if (!models) return { state: 'unknown' };
    return models.length ? { state: 'ok', models } : { state: 'gone' };
  }
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (res.status === 403 && detail === 'no_credits') return { state: 'no_credits' };
  // 契約が無い・切れた・所属していない・この口が無いサーバー
  if (res.status === 403 || res.status === 404) return { state: 'gone' };
  // 401（トークンの確かめ直し）・429・5xx は一時的なことがあるので、接続は変えない
  return { state: 'unknown' };
}

/** 新しく作るときのモデル: Claude の Opus、無ければ Claude、無ければ先頭 */
export function preferredEchoModel(models: EchoAiModel[]): string {
  return (models.find((m) => m.api === 'anthropic' && m.id.includes('opus')) ?? models.find((m) => m.api === 'anthropic') ?? models[0])!.id;
}

/** reconcile の結果。patch を設定に書き、ask なら切り替えるかを聞き、reverted なら戻したことを知らせる */
export type EchoReconcile = {
  patch: EchoAiSettings | null;
  /** 切り替えるか聞く（答えは answerEcho で書く） */
  ask: string | null;
  /** echo が使えなくなり、既定を戻した先の接続の名前（戻す先が無ければ空文字） */
  reverted: string | null;
};

/**
 * 一覧を読んだ結果を設定に映す（書くものを返すだけ）。
 * - 今のワークスペースではない echo の接続は消す（ワークスペースを替えた）。既定だったら新しい方を既定にする
 * - ok: 接続を作るか、モデルの一覧を更新する。ほかに接続が無ければ既定にし、あれば 1 回だけ聞く
 * - no_credits: 接続を残して印を付ける
 * - gone: 接続を消し、既定だったら前の既定に戻す
 * - unknown: ワークスペースを替えた分のほかは変えない
 */
export function reconcileEcho(s: EchoAiSettings, workspace: string | null, result: EchoAiState): EchoReconcile {
  const list = s.aiConnections ?? [];
  const id = workspace ? echoConnectionId(workspace) : null;
  const def = s.aiDefaultConnection && list.some((c) => c.id === s.aiDefaultConnection) ? s.aiDefaultConnection : list[0]?.id;
  const defIsEcho = list.find((c) => c.id === def)?.kind === 'echo';
  const stale = list.filter((c) => c.kind === 'echo' && c.id !== id);
  const cur = list.find((c) => c.id === id && c.kind === 'echo');
  let next = list.filter((c) => !stale.includes(c));
  const out: EchoAiSettings = {};
  let ask: string | null = null;
  let reverted: string | null = null;
  const others = next.filter((c) => c.kind !== 'echo');
  /** echo をやめて前の既定（無ければ echo 以外の先頭）へ */
  const revert = () => {
    const back = others.find((c) => c.id === s.aiEchoPrevDefault) ?? others[0];
    out.aiDefaultConnection = back?.id;
    out.aiEchoPrevDefault = undefined;
    reverted = back?.label ?? '';
  };

  if (result.state === 'ok' && id && workspace) {
    const model = cur && result.models.some((m) => m.id === cur.model) ? cur.model : preferredEchoModel(result.models);
    const conn: AiConnection = { id, label: cur?.label ?? 'echo', kind: 'echo', apiKey: '', model, workspace, models: result.models };
    next = cur ? next.map((c) => (c.id === id ? conn : c)) : [...next, conn];
    if (!cur) {
      if (defIsEcho) out.aiDefaultConnection = id;
      else if (others.length === 0) out.aiDefaultConnection = id;
      // 前に echo を選んでいた（サインインし直した・契約が戻った）なら、聞かずに echo へ戻す
      else if (s.aiEchoAsked?.[workspace] === 'yes') Object.assign(out, { aiDefaultConnection: id, aiEchoPrevDefault: def });
      else if (!s.aiEchoAsked?.[workspace]) ask = workspace;
    }
  } else if (result.state === 'no_credits' && cur) {
    next = next.map((c) => (c.id === cur.id ? { ...c, blocked: 'no_credits' as const } : c));
  } else if (result.state === 'gone' && cur) {
    next = next.filter((c) => c.id !== cur.id);
    if (def === cur.id) revert();
  }
  // ワークスペースを替えて、前の echo が既定だったのに今のワークスペースの echo が無い
  if (defIsEcho && stale.some((c) => c.id === def) && !next.some((c) => c.kind === 'echo') && out.aiDefaultConnection === undefined && reverted === null) revert();

  const changed = JSON.stringify(next) !== JSON.stringify(list) || Object.keys(out).length > 0;
  return { patch: changed ? { ...out, aiConnections: next } : null, ask, reverted };
}

/** 既定を echo にする（前の既定を覚えておき、使えなくなったら戻す。このワークスペースでは echo を選んだと覚える） */
export function chooseEcho(s: EchoAiSettings, id: string): EchoAiSettings {
  const list = s.aiConnections ?? [];
  const prev = s.aiDefaultConnection && list.some((c) => c.id === s.aiDefaultConnection) ? s.aiDefaultConnection : list[0]?.id;
  const prevIsEcho = list.find((c) => c.id === prev)?.kind === 'echo';
  const ws = list.find((c) => c.id === id)?.workspace;
  return { aiDefaultConnection: id, ...(prevIsEcho ? {} : { aiEchoPrevDefault: prev }), ...(ws ? { aiEchoAsked: { ...(s.aiEchoAsked ?? {}), [ws]: 'yes' as const } } : {}) };
}

/**
 * 人が既定を選んだ（設定・CLI）。echo なら chooseEcho、echo からほかへ替えたなら、そのワークスペースでは echo を選ばないと覚える
 * （サインインし直したときに echo へ戻さない）。どちらでもなければ既定だけ
 */
export function pickDefault(s: EchoAiSettings, id: string): EchoAiSettings {
  const list = s.aiConnections ?? [];
  const next = list.find((c) => c.id === id);
  if (next?.kind === 'echo') return chooseEcho(s, id);
  const cur = list.find((c) => c.id === s.aiDefaultConnection);
  if (cur?.kind === 'echo' && cur.workspace) return { aiDefaultConnection: id, aiEchoAsked: { ...(s.aiEchoAsked ?? {}), [cur.workspace]: 'no' } };
  return { aiDefaultConnection: id };
}

/** 聞いた答えを書く。yes なら既定を echo に */
export function answerEcho(s: EchoAiSettings, workspace: string, yes: boolean): EchoAiSettings {
  const asked = { ...(s.aiEchoAsked ?? {}), [workspace]: yes ? ('yes' as const) : ('no' as const) };
  const id = echoConnectionId(workspace);
  if (!yes || !(s.aiConnections ?? []).some((c) => c.id === id)) return { aiEchoAsked: asked };
  return { ...chooseEcho(s, id), aiEchoAsked: asked };
}
