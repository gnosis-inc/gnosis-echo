import type { Locator, Page } from 'playwright';
import { decodePng, type Bitmap } from '@gnosis-echo/core';
import { t } from '../i18n';

/**
 * expectVisible の readable / framed（#1182）: 人の目に見えるかを、画面を撮って測る。
 * CSS の値から色を推さないのは、背景が画像・グラデーション・後ろの別の要素でも、実際に描かれた色で比べるため。
 *
 * 文字: そのまま撮った写しと、文字だけ透明にして撮った写しを比べ、違う画素 = 文字の画素とする。
 * 文字の画素の色と、透明にした写しの同じ場所（= 文字の後ろの色）のコントラスト比を、文字の塊ごとに測って一番低いもので判断する。
 * 塊（テキストノード）は先頭から 100 個まで。塊の中では一番濃く描かれた画素で測るので、1 つの塊の半分だけが読めない形（背景の途中で色が変わる等）は見逃しうる。
 * 違う画素が無ければ文字は描かれていない（白地に白・別の要素に隠れている・はみ出して切れている）。
 * 枠: 要素の外側に MARGIN px（outline があればその分も）広げて撮り、外側の帯の色と、内側の縁（と outline）・真ん中の色を比べる。
 * 部品の中の開いた影の木（shadowRoot）の文字も測る。閉じた影の木の中は見えない。
 */

/** 文字の既定の基準。WCAG 2.1 の大きい文字・部品の境目（1.4.3 / 1.4.11）の値 */
export const DEFAULT_MIN_CONTRAST = 3;
/** 「周りと見分けられる」の基準。薄い灰色の枠（#ddd に白で約 1.35）は通し、消えた枠（1.00）を落とす */
const DISTINCT = 1.1;
/** 透明とみなす不透明度（先祖まで掛け合わせた値） */
const MIN_OPACITY = 0.1;
/** 枠を比べるために要素の外へ広げて撮る幅（px） */
const MARGIN = 4;
/** 内側の縁とみなす幅（px）。枠線のある所 */
const EDGE = 2;
/** 縁の画素のうち、周りと違えば「枠がある」とする割合（角丸で欠ける分を見込む） */
const EDGE_SHARE = 0.4;

export type ReadableOptions = { readable?: boolean; framed?: boolean; minContrast?: number };

type Rgb = [number, number, number];
type Rect = { x: number; y: number; width: number; height: number };
/** 文字の塊。rects は要素の左上からの位置。color は計算後の文字色（描かれていないときの理由に使う） */
type TextRun = { text: string; rects: Rect[]; color: [number, number, number, number] };
/** outline = 要素の外へはみ出して描く枠（outline の幅＋ずらし。無ければ 0） */
type Probe = { opacity: number; runs: TextRun[]; outline: number };

/** ページの中で動く: 不透明度（先祖まで）と、文字の塊の位置・色を読む */
function probe(el: unknown, password: string): Probe {
  type El = { getBoundingClientRect(): Rect; parentElement: El | null; getRootNode(): unknown; tagName: string; value?: string; type?: string; shadowRoot?: unknown };
  const w = globalThis as unknown as {
    getComputedStyle(e: unknown): { opacity: string; color: string; visibility: string; outlineStyle: string; outlineWidth: string; outlineOffset: string };
    document: { createRange(): { selectNodeContents(n: unknown): void; getClientRects(): ArrayLike<Rect> }; createTreeWalker(root: unknown, what: number): { nextNode(): unknown } };
  };
  const self = el as El;
  let opacity = 1;
  for (let e: El | null = self; e; ) {
    opacity *= Number(w.getComputedStyle(e).opacity);
    const root = e.getRootNode() as { host?: El };
    e = e.parentElement ?? root.host ?? null;
  }
  const base = self.getBoundingClientRect();
  const rgba = (c: string): [number, number, number, number] => {
    const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 1];
    return [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0, m[3] ?? 1];
  };
  const rel = (r: Rect): Rect => ({ x: r.x - base.x, y: r.y - base.y, width: r.width, height: r.height });
  const runs: TextRun[] = [];
  const tag = self.tagName;
  if ((tag === 'INPUT' || tag === 'TEXTAREA') && self.value) {
    runs.push({ text: self.type === 'password' ? password : self.value.slice(0, 20), rects: [rel(base)], color: rgba(w.getComputedStyle(self).color) });
  }
  // 部品の中の影の木（開いた shadowRoot）にも入る
  type N = { nodeType: number; textContent: string | null; parentElement: El | null; parentNode: { host?: El } | null; shadowRoot?: unknown };
  const walk = (root: unknown) => {
    const walker = w.document.createTreeWalker(root, 1 | 4 /* NodeFilter.SHOW_ELEMENT | SHOW_TEXT */);
    for (let n = walker.nextNode() as N | null; n && runs.length < 100; n = walker.nextNode() as N | null) {
      if (n.nodeType === 1) {
        if (n.shadowRoot) walk(n.shadowRoot);
        continue;
      }
      const text = (n.textContent ?? '').trim();
      // 影の木の直下の文字は親要素が無いので、影の木を持つ要素（host）の文字色で見る
      const parent = n.parentElement ?? n.parentNode?.host ?? null;
      if (!text || !parent || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION'].includes(parent.tagName)) continue;
      const style = w.getComputedStyle(parent);
      if (style.visibility !== 'visible') continue;
      const range = w.document.createRange();
      range.selectNodeContents(n);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0).map(rel);
      if (rects.length) runs.push({ text: text.slice(0, 20), rects, color: rgba(style.color) });
    }
  };
  if (self.shadowRoot) walk(self.shadowRoot);
  walk(self);
  const own = w.getComputedStyle(self);
  const outline = own.outlineStyle === 'none' ? 0 : Math.max(0, (parseFloat(own.outlineWidth) || 0) + (parseFloat(own.outlineOffset) || 0));
  return { opacity, runs, outline: Math.min(outline, 16) };
}

/**
 * ページの中で動く: 文字を透明にする。DOM は書き換えず（変更の監視を起こさない）、文書と要素の属する影の木に、
 * ページ全体の文字を透明にする表を足すだけ。周りの文字も消えるので、枠を比べる周りの色にも文字が混ざらない。
 * color は変えない（currentColor で描く枠線・アイコンまで消えるため）。字の塗り（-webkit-text-fill-color）だけを透明にする
 */
function hideText(el: unknown) {
  type Root = { adoptedStyleSheets: unknown[] };
  const g = globalThis as unknown as { document: Root; __echoReadable?: { sheet: unknown; roots: Root[] }; CSSStyleSheet: new () => { replaceSync(s: string): void } };
  // 要素の中の影の木にも足す（影の木の中には外の表が効かない）
  const inner: Root[] = [];
  const collect = (n: { shadowRoot?: Root | null; children?: ArrayLike<unknown> }) => {
    if (n.shadowRoot) {
      inner.push(n.shadowRoot);
      collect(n.shadowRoot as unknown as typeof n);
    }
    for (const c of Array.from(n.children ?? [])) collect(c as typeof n);
  };
  collect(el as Parameters<typeof collect>[0]);
  const roots = [...new Set([g.document, (el as { getRootNode(): Root }).getRootNode(), ...inner])].filter((r) => Array.isArray(r.adoptedStyleSheets));
  const sheet = new g.CSSStyleSheet();
  sheet.replaceSync(
    '* { -webkit-text-fill-color: transparent !important; text-shadow: none !important; caret-color: transparent !important; text-decoration-color: transparent !important }' +
      ' *::placeholder { -webkit-text-fill-color: transparent !important; color: transparent !important } text, tspan { fill: transparent !important; stroke: transparent !important }',
  );
  g.__echoReadable = { sheet, roots };
  for (const r of roots) r.adoptedStyleSheets = [...r.adoptedStyleSheets, sheet];
}

/** ページの中で動く: hideText で足した表を外す。要素が消えていても外せるよう、要素ではなく覚えておいた置き場から外す */
function showText() {
  type Root = { adoptedStyleSheets: unknown[] };
  const g = globalThis as unknown as { __echoReadable?: { sheet: unknown; roots: Root[] } };
  const added = g.__echoReadable;
  if (!added) return;
  for (const r of added.roots) r.adoptedStyleSheets = r.adoptedStyleSheets.filter((x) => x !== added.sheet);
  delete g.__echoReadable;
}

/** WCAG の相対輝度 */
function luminance([r, g, b]: Rgb): number {
  const ch = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

/** WCAG のコントラスト比（1〜21） */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const fixed = (r: number) => (Math.floor(r * 100) / 100).toFixed(2);

const px = (b: Bitmap, x: number, y: number): Rgb => {
  const i = (y * b.width + x) * 4;
  return [b.data[i], b.data[i + 1], b.data[i + 2]];
};
const differs = (a: Bitmap, b: Bitmap, x: number, y: number) => {
  const i = (y * a.width + x) * 4;
  return Math.abs(a.data[i] - b.data[i]) > 2 || Math.abs(a.data[i + 1] - b.data[i + 1]) > 2 || Math.abs(a.data[i + 2] - b.data[i + 2]) > 2;
};

/** 色の並びの真ん中（ch ごとの中央値）。少しのにじみ・模様に引っ張られない */
function median(colors: Rgb[]): Rgb | null {
  if (!colors.length) return null;
  const mid = (k: 0 | 1 | 2) => colors.map((c) => c[k]).sort((a, b) => a - b)[Math.floor(colors.length / 2)];
  return [mid(0), mid(1), mid(2)];
}

/** 写しの中の矩形の画素の座標（写しの外は除く） */
function* pixelsIn(b: Bitmap, r: Rect): Generator<[number, number]> {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(b.width, Math.ceil(r.x + r.width));
  const y1 = Math.min(b.height, Math.ceil(r.y + r.height));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) yield [x, y];
}

/** 文字の塊 1 つの測り。描かれていなければ drawn: false */
function measureRun(shown: Bitmap, hidden: Bitmap, run: TextRun, at: { x: number; y: number }): { ratio: number; text: Rgb; back: Rgb; covered: boolean } | null {
  const ink: [number, number][] = [];
  const all: [number, number][] = [];
  for (const r of run.rects) {
    for (const p of pixelsIn(shown, { ...r, x: r.x + at.x, y: r.y + at.y })) {
      all.push(p);
      if (differs(shown, hidden, p[0], p[1])) ink.push(p);
    }
  }
  if (!all.length) return null;
  const back = median((ink.length ? ink : all).map(([x, y]) => px(hidden, x, y)))!;
  if (!ink.length) {
    // 描かれていない。理由のために、計算後の文字色を後ろの色に重ねた色で比を出す。
    // その色が後ろと違うのに描かれていなければ、隠れているか切れている（covered）
    const [r, g, b, a] = run.color;
    const text: Rgb = [r * a + back[0] * (1 - a), g * a + back[1] * (1 - a), b * a + back[2] * (1 - a)];
    const k = contrastRatio(text, back);
    return k >= DISTINCT ? { ratio: 1, text, back, covered: true } : { ratio: k, text, back, covered: false };
  }
  // 文字の画素のうち後ろと一番違う色を文字色とする（縁のにじんだ画素は薄いので、芯の色を拾う）
  let best: Rgb = px(shown, ink[0][0], ink[0][1]);
  let ratio = 0;
  for (const [x, y] of ink) {
    const c = px(shown, x, y);
    const k = contrastRatio(c, px(hidden, x, y));
    if (k > ratio) [ratio, best] = [k, c];
  }
  return { ratio, text: best, back, covered: false };
}

/**
 * 人の目に見えるか。見えれば null、見えなければ理由。
 * 要素は見えている（isVisible）前提で呼ぶ。撮るために要素まで送る
 */
export async function judgeReadable(page: Page, locator: Locator, opts: ReadableOptions): Promise<string | null> {
  const min = opts.minContrast ?? DEFAULT_MIN_CONTRAST;
  await locator.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => undefined);
  const box = await locator.boundingBox({ timeout: 1000 });
  if (!box) return t('要素の位置が取れません');
  if (box.width < 1 || box.height < 1) return t('大きさが {w}×{h} px で、目に見えません', { w: Math.round(box.width), h: Math.round(box.height) });
  const vp = page.viewportSize() ?? (await page.evaluate<{ width: number; height: number }>('({ width: innerWidth, height: innerHeight })'));
  if (box.x + box.width <= 0 || box.y + box.height <= 0 || box.x >= vp.width || box.y >= vp.height) {
    return t('画面の外（{x}, {y}）にあり、送っても画面に入りません', { x: Math.round(box.x), y: Math.round(box.y) });
  }
  const handle = await locator.elementHandle({ timeout: 1000 });
  if (!handle) return t('要素の位置が取れません');
  // 戻すのは要素の属する枠（iframe）で。撮っている間に要素が消えても表を外せる
  const frame = await handle.ownerFrame();
  try {
    const info = await handle.evaluate(probe, t('（パスワード欄）'));
    if (info.opacity < MIN_OPACITY) return t('透明です（不透明度 {o}）', { o: Math.round(info.opacity * 100) / 100 });
    // outline は要素の外に描かれるので、その分だけ広げて撮り、周りの帯はその外から取る
    const outline = Math.ceil(info.outline);
    const margin = MARGIN + outline;
    const x0 = Math.max(0, Math.floor(box.x) - margin);
    const y0 = Math.max(0, Math.floor(box.y) - margin);
    const clip = { x: x0, y: y0, width: Math.min(vp.width, Math.ceil(box.x + box.width) + margin) - x0, height: Math.min(vp.height, Math.ceil(box.y + box.height) + margin) - y0 };
    const shot = () => page.screenshot({ clip, scale: 'css', animations: 'disabled', timeout: 5000 });
    const shown = decodePng(await shot());
    await handle.evaluate(hideText);
    const hidden = decodePng(await shot());
    if (shown.width !== hidden.width || shown.height !== hidden.height) return t('写しの大きさが撮るたびに違います');
    // 要素の位置（写しの中）
    const el = { x: Math.round(box.x) - x0, y: Math.round(box.y) - y0, width: Math.round(box.width), height: Math.round(box.height) };

    // 文字
    let worst: { run: TextRun; m: NonNullable<ReturnType<typeof measureRun>> } | null = null;
    for (const run of info.runs) {
      const m = measureRun(shown, hidden, run, el);
      if (m && (!worst || m.ratio < worst.m.ratio)) worst = { run, m };
    }
    if (worst && worst.m.ratio < min) {
      const { run, m } = worst;
      if (m.covered) return t('文字「{text}」が画面に描かれていません（ほかの要素に隠れているか、はみ出して切れています）', { text: run.text });
      return t('文字「{text}」の色 {fg} と背景 {bg} のコントラスト比 {ratio}（{min} 以上が必要）', { text: run.text, fg: hex(m.text), bg: hex(m.back), ratio: fixed(m.ratio), min });
    }

    // 周りの帯（要素の外 2〜MARGIN px、outline があればその外。すぐ外の 1px はにじむので使わない）
    const ring: Rgb[] = [];
    const outlined: Rgb[] = [];
    const outOf = (x: number, y: number) => Math.max(el.x - x, x - (el.x + el.width - 1), el.y - y, y - (el.y + el.height - 1));
    for (const [x, y] of pixelsIn(hidden, { x: 0, y: 0, width: hidden.width, height: hidden.height })) {
      const out = outOf(x, y);
      if (out >= outline + 2) ring.push(px(hidden, x, y));
      else if (outline && out >= 1 && out <= outline) outlined.push(px(hidden, x, y));
    }
    const around = median(ring);
    const inside = (inset: number) => ({ x: el.x + inset, y: el.y + inset, width: el.width - inset * 2, height: el.height - inset * 2 });

    // 文字の無い要素（アイコンだけのボタン・画像）: 中に周りと見分けられるものがあるか
    if (!worst && around) {
      let most = 1;
      let color = around;
      for (const [x, y] of pixelsIn(shown, inside(0))) {
        const c = px(shown, x, y);
        const k = contrastRatio(c, around);
        if (k > most) [most, color] = [k, c];
      }
      if (most < DISTINCT) return t('中に周りと見分けられるものが描かれていません（周り {around}、中で一番違う色 {color}、比 {ratio}）', { around: hex(around), color: hex(color), ratio: fixed(most) });
    }

    if (opts.framed) {
      if (!around) return t('周りが画面の外にあり、枠を比べられません');
      // 縁 = 内側の EDGE px と、外に描いた outline
      const edge: Rgb[] = [...outlined];
      const core = inside(EDGE);
      for (const [x, y] of pixelsIn(hidden, inside(0))) {
        const within = x >= core.x && x < core.x + core.width && y >= core.y && y < core.y + core.height;
        if (!within) edge.push(px(hidden, x, y));
      }
      // 内側の縁と outline は別々に割合を出す（細い outline を内側の白い縁と混ぜると薄まって落ちる）
      const share = (cs: Rgb[]) => (cs.length ? cs.filter((c) => contrastRatio(c, around) >= DISTINCT).length / cs.length : 0);
      const edgeShare = Math.max(share(edge.slice(outlined.length)), share(outlined));
      const middle = median([...pixelsIn(hidden, core)].map(([x, y]) => px(hidden, x, y)));
      const filled = middle !== null && contrastRatio(middle, around) >= DISTINCT;
      if (edgeShare < EDGE_SHARE && !filled) {
        return t('枠も背景も周りと区別できません（周り {around}、縁 {edge}、中 {middle}）', {
          around: hex(around),
          edge: hex(median(edge) ?? around),
          middle: hex(middle ?? around),
        });
      }
    }
    return null;
  } finally {
    await frame?.evaluate(showText).catch(() => undefined);
    await handle.dispose().catch(() => undefined);
  }
}
