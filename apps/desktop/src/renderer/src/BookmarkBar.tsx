import { useEffect, useRef, useState, type DragEvent, type WheelEvent } from 'react';
import { t } from './lib/i18n.js';
import { dropPlace, moveTarget, topLevel, type BookmarkDrop } from './lib/bookmark-layout.js';

/**
 * お気に入りの列。URL 欄のすぐ下に横に並べる（Chrome のブックマークバーの位置）。
 * 1 つに常駐のタブが 1 つ（共通のセッションの中）で、見ているものは on、読み込んであるものは loaded。
 * 押すとその常駐のタブへ、右クリックでメニュー、☆ はいまのページを足す（⌘D と同じ）。入りきらない分は横に流す。
 * フォルダは列に並び、押すと中身を列の下に開く（開いている間はページを隠す = data-over-page）。名前はその場で打ち込む。
 * ドラッグ＆ドロップで並べ替え・フォルダへの出し入れ（フォルダの上で少し待つと開く）。
 */
export type BookmarkRow = { id: string; title: string; url: string; iconPath?: string; folder?: string };
export type BookmarkFolderRow = { id: string; title: string };

const iconCache = new Map<string, Promise<string | null>>();

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function Icon({ bm, name, load }: { bm: BookmarkRow; name: string; load: (file: string) => Promise<string | null> }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!bm.iconPath) return;
    let alive = true;
    let p = iconCache.get(bm.iconPath);
    if (!p) {
      p = load(bm.iconPath).catch(() => null);
      iconCache.set(bm.iconPath, p);
    }
    void p.then((s) => alive && setSrc(s));
    return () => {
      alive = false;
    };
  }, [bm.iconPath, load]);
  if (src) return <img src={src} alt="" />;
  return <span className="bf-mark-initial">{name ? [...name][0].toUpperCase() : '?'}</span>;
}

function FolderIcon() {
  return (
    <svg className="bf-mark-folder" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M1.5 3.5 a1 1 0 0 1 1-1 h3 l1.3 1.4 h4.7 a1 1 0 0 1 1 1 v5.6 a1 1 0 0 1-1 1 h-9 a1 1 0 0 1-1-1 Z" />
    </svg>
  );
}

/** 縦のホイールでも横に流せるように（マウスでは横に回せない） */
function wheelSideways(e: WheelEvent<HTMLDivElement>) {
  if (e.deltaY !== 0 && e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
}

/** ドラッグ中の印（お気に入り・フォルダの id）。ほかのアプリからのドラッグとは混ぜない */
const DRAG_TYPE = 'application/x-echo-bookmark';

/** フォルダの名前をその場で打ち込む欄。Enter・外す で決める、Esc でやめる */
function FolderNameInput({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      className="bf-mark-edit"
      defaultValue={initial}
      aria-label={t('フォルダの名前')}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) finish(e.currentTarget.value);
        else if (e.key === 'Escape') finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

export function BookmarkBar({
  bookmarks,
  folders,
  order,
  tabs,
  canAdd,
  marked,
  added,
  editing,
  loadIcon,
  onOpen,
  onAdd,
  onMenu,
  onFolderMenu,
  onBarMenu,
  onMove,
  onRename,
}: {
  bookmarks: BookmarkRow[];
  folders: BookmarkFolderRow[];
  /** お気に入り・フォルダを混ぜた並び（id。列・フォルダの中の順） */
  order: string[];
  /** 開いているタブ（常駐のタブがあるか・見ているかを読む） */
  tabs: Array<{ favorite?: string; active: boolean }>;
  /** いまのページがあるか（無ければ足せない） */
  canAdd: boolean;
  /** いまのページがもうお気に入りにある（☆ を塗る） */
  marked: boolean;
  /** いま足したもの（列の見えるところへ流して光らせる）。n は同じ id でも光らせ直すため */
  added: { id: string; n: number } | null;
  /** 名前を打ち込ませるフォルダ */
  editing: string | null;
  loadIcon: (file: string) => Promise<string | null>;
  onOpen: (id: string) => void;
  onAdd: () => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
  onFolderMenu: (id: string, at: { x: number; y: number }) => void;
  onBarMenu: (at: { x: number; y: number }) => void;
  onMove: (id: string, to: { folder: string | null; before: string | null }) => void;
  /** title が null = やめた */
  onRename: (id: string, title: string | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** 開いているフォルダと、開いた欄を置く位置（ボタンの真下） */
  const [open, setOpen] = useState<{ id: string; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<BookmarkDrop | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const hoverOpen = useRef<{ id: string; timer: number } | null>(null);

  const layout = { bookmarks, folders, order };
  const top = topLevel(layout);
  const folderIds = new Set(folders.map((f) => f.id));
  const stateOf = (ids: string[]) => {
    const own = tabs.filter((x) => x.favorite !== undefined && ids.includes(x.favorite));
    return own.some((x) => x.active) ? 'on' : own.length > 0 ? 'loaded' : '';
  };
  const inside = (folder: string) => order.map((id) => bookmarks.find((b) => b.id === id && b.folder === folder)).filter((b): b is BookmarkRow => Boolean(b));

  const openFolder = (id: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    // 右端のフォルダでも欄が窓からはみ出さないように（欄の幅は最大 320px）
    setOpen({ id, x: Math.round(Math.max(4, Math.min(r.left, window.innerWidth - 324))), y: Math.round(r.bottom + 2) });
  };
  const close = () => setOpen(null);

  // 開いている間はページが隠れるので、外を押す・Esc で閉じる。消えたフォルダも閉じる
  useEffect(() => {
    if (!open) return;
    if (!folderIds.has(open.id)) return close();
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  });

  // 足したものを見えるところへ流して光らせる（フォルダの中なら、そのフォルダ）。
  // 知らせは一覧より先に届くことがあるので、列に現れるまで待ってから一度だけ
  const pending = useRef<number | null>(null);
  useEffect(() => {
    if (added) pending.current = added.n;
  }, [added?.n]);
  useEffect(() => {
    if (!added || pending.current !== added.n) return;
    const bm = bookmarks.find((b) => b.id === added.id);
    const id = bm?.folder ?? added.id;
    const el = listRef.current?.querySelector(`[data-mark="${CSS.escape(id)}"]`);
    if (!el) return;
    pending.current = null;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setFlash(id);
  });
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 1200);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const clearHover = () => {
    if (hoverOpen.current) window.clearTimeout(hoverOpen.current.timer);
    hoverOpen.current = null;
  };
  const endDrag = () => {
    clearHover();
    setDrag(null);
    setDrop(null);
  };
  const onDragStart = (e: DragEvent<HTMLElement>, id: string) => {
    e.dataTransfer.setData(DRAG_TYPE, id);
    e.dataTransfer.effectAllowed = 'move';
    setDrag(id);
  };
  /** いま並べている場所（列 = null、フォルダの中 = その id）の上でのドラッグ */
  const onDragOver = (e: DragEvent<HTMLElement>, target: { id: string; within: string | null } | null, within: string | null) => {
    if (!drag || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const r = e.currentTarget.getBoundingClientRect();
    const place = target
      ? dropPlace({
          vertical: within !== null,
          ratio: within !== null ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width,
          targetIsFolder: folderIds.has(target.id),
          dragIsFolder: folderIds.has(drag),
        })
      : 'end';
    const next: BookmarkDrop = place === 'end' ? { place, within, id: null } : { place, within, id: target?.id ?? null };
    if (drop?.place !== next.place || drop?.id !== next.id || drop?.within !== next.within) setDrop(next);
    // フォルダの真ん中で少し待つと開く（中に並べられるように）
    if (place === 'into' && target && open?.id !== target.id) {
      if (hoverOpen.current?.id !== target.id) {
        clearHover();
        const el = e.currentTarget;
        hoverOpen.current = { id: target.id, timer: window.setTimeout(() => openFolder(target.id, el), 600) };
      }
    } else if (place !== 'into') clearHover();
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    const id = e.dataTransfer.getData(DRAG_TYPE) || drag;
    e.preventDefault();
    e.stopPropagation();
    const to = id && drop ? moveTarget(layout, id, drop) : null;
    endDrag();
    if (id && to) onMove(id, to);
  };
  const markClass = (id: string, base: string) => {
    const d = drop && drop.id === id ? ` drop-${drop.place}` : '';
    return `${base}${drag === id ? ' dragging' : ''}${flash === id ? ' flash' : ''}${d}`;
  };

  const openedFolder = open ? folders.find((f) => f.id === open.id) : undefined;
  const openedItems = openedFolder ? inside(openedFolder.id) : [];

  return (
    <div className="bf-marks" aria-label={t('お気に入り')} ref={wrapRef}>
      <div
        className={`bf-marks-list${drop?.place === 'end' && drop.within === null ? ' drop-end' : ''}`}
        ref={listRef}
        onWheel={wheelSideways}
        onDragOver={(e) => onDragOver(e, null, null)}
        onDrop={onDrop}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null);
        }}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          onBarMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {top.map((item) => {
          if (item.kind === 'folder') {
            const f = item.folder;
            if (editing === f.id) {
              return (
                <span key={f.id} className="bf-mark editing" data-mark={f.id}>
                  <FolderIcon />
                  <FolderNameInput initial={f.title} onDone={(v) => onRename(f.id, v)} />
                </span>
              );
            }
            const kids = inside(f.id);
            return (
              <button
                key={f.id}
                type="button"
                data-mark={f.id}
                draggable
                className={markClass(f.id, `bf-mark folder ${stateOf(kids.map((b) => b.id))}${open?.id === f.id ? ' open' : ''}`)}
                title={f.title}
                aria-label={f.title}
                aria-expanded={open?.id === f.id}
                onClick={(e) => (open?.id === f.id ? close() : openFolder(f.id, e.currentTarget))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onFolderMenu(f.id, { x: e.clientX, y: e.clientY });
                }}
                onDragStart={(e) => onDragStart(e, f.id)}
                onDragEnd={endDrag}
                onDragOver={(e) => onDragOver(e, { id: f.id, within: null }, null)}
                onDrop={onDrop}
              >
                <FolderIcon />
                <span className="bf-mark-title">{f.title}</span>
              </button>
            );
          }
          const bm = item.bookmark;
          const name = bm.title.trim() || hostOf(bm.url);
          return (
            <button
              key={bm.id}
              type="button"
              data-mark={bm.id}
              draggable
              className={markClass(bm.id, `bf-mark ${stateOf([bm.id])}`)}
              title={`${bm.title}\n${bm.url}`}
              aria-label={name}
              onClick={() => {
                close();
                onOpen(bm.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                onMenu(bm.id, { x: e.clientX, y: e.clientY });
              }}
              onDragStart={(e) => onDragStart(e, bm.id)}
              onDragEnd={endDrag}
              onDragOver={(e) => onDragOver(e, { id: bm.id, within: null }, null)}
              onDrop={onDrop}
            >
              <Icon bm={bm} name={name} load={loadIcon} />
              <span className="bf-mark-title">{name}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className={`bf-icon${marked ? ' marked' : ''}`}
        title={marked ? t('お気に入りに入っています') : t('いまのページをお気に入りに足す')}
        aria-label={t('いまのページをお気に入りに足す')}
        aria-pressed={marked}
        disabled={!canAdd}
        onClick={onAdd}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.8 L8.6 5.1 L12.2 5.6 L9.6 8.1 L10.2 11.7 L7 10 L3.8 11.7 L4.4 8.1 L1.8 5.6 L5.4 5.1 Z" /></svg>
      </button>
      {openedFolder && open && (
        <div
          className={`bf-folder-pop${drop?.place === 'end' && drop.within === openedFolder.id ? ' drop-end' : ''}`}
          role="menu"
          aria-label={openedFolder.title}
          data-over-page=""
          style={{ left: open.x, top: open.y }}
          onDragOver={(e) => onDragOver(e, null, openedFolder.id)}
          onDrop={onDrop}
        >
          {openedItems.length === 0 && <div className="bf-folder-empty">{t('空のフォルダ')}</div>}
          {openedItems.map((bm) => {
            const name = bm.title.trim() || hostOf(bm.url);
            return (
              <button
                key={bm.id}
                type="button"
                role="menuitem"
                data-mark={bm.id}
                draggable
                className={markClass(bm.id, `bf-mark row ${stateOf([bm.id])}`)}
                title={`${bm.title}\n${bm.url}`}
                onClick={() => {
                  close();
                  onOpen(bm.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onMenu(bm.id, { x: e.clientX, y: e.clientY });
                }}
                onDragStart={(e) => onDragStart(e, bm.id)}
                onDragEnd={endDrag}
                onDragOver={(e) => onDragOver(e, { id: bm.id, within: openedFolder.id }, openedFolder.id)}
                onDrop={onDrop}
              >
                <Icon bm={bm} name={name} load={loadIcon} />
                <span className="bf-mark-title">{name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
