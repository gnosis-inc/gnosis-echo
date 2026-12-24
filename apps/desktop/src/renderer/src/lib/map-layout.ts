// 遷移図の箱の配置。深さごとに左から右へ帯を並べ、帯の中はつながる相手の近くに並べる（線の交差を減らす）。
// 帯の段数は、図の枠の縦横比に合うものを選ぶ（横長の枠なら低く、縦長の枠なら高く）。
export type LayoutBox = { w: number; h: number };
export type LayoutSpec = { cardW: number; cardH: number; gapX: number; gapY: number; pad: number };
export type MapLayout = { pos: Map<string, { x: number; y: number }>; width: number; height: number; rows: number };

const ROWS_MIN = 2;
const ROWS_MAX = 14;
const SWEEPS = 6;

/**
 * 深さごとの並び順。最初は与えた順、そのあと上下の帯の相手の平均の位置（重心）で並べ替えるのを数回くり返す。
 * 位置は帯の中の割合（0〜1）なので、箱の数が違う帯どうしでも比べられる。
 */
export function orderByDepth(ids: string[], depthOf: (id: string) => number, edges: Array<{ from: string; to: string }>): string[][] {
  const depths = [...new Set(ids.map(depthOf))].sort((a, b) => a - b);
  const bands = depths.map((d) => ids.filter((id) => depthOf(id) === d));
  const near = new Map<string, string[]>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    near.set(e.from, [...(near.get(e.from) ?? []), e.to]);
    near.set(e.to, [...(near.get(e.to) ?? []), e.from]);
  }
  const at = new Map<string, number>();
  const place = (band: string[]) => band.forEach((id, i) => at.set(id, (i + 0.5) / band.length));
  bands.forEach(place);
  const bandOf = new Map<string, number>();
  bands.forEach((b, i) => b.forEach((id) => bandOf.set(id, i)));
  const sortBand = (i: number, side: (j: number) => boolean) => {
    const keyed = bands[i].map((id, k) => {
      const ns = (near.get(id) ?? []).filter((n) => side(bandOf.get(n) ?? i));
      const key = ns.length ? ns.reduce((s, n) => s + (at.get(n) ?? 0), 0) / ns.length : (at.get(id) ?? 0);
      return { id, key, k };
    });
    keyed.sort((a, b) => a.key - b.key || a.k - b.k);
    bands[i] = keyed.map((x) => x.id);
    place(bands[i]);
  };
  for (let s = 0; s < SWEEPS; s++) {
    if (s % 2 === 0) for (let i = 1; i < bands.length; i++) sortBand(i, (j) => j < i);
    else for (let i = bands.length - 2; i >= 0; i--) sortBand(i, (j) => j > i);
  }
  return bands;
}

/** 段数を決めて並べる。帯の中は行ごとに左から右へ詰める（並び順が上から下の順になる） */
export function gridLayout(bands: string[][], rows: number, spec: LayoutSpec): MapLayout {
  const { cardW, cardH, gapX, gapY, pad } = spec;
  const pos = new Map<string, { x: number; y: number }>();
  const maxRows = Math.min(rows, Math.max(1, ...bands.map((b) => b.length)));
  const totalH = maxRows * cardH + (maxRows - 1) * gapY;
  let x = pad;
  for (const band of bands) {
    const cols = Math.ceil(band.length / maxRows);
    const used = Math.ceil(band.length / cols);
    const y0 = pad + (totalH - (used * cardH + (used - 1) * gapY)) / 2;
    band.forEach((id, i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      // 最後の行が欠けるときは真ん中に寄せる
      const inRow = Math.min(cols, band.length - row * cols);
      const shift = ((cols - inRow) * (cardW + gapX)) / 2;
      pos.set(id, { x: x + shift + col * (cardW + gapX), y: y0 + row * (cardH + gapY) });
    });
    x += cols * (cardW + gapX) + gapX;
  }
  return { pos, width: x - gapX + pad, height: totalH + pad * 2, rows: maxRows };
}

/**
 * 線の端（図の上の座標）。右へ進む線は箱の右の真ん中から左の真ん中へ、戻る線は箱の上の真ん中どうし。
 * 描くときも交差を数えるときもこれを使う。
 */
export function edgeEnds(a: { x: number; y: number }, b: { x: number; y: number }, spec: Pick<LayoutSpec, 'cardW' | 'cardH'>) {
  const x1 = a.x + spec.cardW;
  const back = b.x <= x1;
  return back
    ? { back, x1: a.x + spec.cardW / 2, y1: a.y, x2: b.x + spec.cardW / 2, y2: b.y }
    : { back, x1, y1: a.y + spec.cardH / 2, x2: b.x, y2: b.y + spec.cardH / 2 };
}

/** 線どうしの交差の数（線を端と端を結ぶ直線とみなす） */
export function countCrossings(pos: Map<string, { x: number; y: number }>, edges: Array<{ from: string; to: string }>, spec: LayoutSpec): number {
  const segs: number[][] = [];
  for (const e of edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b || e.from === e.to) continue;
    const t = edgeEnds(a, b, spec);
    segs.push([t.x1, t.y1, t.x2, t.y2]);
  }
  const side = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    const [a, b, c, d] = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      const [e, f, g, h] = segs[j];
      if (side(a, b, c, d, e, f) * side(a, b, c, d, g, h) < 0 && side(e, f, g, h, a, b) * side(e, f, g, h, c, d) < 0) n++;
    }
  }
  return n;
}

/** 並べたあとの仕上げ: 帯の中の 2 つを入れ替えて交差が減るなら入れ替える（減らなくなるまで。画面が多くても図が出るのを待たせないよう budgetMs で打ち切る） */
export function refineBands(
  bands: string[][],
  rows: number,
  edges: Array<{ from: string; to: string }>,
  spec: LayoutSpec,
  budgetMs = 150,
): string[][] {
  const until = Date.now() + budgetMs;
  const out = bands.map((b) => [...b]);
  if (edges.length < 2) return out;
  let best = countCrossings(gridLayout(out, rows, spec).pos, edges, spec);
  for (let pass = 0; pass < 4 && best > 0; pass++) {
    let improved = false;
    for (const band of out) {
      for (let i = 0; i < band.length; i++) {
        for (let j = i + 1; j < band.length; j++) {
          if (Date.now() > until) return out;
          [band[i], band[j]] = [band[j], band[i]];
          const n = countCrossings(gridLayout(out, rows, spec).pos, edges, spec);
          if (n < best) {
            best = n;
            improved = true;
          } else [band[i], band[j]] = [band[j], band[i]];
        }
      }
    }
    if (!improved) break;
  }
  return out;
}

/** 枠に収めたときにいちばん大きく見える段数を選ぶ。枠の大きさが分からなければ 5 段 */
export function bestRows(bands: string[][], box: LayoutBox, spec: LayoutSpec): number {
  if (box.w <= 0 || box.h <= 0) return 5;
  let best = 5;
  let bestK = -1;
  for (let r = ROWS_MIN; r <= ROWS_MAX; r++) {
    const l = gridLayout(bands, r, spec);
    // 高い枠でも横へ折り返す。高さだけで選ぶと同じ深さの画面が 1 列に伸びる。
    const k = Math.min(box.w / l.width, Math.min(box.h, box.w) / l.height);
    if (k > bestK + 1e-6) {
      best = r;
      bestK = k;
    }
  }
  return best;
}

/** 引いて見るとき用の短い題名。「「X」を押した状態（Y）」→ Y、「「X」を押したダイアログ」→ X */
export function shortTitle(title: string): string {
  const m = /^「(.+)」を押した(?:状態|ダイアログ|メニュー)(?:（(.+)）)?$/.exec(title);
  return m ? (m[2] ?? m[1]) : title;
}

/** 札に載せる短い手の名前。「「X」を押す」→ X（英語の版の 'Click "X"' も） */
export function shortHand(title: string): string {
  const m = /^「(.+)」を押す$/.exec(title) ?? /^Click "(.+)"$/.exec(title);
  return m ? m[1] : title;
}

type Point = { x: number; y: number };

/** 位置の組を、左上に余白 pad を残して寄せ、全体の幅・高さを求める（人が負の位置へ動かしても図からはみ出さない） */
export function boundLayout(pos: Map<string, Point>, spec: LayoutSpec, rows: number): MapLayout {
  if (pos.size === 0) return { pos, width: spec.pad * 2, height: spec.pad * 2, rows };
  const ps = [...pos.values()];
  const dx = spec.pad - Math.min(...ps.map((p) => p.x));
  const dy = spec.pad - Math.min(...ps.map((p) => p.y));
  const out = new Map([...pos].map(([id, p]) => [id, { x: p.x + dx, y: p.y + dy }] as const));
  const qs = [...out.values()];
  return { pos: out, width: Math.max(...qs.map((p) => p.x)) + spec.cardW + spec.pad, height: Math.max(...qs.map((p) => p.y)) + spec.cardH + spec.pad, rows };
}

/**
 * 人が並べた位置（saved）を使う並べ方。位置の無い箱（あとから増えた画面）は、人の箱の下に自動の並べ方で置く。
 * 位置が 1 つも無ければ自動の並べ方そのもの
 */
export function savedLayout(bands: string[][], rows: number, saved: Record<string, Point>, spec: LayoutSpec): MapLayout {
  const placed = bands.flat().filter((id) => saved[id]);
  if (placed.length === 0) return gridLayout(bands, rows, spec);
  const pos = new Map(placed.map((id) => [id, { ...saved[id] }] as const));
  const rest = bands.map((b) => b.filter((id) => !saved[id])).filter((b) => b.length > 0);
  if (rest.length > 0) {
    const auto = gridLayout(rest, rows, spec);
    const left = Math.min(...[...pos.values()].map((p) => p.x));
    const below = Math.max(...[...pos.values()].map((p) => p.y)) + spec.cardH + spec.gapY * 3;
    for (const [id, p] of auto.pos) pos.set(id, { x: p.x - spec.pad + left, y: p.y - spec.pad + below });
  }
  return boundLayout(pos, spec, rows);
}

/** 図の上の点に重なる箱（上に描いたものを先に）。無ければ null */
export function boxAt(pos: Map<string, Point>, size: { w: number; h: number }, at: Point, order: readonly string[]): string | null {
  for (let i = order.length - 1; i >= 0; i--) {
    const p = pos.get(order[i]);
    if (p && at.x >= p.x && at.x <= p.x + size.w && at.y >= p.y && at.y <= p.y + size.h) return order[i];
  }
  return null;
}

/** at の近くで、どの箱とも重ならない位置（右・下へ箱 1 つ分ずつずらして探す）。見つからなければ at */
export function freeSpot(pos: Map<string, Point>, size: { w: number; h: number }, at: Point, gap: number): Point {
  const hits = (q: Point) => [...pos.values()].some((p) => q.x < p.x + size.w + gap && p.x < q.x + size.w + gap && q.y < p.y + size.h + gap && p.y < q.y + size.h + gap);
  for (let ring = 0; ring < 12; ring++) {
    for (let i = 0; i <= ring; i++) {
      for (const q of [
        { x: at.x + i * (size.w + gap), y: at.y + ring * (size.h + gap) },
        { x: at.x + ring * (size.w + gap), y: at.y + i * (size.h + gap) },
      ]) {
        if (!hits(q)) return q;
      }
    }
  }
  return at;
}
