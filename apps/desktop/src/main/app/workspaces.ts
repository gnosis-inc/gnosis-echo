import { t } from '../i18n.ts';

/**
 * ワークスペース（チーム）。SaaS では Clerk の Organization（#577）。
 *
 * - 所属はサーバーの `GET /v1/workspaces` で引く（サーバーがトークンの claim か Clerk の Backend API で確かめる）。
 *   デスクトップはトークンの中身を見て所属を決めない
 * - 「今のワークスペース」はこの PC の設定。所属から外れていれば最初の 1 つに戻る
 * - 作る・招待する・メンバーを管理するのは Clerk の Account Portal（既定のブラウザ）。入力欄はアプリに増やさない。
 *   Portal の場所と「組織が使えるか」は発行元の `/v1/environment`（Clerk の Frontend API、公開の情報）で読む。
 *   Clerk 以外の発行元ではボタンを出さない
 */

export type Workspace = { id: string; name: string; role: string };

/** Account Portal。enabled は発行元で組織（Organizations）が有効か */
export type WorkspacePortal = { enabled: boolean; create?: string; manage?: string };

export type WorkspaceStatus = {
  signedIn: boolean;
  items: Workspace[];
  /** 今のワークスペースの id。所属が無ければ null */
  current: string | null;
  /** 発行元が Clerk でない・読めないときは null */
  portal: WorkspacePortal | null;
  error?: string;
};

type Res = { ok: boolean; status: number; json: () => Promise<unknown> };

export type WorkspaceDeps = {
  server: () => string;
  /** サインインしていなければ null */
  token: () => Promise<string | null>;
  /** サインインの発行元（https://clerk.…）。無ければ null */
  issuer: () => string | null;
  fetch: (url: string, init?: { headers?: Record<string, string>; redirect?: 'error'; signal?: AbortSignal }) => Promise<Res>;
  /** この PC の設定に残した今のワークスペース */
  selected: () => string | undefined;
  setSelected: (id: string | undefined) => void;
  openExternal: (url: string) => Promise<void>;
};

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const TIMEOUT_MS = 10_000;

/** サーバーの応答をワークスペースの一覧へ。形が違えば throw */
export function workspacesFrom(body: unknown): Workspace[] {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) throw new Error(t('ワークスペースの応答を読めませんでした'));
  return items.map((w) => {
    const v = (w ?? {}) as Record<string, unknown>;
    if (typeof v.id !== 'string' || !ID.test(v.id)) throw new Error(t('ワークスペースの応答を読めませんでした'));
    return { id: v.id, name: typeof v.name === 'string' && v.name.trim() ? v.name.trim() : v.id, role: typeof v.role === 'string' ? v.role : '' };
  });
}

/** 所属のうち今のもの。残した id が所属に無ければ最初の 1 つ */
export function currentOf(items: Workspace[], selected: string | undefined): string | null {
  if (selected && items.some((w) => w.id === selected)) return selected;
  return items[0]?.id ?? null;
}

/** Clerk の Frontend API の /v1/environment から Account Portal の場所を。https 以外の URL は使わない */
export function portalFrom(body: unknown): WorkspacePortal | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const display = b.display_config as Record<string, unknown> | undefined;
  const org = b.organization_settings as Record<string, unknown> | undefined;
  if (!display || !org) return null;
  const url = (v: unknown) => {
    if (typeof v !== 'string') return undefined;
    try {
      const u = new URL(v);
      return u.protocol === 'https:' && !u.username && !u.password ? u.href : undefined;
    } catch {
      return undefined;
    }
  };
  const create = url(display.create_organization_url);
  const manage = url(display.organization_profile_url);
  return { enabled: org.enabled === true, ...(create ? { create } : {}), ...(manage ? { manage } : {}) };
}

export class WorkspaceService {
  private portal: { issuer: string; value: WorkspacePortal | null; at: number } | null = null;

  private deps: WorkspaceDeps;

  constructor(deps: WorkspaceDeps) {
    this.deps = deps;
  }

  async status(): Promise<WorkspaceStatus> {
    const token = await this.deps.token().catch(() => null);
    const portal = await this.readPortal();
    if (!token) return { signedIn: false, items: [], current: null, portal };
    try {
      const items = await this.list(token);
      return { signedIn: true, items, current: currentOf(items, this.deps.selected()), portal };
    } catch (e) {
      return { signedIn: true, items: [], current: null, portal, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 今のワークスペースの id（ほかの機能が使う）。所属が引けなければ null */
  async current(): Promise<string | null> {
    const s = await this.status();
    return s.current;
  }

  /** 今のワークスペースを替える。所属していない id は受けない */
  async select(id: unknown): Promise<WorkspaceStatus> {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error(t('ワークスペースを選べませんでした'));
    const s = await this.status();
    if (!s.items.some((w) => w.id === id)) throw new Error(t('ワークスペースを選べませんでした'));
    this.deps.setSelected(id);
    return { ...s, current: id };
  }

  /** Account Portal を既定のブラウザで開く（作る・管理する） */
  async open(which: unknown): Promise<void> {
    if (which !== 'create' && which !== 'manage') throw new Error(t('チームの画面を開けませんでした'));
    const portal = await this.readPortal(true);
    const url = portal?.enabled ? portal[which] : undefined;
    if (!url) throw new Error(t('チームの画面を開けませんでした'));
    await this.deps.openExternal(url);
  }

  private async list(token: string): Promise<Workspace[]> {
    let base: URL;
    try {
      base = new URL(this.deps.server());
    } catch {
      throw new Error(t('サーバーの URL が正しくありません'));
    }
    let res: Res;
    try {
      res = await this.deps.fetch(`${base.href.replace(/\/$/, '')}/v1/workspaces`, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error(t('サーバーに接続できませんでした'));
    }
    if (res.status === 401) throw new Error(t('サインインし直してください'));
    if (res.status === 404) throw new Error(t('このサーバーはワークスペースに対応していません'));
    if (!res.ok) throw new Error(t('ワークスペースを読めませんでした（{status}）', { status: String(res.status) }));
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Error(t('ワークスペースの応答を読めませんでした'));
    }
    return workspacesFrom(body);
  }

  /** 発行元の公開の設定。5 分覚える（開くときは読み直す） */
  private async readPortal(fresh = false): Promise<WorkspacePortal | null> {
    const issuer = this.deps.issuer()?.trim().replace(/\/+$/, '');
    if (!issuer) return null;
    const now = Date.now();
    if (!fresh && this.portal && this.portal.issuer === issuer && now - this.portal.at < 5 * 60_000) return this.portal.value;
    let value: WorkspacePortal | null = null;
    try {
      const res = await this.deps.fetch(`${issuer}/v1/environment`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) value = portalFrom(await res.json());
    } catch {
      value = null;
    }
    this.portal = { issuer, value, at: now };
    return value;
  }
}
