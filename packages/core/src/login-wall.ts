import fs from 'node:fs';
import type { FlatTest } from './schema';

/**
 * 「ログインの壁」= テストがログイン画面で止まっている状態の判定。
 *
 * ログイン状態は事前に保存させるのではなく、実行中に必要になった時点で人に頼む。
 * そのためには「いまの失敗はログインが無い（切れた）せいか」を見分ける必要がある。
 * 判定は失敗したステップの直後にだけ行う（通っているテストを止めない）ので、
 * 外れても害は「ログインしますか」と一度聞くだけで済む。
 */

/** 保存済みログイン状態の隣に置く覚え書き（<account>.meta.json）。 */
export type LoginMeta = {
  /** ログインを頼んだ時に最初に出ていた画面（= このサービスのログイン画面）。 */
  loginUrl?: string;
  savedAt?: string;
};

export function loginMetaPath(storageState: string): string {
  return storageState.replace(/\.json$/, '') + '.meta.json';
}

export function readLoginMeta(storageState: string): LoginMeta {
  try {
    const v = JSON.parse(fs.readFileSync(loginMetaPath(storageState), 'utf8')) as unknown;
    return v && typeof v === 'object' ? (v as LoginMeta) : {};
  } catch {
    return {};
  }
}

export function writeLoginMeta(storageState: string, meta: LoginMeta): void {
  fs.writeFileSync(loginMetaPath(storageState), JSON.stringify(meta, null, 2), 'utf8');
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** 比較用の「場所」。クエリは戻り先などで毎回変わるので見ない。 */
export function locationOf(url: string): string | null {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol)) return null;
  const hash = u.hash.startsWith('#/') ? u.hash.replace(/\?.*$/, '') : '';
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}${hash.replace(/\/+$/, '')}`;
}

export function sameLocation(a: string, b: string): boolean {
  const la = locationOf(a);
  return la !== null && la === locationOf(b);
}

const LOGIN_WORDS = new Set([
  'login',
  'signin',
  'logon',
  'sso',
  'saml',
  'oauth',
  'oauth2',
  'auth',
  'authorize',
  'authenticate',
  'authentication',
]);

function hasLoginWord(text: string): boolean {
  const tokens = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.some(
    (t, i) => LOGIN_WORDS.has(t) || ((t === 'sign' || t === 'log') && tokens[i + 1] === 'in'),
  );
}

/** ヘルプ・説明の記事の場所（ここから先のパスは語を見ない） */
const ARTICLE_PATH = /\/(?:help|docs|faq)\/.*$/i;

/**
 * URL がログイン画面らしいか。対象サービス自身の URL に含まれる語（ホスト名が
 * auth-demo… 等）で毎回当たらないよう、baseUrl と共通の部分は見ない。
 * 対象サービスのヘルプ・説明の記事（/help/login など）は、ログインについて書いた画面なので見ない（パスワード欄があれば呼ぶ側が欄で見分ける）
 */
export function urlLooksLikeLogin(url: string, baseUrl: string): boolean {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol)) return false;
  const base = parse(baseUrl);
  const host = base && base.host === u.host ? '' : u.host;
  const basePath = base ? base.pathname.replace(/\/+$/, '') : '';
  const path = basePath && u.pathname.startsWith(basePath) ? u.pathname.slice(basePath.length) : u.pathname;
  const hash = u.hash.startsWith('#/') ? u.hash.replace(/\?.*$/, '') : '';
  return hasLoginWord(`${host} ${host ? path : path.replace(ARTICLE_PATH, '')} ${hash}`);
}

/**
 * テスト自身がログインを行っているか（秘密の入力・人への依頼を含む）。
 * そういうテストがログイン画面で失敗するのは本来の失敗なので、壁として扱わない。
 */
export function testHandlesLogin(test: Pick<FlatTest, 'steps' | 'finally'>): boolean {
  return [...test.steps, ...test.finally].some(
    ({ step }) =>
      step.action === 'awaitUser' ||
      step.action === 'awaitUserInput' ||
      (step.action === 'fill' && step.valueFrom !== undefined),
  );
}
