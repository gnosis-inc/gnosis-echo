/**
 * Issue の写しに書き込むもの（ペン・四角・矢印・文字・隠す）と、その描き方（#1434）。
 * 座標は写しの画素。線の太さ・文字の大きさは窓の CSS px に合わせ、Retina でも見た目の太さが同じになるよう scale を掛ける
 */
export type Pt = { x: number; y: number };
export type IssueTool = 'pen' | 'rect' | 'arrow' | 'text' | 'hide';
export type IssueMark =
  | { kind: 'pen'; color: string; pts: Pt[] }
  | { kind: 'rect' | 'arrow' | 'hide'; color: string; a: Pt; b: Pt }
  | { kind: 'text'; color: string; at: Pt; text: string };

/** 描くのに使う 2D の口（テストでは偽物を渡す） */
export type Ctx2D = Pick<
  CanvasRenderingContext2D,
  'save' | 'restore' | 'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'fill' | 'fillRect' | 'strokeRect' | 'fillText' | 'closePath'
> & {
  strokeStyle: unknown;
  fillStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  font: string;
  textBaseline: CanvasTextBaseline;
};

const LINE = 3;
const FONT = 18;
const HEAD = 14;

/** 2 点で決まる四角（どちらへ引いても幅・高さは正） */
export function boxOf(a: Pt, b: Pt): { x: number; y: number; w: number; h: number } {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** 矢印の先の 2 本の羽の端（a から b へ向かう矢印の、b の側） */
export function arrowHead(a: Pt, b: Pt, size: number): [Pt, Pt] {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const wing = (d: number): Pt => ({ x: b.x - size * Math.cos(ang + d), y: b.y - size * Math.sin(ang + d) });
  return [wing(Math.PI / 6), wing(-Math.PI / 6)];
}

/** 書き込みを順に描く（後から足したものが上） */
export function drawIssueMarks(ctx: Ctx2D, marks: IssueMark[], scale: number): void {
  const s = scale > 0 ? scale : 1;
  for (const m of marks) {
    ctx.save();
    ctx.strokeStyle = m.color;
    ctx.fillStyle = m.color;
    ctx.lineWidth = LINE * s;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (m.kind === 'pen') {
      ctx.beginPath();
      m.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
    } else if (m.kind === 'rect') {
      const r = boxOf(m.a, m.b);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    } else if (m.kind === 'hide') {
      // 色に関わらず黒で塗る（個人情報・秘密を消すため。透けない）
      const r = boxOf(m.a, m.b);
      ctx.fillStyle = '#000';
      ctx.fillRect(r.x, r.y, r.w, r.h);
    } else if (m.kind === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(m.a.x, m.a.y);
      ctx.lineTo(m.b.x, m.b.y);
      ctx.stroke();
      const [l, r] = arrowHead(m.a, m.b, HEAD * s);
      ctx.beginPath();
      ctx.moveTo(l.x, l.y);
      ctx.lineTo(m.b.x, m.b.y);
      ctx.lineTo(r.x, r.y);
      ctx.stroke();
    } else if (m.kind === 'text') {
      ctx.font = `600 ${Math.round(FONT * s)}px system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      ctx.fillText(m.text, m.at.x, m.at.y);
    }
    ctx.restore();
  }
}

/** 上げる写しの縮め率（幅が上限を超えるときだけ縮める） */
export function exportScale(width: number, max: number): number {
  return width > max && width > 0 ? max / width : 1;
}

/** 窓の写しの中で、ページを重ねる場所（窓の写しの画素）。winWidth は窓の中の幅（CSS px） */
export function pageRectOnShot(rect: { x: number; y: number; width: number; height: number }, shotWidth: number, winWidth: number) {
  const k = winWidth > 0 ? shotWidth / winWidth : 1;
  return { x: Math.round(rect.x * k), y: Math.round(rect.y * k), w: Math.round(rect.width * k), h: Math.round(rect.height * k) };
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image'));
    img.src = src;
  });

/**
 * 見えているページの写しを並びのまま 1 枚に（echo の窓は写さない）。ページを映していないときだけ窓の写し。
 * 大きさはページの写しの密度（Retina なら 2 倍）に合わせる
 */
export async function composeIssueShot(c: {
  window: string | null;
  width: number;
  height: number;
  pages: { shot: string; rect: { x: number; y: number; width: number; height: number } }[];
}): Promise<HTMLCanvasElement> {
  const out = document.createElement('canvas');
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('canvas');
  if (c.window) {
    const win = await loadImage(c.window);
    out.width = win.naturalWidth;
    out.height = win.naturalHeight;
    ctx.drawImage(win, 0, 0);
    return out;
  }
  const imgs = await Promise.all(c.pages.map((p) => loadImage(p.shot).catch(() => null)));
  const first = c.pages.findIndex((_, i) => imgs[i]);
  if (first < 0) throw new Error('image');
  const k = (imgs[first] as HTMLImageElement).naturalWidth / Math.max(1, c.pages[first].rect.width);
  out.width = Math.round(c.width * k);
  out.height = Math.round(c.height * k);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  c.pages.forEach((p, i) => {
    const img = imgs[i];
    if (!img) return;
    const r = pageRectOnShot(p.rect, out.width, c.width);
    ctx.drawImage(img, r.x, r.y, r.w, r.h);
  });
  return out;
}
