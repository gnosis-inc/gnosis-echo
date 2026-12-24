/** ページの上に重ねる部品の名前と場所の計算（純粋。over-views.ts から使う） */
export type OverKind = 'ops' | 'chat' | 'tools' | 'pet' | 'notice' | 'pip' | 'menu';
export type OverRect = { x: number; y: number; width: number; height: number };

/** 並びは重なりの順（後ろほど手前）。会話の窓と道具の窓の前後は、押した方が前（over-views.ts）。メニューはどれよりも手前、テストの操作の一覧（ops）はいちばん奥 */
const KINDS: readonly OverKind[] = ['ops', 'chat', 'tools', 'pet', 'notice', 'pip', 'menu'];

export const isOverKind = (v: unknown): v is OverKind => KINDS.includes(v as OverKind);

/**
 * renderer が window.open してよい、重ねる部品の URL か。about:blank#echo-ops・#echo-chat・#echo-tools・#echo-pet・#echo-notice・#echo-pip・#echo-menu だけ。
 * # の名前は、echo のテスト（page: で部品を指す）からも見分けられるように付けている
 */
export function overKindOf(url: string): OverKind | null {
  return KINDS.find((k) => url === `about:blank#echo-${k}`) ?? null;
}

/** 前に出し合う窓（会話と道具。ペット・通知・実況の小窓・メニューはいつもその上） */
export type OverWindow = 'chat' | 'tools';
export const isOverWindow = (v: unknown): v is OverWindow => v === 'chat' || v === 'tools';

/** 重ねる順（奥 → 手前）に並べる */
export const stackOrder = (kinds: Iterable<OverKind>): OverKind[] => [...kinds].sort((a, b) => KINDS.indexOf(a) - KINDS.indexOf(b));

/** 元の窓の CSS px → 窓の中の px。端が欠けないよう外側へ丸める */
export function scaleRect(r: OverRect, zoom: number): OverRect {
  const x = Math.floor(r.x * zoom);
  const y = Math.floor(r.y * zoom);
  return { x, y, width: Math.ceil((r.x + r.width) * zoom) - x, height: Math.ceil((r.y + r.height) * zoom) - y };
}

/** IPC で届いた場所。数がそろっていなければ null（隠す） */
export function readOverRect(v: unknown): OverRect | null {
  if (!v || typeof v !== 'object') return null;
  const { x, y, width, height } = v as Record<string, unknown>;
  return [x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)) ? ({ x, y, width, height } as OverRect) : null;
}
