import { DISCOVERY_PATH, billingStatusProblem, creditsProblem, type BillingCheckout, type BillingStatus, type WorkspaceCredits } from '@gnosis-echo/protocol';
import { t } from '../i18n.ts';

/**
 * 設定 → プラン（#1191）。今のワークスペースのプランを見せ、支払いの画面を OS の既定のブラウザで開く。
 *
 * - 有料の機能を使えるかはサーバーがそのたびに決める（403 not_available）。ここはその判定を変えない
 * - プランを変えられるのは管理者だけ（サーバーがトークンの所属で確かめる。ここはボタンを出すかを決めるだけ）
 * - Checkout・Customer Portal は Stripe のページ。決済サイトは echo のブラウザで開かない決まり（#252）なので、
 *   例外は足さずに既定のブラウザで開く。開くのは Stripe のホスト画面の URL だけ
 * - 支払いの結果はサーバーが Stripe の通知で書く。戻ってきても何も書かず、読み直すだけ
 * - クレジットの残りと内訳（gnosis-echo-server#51）は、サーバーが credits を申告しているときだけ読む（自前のサーバーでは欄を出さない）
 */

export type BillingView = {
  signedIn: boolean;
  /** 見ているワークスペースの id。所属が無ければ null */
  workspace: string | null;
  /** 所属しているワークスペース（どれの契約を見ているかを名前で出し、切り替える） */
  workspaces: Array<{ id: string; name: string }>;
  /** サーバーが billing に対応していなければ null */
  billing: BillingStatus | null;
  error?: string;
  /** クレジットの残りと内訳。サーバーが credits を申告していない・読めなければ null */
  credits: WorkspaceCredits | null;
  creditsError?: string;
};

type Res = { ok: boolean; status: number; json: () => Promise<unknown> };

export type BillingDeps = {
  server: () => string;
  token: () => Promise<string | null>;
  /** 所属と今のワークスペース（WorkspaceService.status） */
  workspaces: () => Promise<{ items: Array<{ id: string; name: string }>; current: string | null }>;
  fetch: (url: string, init: { method?: string; headers: Record<string, string>; body?: string; redirect: 'error'; signal: AbortSignal }) => Promise<Res>;
  openExternal: (url: string) => Promise<void>;
};

const TIMEOUT_MS = 20_000;
/** 申告（対応機能）を覚えておく長さ。サーバーの入れ替えで変わることがあるので長くは持たない */
const DISCOVERY_TTL_MS = 10 * 60_000;
/** Stripe のホスト画面（Checkout・Customer Portal） */
const STRIPE_HOSTS = ['checkout.stripe.com', 'billing.stripe.com'];

/** 開いてよい支払いの画面か（https の Stripe のホスト画面だけ） */
export function stripePageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && STRIPE_HOSTS.includes(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

export class BillingService {
  private deps: BillingDeps;
  private discovered: { base: string; at: number; features: string[] } | null = null;

  constructor(deps: BillingDeps) {
    this.deps = deps;
  }

  /** workspace を省けば今のワークスペース。所属していない id なら今のワークスペースに戻す */
  async status(want?: unknown): Promise<BillingView> {
    const token = await this.deps.token().catch(() => null);
    if (!token) return { signedIn: false, workspace: null, workspaces: [], billing: null, credits: null };
    const ws = await this.deps.workspaces().catch(() => ({ items: [], current: null }));
    const workspaces = ws.items.map((w) => ({ id: w.id, name: w.name }));
    const workspace = typeof want === 'string' && workspaces.some((w) => w.id === want) ? want : ws.current;
    if (!workspace) return { signedIn: true, workspace: null, workspaces, billing: null, credits: null };
    const [plan, credits] = await Promise.all([this.plan(token, workspace), this.credits(token, workspace)]);
    return { signedIn: true, workspace, workspaces, ...plan, ...credits };
  }

  private async plan(token: string, workspace: string): Promise<Pick<BillingView, 'billing' | 'error'>> {
    try {
      const res = await this.call(token, 'GET', `/v1/workspaces/${encodeURIComponent(workspace)}/billing`);
      if (res.status === 404) return { billing: null };
      const body = await this.body(res, t('プランを読めませんでした（{status}）', { status: String(res.status) }));
      if (billingStatusProblem(body)) throw new Error(t('プランの応答を読めませんでした'));
      return { billing: body as BillingStatus };
    } catch (e) {
      return { billing: null, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** クレジットの残りと内訳。申告が無いサーバーでは読まない */
  private async credits(token: string, workspace: string): Promise<Pick<BillingView, 'credits' | 'creditsError'>> {
    if (!(await this.features()).includes('credits')) return { credits: null };
    try {
      const res = await this.call(token, 'GET', `/v1/workspaces/${encodeURIComponent(workspace)}/credits`);
      const body = await this.body(res, t('クレジットを読めませんでした（{status}）', { status: String(res.status) }));
      if (creditsProblem(body)) throw new Error(t('クレジットの応答を読めませんでした'));
      return { credits: body as WorkspaceCredits };
    } catch (e) {
      return { credits: null, creditsError: e instanceof Error ? e.message : String(e) };
    }
  }

  /** サーバーの申告（対応機能）。読めなければ空（申告が無いものとして欄を出さない） */
  private async features(): Promise<string[]> {
    let base: string;
    try {
      base = new URL(this.deps.server()).href.replace(/\/$/, '');
    } catch {
      return [];
    }
    const d = this.discovered;
    if (d && d.base === base && Date.now() - d.at < DISCOVERY_TTL_MS) return d.features;
    try {
      const res = await this.deps.fetch(`${base}${DISCOVERY_PATH}`, { headers: {}, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      const list = res.ok ? ((await res.json()) as { features?: unknown } | null)?.features : null;
      if (!Array.isArray(list)) return [];
      const features = list.filter((f): f is string => typeof f === 'string');
      this.discovered = { base, at: Date.now(), features };
      return features;
    } catch {
      return [];
    }
  }

  /** workspace のプランを変える（画面に出していたワークスペースを必ず渡す）。契約が無ければ Checkout、あれば支払いの管理の画面を開く */
  async checkout(want: unknown, plan: unknown): Promise<BillingCheckout['kind']> {
    if (typeof plan !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(plan)) throw new Error(t('プランを選べませんでした'));
    const { token, workspace } = await this.target(want);
    const res = await this.call(token, 'POST', `/v1/workspaces/${encodeURIComponent(workspace)}/billing/checkout`, JSON.stringify({ plan }));
    const body = (await this.body(res, t('支払いの画面を開けませんでした（{status}）', { status: String(res.status) }))) as Partial<BillingCheckout>;
    const url = stripePageUrl(body.url);
    if (!url || (body.kind !== 'checkout' && body.kind !== 'portal')) throw new Error(t('支払いの画面を開けませんでした'));
    await this.deps.openExternal(url);
    return body.kind;
  }

  /** workspace の支払いの管理（解約・カード・領収書）の画面を開く */
  async portal(want: unknown): Promise<void> {
    const { token, workspace } = await this.target(want);
    const res = await this.call(token, 'POST', `/v1/workspaces/${encodeURIComponent(workspace)}/billing/portal`);
    const body = (await this.body(res, t('支払いの画面を開けませんでした（{status}）', { status: String(res.status) }))) as { url?: unknown };
    const url = stripePageUrl(body.url);
    if (!url) throw new Error(t('支払いの画面を開けませんでした'));
    await this.deps.openExternal(url);
  }

  /** 操作の対象。画面で見ていたワークスペースを受け、所属していなければ断る（別のワークスペースの契約を操作しない） */
  private async target(want: unknown): Promise<{ token: string; workspace: string }> {
    const token = await this.deps.token().catch(() => null);
    if (!token) throw new Error(t('サインインし直してください'));
    const ws = await this.deps.workspaces().catch(() => ({ items: [], current: null }));
    if (typeof want !== 'string' || !ws.items.some((w) => w.id === want)) throw new Error(t('ワークスペースに入っていません'));
    return { token, workspace: want };
  }

  private async call(token: string, method: string, path: string, body?: string): Promise<Res> {
    let base: URL;
    try {
      base = new URL(this.deps.server());
    } catch {
      throw new Error(t('サーバーの URL が正しくありません'));
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    try {
      return await this.deps.fetch(`${base.href.replace(/\/$/, '')}${path}`, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new Error(t('サーバーに接続できませんでした'));
    }
  }

  private async body(res: Res, fallback: string): Promise<unknown> {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (res.ok) return body;
    const detail = (body as { detail?: unknown } | null)?.detail;
    if (res.status === 401) throw new Error(t('サインインし直してください'));
    if (res.status === 403 && detail === 'not_admin') throw new Error(t('プランを変えられるのはワークスペースの管理者だけです'));
    if (res.status === 403 && detail === 'no_customer') throw new Error(t('まだ支払いを始めていません'));
    throw new Error(fallback);
  }
}
