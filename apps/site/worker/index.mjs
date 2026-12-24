// gnosis-echo.com の Worker。ページは静的配信（dist）がそのまま返し、ここに来るのは /api/*・/dl/*・/update/* だけ（wrangler.jsonc の run_worker_first）。
// /api/survey: アプリの初回起動のアンケート。答えと版・OS・表示言語だけを D1 に残す（IP アドレスやアカウントは残さない）。
// /api/release: 今の版と配布物の一覧（LP のダウンロード欄が版・公開日・大きさを出すのに読む）。
// /dl/latest/<種類>: 今の版のファイルへ転送（JS が無いときのボタンの行き先・案内に書ける固定の URL）。
// /dl/<ファイル> で落とされたら、GA に app_download を送る（ブロッカーで落ちないようサーバーから。GA のキーイベント = サービスの目標）。

// 選択肢の id は packages/core/src/survey.ts と同じ（test/worker.test.mjs が突き合わせる）
export const ROLES = ['developer', 'qa', 'pm', 'business', 'other'];
export const ORG_SIZES = ['1', '2-10', '11-100', '101-1000', '1001+'];
export const SOURCES = ['search', 'sns', 'referral', 'article', 'other'];
const OSES = ['darwin', 'win32', 'linux'];
const LANGS = ['ja', 'en'];
const MAX_BODY = 2048;

const pick = (list, v) => (list.includes(v) ? v : null);

export function cleanSurvey(body) {
  const o = body && typeof body === 'object' ? body : {};
  const row = {
    role: pick(ROLES, o.role),
    orgSize: pick(ORG_SIZES, o.orgSize),
    source: pick(SOURCES, o.source),
    appVersion: typeof o.appVersion === 'string' && /^[\w.+-]{1,40}$/.test(o.appVersion) ? o.appVersion : null,
    os: pick(OSES, o.os),
    lang: pick(LANGS, o.lang),
  };
  return row.role || row.orgSize || row.source ? row : null;
}

async function survey(request, env) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const text = await request.text();
  if (text.length > MAX_BODY) return new Response(null, { status: 413 });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const row = cleanSurvey(body);
  if (!row) return new Response(null, { status: 400 });
  await env.DB.prepare('INSERT INTO survey (role, org_size, source, app_version, os, lang, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(row.role, row.orgSize, row.source, row.appVersion, row.os, row.lang, new Date().toISOString())
    .run();
  return new Response(null, { status: 204 });
}

// /dl/<ファイル>（LP のボタン）・/update/<ファイル>（自動更新の配信先）: 配布物を R2 から返し、回数を D1 に残す。
// どちらも同じ R2 のキーを指す。入口を分けるのは、新しく入れた人と更新した人を別に数えるため
// Windows のインストーラの既定の名前には空白が入る（gnosis-echo Setup 0.1.0.exe）
const RELEASE_FILE = /^[\w.+ -]{1,120}$/;
const COUNTED = /\.(dmg|zip|exe|AppImage|deb|blockmap|tar\.gz)$/;

/** 1 回のダウンロードとして数えるか。再開・分割の続きの要求（0 以外から始まる Range）と HEAD は数えない */
export function countsAsDownload(method, file, range) {
  if (method !== 'GET' || !COUNTED.test(file)) return false;
  return !range || /^bytes=0-/.test(range);
}

async function countDownload(env, channel, file) {
  try {
    await env.DB.prepare('INSERT INTO downloads (day, channel, file, count) VALUES (?, ?, ?, 1) ON CONFLICT (day, channel, file) DO UPDATE SET count = count + 1')
      .bind(new Date().toISOString().slice(0, 10), channel, file)
      .run();
  } catch (e) {
    console.error('download count failed', e); // 数え損ねてもダウンロードは止めない
  }
}

// ---- GA へのダウンロードの記録 ---------------------------------------------
// ボタンのクリック（site.js の download_click）はブロッカーで 3〜5 割落ちるので、目標の数はファイルを返したここから
// Measurement Protocol で送る。数え方は D1 と同じ（countsAsDownload）で、LP の入口（/dl/）だけ。自動更新（/update/）は送らない
// （新しく入れた人ではない・ブラウザの Cookie が無く毎回別の利用者に見えて GA の人数を水増しする）。
// 送るのは種類・OS・版と、ブラウザが持っている GA の Cookie の識別子だけ（流入元をつなぐため）。Cookie が無ければその場で作った乱数。
// IP アドレス・UA は送らない。測定 ID（GA_MEASUREMENT_ID、site.yml が --var で渡す）と API secret（GA_API_SECRET、wrangler secret）が
// 揃ったときだけ送る
const GA_ENDPOINT = 'https://www.google-analytics.com/mp/collect';
/** 人が落としたものではない要求（GA の目標に入れない。D1 には残る） */
const BOT_UA = /bot|crawl|spider|slurp|curl|wget|python|go-http|java\/|okhttp|axios|node-fetch|headless|preview/i;

/** ファイル名から種類（ASSET_KINDS の名前）・OS・版を読む */
export function describeAsset(file) {
  const cli = /^gnosis-echo-cli-.+-linux-x64\.tar\.gz$/i.test(file) ? 'cli-linux-x64' : undefined;
  const kind = cli ?? Object.keys(ASSET_KINDS).find((k) => ASSET_KINDS[k](file)) ?? 'other';
  const os = KIND_OS[kind] ?? (cli || /\.(AppImage|deb)$/i.test(file) ? 'linux' : 'other');
  const version = /(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)/i.exec(file)?.[1] ?? '';
  return { kind, os, version };
}

/** Cookie の _ga（GA1.1.<乱数>.<時刻>）と _ga_<ストリーム>（GS1.1.<セッション>… / GS2.1.s<セッション>$…）から client_id と session_id を読む */
export function gaIds(cookieHeader, measurementId) {
  const cookies = Object.fromEntries(
    (cookieHeader ?? '').split(/;\s*/).filter(Boolean).map((c) => {
      const i = c.indexOf('=');
      return i < 0 ? [c, ''] : [c.slice(0, i), c.slice(i + 1)];
    }),
  );
  const clientId = /^GA\d\.\d\.(\d+\.\d+)$/.exec(cookies._ga ?? '')?.[1] ?? null;
  const stream = cookies[`_ga_${String(measurementId ?? '').replace(/^G-/, '')}`] ?? '';
  const sessionId = /^GS\d\.\d\.s?(\d+)/.exec(stream)?.[1] ?? null;
  return { clientId, sessionId };
}

/** GA へ送る中身。送らないときは null */
export function gaDownloadEvent(request, env, file) {
  if (!env.GA_MEASUREMENT_ID || !env.GA_API_SECRET) return null;
  const ua = request.headers.get('user-agent') ?? '';
  if (!ua || BOT_UA.test(ua)) return null;
  const { clientId, sessionId } = gaIds(request.headers.get('cookie'), env.GA_MEASUREMENT_ID);
  const { kind, os, version } = describeAsset(file);
  const params = { asset: kind, os, version, cookie: clientId ? 'yes' : 'no' };
  if (sessionId) params.session_id = sessionId;
  return {
    url: `${GA_ENDPOINT}?measurement_id=${encodeURIComponent(env.GA_MEASUREMENT_ID)}&api_secret=${encodeURIComponent(env.GA_API_SECRET)}`,
    body: { client_id: clientId ?? `${crypto.getRandomValues(new Uint32Array(1))[0]}.${Math.floor(Date.now() / 1000)}`, non_personalized_ads: true, events: [{ name: 'app_download', params }] },
  };
}

async function sendGaDownload(request, env, file) {
  const ev = gaDownloadEvent(request, env, file);
  if (!ev) return;
  try {
    const res = await fetch(ev.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev.body) });
    if (!res.ok) console.error('ga send failed', res.status);
  } catch (e) {
    console.error('ga send failed', e); // 送れなくてもダウンロードは止めない
  }
}

async function release(request, env, ctx, channel, rawFile) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  let name;
  try {
    name = decodeURIComponent(rawFile);
  } catch {
    return new Response(null, { status: 404 });
  }
  if (!RELEASE_FILE.test(name) || name.startsWith('.')) return new Response(null, { status: 404 });
  const object = await env.RELEASES.get(name, { range: request.headers, onlyIf: request.headers });
  if (!object) return new Response(null, { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('accept-ranges', 'bytes');
  // 置いたときに付けた sha512（scripts/upload-release.mjs）。置き直す前に、公開済みの中身と同じかを照らすため
  if (object.customMetadata?.sha512) headers.set('x-echo-sha512', object.customMetadata.sha512);
  // latest*.yml は新しい版を知らせるものなので溜めない。版入りのファイルは変わらない
  // no-transform: Cloudflare が文字のファイル（.yml・.sha256）を圧縮すると content-length が外れ、置いたときの大きさの確かめ（upload-release.mjs）が 0 と読む（0.2.3 の回で発生）
  headers.set('cache-control', /\.ya?ml$/.test(name) ? 'no-cache, no-transform' : 'public, max-age=31536000, immutable, no-transform');
  if (channel === 'dl') headers.set('content-disposition', `attachment; filename="${name}"`);
  if (!('body' in object)) return new Response(null, { status: request.headers.has('if-match') || request.headers.has('if-unmodified-since') ? 412 : 304, headers });
  // R2 は Range の無い要求にも range を返すことがあるので、頼まれたときだけ部分の返事にする
  const range = request.headers.has('range') ? object.range : undefined;
  if (range) headers.set('content-range', `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  headers.set('content-length', String(range ? range.length : object.size));
  if (countsAsDownload(request.method, name, request.headers.get('range'))) {
    const counting = Promise.all([countDownload(env, channel, name), channel === 'dl' ? sendGaDownload(request, env, name) : null]);
    if (ctx?.waitUntil) ctx.waitUntil(counting);
    else await counting;
  }
  return new Response(request.method === 'HEAD' ? null : object.body, { status: range ? 206 : 200, headers });
}

// ---- 今の版 ----------------------------------------------------------------
// 版の出どころは自動更新と同じ latest-mac.yml / latest.yml（置いた時点でアプリにも LP にも新しい版が見える）。
// ファイルは yml に書かれた名前そのもので引く（名前の部分一致で当てると、0.1.0 のとき 0.1.0-beta.1 や 10.1.0 のファイルにも当たる）。
// 種類は electron-builder の既定の名前から見分ける（site.js の data-asset と同じ 4 種類）
export const ASSET_KINDS = {
  dmg: (n) => /\.dmg$/i.test(n),
  'mac-zip': (n) => /-mac\.zip$/i.test(n),
  'win-setup': (n) => /setup.*\.exe$/i.test(n),
  'win-portable': (n) => /\.exe$/i.test(n) && !/setup/i.test(n),
};
// Linux 向けの CLI（別リポジトリの CI が使う #1070）。更新フィードに載らないので、アプリと同じ版の名前を引く（packages/cli/scripts/pack-linux.mjs の名前）
export const CLI_KINDS = { 'cli-linux-x64': (version) => `gnosis-echo-cli-${version}-linux-x64.tar.gz` };
const FEEDS = { mac: 'latest-mac.yml', win: 'latest.yml' };
const KIND_OS = { dmg: 'mac', 'mac-zip': 'mac', 'win-setup': 'win', 'win-portable': 'win' };
/** 同じ版を何度も R2 に聞かない（LP の表示と /dl/latest/ の転送。置き換えてから最長これだけ遅れる）。バケットの結び付きごとに持つ */
const CURRENT_TTL_MS = 60_000;
const currentCache = new WeakMap();

/** latest*.yml から版・公開日・ファイルの名前だけ読む（electron-builder が書く形。YAML の全部は要らない） */
export function parseFeed(text) {
  const version = /^version:\s*['"]?([\w.+-]+)['"]?\s*$/m.exec(text)?.[1];
  const releaseDate = /^releaseDate:\s*['"]?([^'"\n]+)['"]?\s*$/m.exec(text)?.[1]?.trim();
  const files = [...text.matchAll(/^\s+- url:\s*(.+?)\s*$/gm)].map((m) => m[1].replace(/^['"]|['"]$/g, ''));
  return version ? { version, releaseDate, files } : null;
}

/** yml に載らないファイルの名前を、載っているものから導く（electron-builder の既定の名前。portable は Setup の無い名前、dmg は zip と同じ幹） */
function derivedNames(files) {
  const out = [];
  for (const f of files) {
    if (/ Setup .*\.exe$/i.test(f)) {
      const portable = f.replace(/ Setup /i, ' ');
      // portable は更新フィードに載らないので、GitHub の Release を通ると空白が . のまま R2 に置かれることがある（0.1.0）
      out.push(portable, portable.replace(/ /g, '.'));
    }
    if (/-mac\.zip$/i.test(f)) out.push(f.replace(/-mac\.zip$/i, '.dmg'));
  }
  return out;
}

/**
 * OS ごとの今の版と、その版のファイル（名前と大きさ）。latest*.yml が無い OS は載らない。
 * yml が指す名前（と、そこから導いた portable・dmg）を 1 つずつ head するので、置いている途中の次の版や置き忘れは出ない
 */
export async function currentRelease(env) {
  const feeds = {};
  for (const [os, file] of Object.entries(FEEDS)) {
    const obj = await env.RELEASES.get(file);
    const feed = obj ? parseFeed(await obj.text()) : null;
    if (feed) feeds[os] = feed;
  }
  if (!Object.keys(feeds).length) return null;
  const assets = {};
  for (const [kind, match] of Object.entries(ASSET_KINDS)) {
    const feed = feeds[KIND_OS[kind]];
    if (!feed) continue;
    const candidates = [...feed.files, ...derivedNames(feed.files)].filter(match);
    for (const name of candidates) {
      const head = await env.RELEASES.head(name);
      if (head) {
        assets[kind] = { name, size: head.size, version: feed.version };
        break;
      }
    }
  }
  const main = feeds.mac ?? feeds.win;
  for (const [kind, nameOf] of Object.entries(CLI_KINDS)) {
    const name = nameOf(main.version);
    const head = await env.RELEASES.head(name);
    if (head) assets[kind] = { name, size: head.size, version: main.version };
  }
  return { version: main.version, releaseDate: main.releaseDate ?? null, assets };
}

async function cachedCurrentRelease(env) {
  const now = Date.now();
  const hit = currentCache.get(env.RELEASES);
  if (hit && now - hit.at <= CURRENT_TTL_MS) return hit.value;
  const value = await currentRelease(env);
  currentCache.set(env.RELEASES, { at: now, value });
  return value;
}

async function releaseInfo(request, env) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } });
  const current = await cachedCurrentRelease(env);
  if (!current) return new Response(null, { status: 404 });
  return new Response(JSON.stringify(current), { headers: { 'content-type': 'application/json', 'cache-control': 'no-cache' } });
}

// ---- トップページのダウンロード欄 ----
// 静的なビルドには「ダウンロード欄」と「準備中」の両方が印つきで入っている（src/pages.mjs）。R2 に配布物があるかで片方を残す。
// 設定のフラグで切り替えないので、release の公開で latest*.yml を置いた瞬間に出て、戻せば（--restore で無い状態）準備中に戻る
const HOME_PAGES = new Set(['/', '/en', '/en/']);
const SECTION = (name) => new RegExp(`<!--echo:${name}-->[\\s\\S]*?<!--/echo:${name}-->`, 'g');

/**
 * ダウンロード欄を実際に置いてある配布物に合わせる。assets は置いてある種類（dmg・mac-zip・win-setup・win-portable）。
 * 1 つも無ければ「準備中」、あればダウンロード欄から無い種類の部分（OS のタブ・パネル・別の形式のリンク）を消す。
 * true は手元の確かめ用（全部ある）
 */
export function pickDownloadSection(html, assets) {
  // ダウンロード欄に出すのはアプリだけ（Linux の CLI は help の「CI で使う」から）
  const have = assets === true ? Object.keys(ASSET_KINDS) : Array.isArray(assets) ? assets.filter((k) => Object.hasOwn(ASSET_KINDS, k)) : [];
  const ready = have.length > 0;
  let out = html.replace(SECTION(ready ? 'dl-soon' : 'dl-ready'), '').replace(/<!--\/?echo:dl-(?:ready|soon)-->/g, '');
  for (const kind of Object.keys(ASSET_KINDS)) if (!have.includes(kind)) out = out.replace(SECTION(`asset:${kind}`), '');
  // OS の欄（タブ・パネル・あとの手順）は、その OS の配布物が 1 つでもあれば残す
  const osHave = [...new Set(have.map((k) => KIND_OS[k]).filter(Boolean))];
  for (const os of Object.values(KIND_OS)) if (!osHave.includes(os)) out = out.replace(SECTION(`os:${os}`), '');
  // 最初の OS（mac）を消したときは、残った最初の OS の欄を JS 無しでも見えるようにし、そのタブを選ぶ
  const first = ['mac', 'win'].find((os) => osHave.includes(os));
  if (ready && first && first !== 'mac') {
    out = out
      .replaceAll(`data-os-panel="${first}" hidden`, `data-os-panel="${first}"`)
      .replace(`data-os-tab="${first}" aria-selected="false"`, `data-os-tab="${first}" aria-selected="true"`);
  }
  return out.replace(/<!--\/?echo:(?:asset|os):[\w-]+-->/g, '');
}

async function homePage(request, env) {
  const res = await env.ASSETS.fetch(request);
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) return res;
  // R2 が読めないときは「準備中」に倒す（ボタンを出して落とせないより安全）
  const current = await cachedCurrentRelease(env).catch(() => null);
  const headers = new Headers(res.headers);
  headers.set('cache-control', 'public, max-age=60');
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(pickDownloadSection(await res.text(), Object.keys(current?.assets ?? {})), { status: res.status, headers });
}

async function latestFile(request, env, kind) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  const asset = (await cachedCurrentRelease(env))?.assets[kind];
  if (!asset) return new Response(null, { status: 404 });
  return new Response(null, { status: 302, headers: { location: `/dl/${encodeURIComponent(asset.name)}`, 'cache-control': 'no-cache' } });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const latest = pathname.match(/^\/dl\/latest\/([\w-]+)$/);
    if (latest) return Object.hasOwn(ASSET_KINDS, latest[1]) || Object.hasOwn(CLI_KINDS, latest[1]) ? latestFile(request, env, latest[1]) : new Response(null, { status: 404 });
    const hit = pathname.match(/^\/(dl|update)\/([^/]+)$/);
    if (hit) return release(request, env, ctx, hit[1], hit[2]);
    // 置き場そのもの（/update/ はアプリ内で入れ替えられない版の「ダウンロードページを開く」の行き先）は LP のダウンロード欄へ
    if (/^\/(dl|update)\/?$/.test(pathname)) return Response.redirect(new URL('/#download', request.url), 302);
    if (/^\/(dl|update)\//.test(pathname)) return new Response(null, { status: 404 });
    if (pathname === '/api/survey') return survey(request, env);
    if (pathname === '/api/release') return releaseInfo(request, env);
    if (pathname.startsWith('/api/')) return new Response(null, { status: 404 });
    if (HOME_PAGES.has(pathname)) return homePage(request, env);
    return env.ASSETS.fetch(request);
  },
};
