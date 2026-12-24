import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { t } from './i18n';

/**
 * PDF の文字の取り出し（Mozilla の pdfjs）。
 *
 * pdfjs は ESM だけで配られ、日本語の PDF を読むには文字の対応表（cmaps/）が要る。
 * ランナーの束（runner.cjs）には入れず、配布物では runner/node_modules/pdfjs-dist に置いて
 * ここから読み込む（electron-builder.yml）。描画はしないので、描画用の任意依存（@napi-rs/canvas）は入れない。
 */

/** 使う分だけの型（pdfjs の型は ESM 専用で、CJS のこのパッケージからは参照しにくい）。 */
type TextItem = { str?: string; hasEOL?: boolean };
type PdfDocument = {
  numPages: number;
  getPage(n: number): Promise<{
    getTextContent(): Promise<{ items: TextItem[] }>;
    getOperatorList(): Promise<{ fnArray: number[] }>;
    cleanup(): void;
  }>;
};
type PdfJs = {
  OPS: Record<string, number>;
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
};

/** 読むページ数の上限（数千ページの PDF で止まらないように）。 */
const MAX_PAGES = 500;

let loading: Promise<{ pdfjs: PdfJs; base: string }> | null = null;

function load(): Promise<{ pdfjs: PdfJs; base: string }> {
  loading ??= (async () => {
    const base = path.dirname(require.resolve('pdfjs-dist/package.json'));
    // 読み込んだ瞬間に「@napi-rs/canvas が無い」等の警告を console に出す。
    // ランナーの標準出力は親との通信路（JSONL）なので、その間だけ黙らせる
    const { log, warn } = console;
    console.log = () => undefined;
    console.warn = () => undefined;
    try {
      const pdfjs = (await import(pathToFileURL(path.join(base, 'legacy/build/pdf.mjs')).href)) as PdfJs;
      return { pdfjs, base };
    } finally {
      console.log = log;
      console.warn = warn;
    }
  })();
  return loading;
}

const slashDir = (dir: string): string => dir.split(path.sep).join('/') + '/';

/** ページごとに見出しを付けて文字を並べる。パスワード付きは pdfjs の PasswordException がそのまま投げられる。 */
export async function pdfText(bytes: Uint8Array): Promise<{ text: string; incomplete?: boolean }> {
  const { pdfjs, base } = await load();
  const task = pdfjs.getDocument({
    // pdfjs は渡したバッファを手放す（transfer）ので写しを渡す
    data: new Uint8Array(bytes),
    // pdfjs は末尾が / であることを確かめる（Windows の \ では通らない）。Node の fs は / でも読める
    cMapUrl: slashDir(path.join(base, 'cmaps')),
    cMapPacked: true,
    standardFontDataUrl: slashDir(path.join(base, 'standard_fonts')),
    // 対象サービスが返したファイルなので、PDF の中のスクリプト・フォントの実行に関わる機能は切る
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const { OPS } = pdfjs;
    const imageOps = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintInlineImageXObjectGroup, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintImageMaskXObjectGroup, OPS.paintSolidColorImageMask]);
    let incomplete = false;
    const parts: string[] = [];
    const pages = Math.min(doc.numPages, MAX_PAGES);
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n);
      // 画像の中の文字は読めないので、画像があるページは読み残しとして伝える
      const ops = await page.getOperatorList().catch(() => null);
      if (!ops || ops.fnArray.some((fn) => imageOps.has(fn))) incomplete = true;
      const { items } = await page.getTextContent();
      const text = items
        .map((it) => (it.str ?? '') + (it.hasEOL ? '\n' : ''))
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      page.cleanup();
      if (text) parts.push(`## ${t('ページ {n}', { n })}\n${text}`);
      else incomplete = true; // 文字の無いページ（スキャンなど）は確かめられていない
    }
    if (doc.numPages > MAX_PAGES) {
      incomplete = true;
      parts.push(t('（{n} ページ目以降は読んでいません）', { n: MAX_PAGES + 1 }));
    }
    return { text: parts.join('\n\n'), ...(incomplete ? { incomplete } : {}) };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
