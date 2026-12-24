import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import type { PageArea } from '@gnosis-echo/core';
import { t } from './i18n';

/**
 * ダウンロードした PDF のページを画像にする（#1183。expectDownload の looks / points）。
 *
 * 承認欄のハンコのように画像・図形で描かれたものは文字の取り出し（pdf-text.ts）に出ないので、ページを描いて見る。
 * 描くのは同梱の Chromium を画面なしで別に立ち上げたページ:
 * - テストのタブで開くと、いまのタブの数え方や Cookie に混ざる（echo のタブにつないだ実行では新しい場所も作れない）
 * - Node で描く部品（@napi-rs/canvas）はネイティブで、別の OS 向けの配布物に乗らない
 * - どのブラウザでテストを走らせても同じ描き方になり、基準の写しがブラウザで変わらない
 *
 * PDF は相手のサービスが作ったものなので、架空の origin のページで pdfjs の部品と PDF だけを返し、ほかの通信は止める。
 */

const ORIGIN = 'https://pdf.echo.invalid';
/** 描く倍率（PDF の 1pt を 2px）。A4 で 1190×1684 */
const SCALE = 2;
/** 長い辺の上限（大きな図面の PDF でブラウザが重くならないように。超えるときは倍率を下げる） */
const MAX_SIDE = 2400;
/** pdfjs から返してよいもの（文字の対応表・標準フォント・画像の読み手・色の扱い） */
const ASSET = /^\/(cmaps|standard_fonts|wasm|iccs)\/[\w.-]+$/;

export type PdfPageShot = {
  /** 切り出した画像（PNG） */
  png: Buffer;
  /** AI に渡す写し（JPEG） */
  jpeg?: Buffer;
  /** 見たページ（1 から） */
  page: number;
  pages: number;
  /** そのページの文字（AI に添える） */
  text: string;
};

type Rendered = { png: string; jpeg?: string; page: number; pages: number; text: string } | { error: 'page'; pages: number };

/** PDF の 1 ページを描いて area を切り出す。page は 1 から、'last' で最後 */
export async function renderPdfPage(
  bytes: Uint8Array,
  opts: { page?: number | 'last'; area?: PageArea; jpeg?: boolean; timeoutMs?: number } = {},
): Promise<PdfPageShot> {
  const base = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true, timeout: timeoutMs });
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, javaScriptEnabled: true });
    await context.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== ORIGIN) return route.abort();
      if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>pdf</title>' });
      if (u.pathname === '/file.pdf') return route.fulfill({ contentType: 'application/pdf', body: Buffer.from(bytes) });
      const rel = u.pathname === '/pdf.mjs' ? 'legacy/build/pdf.mjs' : u.pathname === '/pdf.worker.mjs' ? 'legacy/build/pdf.worker.mjs' : ASSET.test(u.pathname) ? u.pathname.slice(1) : null;
      const abs = rel ? path.join(base, rel) : null;
      // 配布物に無い部品（画像の読み手など）は無いものとして返す（pdfjs はその画像だけを描かない）
      if (!abs || !fs.existsSync(abs)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ path: abs, contentType: rel!.endsWith('.mjs') || rel!.endsWith('.js') ? 'text/javascript' : undefined });
    });
    // route は HTTP だけなので、WebSocket もつながせない
    await context.routeWebSocket(/.*/, (ws) => ws.close());
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.goto(`${ORIGIN}/`);
    // PDF の紙は白で塗ってから描く（透明のままだと、写しの比べ方・AI の見え方が背景で変わる）
    const args = { page: opts.page ?? 1, area: opts.area ?? null, jpeg: Boolean(opts.jpeg), scale: SCALE, maxSide: MAX_SIDE };
    // 描き終わらない PDF（重い・壊れた）には期限を付ける。落ちたら finally でブラウザごと閉じる（描きかけも止まる）
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(t('{s} 秒たっても描き終わりませんでした', { s: Math.round(timeoutMs / 1000) }))), timeoutMs);
    });
    const r = (await Promise.race([page.evaluate(`(${DRAW_IN_PAGE})(${JSON.stringify(args)})`), limit]).finally(() => clearTimeout(timer))) as Rendered;
    if ('error' in r) throw new Error(t('PDF に {page} ページ目がありません（{n} ページ）', { page: String(opts.page), n: r.pages }));
    return {
      png: Buffer.from(r.png, 'base64'),
      ...(r.jpeg ? { jpeg: Buffer.from(r.jpeg, 'base64') } : {}),
      page: r.page,
      pages: r.pages,
      text: r.text,
    };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

/**
 * ブラウザの中で走る（pdfjs でページを描き、範囲を切り出して返す）。
 * 関数でなく文字で渡す: ランナーは CJS に変換されるので、関数の中の import() が require に書き換わってしまう
 */
const DRAW_IN_PAGE = `async (a) => {
  const pdfjs = await import(location.origin + '/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  const doc = await pdfjs.getDocument({
    url: '/file.pdf', cMapUrl: '/cmaps/', cMapPacked: true, standardFontDataUrl: '/standard_fonts/', wasmUrl: '/wasm/', iccUrl: '/iccs/',
    isEvalSupported: false, disableFontFace: true, useSystemFonts: false, enableXfa: false, enableScripting: false,
    disableRange: true, disableStream: true,
  }).promise;
  const n = a.page === 'last' ? doc.numPages : a.page;
  if (n < 1 || n > doc.numPages) return { error: 'page', pages: doc.numPages };
  const p = await doc.getPage(n);
  const one = p.getViewport({ scale: 1 });
  const vp = p.getViewport({ scale: Math.min(a.scale, a.maxSide / Math.max(one.width, one.height)) });
  const full = document.createElement('canvas');
  full.width = Math.ceil(vp.width);
  full.height = Math.ceil(vp.height);
  const g = full.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, full.width, full.height);
  await p.render({ canvas: full, canvasContext: g, viewport: vp }).promise;
  let out = full;
  if (a.area) {
    const x = Math.round(a.area.x * full.width);
    const y = Math.round(a.area.y * full.height);
    const w = Math.max(1, Math.min(full.width - x, Math.round(a.area.width * full.width)));
    const h = Math.max(1, Math.min(full.height - y, Math.round(a.area.height * full.height)));
    out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    out.getContext('2d').drawImage(full, x, y, w, h, 0, 0, w, h);
  }
  const items = (await p.getTextContent()).items;
  const text = items.map((it) => (it.str || '') + (it.hasEOL ? '\\n' : '')).join('').trim();
  const data = (type) => out.toDataURL(type, 0.7).replace(/^data:[^,]+,/, '');
  return { png: data('image/png'), jpeg: a.jpeg ? data('image/jpeg') : undefined, page: n, pages: doc.numPages, text };
}`;
