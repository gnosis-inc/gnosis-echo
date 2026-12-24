import type { Page } from 'playwright';
import { t } from '../i18n';

/**
 * expectNoOverlap（#1435）: 画面全体の崩れを、押さずに DOM と位置だけで見る。
 *
 * 押せるもの: 真ん中の点の一番手前の要素（elementFromPoint）が自分・自分の中・自分の label でなければ「覆われている」。
 *   画面（ビューポート）の外は見ない（送らないと見えない。固定のヘッダーの下に入る誤検知を避ける）。
 * 文字: テキストノードごとの行の矩形を比べ、別のノードの行と幅 2px 超・低い方の行の高さの 20% 超で交われば「重なっている」
 *   （#1425 の readable.ts と同じ閾値）。重なった点で、上の文字と下の文字の間に背景のある別の要素が挟まっていれば、
 *   下の文字は隠れているので重なりにしない（開いたメニューの下の文字など）。overflow で切れて見えない部分は外す。
 * 除くもの: aria-hidden="true"・inert の中、disabled / aria-disabled、見えないもの（大きさ 0・visibility・不透明度 0.1 未満・pointer-events: none）、
 *   開いているモーダル（dialog:modal・aria-modal="true"）の外の押せるもの。
 * 判定しないもの: 字形そのものの交差、閉じた shadowRoot の中、iframe の中。
 */

/** 該当箇所: 文言（aria-label・文字。無ければ空）とセレクタ（タグ・id・class） */
export type Spot = { label: string; selector: string };

export type LayoutIssue =
  | { kind: 'covered'; target: Spot; by: Spot }
  | { kind: 'overlap'; a: string; b: string; x: number; y: number };

/** 1 回で見る上限（大きなページで固まらない）。超えた分は見ずに数だけ返し、手が記録に残す */
const MAX_CLICKABLES = 1000;
const MAX_TEXTS = 5000;

/** 1 回見た結果。skipped = 上限を超えて見なかった押せるもの・文字の塊の数 */
export type LayoutScan = { issues: LayoutIssue[]; skipped: { clickables: number; texts: number } };

/** ページの中で動く。問題を見つけた順に返す */
function scan(limits: { clickables: number; texts: number }): LayoutScan {
  type R = { x: number; y: number; width: number; height: number };
  type Style = { visibility: string; opacity: string; pointerEvents: string; overflowX: string; overflowY: string; backgroundColor: string; backgroundImage: string; display: string };
  type El = {
    tagName: string;
    id: string;
    classList: ArrayLike<string>;
    parentElement: El | null;
    shadowRoot: { querySelectorAll(s: string): ArrayLike<El> } | null;
    getBoundingClientRect(): R;
    getAttribute(n: string): string | null;
    closest(s: string): El | null;
    contains(n: unknown): boolean;
    matches(s: string): boolean;
    getRootNode(): unknown;
    textContent: string | null;
    labels?: ArrayLike<El> | null;
  };
  type Root = { elementFromPoint(x: number, y: number): El | null; elementsFromPoint(x: number, y: number): El[] };
  const w = globalThis as unknown as {
    innerWidth: number;
    innerHeight: number;
    getComputedStyle(e: unknown): Style;
    document: Root & {
      querySelectorAll(s: string): ArrayLike<El>;
      body: El | null;
      createRange(): { selectNodeContents(n: unknown): void; getClientRects(): ArrayLike<R> };
      createTreeWalker(root: unknown, what: number): { nextNode(): unknown };
    };
  };
  const doc = w.document;
  const issues: LayoutIssue[] = [];
  const skipped = { clickables: 0, texts: 0 };

  const short = (s: string, n = 30) => {
    const v = s.replace(/\s+/g, ' ').trim();
    return v.length > n ? `${v.slice(0, n)}…` : v;
  };
  /** 人が読める名前: 文言（aria-label・文字）とタグ・id・class */
  const describe = (el: El): Spot => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = !id && el.classList.length > 0 ? `.${Array.from(el.classList).slice(0, 2).join('.')}` : '';
    return { label: short(el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? ''), selector: `${tag}${id}${cls}` };
  };
  const hiddenByAria = (el: El) => Boolean(el.closest('[aria-hidden="true"], [inert]'));
  /** 見えるか（先祖まで visibility・不透明度・display） */
  const seen = (el: El): boolean => {
    let opacity = 1;
    for (let e: El | null = el; e; e = e.parentElement) {
      const st = w.getComputedStyle(e);
      if (st.display === 'none') return false;
      opacity *= Number(st.opacity) || 0;
    }
    const st = w.getComputedStyle(el);
    return st.visibility === 'visible' && opacity >= 0.1;
  };
  /** 影の木の中も含めて当てる（開いた shadowRoot だけ） */
  const queryDeep = (selector: string): El[] => {
    const out: El[] = [];
    const walk = (list: ArrayLike<El>) => {
      for (const el of Array.from(list)) out.push(el);
    };
    walk(doc.querySelectorAll(selector));
    for (const host of Array.from(doc.querySelectorAll('*'))) {
      if (host.shadowRoot) walk(host.shadowRoot.querySelectorAll(selector));
    }
    return out;
  };
  const rootOf = (el: El): Root => {
    const r = el.getRootNode() as Partial<Root>;
    return typeof r.elementFromPoint === 'function' ? (r as Root) : doc;
  };

  // 開いているモーダル: その中だけを見る（後ろを覆うのは意図どおり）
  const modals = queryDeep('dialog, [aria-modal="true"]').filter((m) => (m.tagName !== 'DIALOG' || m.matches(':modal')) && seen(m));
  const modal = modals.length > 0 ? modals[modals.length - 1]! : null;

  // 押せるもの
  const CLICKABLE =
    'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], ' +
    'input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"], input[type="image"]';
  let count = 0;
  for (const el of queryDeep(CLICKABLE)) {
    if (hiddenByAria(el) || el.matches(':disabled') || el.closest('[aria-disabled="true"]')) continue;
    if (modal && !modal.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    if (cx < 0 || cy < 0 || cx >= w.innerWidth || cy >= w.innerHeight) continue;
    if (!seen(el) || w.getComputedStyle(el).pointerEvents === 'none') continue;
    if (count >= limits.clickables) {
      skipped.clickables++;
      continue;
    }
    count++;
    const hit = rootOf(el).elementFromPoint(cx, cy);
    if (!hit || el.contains(hit)) continue;
    // 影の木の主（host）が返るのは、中の要素に当たったとき
    if (hit.shadowRoot && hit.contains(el)) continue;
    // 見た目の部品（隠した checkbox の上の label 等）は、自分の label なら押せる
    const labels = el.labels ? Array.from(el.labels) : [];
    if (labels.some((l) => l === hit || l.contains(hit))) continue;
    // 自分の先祖に当たる = 自分が下に潜っている（::before 等の飾りは先祖に入らない）。先祖が押せるもの（ボタンの中の役割違い）は除く
    if (hit.contains(el) && hit.matches(CLICKABLE)) continue;
    issues.push({ kind: 'covered', target: describe(el), by: describe(hit) });
  }

  // 文字
  type Run = { text: string; parent: El; rects: R[] };
  const runs: Run[] = [];
  const clip = (el: El, r: R): R | null => {
    let { x, y, width, height } = r;
    for (let e: El | null = el; e; e = e.parentElement) {
      const st = w.getComputedStyle(e);
      if (st.overflowX === 'visible' && st.overflowY === 'visible') continue;
      const b = e.getBoundingClientRect();
      const nx = Math.max(x, b.x), ny = Math.max(y, b.y);
      width = Math.min(x + width, b.x + b.width) - nx;
      height = Math.min(y + height, b.y + b.height) - ny;
      x = nx;
      y = ny;
      if (width <= 0 || height <= 0) return null;
    }
    return { x, y, width, height };
  };
  const collect = (root: unknown) => {
    const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
    for (let n = walker.nextNode() as { textContent: string | null; parentElement: El | null } | null; n; n = walker.nextNode() as typeof n) {
      const text = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
      const parent = n.parentElement;
      if (!text || !parent || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'TEXTAREA'].includes(parent.tagName)) continue;
      if (hiddenByAria(parent) || !seen(parent)) continue;
      const range = doc.createRange();
      range.selectNodeContents(n);
      const rects = Array.from(range.getClientRects())
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => clip(parent, { x: r.x, y: r.y, width: r.width, height: r.height }))
        .filter((r): r is R => r !== null);
      if (rects.length === 0) continue;
      if (runs.length >= limits.texts) skipped.texts++;
      else runs.push({ text, parent, rects });
    }
  };
  if (doc.body) collect(doc.body);
  for (const host of Array.from(doc.querySelectorAll('*'))) if (host.shadowRoot) collect(host.shadowRoot);

  const opaque = (el: El) => {
    const st = w.getComputedStyle(el);
    const bg = st.backgroundColor;
    const transparent = bg === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(bg);
    return !transparent || st.backgroundImage !== 'none';
  };
  /** 点 (x, y) で、文字 a・b のどちらかが、背景のある別の要素に隠れているか */
  const oneHidden = (a: Run, b: Run, x: number, y: number): boolean => {
    const stack = rootOf(a.parent).elementsFromPoint(x, y);
    const ia = stack.findIndex((e) => e === a.parent || e.contains(a.parent));
    const ib = stack.findIndex((e) => e === b.parent || e.contains(b.parent));
    // 自分の先祖が先に出る（点に当たる一番近い先祖）。どちらも無ければ（pointer-events: none 等）判断しない
    if (ia < 0 || ib < 0) return false;
    const [top, low, lowRun] = ia <= ib ? [ia, ib, b] : [ib, ia, a];
    for (let i = top; i < low; i++) {
      const e = stack[i]!;
      if (e.contains(lowRun.parent)) continue; // 下の文字の入れ物
      if (opaque(e)) return true;
    }
    return false;
  };

  // 上から順に並べ、縦に離れた組は比べない
  const flat = runs.flatMap((run, i) => run.rects.map((r) => ({ i, r })));
  flat.sort((p, q) => p.r.y - q.r.y);
  const seenPair = new Set<string>();
  for (let p = 0; p < flat.length; p++) {
    const A = flat[p]!;
    for (let q = p + 1; q < flat.length; q++) {
      const B = flat[q]!;
      if (B.r.y >= A.r.y + A.r.height) break;
      if (A.i === B.i) continue;
      const key = A.i < B.i ? `${A.i}:${B.i}` : `${B.i}:${A.i}`;
      if (seenPair.has(key)) continue;
      const x = Math.max(A.r.x, B.r.x), y = Math.max(A.r.y, B.r.y);
      const width = Math.min(A.r.x + A.r.width, B.r.x + B.r.width) - x;
      const height = Math.min(A.r.y + A.r.height, B.r.y + B.r.height) - y;
      if (!(width > 2 && height > Math.max(2, Math.min(A.r.height, B.r.height) * 0.2))) continue;
      seenPair.add(key);
      const a = runs[A.i]!, b = runs[B.i]!;
      const px = x + width / 2, py = y + height / 2;
      // 点が画面の外なら隠れているかを確かめられない（elementsFromPoint は画面の中だけ）。重なりとして報告する
      if (px >= 0 && py >= 0 && px < w.innerWidth && py < w.innerHeight && oneHidden(a, b, px, py)) continue;
      issues.push({ kind: 'overlap', a: short(a.text), b: short(b.text), x: Math.round(x), y: Math.round(y) });
    }
  }
  return { issues, skipped };
}

/** ページを 1 回見る */
export async function scanLayout(page: Page): Promise<LayoutScan> {
  return page.evaluate(scan, { clickables: MAX_CLICKABLES, texts: MAX_TEXTS });
}

const spotText = (s: Spot) => (s.label ? t('「{label}」（{selector}）', { label: s.label, selector: s.selector }) : s.selector);

/** 上限を超えて見なかったものがあれば、その知らせ（通っても記録に残す）。無ければ null */
export function layoutSkippedText(s: LayoutScan['skipped']): string | null {
  if (s.clickables === 0 && s.texts === 0) return null;
  return t('画面の要素が多いため、押せるもの {c} 個・文字の塊 {x} 個は崩れを確かめていません', { c: s.clickables, x: s.texts });
}

/** 理由の 1 件 */
export function layoutIssueText(i: LayoutIssue): string {
  return i.kind === 'covered'
    ? t('{target} の真ん中が {by} に覆われていて押せません', { target: spotText(i.target), by: spotText(i.by) })
    : t('文字「{a}」と「{b}」が重なっています（x={x}, y={y}）', { a: i.a, b: i.b, x: i.x, y: i.y });
}

/** 結果の理由: 画面（URL のパス）と、先頭 5 件・残りの件数 */
export function layoutFailure(url: string, issues: LayoutIssue[]): string {
  let where = url;
  try {
    const u = new URL(url);
    where = `${u.pathname}${u.search}`;
  } catch {
    /* そのまま */
  }
  const head = issues.slice(0, 5).map(layoutIssueText).join(t('／'));
  const rest = issues.length > 5 ? t('（ほか {n} 件）', { n: issues.length - 5 }) : '';
  return t('画面（{where}）が崩れています（{n} 件）: {list}{rest}', { where, n: issues.length, list: head, rest });
}
