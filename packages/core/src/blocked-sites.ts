import { currentLang, t } from './i18n';
import { BLOCKED_SITES, type BlockedCategory, type BlockedSiteEntry } from './blocked-sites-list';

/**
 * 開かせないサイトの照合と、止めたときに見せる画面。一覧は blocked-sites-list。
 * 照合は純粋（main の echo-browser・ランナーの両方が使う）。
 */

/** 分類の名前（一覧の BLOCKED_CATEGORY_LABELS と同じ。英語にするためここで t に通す） */
export function blockedCategoryLabel(c: BlockedCategory): string {
  const labels: Record<BlockedCategory, string> = {
    bank: t('銀行'),
    securities: t('証券・FX'),
    crypto: t('暗号資産'),
    card: t('クレジットカード'),
    payment: t('決済・送金'),
    government: t('行政の手続き'),
    gambling: t('公営競技の投票'),
    password: t('パスワード管理'),
    domain: t('ドメイン・DNS の管理'),
    accounting: t('会計・給与'),
    shopping: t('通販のログイン・購入'),
  };
  return labels[c];
}

/** 解除の問い合わせ先 */
export const SUPPORT_EMAIL = 'echo-support@gnosis-tech.net';

export type BlockedSite = { url: string; host: string; domain: string; name: string; category: BlockedCategory };

type Index = Map<string, { entry: BlockedSiteEntry; category: BlockedCategory }>;

function buildIndex(list: Readonly<Record<BlockedCategory, readonly BlockedSiteEntry[]>>): Index {
  const index: Index = new Map();
  for (const [category, entries] of Object.entries(list) as Array<[BlockedCategory, readonly BlockedSiteEntry[]]>) {
    for (const entry of entries) index.set(entry.domain, { entry, category });
  }
  return index;
}

const INDEX = buildIndex(BLOCKED_SITES);

/** URL のホスト名（小文字・末尾の「.」なし）とパス。http(s)・ws(s) 以外は null */
function hostOf(url: string): { host: string; path: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^(https?|wss?):$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  return host ? { host, path: u.pathname } : null;
}

/** 開かせないサイトか。当たれば何に当たったか、当たらなければ null（ドメインそのものとその下が当たる。paths があればそのパスだけ） */
export function blockedSite(url: string, list?: Readonly<Record<BlockedCategory, readonly BlockedSiteEntry[]>>): BlockedSite | null {
  const at = hostOf(url);
  if (!at) return null;
  const { host, path } = at;
  const index = list ? buildIndex(list) : INDEX;
  // 「a.b.example.co.jp」→「b.example.co.jp」→ … と親へたどる
  for (let d = host; d; d = d.includes('.') ? d.slice(d.indexOf('.') + 1) : '') {
    const hit = index.get(d);
    if (hit && (!hit.entry.paths || hit.entry.paths.some((p) => path.startsWith(p)))) return { url, host, domain: d, name: hit.entry.name, category: hit.category };
  }
  return null;
}

/** 解除を問い合わせるメール（宛先・件名・本文を入れた mailto:） */
export function blockedMailto(site: BlockedSite, version?: string): string {
  const subject = t('gnosis-echo のアクセス制限の解除について（{host}）', { host: site.host });
  const body = [
    t('止められたページ:'),
    site.url,
    t('分類: {label}', { label: blockedCategoryLabel(site.category) }),
    ...(version ? [t('echo の版: {version}', { version })] : []),
    '',
    t('使いたい理由（どの会社・どのサービスの検証か）:'),
    '',
  ].join('\n');
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** 止めた画面に付ける印（戻る・進むでこの画面に戻ってきたとき、止めた URL を読み戻す） */
const MARK = 'gnosis-echo-blocked';

/** 止めたときにブラウザに出す画面（それだけで完結した HTML） */
export function blockedPageHtml(site: BlockedSite, version?: string): string {
  const label = blockedCategoryLabel(site.category);
  return `<!doctype html>
<html lang="${currentLang()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="${MARK}" content="${escapeHtml(site.url)}">
<title>${t('このサイトは開けません')}</title>
<style>
:root { color-scheme: light dark; --bg: #f6f6f4; --fg: #1d1d1b; --sub: #6b6b66; --line: #dcdcd6; --card: #ffffff; --accent: #1d1d1b; --on-accent: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --bg: #161615; --fg: #ececea; --sub: #9a9a94; --line: #34342f; --card: #1f1f1d; --accent: #ececea; --on-accent: #161615; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; background: var(--bg); color: var(--fg); font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", "Segoe UI", sans-serif; }
main { width: 100%; max-width: 520px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 28px; }
h1 { margin: 0 0 12px; font-size: 20px; line-height: 1.4; }
p { margin: 0 0 12px; }
.sub { color: var(--sub); font-size: 13px; }
.url { margin: 16px 0 20px; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--sub); overflow-wrap: anywhere; }
a.button { display: inline-block; padding: 9px 16px; border-radius: 8px; background: var(--accent); color: var(--on-accent); text-decoration: none; font-weight: 600; font-size: 14px; }
</style>
</head>
<body>
<main>
<h1>${t('このサイトは開けません')}</h1>
<p>${t('{name}（{label}）のサイトは、gnosis-echo では開けないようにしています。', { name: escapeHtml(site.name), label: escapeHtml(label) })}</p>
<p class="sub">${t('gnosis-echo はブラウザの操作やログインを自動で行えるため、お金・本人の情報・重要な設定に触れるサイトへのアクセスを止めています。業務で使う必要がある場合はお問い合わせください。')}</p>
<div class="url">${escapeHtml(site.url)}</div>
<a class="button" href="${escapeHtml(blockedMailto(site, version))}" target="_blank">${t('解除を問い合わせる')}</a>
<p class="sub" style="margin-top:16px">${escapeHtml(SUPPORT_EMAIL)}</p>
</main>
</body>
</html>`;
}

/** 止めた画面の data: URL */
export function blockedPageUrl(site: BlockedSite, version?: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(blockedPageHtml(site, version))}`;
}

/** 止めた画面の data: URL なら、止めた元の URL。違えば null */
export function blockedPageSource(url: string): string | null {
  if (!url.startsWith('data:text/html')) return null;
  const comma = url.indexOf(',');
  if (comma < 0) return null;
  let html: string;
  try {
    html = decodeURIComponent(url.slice(comma + 1));
  } catch {
    return null;
  }
  const m = new RegExp(`<meta name="${MARK}" content="([^"]*)">`).exec(html);
  if (!m) return null;
  return m[1].replace(/&(amp|lt|gt|quot|#39);/g, (_s, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? '');
}
