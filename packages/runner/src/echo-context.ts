import type { Browser, BrowserContext, BrowserContextOptions, Route } from 'playwright';
import {
  bypassCaptcha,
  blockedSite as blockedClerkSite,
  clerkTestingFromEnv,
  isClerkFapiRequest,
  withTestingToken,
  ECHO_HEADER,
  ECHO_HEADER_VALUE,
  ECHO_PAGE_FLAG_JS,
  gaInternalUrl,
  blockedPageHtml,
  blockedSite,
  markUserAgent,
  netProxyFromEnv,
  playwrightRequestKind,
  readStorageState,
  resolveTrackers,
  trackerOf,
  type TrackerSettings,
  type WorkspaceConfig,
} from '@gnosis-echo/core';

/**
 * ランナーのブラウザのコンテキストを開く（どの入口もこれを通す）。echo-browser と同じく:
 * - 開かせないサイト（金融機関など。core の blocked-sites-list）は開かない。画面は止めた画面（403）に差し替え、ほかの要求は落とす
 * - 計測・広告の送信は落とす（プロジェクトの trackers.mode、無ければユーザー設定 GNOSIS_ECHO_TRACKERS が send なら送る・
 *   mark なら送って GA には内部トラフィックの印を付ける）。画面とタグの本体は通す
 * - echo からだと名乗る: UA の末尾（gnosis-echo/<版>）・画面の移動のヘッダー・ページの window.__gnosisEcho
 * - 保存済みログイン状態（storageState のパス）は core で復号して渡す
 * - CLI の --clerk（GNOSIS_ECHO_CLERK）なら、Clerk の Frontend API への通信に Testing Token を付ける（#1073）
 * - テスト先が接続（project.yaml の net）を使うなら、呼んだ側が開いた echo-net の中継口（GNOSIS_ECHO_NET_PROXY）を通す（#1141）
 */
export async function newEchoContext(
  browser: Browser,
  options: BrowserContextOptions,
  config: { trackers?: Partial<WorkspaceConfig['trackers']> },
): Promise<BrowserContext> {
  const userAgent = markUserAgent(options.userAgent ?? (await defaultUserAgent(browser)), process.env.GNOSIS_ECHO_VERSION);
  // 保存済みログイン状態は暗号化されているので、Playwright にはパスではなく読んだ中身を渡す（開けなければログイン無し）
  const storageState =
    typeof options.storageState === 'string'
      ? ((readStorageState(options.storageState) ?? undefined) as BrowserContextOptions['storageState'])
      : options.storageState;
  const proxy = options.proxy ?? netProxyFromEnv();
  const context = await browser.newContext({ ...options, storageState, userAgent, ...(proxy ? { proxy } : {}) });
  await context.addInitScript(ECHO_PAGE_FLAG_JS);
  await applyEchoRoutes(context, config);
  return context;
}

/** 開かせないサイトと計測・広告の扱いを context に当てる（Electron のアプリの context にも） */
export async function applyEchoRoutes(context: BrowserContext, config: { trackers?: Partial<WorkspaceConfig['trackers']> }): Promise<void> {
  const trackers = resolveTrackers(config.trackers, process.env.GNOSIS_ECHO_TRACKERS);
  await context.route('**/*', (route) => handle(route, trackers));
  // 後から足した route が先に呼ばれる。Clerk の通信だけここで受け、ほかは上（開かせないサイト・計測）へ回す
  const clerk = clerkTestingFromEnv();
  if (clerk) await context.route((url) => isClerkFapiRequest(url.toString(), clerk.fapi), (route) => withClerkTestingToken(route, clerk.token));
}

/**
 * Clerk の Frontend API の通信に Testing Token を付け、返事の captcha_bypass を true にする（@clerk/testing の
 * setupClerkTestingToken と同じ）。JSON でない返事・取れなかったときは Token を付けたまま素通しする
 */
async function withClerkTestingToken(route: Route, token: string): Promise<void> {
  // 開かせないサイトなら上（共通の判定）へ回して落とさせる。Token も付けない
  if (blockedClerkSite(route.request().url())) return route.fallback().catch(() => undefined);
  const url = withTestingToken(route.request().url(), token);
  try {
    // 転送はたどらない（転送先が開かせないサイトでも届いてしまうので、ページに返してページ側の要求として判定させる）
    const response = await route.fetch({ url, maxRedirects: 0 });
    const type = response.headers()['content-type'] ?? '';
    if (!type.includes('json')) return await route.fulfill({ response });
    const json = (await response.json()) as unknown;
    if (!bypassCaptcha(json)) return await route.fulfill({ response });
    await route.fulfill({ response, json });
  } catch {
    await route.fallback({ url }).catch(() => undefined);
  }
}

function handle(route: Route, trackers: TrackerSettings): Promise<void> {
  const req = route.request();
  const nav = req.isNavigationRequest();
  let main = false;
  try {
    main = nav && req.frame().parentFrame() === null;
  } catch {
    // Service Worker の要求には frame が無い
  }
  const site = blockedSite(req.url());
  if (site) {
    if (req.resourceType() === 'document') {
      return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', body: blockedPageHtml(site) }).catch(() => undefined);
    }
    return route.abort('blockedbyclient').catch(() => undefined);
  }
  if (trackers.mode === 'block' && trackerOf(req.url(), playwrightRequestKind(req.resourceType(), main), trackers.hosts)) {
    return route.abort('blockedbyclient').catch(() => undefined);
  }
  const marked = trackers.mode === 'mark' && !nav ? gaInternalUrl(req.url()) : null;
  if (marked) return route.fallback({ url: marked }).catch(() => undefined);
  if (nav) return route.fallback({ headers: { ...req.headers(), [ECHO_HEADER.toLowerCase()]: ECHO_HEADER_VALUE } }).catch(() => undefined);
  return route.fallback().catch(() => undefined);
}

/** ブラウザ本体の既定の UA（名乗りを足す元）。ブラウザごとに 1 度だけ空のページで読む */
const defaults = new WeakMap<Browser, Promise<string>>();
function defaultUserAgent(browser: Browser): Promise<string> {
  let ua = defaults.get(browser);
  if (!ua) {
    ua = (async () => {
      const probe = await browser.newPage();
      try {
        return String(await probe.evaluate('navigator.userAgent'));
      } finally {
        await probe.close().catch(() => undefined);
      }
    })();
    defaults.set(browser, ua);
    ua.catch(() => defaults.delete(browser));
  }
  return ua;
}
