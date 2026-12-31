import type { ElectronApplication, Page } from 'playwright';
import { withDeadline } from './guard';

/**
 * Electron のアプリの窓に重ねて見えているページ（WebContentsView。echo ならブラウザのタブで開いたページ。#1139）。
 *
 * 重ねたページは窓の renderer の上に native で描かれるので、renderer のスクショにも読み取りにも入らない。
 * タスクの節の AI に窓と同じ 1 枚の画面を見せるため、窓に付いていて見えている view と、その窓の中の位置を main に聞き、
 * 窓のスクショに重ねる（重ねるのは main の nativeImage。画像の部品をランナーに足さない）。
 * view とページの対応は、ページの CDP の target id を main の webContents.fromDevToolsTargetId で引いて決める
 * （Playwright が窓を探すのと同じやり方。ページの中にスクリプトや印を入れない）
 */

export type Rect = { x: number; y: number; width: number; height: number };
/**
 * 窓に重ねて見えているページ。rect は view 全体の窓（renderer）の CSS px での位置、clip はそのうち実際に見えている所
 * （親の view・窓の端で切り取られた残り。切り取られていなければ rect と同じ）。scale は view のページの CSS px 1 つが renderer の CSS px でいくつか
 */
export type ShownView = { page: Page; rect: Rect; clip: Rect; scale: number };
export type AppViews = {
  /** 見えている view（下から上の順）。取れなければ空 */
  shown(): Promise<ShownView[]>;
  /** 窓のスクショ（JPEG の base64）に、view のスクショを窓の中の位置（rect）に重ねた 1 枚（JPEG の base64）。重ねられなければ base のまま */
  compose(base: string, layers: Array<{ shot: string; rect: Rect; clip: Rect }>): Promise<string>;
};

/** main に聞く上限。返事をしないアプリに付き合って節を止めない */
const ASK_MS = 5_000;

/**
 * アプリの窓・重ねたページのスクショ（JPEG の base64）。撮れなければ undefined。
 * Playwright の screenshot は webContents の拡大率（setZoomFactor）を考えず、縮めた窓は右と下に余白が付き、広げた窓は端が切れる。
 * 範囲を渡さずに CDP で撮ると、どの拡大率でも見えているとおりの 1 枚になる
 */
export async function shootAppPage(page: Page): Promise<string | undefined> {
  try {
    const cdp = await page.context().newCDPSession(page);
    try {
      const shot = cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }) as Promise<{ data: string }>;
      return (await withDeadline(shot, 10_000, () => 'screenshot')).data;
    } finally {
      void cdp.detach().catch(() => undefined);
    }
  } catch {
    return undefined;
  }
}

const ids = new WeakMap<Page, string>();

/** ページの CDP の target id（Electron の webContents.fromDevToolsTargetId で引ける）。取れなければ null（覚えるのは取れたときだけ） */
async function targetIdOf(page: Page): Promise<string | null> {
  const hit = ids.get(page);
  if (hit) return hit;
  try {
    const cdp = await page.context().newCDPSession(page);
    try {
      const r = (await cdp.send('Target.getTargetInfo')) as { targetInfo?: { targetId?: string } };
      const id = r.targetInfo?.targetId;
      if (!id) return null;
      ids.set(page, id);
      return id;
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  } catch {
    return null;
  }
}

type Found = { index: number; rect: Rect; clip: Rect; scale: number };

/* eslint-disable @typescript-eslint/no-explicit-any -- main で評価する（View の子は WebContentsView かどうかで形が違う） */
/**
 * 窓の contentView の子を下から順に（描かれる順に）たどり、見えていて・大きさがあり・窓の中にある view のうち、
 * 渡したページに当たるものを返す。後ろの view に丸ごと覆われたものは入れない
 */
function shownInMain(electron: any, a: { win: string; pages: Array<string | null> }): Found[] {
  const { webContents, BrowserWindow } = electron;
  const own = webContents.fromDevToolsTargetId(a.win);
  const win = own ? BrowserWindow.fromWebContents(own) : null;
  if (!win || win.isDestroyed()) return [];
  const byId = new Map<number, number>();
  a.pages.forEach((id, i) => {
    const wc = id ? webContents.fromDevToolsTargetId(id) : null;
    if (wc && !wc.isDestroyed()) byId.set(wc.id, i);
  });
  const content = win.getContentBounds();
  const rz = own.getZoomFactor() || 1;
  const out: Array<{ index: number; x: number; y: number; width: number; height: number; clip: { l: number; t: number; r: number; b: number }; zoom: number }> = [];
  const walk = (view: any, ox: number, oy: number, clip: { l: number; t: number; r: number; b: number }) => {
    for (const child of view?.children ?? []) {
      if (typeof child.getVisible === 'function' && !child.getVisible()) continue;
      const b = child.getBounds();
      const x = ox + b.x;
      const y = oy + b.y;
      const box = { l: Math.max(x, clip.l), t: Math.max(y, clip.t), r: Math.min(x + b.width, clip.r), b: Math.min(y + b.height, clip.b) };
      if (box.r <= box.l || box.b <= box.t) continue;
      const wc = child.webContents;
      if (wc && !wc.isDestroyed() && wc !== own && byId.has(wc.id)) out.push({ index: byId.get(wc.id)!, x, y, width: b.width, height: b.height, clip: box, zoom: wc.getZoomFactor() || 1 });
      walk(child, x, y, box);
    }
  };
  walk(win.contentView, 0, 0, { l: 0, t: 0, r: content.width, b: content.height });
  // 見えている所（clip）が、後ろの view の見えている所に丸ごと覆われたものは外す
  const covers = (o: (typeof out)[number], v: (typeof out)[number]) => o.clip.l <= v.clip.l && o.clip.t <= v.clip.t && o.clip.r >= v.clip.r && o.clip.b >= v.clip.b;
  return out
    .filter((v, i) => !out.slice(i + 1).some((o) => covers(o, v)))
    .map((v) => ({
      index: v.index,
      rect: { x: v.x / rz, y: v.y / rz, width: v.width / rz, height: v.height / rz },
      clip: { x: v.clip.l / rz, y: v.clip.t / rz, width: (v.clip.r - v.clip.l) / rz, height: (v.clip.b - v.clip.t) / rz },
      scale: v.zoom / rz,
    }));
}

/** 窓のスクショに view のスクショを重ねる（main の nativeImage で。行ごとに写すので速い） */
function composeInMain(electron: any, a: { win: string; base: string; layers: Array<{ shot: string; rect: Rect; clip: Rect }> }): string {
  const { webContents, BrowserWindow, nativeImage } = electron;
  const own = webContents.fromDevToolsTargetId(a.win);
  const win = own ? BrowserWindow.fromWebContents(own) : null;
  const base = nativeImage.createFromBuffer(Buffer.from(a.base, 'base64'));
  const size = base.getSize();
  if (!win || win.isDestroyed() || !size.width || !size.height) return a.base;
  // 撮った画素 / renderer の CSS px（高解像度の画面では 2 など）
  const s = size.width / (win.getContentBounds().width / (own.getZoomFactor() || 1));
  const bmp: Buffer = Buffer.from(base.toBitmap());
  for (const l of a.layers) {
    const w = Math.round(l.rect.width * s);
    const h = Math.round(l.rect.height * s);
    if (w <= 0 || h <= 0) continue;
    const img = nativeImage.createFromBuffer(Buffer.from(l.shot, 'base64')).resize({ width: w, height: h });
    const isz = img.getSize();
    const src: Buffer = img.toBitmap();
    if (src.length < isz.width * isz.height * 4) continue;
    const x0 = Math.round(l.rect.x * s);
    const y0 = Math.round(l.rect.y * s);
    // 見えている所（clip）だけを描く（親・窓の端で切り取られた所は描かない）
    const cl = Math.max(0, Math.round(l.clip.x * s));
    const ct = Math.max(0, Math.round(l.clip.y * s));
    const cr = Math.min(size.width, Math.round((l.clip.x + l.clip.width) * s));
    const cb = Math.min(size.height, Math.round((l.clip.y + l.clip.height) * s));
    const xs = Math.max(0, cl - x0);
    const xe = Math.min(isz.width, cr - x0);
    if (xe <= xs) continue;
    for (let y = Math.max(0, ct - y0); y < isz.height && y0 + y < cb; y++) {
      src.copy(bmp, ((y0 + y) * size.width + x0 + xs) * 4, (y * isz.width + xs) * 4, (y * isz.width + xe) * 4);
    }
  }
  return nativeImage.createFromBitmap(bmp, { width: size.width, height: size.height }).toJPEG(60).toString('base64');
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** first = 本体の窓（固定したタブ）。その窓に重ねた view だけを見る */
export function appViews(app: ElectronApplication, first: Page): AppViews {
  const ask = <R, A>(fn: (electron: unknown, a: A) => R, arg: A) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 評価は main（Electron の型は対象のアプリのもの）
    withDeadline(app.evaluate(fn as any, arg) as Promise<R>, ASK_MS, () => 'main did not answer');
  return {
    async shown() {
      const pages = first.context().pages().filter((p) => p !== first && !p.isClosed());
      if (pages.length === 0) return [];
      const win = await targetIdOf(first);
      if (!win) return [];
      const found = await ask(shownInMain, { win, pages: await Promise.all(pages.map(targetIdOf)) }).catch(() => [] as Found[]);
      return found.filter((f) => pages[f.index]).map((f) => ({ page: pages[f.index], rect: f.rect, clip: f.clip, scale: f.scale }));
    },
    async compose(base, layers) {
      if (layers.length === 0) return base;
      const win = await targetIdOf(first);
      if (!win) return base;
      return ask(composeInMain, { win, base, layers }).catch(() => base);
    },
  };
}
