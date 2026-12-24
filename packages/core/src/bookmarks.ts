import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n';

/**
 * お気に入り（Arc の Favorites）: 検証のついでに使う場所（メール・チャット・外部サービス）を URL 欄の下の列に並べる。
 * お気に入り 1 つに常駐のタブが 1 つ（開くのは echo 共通のセッションの中。押せばそのタブへ切り替わるだけで読み直さない）。
 * ここに持つのは 元のページの URL と題 だけ（資格情報は持たない）。
 * プロジェクトをまたいで echo 本体（userData の `bookmarks/`）に置く。
 * アイコンはそのページの favicon を取って同じ置き場に写す（`<id>.<ext>`）。
 */
export type Bookmark = {
  id: string;
  title: string;
  /** 元のページ（初めて開く・「元のページに戻す」の行き先） */
  url: string;
  /** ISO 8601 */
  t: string;
  /** アイコンのファイル（置き場の中の相対名）。無ければ題の頭文字 */
  icon?: string;
  /** 入っているフォルダの id。無ければ列にじかに並ぶ */
  folder?: string;
};

/**
 * お気に入りのフォルダ。列に並び、押すと中身（folder がこの id のお気に入り）を開く。入れ子にはしない（1 段だけ）。
 * お気に入りと同じ index.json に、並びの順のまま混ぜて置く（列の順 = ファイルの中の順）
 */
export type BookmarkFolder = {
  id: string;
  kind: 'folder';
  title: string;
  /** ISO 8601 */
  t: string;
};

type Entry = Bookmark | BookmarkFolder;

const isFolder = (e: unknown): e is BookmarkFolder =>
  Boolean(e && typeof e === 'object' && (e as BookmarkFolder).kind === 'folder' && typeof (e as BookmarkFolder).id === 'string' && typeof (e as BookmarkFolder).title === 'string');
const isBookmark = (e: unknown): e is Bookmark =>
  Boolean(e && typeof e === 'object' && (e as { kind?: unknown }).kind === undefined && typeof (e as Bookmark).id === 'string' && typeof (e as Bookmark).url === 'string');

/** 置き場（`<baseDir>/bookmarks/`。baseDir は echo の userData） */
export function bookmarksDir(baseDir: string): string {
  const dir = path.join(baseDir, 'bookmarks');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const indexFile = (root: string) => path.join(bookmarksDir(root), 'index.json');

/** お気に入りとフォルダを並びの順で。無いフォルダを指すお気に入りは列にじかに置いたことにする */
function readAll(baseDir: string): Entry[] {
  const file = indexFile(baseDir);
  if (!fs.existsSync(file)) return [];
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(v)) return [];
    const entries = v.filter((e): e is Entry => isFolder(e) || isBookmark(e));
    const folders = new Set(entries.filter(isFolder).map((f) => f.id));
    return entries.map((e) => {
      if (isFolder(e) || e.folder === undefined || folders.has(e.folder)) return e;
      const { folder: _gone, ...rest } = e;
      return rest;
    });
  } catch {
    return [];
  }
}

/** お気に入り（フォルダの中のものも含む。並びの順） */
export function listBookmarks(baseDir: string): Bookmark[] {
  return readAll(baseDir).filter(isBookmark);
}

/** お気に入りとフォルダの id を並びの順で（列・フォルダの中の順はこの部分列） */
export function bookmarkOrder(baseDir: string): string[] {
  return readAll(baseDir).map((e) => e.id);
}

/** フォルダ（並びの順） */
export function listBookmarkFolders(baseDir: string): BookmarkFolder[] {
  return readAll(baseDir).filter(isFolder);
}

/** 全部を書き直す（別の端末から届いた並びをそのまま置く。アイコンのファイルは呼ぶ側） */
export function writeBookmarks(baseDir: string, list: Array<Bookmark | BookmarkFolder>): void {
  writeAll(baseDir, list);
}

/** 書き戻す。この版が知らない行（先の版で増えた種類）は捨てずに最後に残す */
function writeAll(baseDir: string, list: Entry[]): void {
  const file = indexFile(baseDir);
  let unknown: unknown[] = [];
  try {
    const v = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as unknown) : [];
    if (Array.isArray(v)) unknown = v.filter((e) => !isFolder(e) && !isBookmark(e));
  } catch {
    unknown = [];
  }
  list = [...list, ...(unknown as Entry[])];
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

export function newBookmarkId(now: Date = new Date()): string {
  return `bm-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** 足す。同じ URL が既にあればそれを返す（増やさない）。題が無ければ host */
export function addBookmark(baseDir: string, input: { title?: string; url: string }, now: Date = new Date()): Bookmark {
  const url = new URL(input.url).toString();
  const list = readAll(baseDir);
  const hit = list.filter(isBookmark).find((b) => b.url === url);
  if (hit) return hit;
  const title = (input.title ?? '').trim() || new URL(url).host;
  const bm: Bookmark = { id: newBookmarkId(now), title, url, t: now.toISOString() };
  writeAll(baseDir, [...list, bm]);
  return bm;
}

export function removeBookmark(baseDir: string, id: string): boolean {
  const list = readAll(baseDir);
  const hit = list.filter(isBookmark).find((b) => b.id === id);
  if (!hit) return false;
  writeAll(
    baseDir,
    list.filter((b) => b.id !== id),
  );
  if (hit.icon) fs.rmSync(path.join(bookmarksDir(baseDir), path.basename(hit.icon)), { force: true });
  return true;
}

/** 元のページ・題を替える。無い id は null */
export function updateBookmark(baseDir: string, id: string, patch: Partial<Pick<Bookmark, 'title' | 'url'>>): Bookmark | null {
  const list = readAll(baseDir);
  const hit = list.filter(isBookmark).find((b) => b.id === id);
  if (!hit) return null;
  const next: Bookmark = { ...hit, ...patch, ...(patch.url ? { url: new URL(patch.url).toString() } : {}) };
  writeAll(
    baseDir,
    list.map((b) => (b.id === id ? next : b)),
  );
  return next;
}

/** アイコンのファイル名を記録する（書くのは呼ぶ側） */
export function setBookmarkIcon(baseDir: string, id: string, icon: string): void {
  const list = readAll(baseDir);
  writeAll(
    baseDir,
    list.map((b) => (b.id === id && isBookmark(b) ? { ...b, icon } : b)),
  );
}

export function newBookmarkFolderId(now: Date = new Date()): string {
  return `bf-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** フォルダを列の最後に足す。題が空なら「新しいフォルダ」の代わりに呼ぶ側の既定を入れる */
export function addBookmarkFolder(baseDir: string, title: string, now: Date = new Date()): BookmarkFolder {
  const folder: BookmarkFolder = { id: newBookmarkFolderId(now), kind: 'folder', title: title.trim() || 'Folder', t: now.toISOString() };
  writeAll(baseDir, [...readAll(baseDir), folder]);
  return folder;
}

/** フォルダの名前を替える。空の名前・無い id は null */
export function renameBookmarkFolder(baseDir: string, id: string, title: string): BookmarkFolder | null {
  const name = title.trim();
  const list = readAll(baseDir);
  const hit = list.filter(isFolder).find((f) => f.id === id);
  if (!hit || !name) return null;
  const next: BookmarkFolder = { ...hit, title: name };
  writeAll(
    baseDir,
    list.map((e) => (e.id === id ? next : e)),
  );
  return next;
}

/** フォルダを消す。中のお気に入りは消さず、フォルダのあった場所へ列にじかに戻す */
export function removeBookmarkFolder(baseDir: string, id: string): boolean {
  const list = readAll(baseDir);
  const at = list.findIndex((e) => e.id === id && isFolder(e));
  if (at < 0) return false;
  const inside = list.filter((e): e is Bookmark => isBookmark(e) && e.folder === id).map(({ folder: _f, ...rest }) => rest);
  const rest = list.filter((e) => e.id !== id && !(isBookmark(e) && e.folder === id));
  // フォルダより前にあったものの数 = 戻す位置
  const pos = list.slice(0, at).filter((e) => !(isBookmark(e) && e.folder === id)).length;
  writeAll(baseDir, [...rest.slice(0, pos), ...inside, ...rest.slice(pos)]);
  return true;
}

/**
 * お気に入り・フォルダを動かす（ドラッグ＆ドロップ）。folder に入れ（null は列にじかに）、before の前に置く（null は最後）。
 * フォルダはフォルダに入れられない。動かせなければ false
 */
export function moveBookmark(baseDir: string, id: string, to: { folder: string | null; before: string | null }): boolean {
  const list = readAll(baseDir);
  const hit = list.find((e) => e.id === id);
  if (!hit || to.before === id) return false;
  if (to.folder !== null && (isFolder(hit) || !list.some((e) => e.id === to.folder && isFolder(e)))) return false;
  let moved: Entry = hit;
  if (isBookmark(hit)) {
    const { folder: _old, ...rest } = hit;
    moved = to.folder === null ? rest : { ...rest, folder: to.folder };
  }
  const rest = list.filter((e) => e.id !== id);
  const at = to.before === null ? -1 : rest.findIndex((e) => e.id === to.before);
  writeAll(baseDir, at < 0 ? [...rest, moved] : [...rest.slice(0, at), moved, ...rest.slice(at)]);
  return true;
}

/** アイコンの置き場（絶対パス）。拡張子は content-type から */
export function bookmarkIconPath(baseDir: string, id: string, contentType: string): { file: string; name: string } | null {
  const ext = /png/.test(contentType) ? 'png' : /svg/.test(contentType) ? 'svg' : /jpe?g/.test(contentType) ? 'jpg' : /icon|ico\b/.test(contentType) ? 'ico' : /gif/.test(contentType) ? 'gif' : /webp/.test(contentType) ? 'webp' : null;
  if (!ext) return null;
  const name = `${id}.${ext}`;
  return { file: path.join(bookmarksDir(baseDir), name), name };
}

/** 題の頭文字（アイコンが無いときの代わり） */
export function bookmarkInitial(bm: Pick<Bookmark, 'title' | 'url'>): string {
  const t = bm.title.trim();
  if (t) return [...t][0].toUpperCase();
  try {
    return new URL(bm.url).host.replace(/^www\./, '')[0]?.toUpperCase() ?? '?';
  } catch {
    return '?';
  }
}

/** 列に並ぶ順の木（フォルダは中身を持つ。1 段だけ）。CLI の一覧と、アプリの口の答えに使う */
export type BookmarkTreeItem = { kind: 'bookmark'; id: string; title: string; url: string } | { kind: 'folder'; id: string; title: string; items: Array<{ kind: 'bookmark'; id: string; title: string; url: string }> };

export function bookmarkTree(baseDir: string): BookmarkTreeItem[] {
  const all = readAll(baseDir);
  const leaf = (b: Bookmark) => ({ kind: 'bookmark' as const, id: b.id, title: b.title, url: b.url });
  return all.flatMap((e): BookmarkTreeItem[] => {
    if (isFolder(e)) return [{ kind: 'folder', id: e.id, title: e.title, items: all.filter((b): b is Bookmark => isBookmark(b) && b.folder === e.id).map(leaf) }];
    return e.folder === undefined ? [leaf(e)] : [];
  });
}

/**
 * 画面の外（CLI）からの変更。add = URL を足す（folder があればその中の最後へ）、folder = フォルダを列の最後に作る、
 * rename = お気に入り・フォルダの名前を変える、rm = 外す（フォルダなら中のお気に入りは列に戻す）、
 * move = folder に入れて before の前へ。folder を省くと before と同じところ（before も無ければ列の最後）
 */
export type BookmarkChange =
  | { kind: 'add'; url: string; title?: string; folder?: string }
  | { kind: 'folder'; title: string }
  | { kind: 'rename'; id: string; title: string }
  | { kind: 'rm'; id: string }
  | { kind: 'move'; id: string; folder?: string | null; before?: string | null };

/** 変更を当てる。id = 足した・作ったもの（ほかは触ったもの）。できなければ人に見せるわけ */
export function changeBookmarks(baseDir: string, change: BookmarkChange, now: Date = new Date()): { ok: true; id: string } | { ok: false; error: string } {
  const all = readAll(baseDir);
  const folderOf = (id: string) => all.find((e): e is BookmarkFolder => e.id === id && isFolder(e));
  const notFound = (id: string) => ({ ok: false as const, error: t('お気に入り・フォルダ「{id}」はありません（browser bookmark の一覧で id を確かめる）', { id }) });
  if (change.kind === 'add') {
    let url: string;
    try {
      url = new URL(change.url).toString();
    } catch {
      return { ok: false, error: t('URL として読めません: {url}', { url: change.url }) };
    }
    if (!/^https?:/.test(url)) return { ok: false, error: t('お気に入りにできるのは http・https のページだけです') };
    if (change.folder !== undefined && !folderOf(change.folder)) return { ok: false, error: t('フォルダ「{id}」はありません（browser bookmark の一覧で id を確かめる）', { id: change.folder }) };
    const bm = addBookmark(baseDir, { title: change.title, url }, now);
    if (change.folder !== undefined) moveBookmark(baseDir, bm.id, { folder: change.folder, before: null });
    return { ok: true, id: bm.id };
  }
  if (change.kind === 'folder') {
    const name = change.title.trim();
    if (!name) return { ok: false, error: t('名前がありません') };
    return { ok: true, id: addBookmarkFolder(baseDir, name, now).id };
  }
  const hit = all.find((e) => e.id === change.id);
  if (!hit) return notFound(change.id);
  if (change.kind === 'rename') {
    const name = change.title.trim();
    if (!name) return { ok: false, error: t('名前がありません') };
    if (isFolder(hit)) renameBookmarkFolder(baseDir, hit.id, name);
    else updateBookmark(baseDir, hit.id, { title: name });
    return { ok: true, id: hit.id };
  }
  if (change.kind === 'rm') {
    if (isFolder(hit)) removeBookmarkFolder(baseDir, hit.id);
    else removeBookmark(baseDir, hit.id);
    return { ok: true, id: hit.id };
  }
  const before = change.before ?? null;
  if (before !== null && !all.some((e) => e.id === before)) return notFound(before);
  if (before === hit.id) return { ok: false, error: t('自分の前には動かせません') };
  let folder = change.folder;
  if (folder === undefined) {
    const near = before === null ? undefined : all.find((e) => e.id === before);
    folder = !isFolder(hit) && near && isBookmark(near) ? (near.folder ?? null) : null;
  }
  if (folder !== null) {
    if (!folderOf(folder)) return { ok: false, error: t('フォルダ「{id}」はありません（browser bookmark の一覧で id を確かめる）', { id: folder }) };
    if (isFolder(hit)) return { ok: false, error: t('フォルダはフォルダに入れられません') };
  }
  // before の相手は行き先と同じところ（同じフォルダの中、か列にじかに）にあるものだけ。違えば並びが頼みと食い違う
  const placeOf = (e: Entry) => (isBookmark(e) ? (e.folder ?? null) : null);
  const target = before === null ? undefined : all.find((e) => e.id === before);
  if (target && placeOf(target) !== folder) return { ok: false, error: t('--before の相手「{id}」は行き先と別のところにあります', { id: target.id }) };
  return moveBookmark(baseDir, hit.id, { folder, before }) ? { ok: true, id: hit.id } : { ok: false, error: t('動かせませんでした') };
}
