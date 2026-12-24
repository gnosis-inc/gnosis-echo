/**
 * 計測・広告の送信を止める と echo からだと名乗る。
 * echo のテストのアクセスが、対象サービスのアクセス解析（GA 等）や広告の学習（コンバージョン・リターゲティング）に
 * 入らないようにする。受け手側（GA4・広告）は UA やヘッダーで除外できないので、既定は echo 側で送信を落とす。
 * サイト側で除外したいとき向けに、UA・ヘッダー・ページの変数で echo だと名乗る。
 * ここは照合と名乗りの文字だけ（純粋）。当てるのは echo-browser（session の webRequest）とランナー（context.route）。
 */
import { t } from './i18n';
import type { TrackerMode, WorkspaceConfig } from './schema';

/** 当てる扱い（プロジェクトとユーザー設定を決めたもの） */
export type TrackerSettings = { mode: TrackerMode; hosts: string[] };

/**
 * プロジェクトの trackers.mode があればそれ、無ければユーザー設定（この PC の設定。ランナーは GNOSIS_ECHO_TRACKERS）、
 * どちらも無ければ止める。止める送り先の足し分はプロジェクトのもの
 */
export function resolveTrackers(project: Partial<WorkspaceConfig['trackers']> | undefined, user?: string): TrackerSettings {
  const mode: TrackerMode = project?.mode ?? asTrackerMode(user);
  return { mode, hosts: project?.hosts ?? [] };
}

/** ユーザー設定の値（設定ファイル・環境変数の文字）。分からなければ止める */
export function asTrackerMode(v: unknown): TrackerMode {
  return v === 'send' || v === 'mark' ? v : 'block';
}

/**
 * 印を付けて送る（mark）とき: GA4 の送信（/g/collect?tid=G-…。サーバー側 GTM の自前ドメインも）なら、
 * 内部トラフィックの印 tt=internal を足した URL（gtag の traffic_type: 'internal' と同じ）。
 * GA4 の「内部トラフィック」のデータフィルタで echo のアクセスを分けたり除いたりできる。
 * GA4 の送信でない・もう tt が付いている（サイトが自分で付けた）なら null
 */
export function gaInternalUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!/\/g\/collect$/.test(u.pathname) || !/^G-/.test(u.searchParams.get('tid') ?? '') || u.searchParams.has('tt')) return null;
  // 元の問い合わせはそのまま（並べ直すと文字の符号化が変わる）。末尾に足すだけ
  const hash = url.indexOf('#');
  const head = hash < 0 ? url : url.slice(0, hash);
  return `${head}${u.search ? '&' : '?'}tt=internal${hash < 0 ? '' : url.slice(hash)}`;
}

/** 要求の種類: page = 画面そのもの（止めない）・asset = タグの本体（読み込ませて、ページの動きは本番と同じに）・beacon = それ以外 */
export type TrackerRequestKind = 'page' | 'asset' | 'beacon';

type TrackerDef = {
  name: string;
  /** ホスト（そのホストと、その下のサブドメイン） */
  hosts?: readonly string[];
  /** ホストの正規表現（数字つきのホスト等） */
  hostRe?: RegExp;
  /** パスの頭。無ければホストの全部 */
  paths?: readonly string[];
  /** URL 全体で当てる（ホストを問わない送り先。サーバー側 GTM の自前ドメイン等） */
  test?: (u: URL) => boolean;
};

export const TRACKERS: readonly TrackerDef[] = [
  {
    name: t('Google アナリティクス'),
    hosts: ['google-analytics.com', 'analytics.google.com'],
  },
  {
    // GA4 の送信を自前のドメインで受けるサーバー側 GTM（/g/collect?v=2&tid=G-…）
    name: t('Google アナリティクス'),
    test: (u) => /\/g\/collect$/.test(u.pathname) && /^G-/.test(u.searchParams.get('tid') ?? ''),
  },
  {
    name: t('Google 広告'),
    hosts: ['doubleclick.net', 'googleadservices.com', 'googlesyndication.com', 'adservice.google.com'],
  },
  {
    name: t('Google 広告'),
    hosts: ['www.google.com', 'www.google.co.jp'],
    paths: ['/pagead/', '/ccm/', '/ads/'],
  },
  { name: 'Meta', hosts: ['www.facebook.com', 'facebook.com'], paths: ['/tr'] },
  { name: 'Meta', hosts: ['connect.facebook.net'] },
  { name: t('Yahoo! 広告'), hostRe: /^b\d+\.yahoo\.co\.jp$/ },
  { name: t('Yahoo! 広告'), hosts: ['yjtag.yahoo.co.jp'] },
  { name: 'TikTok', hosts: ['analytics.tiktok.com'] },
  { name: 'X', hosts: ['analytics.twitter.com', 'ads-twitter.com'] },
  { name: 'X', hosts: ['t.co'], paths: ['/i/adsct'] },
  { name: 'LINE', hosts: ['tr.line.me'] },
  { name: t('Microsoft 広告'), hosts: ['bat.bing.com'] },
  { name: 'Microsoft Clarity', hosts: ['clarity.ms'] },
  { name: 'Hotjar', hosts: ['hotjar.com', 'hotjar.io'] },
];

const underHost = (host: string, base: string) => host === base || host.endsWith(`.${base}`);

/** プロジェクトで足した送り先の 1 つ（ホストか、ホスト＋パスの頭。https:// は付けても付けなくてもよい） */
function extraMatches(u: URL, extra: string): boolean {
  const s = extra
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '');
  if (!s) return false;
  const slash = s.indexOf('/');
  const host = slash < 0 ? s : s.slice(0, slash);
  const path = slash < 0 ? '' : s.slice(slash);
  // ポートまで書いてあればポートも見る
  return underHost(host.includes(':') ? u.host : u.hostname, host) && u.pathname.startsWith(path);
}

/**
 * 止める送信なら、その送り先の名前（一覧・報告に出す）。止めないなら null。
 * 画面そのものと、タグの本体（スクリプト・スタイル）は止めない（ページの動きを本番と同じに保ち、送信だけ落とす）
 */
export function trackerOf(url: string, kind: TrackerRequestKind, extra: readonly string[] = []): string | null {
  if (kind !== 'beacon') return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  for (const t of TRACKERS) {
    const hostOk = t.test ? t.test(u) : (t.hosts?.some((h) => underHost(host, h)) ?? false) || (t.hostRe?.test(host) ?? false);
    if (!hostOk) continue;
    if (t.paths && !t.paths.some((p) => u.pathname.startsWith(p))) continue;
    return t.name;
  }
  for (const e of extra) if (extraMatches(u, e)) return e.trim();
  return null;
}

/** echo-browser（Electron の webRequest の resourceType）の種類 */
export function electronRequestKind(resourceType: string): TrackerRequestKind {
  if (resourceType === 'mainFrame') return 'page';
  if (resourceType === 'script' || resourceType === 'stylesheet') return 'asset';
  return 'beacon';
}

/** ランナー（Playwright の resourceType と、画面の移動か） */
export function playwrightRequestKind(resourceType: string, mainFrameNavigation: boolean): TrackerRequestKind {
  if (mainFrameNavigation) return 'page';
  if (resourceType === 'script' || resourceType === 'stylesheet') return 'asset';
  return 'beacon';
}

/** echo だと名乗るヘッダー（画面の移動の要求にだけ付ける。外へのほかの要求に付けると CORS の事前確認が増える） */
export const ECHO_HEADER = 'X-Gnosis-Echo';
export const ECHO_HEADER_VALUE = '1';

/** ページの変数（GTM のトリガーの例外などに使える）。ページのスクリプトと同じ世界に置く */
export const ECHO_PAGE_FLAG_JS = `try { Object.defineProperty(window, '__gnosisEcho', { value: true, configurable: true }); } catch (e) {}`;

/** UA に足す名乗り（`gnosis-echo/<版>`）。版が分からなければ cli */
export function echoUaToken(version?: string): string {
  return `gnosis-echo/${version?.trim() || 'cli'}`;
}

/**
 * Electron の既定の UA を Chrome と同じ形にする。Electron は `(KHTML, like Gecko) <アプリ名>/<版> Chrome/… Electron/<版> Safari/…`
 * と名乗り、Google のログインはこの `Electron/` を見て簡易版の古い画面（flowName=WebLiteSignIn）に回す（#459）。
 * Electron の UA でなければそのまま返す
 */
export function chromeUserAgent(ua: string): string {
  if (!/\sElectron\/\S+/.test(ua)) return ua;
  return ua
    .replace(/\sElectron\/\S+/g, '')
    .replace(/(\(KHTML, like Gecko\))(?:\s+(?!Chrome\/)\S+\/\S+)+(?=\s+Chrome\/)/, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * UA の末尾に名乗りを足す（もう入っていれば足さない）。末尾に足すだけにして、UA で判定するサイトの表示を変えない。
 * Electron の既定の UA は先に Chrome と同じ形にする（Electron だと分かると古い画面を出すサイトがある）
 */
export function markUserAgent(ua: string, version?: string): string {
  const base = chromeUserAgent(ua);
  if (/(^|\s)gnosis-echo\//.test(base)) return base;
  return `${base.trim()} ${echoUaToken(version)}`;
}
