/**
 * 受動の確認: アプリの中のブラウザで既に起きた通信（通信の一覧）から、気になる点を拾って遷移図の画面に付ける気づきの材料にする
 * （設計: Notion「echo セキュリティ診断の判断」③。計画 #553 → #572）。
 *
 * 守ること:
 * - 新しい通信を一切出さない。ここは一覧の行を読むだけの純粋な計算（http:// で開けるか試す・HEAD を送る、はしない）
 * - 秘密の値を残さない。Cookie は名前と属性だけを受け取る（値は呼ぶ側が渡さない）。URL の問い合わせは項目の名前だけ
 * - テスト先の origin に限る。外のサイト（広告・CDN）の弱点の一覧にしない。混在コンテンツだけは「テスト先の画面の弱点」なので、
 *   読み込み先が外でも数える（外のホスト名は書くが、パスは書かない）
 */
import { t, tc } from './i18n';
import { pathShape } from './model-reflect';
import { isNetFailed, isSecretField, type NetEntry } from './net-rules';
import { pathnameWithin } from './shot-diff';

/** Set-Cookie 1 つを、値を落として名前と属性だけにしたもの */
export type CookieAttrs = { name: string; secure: boolean; httpOnly: boolean; /** 消す指示（Max-Age=0・過去の Expires）。属性が無くても数えない */ expired: boolean };

/** 通信の一覧の 1 行と、その応答が設定した Cookie（名前・属性だけ） */
export type NetSeen = { entry: NetEntry; cookies?: CookieAttrs[]; /** 要求を始めた時点の画面（移動・iframe を区別する） */ pageUrl?: string; disturbed?: boolean };

export type NetFindingKind = 'insecure' | 'mixed' | 'cookie' | 'secret-url' | 'failed';

export type NetFinding = {
  kind: NetFindingKind;
  /** 同じ指摘かを見分ける、言語に依らない識別子（見出しは表示の言語で変わる） */
  key: string;
  /** 付け先の画面（テスト先の中のパス） */
  page: string;
  /** 気づきの見出し（同じ画面で同じ見出しなら書き直す。回数など変わるものは入れない） */
  title: string;
  body?: string;
};

/** 本文に並べる行の上限 */
const LINES_MAX = 10;

/**
 * Set-Cookie ヘッダーの値を、名前と属性だけにする（値は返さない）。複数の Cookie が改行で繋がっていてもよい
 */
export function cookieAttrsOf(setCookie: string, now: Date = new Date()): CookieAttrs[] {
  const out: CookieAttrs[] = [];
  for (const line of setCookie.split('\n')) {
    const parts = line.split(';').map((s) => s.trim());
    const head = parts.shift() ?? '';
    const eq = head.indexOf('=');
    const raw = (eq >= 0 ? head.slice(0, eq) : head).trim();
    if (eq < 1 || !raw) continue;
    // 名前はサイトが決める。形や長さが外れたら伏せるが、属性の判定は続ける
    const name = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/.test(raw) ? raw : '*';
    const attrs = new Map<string, string>();
    for (const p of parts) {
      const i = p.indexOf('=');
      attrs.set((i >= 0 ? p.slice(0, i) : p).trim().toLowerCase(), i >= 0 ? p.slice(i + 1).trim() : '');
    }
    const maxAge = attrs.has('max-age') ? Number(attrs.get('max-age')) : NaN;
    const expires = attrs.has('expires') ? Date.parse(attrs.get('expires') ?? '') : NaN;
    const expired = (Number.isFinite(maxAge) && maxAge <= 0) || (!Number.isFinite(maxAge) && Number.isFinite(expires) && expires <= now.getTime());
    out.push({ name, secure: attrs.has('secure'), httpOnly: attrs.has('httponly'), expired });
  }
  return out;
}

/** 手元の開発サーバー（HTTPS でなくて当たり前の場所） */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

const RESOURCE_LABEL: Record<string, string> = {
  Script: t('スクリプト'),
  Stylesheet: t('スタイル'),
  Image: t('画像'),
  Font: t('フォント'),
  Media: t('音声・動画'),
  Document: t('枠'),
  XHR: t('API'),
  Fetch: t('API'),
  EventSource: t('API'),
  WebSocket: t('WebSocket'),
};

const safeUrl = (s: string): URL | null => {
  try {
    return new URL(s);
  } catch {
    return null;
  }
};

/** 場所の書き方（パスの番号・id は * に。値は書かない） */
const where = (e: NetEntry): string => {
  const u = safeUrl(e.url);
  return `${/^[A-Z]{1,16}$/.test(e.method) ? e.method : 'GET'} ${u ? locationPath(u.pathname) : '/'}`;
};

// パスに入った秘密も保存しない（/reset/token/<値> など）。任意の長い識別子も伏せる。
const locationPath = (pathname: string): string => {
  let secret = false;
  return pathShape(pathname).split('/').map((part) => {
    const previous = secret;
    let decoded = part;
    try { decoded = decodeURIComponent(part); } catch { /* 壊れた escape はそのまま判定 */ }
    secret = isSecretField(decoded);
    return previous || secret || !/^[A-Za-z0-9_.~-]{0,19}$/.test(decoded) ? '*' : part;
  }).join('/');
};

const uniq = (lines: string[]): string[] => [...new Set(lines)];
// 気づきの見出しはエラー文を受け付けない。サイト側の名前に同じ語があっても判定全体を止めない。
const titleName = (name: string): string => /locator\.|Timeout|exceeded|Error:/i.test(name) ? '*' : name;
const capped = (lines: string[]): string => {
  const u = uniq(lines);
  return u.length > LINES_MAX ? [...u.slice(0, LINES_MAX), t('…ほか {n} 件', { n: u.length - LINES_MAX })].join('\n') : u.join('\n');
};

/**
 * 通信の一覧（古い順。画面の移動の区切り nav を含む）から気づきの材料を作る。
 * 行は Document ならその URL の画面に、それ以外はそのタブで最後に移った画面に付ける。
 * テスト先の外の画面は見ない（baseUrl の origin だけ）。
 */
export function netFindings(seen: readonly NetSeen[], baseUrl: string): NetFinding[] {
  const base = safeUrl(baseUrl);
  if (!base) return [];
  const within = (url: string): string | null => pathnameWithin(url, baseUrl);
  type Page = { path: string; url: URL; insecure: boolean; mixed: string[]; failed: string[]; cookies: Map<string, { name: string; attrs: string[]; where: Set<string> }>; secrets: Map<string, { label: string; where: Set<string> }> };
  const pages = new Map<string, Page>();
  const pageOf = (url: URL, path: string): Page => {
    let p = pages.get(path);
    if (!p) {
      p = { path, url, insecure: url.protocol === 'http:' && !isLoopbackHost(url.hostname), mixed: [], failed: [], cookies: new Map(), secrets: new Map() };
      pages.set(path, p);
    }
    return p;
  };
  /** タブごとの、いま開いている画面（テスト先の外なら null） */
  const current = new Map<string, Page | null>();

  for (const { entry: e, cookies, pageUrl, disturbed } of seen) {
    const u = safeUrl(e.url);
    if (!u) continue;
    if (e.nav) {
      const path = within(e.url);
      current.set(e.tabId, path ? pageOf(u, path) : null);
    }
    const own = e.type === 'Document' ? within(e.url) : null;
    const initiator = pageUrl === undefined ? null : safeUrl(pageUrl);
    const initiatorPath = initiator ? within(initiator.href) : null;
    const page = pageUrl !== undefined ? (initiator && initiatorPath ? pageOf(initiator, initiatorPath) : null) : own ? pageOf(u, own) : (current.get(e.tabId) ?? null);
    if (!page) continue;
    const inTarget = u.origin === base.origin;

    // 混在コンテンツ: HTTPS の画面が http:// を読む（止められた・自動で https に上げられたものも、作りとしては混ざっている）
    if (page.url.protocol === 'https:' && u.protocol === 'http:' && !own && !e.tracker) {
      const label = RESOURCE_LABEL[e.type] ?? 'Other';
      // http:// なので origin は違う。同じホストならテスト先の中（パスを書く）、違えば外部（ホスト名だけ）
      page.mixed.push(u.host === base.host ? `${label}: ${locationPath(u.pathname)}` : t('{label}: 外部 {host}', { label, host: u.host.slice(0, 80) }));
    }
    if (!inTarget) continue;

    // Cookie の属性（値は来ない）。消す指示は数えない。Secure は https の応答でだけ求める
    for (const c of cookies ?? []) {
      if (c.expired) continue;
      const missing = [...(u.protocol === 'https:' && !c.secure ? ['Secure'] : []), ...(c.httpOnly ? [] : ['HttpOnly'])];
      if (missing.length === 0) continue;
      const name = titleName(c.name);
      const key = `${name}|${missing.join(',')}`;
      const hit = page.cookies.get(key) ?? { name, attrs: missing, where: new Set<string>() };
      hit.where.add(where(e));
      page.cookies.set(key, hit);
    }

    // URL の問い合わせに秘密らしき名前（値は見ない・書かない）
    const names = [...new Set([...u.searchParams.keys()].filter(isSecretField).map((name) => /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name) ? titleName(name) : '*'))].sort();
    if (names.length > 0) {
      // 言語に依らない識別子は , で、見出しは表示の言語の区切りで
      const key = names.slice(0, 2).join(',') + (names.length > 2 ? ',…' : '');
      const hit = page.secrets.get(key) ?? { label: names.slice(0, 2).join(tc('list', '・')) + (names.length > 2 ? '…' : ''), where: new Set<string>() };
      hit.where.add(where(e));
      page.secrets.set(key, hit);
    }

    // 表示に混ざった失敗（細工で失敗させたもの・止めているもの・移動で取り消したもの・echo が止めたものは数えない）
    if (isNetFailed(e) && !disturbed && !e.rule && !e.held && !/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/.test(e.error ?? '')) {
      page.failed.push(`${where(e)} → ${e.status !== undefined ? String(e.status) : t('失敗')}`);
    }
  }

  const out: NetFinding[] = [];
  for (const p of pages.values()) {
    if (p.insecure) out.push({ kind: 'insecure', key: 'insecure', page: p.path, title: t('HTTPS でなく http:// で表示している'), body: t('通信が暗号化されない。ログインや個人情報の画面なら HTTPS にする') });
    if (p.mixed.length > 0) out.push({ kind: 'mixed', key: 'mixed', page: p.path, title: t('HTTPS の画面に http:// の読み込みが混ざる（mixed content）'), body: capped(p.mixed) });
    for (const c of p.cookies.values()) {
      // 見出しは安定させる（名前と欠けている属性）。場所は本文に
      const attrs = c.attrs.length === 2 ? t('Secure・HttpOnly') : c.attrs[0];
      out.push({ kind: 'cookie', key: `cookie:${c.name}:${c.attrs.join(',')}`, page: p.path, title: t('Cookie「{name}」に {attrs} が無い', { name: c.name, attrs }), body: t('設定した応答: {where}', { where: capped([...c.where]) }) });
    }
    for (const [key, { label, where: set }] of p.secrets) {
      out.push({ kind: 'secret-url', key: `secret-url:${key}`, page: p.path, title: t('URL の問い合わせに秘密らしき値がある（{names}）', { names: label }), body: t('URL は履歴・ログ・Referer に残る。本文やヘッダーで送る\n{where}', { where: capped([...set]) }) });
    }
    if (p.failed.length > 0) out.push({ kind: 'failed', key: 'failed', page: p.path, title: t('表示中に失敗した通信がある'), body: capped(p.failed) });
  }
  return out;
}
