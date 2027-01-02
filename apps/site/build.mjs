// gnosis-echo.com を dist/ に書き出す。
//
// ヘルプ記事は src/help/*.md（先頭に --- で囲んだ見出し情報）、英語は src/help/en/*.md（同じファイル名）。ページの枠は src/pages.mjs。
// 日本語は今の URL、英語は /en/ の下に書き出す。
// 外部のフォントは読まない。通信するのは測定 ID を渡したときの Google Analytics だけ（ダウンロード欄は同じサイトの /api/release を読む）。
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { config } from './site.config.mjs';
import { approvalPdf } from './src/try-pdf.mjs';
import { LANGS, SECTIONS, helpArticlePage, helpIndexPage, homePage, joinedPage, legalPage, localPath, notFoundPage, startPage, tryPage, tryPopupPage, tryReadablePage } from './src/pages.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** `---\nkey: value\n---\n本文` を { meta, body } に分ける。値は文字列のまま（related だけ配列）。 */
export function parseFrontMatter(src, file = '') {
  // Windows でチェックアウトすると改行が CRLF になることがある。LF に揃えてから読む
  src = src.replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (!m) throw new Error(`${file}: 先頭に --- で囲んだ見出し情報がありません`);
  const meta = {};
  for (const line of m[1].split('\n')) {
    if (!line.trim()) continue;
    const i = line.indexOf(':');
    if (i < 0) throw new Error(`${file}: 見出し情報の行が読めません: ${line}`);
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  meta.related = meta.related ? meta.related.split(',').map((s) => s.trim()).filter(Boolean) : [];
  meta.keywords = meta.keywords ? meta.keywords.split(',').map((s) => s.trim()).filter(Boolean) : [];
  meta.order = Number(meta.order ?? 100);
  return { meta, body: src.slice(m[0].length) };
}

/**
 * `::: os mac` 〜 `:::` を OS 別の塊にする。塊の前後に空行を入れて、中身を Markdown として読ませる。
 * 記事に OS 別の塊が 1 つでもあれば、ページ側で macOS / Windows の切り替えを出す。
 */
export function expandOsBlocks(body) {
  let open = false;
  const out = body.split('\n').map((line) => {
    const start = /^:::\s*os\s+(mac|win)\s*$/.exec(line);
    if (start) {
      if (open) throw new Error('::: os の塊が閉じられていません');
      open = true;
      return `\n<div class="os-block" data-os="${start[1]}">\n`;
    }
    if (open && /^:::\s*$/.test(line)) {
      open = false;
      return '\n</div>\n';
    }
    return line;
  });
  if (open) throw new Error('::: os の塊が閉じられていません');
  return out.join('\n');
}

/**
 * `::: if <印>` 〜 `:::` の塊を、印が立っているときだけ残す（`::: if !<印>` は立っていないときだけ）。
 * `::: os` の塊の中にも外にも書ける。塊の開き・閉じの行そのものは消す。
 * 印は build の設定から作る（`windows-signed`: site.config.mjs の windowsSigned）。知らない印は書き間違いとして止める。
 */
export function expandIfBlocks(body, flags = {}) {
  const stack = [];
  const out = [];
  for (const line of body.split('\n')) {
    const cond = /^:::\s*if\s+(!?)([a-z][a-z0-9-]*)\s*$/.exec(line);
    if (cond) {
      if (!(cond[2] in flags)) throw new Error(`::: if の ${cond[2]} という印はありません（${Object.keys(flags).join(' / ') || 'なし'}）`);
      stack.push(cond[1] ? !flags[cond[2]] : Boolean(flags[cond[2]]));
      continue;
    }
    if (/^:::\s*\S/.test(line)) {
      stack.push(null); // ::: os などほかの塊。行は残す
    } else if (/^:::\s*$/.test(line)) {
      if (stack.length === 0) throw new Error('::: の閉じに対応する開きがありません');
      if (stack.pop() !== null) continue;
    }
    if (stack.every((v) => v !== false)) out.push(line);
  }
  if (stack.length) throw new Error('::: の塊が閉じられていません');
  return out.join('\n');
}

/** 記事の ::: if が読む印。site.config.mjs の値から作る。 */
export const articleFlags = ({ windowsSigned = config.windowsSigned } = {}) => ({ 'windows-signed': Boolean(windowsSigned) });

/** 検索用に本文からマークアップを落とした平文。 */
function plainText(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function loadArticles(dir = path.join(here, 'src/help'), flags = articleFlags()) {
  const marked = new Marked({ gfm: true });
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md')).sort();
  const articles = [];
  for (const file of files) {
    const slug = file.replace(/\.md$/, '');
    const { meta, body } = parseFrontMatter(await readFile(path.join(dir, file), 'utf8'), file);
    if (!meta.title) throw new Error(`${file}: title がありません`);
    if (!SECTIONS.some((s) => s.id === meta.section)) {
      throw new Error(`${file}: section は ${SECTIONS.map((s) => s.id).join(' / ')} のどれか（今は ${meta.section}）`);
    }
    const html = marked.parse(expandOsBlocks(expandIfBlocks(body, flags)));
    articles.push({ slug, file, ...meta, html, hasOs: html.includes('class="os-block"'), text: plainText(html) });
  }
  const slugs = new Set(articles.map((a) => a.slug));
  for (const a of articles) {
    for (const r of a.related) if (!slugs.has(r)) throw new Error(`${a.file}: related の ${r} という記事がありません`);
  }
  return articles.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

/** 利用規約・プライバシーポリシー（packages/core/legal。アプリが同梱して初回起動で見せるものと同じ原本）。 */
export async function loadLegal(dir = path.join(here, '../../packages/core/legal')) {
  const marked = new Marked({ gfm: true, breaks: false });
  const docs = [];
  for (const [slug, file, lang] of [['terms', 'terms.ja.md', 'ja'], ['terms', 'terms.en.md', 'en'], ['privacy', 'privacy.ja.md', 'ja'], ['privacy', 'privacy.en.md', 'en']]) {
    const { meta, body } = parseFrontMatter(await readFile(path.join(dir, file), 'utf8'), file);
    if (!meta.title || !meta.version) throw new Error(`${file}: title と version が要ります`);
    docs.push({ slug, lang, title: meta.title, version: meta.version, html: marked.parse(body) });
  }
  return docs;
}

/**
 * 料金・特定商取引法に基づく表記（src/billing/*.md。日英）。値段が決まるまで【未定】を置いておき、
 * 出すとき（site.config の billing）に残っていたら止める（仮の値を公開しない）
 */
export async function loadBilling(dir = path.join(here, 'src/billing'), { strict = false } = {}) {
  const marked = new Marked({ gfm: true, breaks: false });
  const docs = [];
  for (const slug of ['pricing', 'commerce']) {
    for (const lang of LANGS) {
      const file = `${slug}.${lang}.md`;
      const { meta, body } = parseFrontMatter(await readFile(path.join(dir, file), 'utf8'), file);
      if (!meta.title || !meta.version) throw new Error(`${file}: title と version が要ります`);
      if (strict && body.includes('【未定】')) throw new Error(`${file}: 【未定】が残っています。値を決めてから billing を true にしてください`);
      docs.push({ slug, lang, title: meta.title, version: meta.version, html: marked.parse(body) });
    }
  }
  return docs;
}

async function write(out, rel, content) {
  const file = path.join(out, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

/**
 * Google Analytics の測定 ID。リポジトリには書かず、本番の build だけ環境変数で渡す
 * （フォークや手元の build のアクセスが本番の数字に混ざらないように）。無ければ GA は入れない。
 */
export function readGaId(value = process.env.GA_MEASUREMENT_ID) {
  const id = value?.trim();
  if (!id) return undefined;
  if (!/^G-[A-Z0-9]+$/.test(id)) throw new Error(`GA_MEASUREMENT_ID は G- で始まる測定 ID（今は ${id}）`);
  return id;
}

/** GA を入れるときだけ、gtag.js の読み込みと送信先を CSP に足す。 */
export function contentSecurityPolicy(gaId) {
  const ga = gaId ? ' https://www.googletagmanager.com' : '';
  const gaSend = gaId ? ' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com' : '';
  return [
    "default-src 'self'",
    `script-src 'self'${ga}`,
    "style-src 'self'",
    `img-src 'self' data:${gaSend}`,
    `connect-src 'self'${gaSend}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}

/** 記事本文の中のリポジトリへのリンクを外して文字だけ残す（公開前は private で開けないため）。 */
export function unlinkRepo(html, repos = [config.sourceRepo, config.releasesRepo]) {
  const base = [...new Set(repos)].map((r) => `https://github\\.com/${r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).join('|');
  return html.replace(new RegExp(`<a href="(?:${base})(?:[/?#][^"]*)?">([\\s\\S]*?)</a>`, 'g'), '$1');
}

export async function build(out = path.join(here, 'dist'), { gaId = readGaId(), released = config.released, waitlistUrl = config.waitlistUrl, billing = config.billing, windowsSigned = config.windowsSigned } = {}) {
  // /assets/* は 1 時間キャッシュされるので、CSS・JS の URL に中身のハッシュを付けて、デプロイ直後から新しい方を読ませる
  const hash = createHash('sha256');
  for (const f of ['site.css', 'site.js']) hash.update(await readFile(path.join(here, 'src/assets', f)));
  const site = { gaId, released, waitlistUrl, billing, assetVersion: hash.digest('hex').slice(0, 10) };
  const articlesByLang = {};
  for (const lang of LANGS) {
    const dir = path.join(here, 'src/help', lang === 'ja' ? '' : lang);
    articlesByLang[lang] = (await loadArticles(dir, articleFlags({ windowsSigned }))).map((a) => (released ? a : { ...a, html: unlinkRepo(a.html) }));
  }
  // 英語の記事は日本語と同じ slug を揃える（言語の切り替えと hreflang が同じパスを指すため）
  const jaSlugs = articlesByLang.ja.map((a) => a.slug).sort();
  for (const lang of LANGS) {
    const slugs = articlesByLang[lang].map((a) => a.slug).sort();
    if (slugs.join() !== jaSlugs.join()) throw new Error(`src/help/${lang}/ の記事が日本語と揃っていません（${lang}: ${slugs.join(', ')}）`);
  }
  await rm(out, { recursive: true, force: true });
  await cp(path.join(here, 'src/assets'), path.join(out, 'assets'), { recursive: true });

  for (const lang of LANGS) {
    const articles = articlesByLang[lang];
    const s = { ...site, lang };
    const dir = (p) => localPath(lang, p).slice(1);
    await write(out, `${dir('/')}index.html`, homePage(articles, s));
    await write(out, `${dir('/help/')}index.html`, helpIndexPage(articles, s));
    for (const a of articles) await write(out, `${dir(`/help/${a.slug}/`)}index.html`, helpArticlePage(a, articles, s));
    await write(out, `${dir('/')}404.html`, notFoundPage(s));
    await write(out, `${dir('/joined/')}index.html`, joinedPage(s));
    await write(out, `${dir('/start/')}index.html`, startPage(s));
    await write(out, `${dir('/try/')}index.html`, tryPage(s));
    await write(out, `${dir('/try/popup/')}index.html`, tryPopupPage(s));
    await write(out, `${dir('/try/readable/')}index.html`, tryReadablePage(s));

    const index = articles.map((a) => ({
      url: localPath(lang, `/help/${a.slug}/`),
      title: a.title,
      section: SECTIONS.find((x) => x.id === a.section).label[lang],
      description: a.description ?? '',
      keywords: a.keywords,
      text: a.text.slice(0, 2000),
    }));
    await write(out, `${dir('/')}search-index.json`, JSON.stringify(index));
  }
  // 試すページの「ファイル」と「通信」が読むもの（言語で中身を変えない）
  await write(out, 'try/sample.csv', 'id,name,status\n1,echo,ok\n2,gnosis,ok\n');
  // ハンコ（画像）のある・ない申請書。文字は同じなので、見た目でしか見分けられない（echo-test/site の try-pdf-stamp）
  await write(out, 'try/approved.pdf', approvalPdf({ stamp: true }));
  await write(out, 'try/unapproved.pdf', approvalPdf({ stamp: false }));
  await write(out, 'try/items.json', JSON.stringify({ items: [{ id: 1, name: 'login' }, { id: 2, name: 'form' }, { id: 3, name: 'files' }] }));
  // 規約は日本語の原本だけ。ポリシーは英語の訳も置く（Google の確認で読まれる。優先するのは日本語）
  const legal = await loadLegal();
  for (const doc of legal) await write(out, `${localPath(doc.lang, `/${doc.slug}/`).slice(1)}index.html`, legalPage(doc, site));
  // 料金・特定商取引法に基づく表記は、値段が決まって billing を true にしてから出す
  const billingDocs = billing ? await loadBilling(undefined, { strict: true }) : [];
  for (const doc of billingDocs) await write(out, `${localPath(doc.lang, `/${doc.slug}/`).slice(1)}index.html`, legalPage(doc, site));

  // Cloudflare Pages の設定ファイル。/download は以前の案内先なのでホームへ寄せる
  await write(out, '_redirects', ['/download / 301', '/download/ / 301', '/docs /help/ 301', '/docs/* /help/ 301', ''].join('\n'));
  await write(
    out,
    '_headers',
    [
      '/*',
      `  Content-Security-Policy: ${contentSecurityPolicy(gaId)}`,
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: strict-origin-when-cross-origin',
      '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
      '/assets/*',
      '  Cache-Control: public, max-age=3600',
      '',
    ].join('\n'),
  );
  await write(out, 'robots.txt', `User-agent: *\nAllow: /\nSitemap: ${config.origin}/sitemap.xml\n`);
  const urls = [...LANGS.flatMap((lang) => ['/', '/help/', '/try/', ...articlesByLang[lang].map((a) => `/help/${a.slug}/`)].map((u) => localPath(lang, u))), ...[...legal, ...billingDocs].map((d) => localPath(d.lang, `/${d.slug}/`))];
  await write(
    out,
    'sitemap.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${config.origin}${u}</loc></url>`)
      .join('\n')}\n</urlset>\n`,
  );
  return { out, articles: articlesByLang.ja, articlesByLang };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { out, articles } = await build(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
  console.log(`built ${articles.length} help articles → ${path.relative(process.cwd(), out) || out}${readGaId() ? ' (GA あり)' : ''}`);
}
