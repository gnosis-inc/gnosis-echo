/**
 * お気に入りの列の並びとドラッグ＆ドロップの行き先（BookmarkBar の純粋な計算）。
 * 並び（order）はお気に入りとフォルダを混ぜた id の列で、列 = フォルダに入っていないもの、フォルダの中 = folder がその id のもの。
 * 動かすときは main の moveBookmark に「どこに入れるか（folder）・何の前か（before）」で渡す。
 */
export type LayoutBookmark = { id: string; folder?: string };
export type LayoutFolder = { id: string };
export type Layout<B extends LayoutBookmark = LayoutBookmark, F extends LayoutFolder = LayoutFolder> = { bookmarks: B[]; folders: F[]; order: string[] };

export type TopItem<B, F> = { kind: 'bookmark'; bookmark: B } | { kind: 'folder'; folder: F };

/** 列に並ぶもの（並びの順。並びに無いものは最後に） */
export function topLevel<B extends LayoutBookmark, F extends LayoutFolder>(l: Layout<B, F>): Array<TopItem<B, F>> {
  const folderIds = new Set(l.folders.map((f) => f.id));
  const items = new Map<string, TopItem<B, F>>();
  for (const f of l.folders) items.set(f.id, { kind: 'folder', folder: f });
  for (const b of l.bookmarks) if (!b.folder || !folderIds.has(b.folder)) items.set(b.id, { kind: 'bookmark', bookmark: b });
  const rank = new Map(l.order.map((id, i) => [id, i]));
  return [...items.entries()].sort(([a], [b]) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity)).map(([, v]) => v);
}

/** 並べている場所（列 = null、フォルダの中 = その id）の、並びの順の id */
function siblings(l: Layout, within: string | null): string[] {
  if (within === null) return topLevel(l).map((x) => (x.kind === 'folder' ? x.folder.id : x.bookmark.id));
  const rank = new Map(l.order.map((id, i) => [id, i]));
  return l.bookmarks
    .filter((b) => b.folder === within)
    .sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
    .map((b) => b.id);
}

/** 落とす場所: 何かの前・後ろ・フォルダの中・並びの最後 */
export type BookmarkDrop = { place: 'before' | 'after' | 'into'; within: string | null; id: string | null } | { place: 'end'; within: string | null; id: null };

/**
 * 相手の上のどこにいるか（ratio = 相手の中の位置 0〜1。列は横、フォルダの中は縦）から、落とす場所を決める。
 * フォルダの真ん中（4 分の 1〜4 分の 3）なら中へ。フォルダはフォルダに入れない
 */
export function dropPlace(o: { vertical: boolean; ratio: number; targetIsFolder: boolean; dragIsFolder: boolean }): 'before' | 'after' | 'into' {
  if (o.targetIsFolder && !o.dragIsFolder && !o.vertical && o.ratio > 0.25 && o.ratio < 0.75) return 'into';
  return o.ratio < 0.5 ? 'before' : 'after';
}

/** 落とした場所を moveBookmark の行き先にする。動かないとき・できないときは null */
export function moveTarget(l: Layout, id: string, drop: BookmarkDrop): { folder: string | null; before: string | null } | null {
  const isFolder = l.folders.some((f) => f.id === id);
  if (drop.place === 'into') {
    if (isFolder || drop.id === null || drop.id === id || !l.folders.some((f) => f.id === drop.id)) return null;
    return { folder: drop.id, before: null };
  }
  // フォルダはフォルダの中に並べない
  if (isFolder && drop.within !== null) return null;
  let before: string | null = null;
  if (drop.place !== 'end') {
    if (drop.id === null || drop.id === id) return null;
    const sibs = siblings(l, drop.within);
    const at = sibs.indexOf(drop.id);
    if (at < 0) return null;
    before = drop.place === 'before' ? drop.id : (sibs[at + 1] ?? null);
    if (before === id) return null;
  }
  // 同じ場所のまま（自分のすぐ前・すぐ後ろ、最後のものを最後へ）
  const own = l.bookmarks.find((b) => b.id === id)?.folder;
  const cur = isFolder || !own || !l.folders.some((f) => f.id === own) ? null : own;
  const curSibs = siblings(l, cur);
  if (cur === drop.within && (curSibs[curSibs.indexOf(id) + 1] ?? null) === before) return null;
  return { folder: drop.within, before };
}
