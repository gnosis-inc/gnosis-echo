import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t } from './lib/i18n.js';
import { dragPx } from './lib/ui-zoom.js';
import { readJson, useHomeArea, useHost, writeJson } from './FloatHome';
import { useOverPage } from './OverPage';
import { resizeTool, toolRect, type ToolSize, type ToolSpot } from './lib/tool-place.js';

/**
 * 道具の窓（#1580）。認証・データ・通信・開発者ツール・note・テストの材料・git・PR を、会話の窓と同じ
 * 「ページの上に浮かせた窓」に出す。右の欄をやめたので、開いてもページの幅は変わらない。
 *
 * - 頭の行（data-tool-head）のボタンでない所をつまむと動く。ダブルクリックで元の場所と大きさに戻す
 * - 下の角で大きさを変えられる。場所と大きさは覚える
 * - 閉じても中身は消さない（隠すだけ。会話の窓と同じ）
 */
const KEY = 'echo.toolWindow';
const DEFAULT_SIZE: ToolSize = { width: 400, height: 560 };
type Saved = ToolSize & { spot: ToolSpot | null };

/** 窓がページの上の view に載っているときの、元の窓の左上から見た view の場所（開発者ツールを重ねる場所の計算に使う） */
const OffsetContext = createContext({ over: false, x: 0, y: 0 });
export const useToolOffset = () => useContext(OffsetContext);

/** 頭の行の左端の、つかむ所。窓を小さくしてアイコンで埋まっても、動かす・元に戻す所が残る */
export function ToolGrip() {
  return (
    <span className="tool-grip" role="img" title={t('道具の窓を動かす')} aria-label={t('道具の窓を動かす')}>
      <svg width="8" height="14" viewBox="0 0 8 14" fill="currentColor" aria-hidden="true">
        {[2, 7, 12].flatMap((y) => [2, 6].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.1" />))}
      </svg>
    </span>
  );
}

export function ToolWindow({
  open,
  overPage,
  front,
  onFront,
  onClose,
  avoid = null,
  children,
}: {
  open: boolean;
  /** native の view（ページ・開発者ツール）が見えているか（見えている間は上に重ねる） */
  overPage: boolean;
  /** 会話の窓より前にあるか */
  front: boolean;
  onFront: () => void;
  onClose: () => void;
  /** 開いている会話の窓の場所（まだ動かしていない間は、重ならないようによける） */
  avoid?: { x: number; y: number; width: number; height: number } | null;
  children: ReactNode;
}) {
  const homeRef = useRef<HTMLDivElement>(null);
  const { home, origin } = useHomeArea(homeRef);
  const [saved, setSaved] = useState<Saved>(() => readJson<Saved>(KEY, { ...DEFAULT_SIZE, spot: null }));
  const at = toolRect(saved.spot, saved, home, avoid);
  const host = useHost();
  const { over, failed } = useOverPage({
    kind: 'tools',
    node: host,
    home: homeRef,
    wanted: overPage && home.width > 0,
    rect: open ? { x: origin.x + at.x, y: origin.y + at.y, width: at.width, height: at.height } : null,
  });

  // 動かす・大きさを変える。重ねた view はドラッグに付いて動くので、動いた量は画面の座標（screenX / Y）で測る
  const drag = useRef<{ kind: 'move' | 'size'; x: number; y: number; from: typeof at; moved: boolean } | null>(null);
  const start = (e: React.PointerEvent<HTMLElement>, kind: 'move' | 'size') => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag.current = { kind, x: e.screenX, y: e.screenY, from: at, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = dragPx(d.x, e.screenX);
    const dy = dragPx(d.y, e.screenY);
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    if (d.kind === 'size') return setSaved(resizeTool(d.from, dx, dy, home));
    // 収めた後の場所を覚える（縁の外へ引っぱった分を、戻すときに引きずらない）
    const r = toolRect({ right: home.width - (d.from.x + dx) - d.from.width, top: d.from.y + dy }, d.from, home, null);
    setSaved((s) => ({ ...s, spot: { right: home.width - r.x - r.width, top: r.y } }));
  };
  const onUp = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    drag.current = null;
    if (d && e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d?.moved) writeJson(KEY, saved);
  };
  const reset = () => {
    const next: Saved = { ...DEFAULT_SIZE, spot: null };
    setSaved(next);
    writeJson(KEY, next);
  };
  /** この窓の中で起きたことか（別窓に出した中身・上に開いたダイアログの分も React の親子で届く） */
  const inside = (e: React.SyntheticEvent<HTMLElement>) => open && e.currentTarget.contains(e.target as Node);
  /** 頭の行の、ボタンでない所か */
  const onHead = (target: EventTarget) => {
    const el = target as Element;
    return Boolean(el.closest('[data-tool-head]')) && !el.closest('button');
  };

  return (
    <div ref={homeRef} className="echo-pet-home tool-home">
      {createPortal(
        <div
          className={`echo-pet-card tool-card ${open ? 'on' : ''} ${front ? 'front' : ''}`}
          data-keep-out={open && failed ? '' : undefined}
          role="dialog"
          aria-label={t('道具')}
          aria-hidden={!open}
          style={over ? { inset: 0 } : { left: at.x, top: at.y, width: at.width, height: at.height }}
          onPointerDownCapture={() => open && onFront()}
          onPointerDown={(e) => inside(e) && onHead(e.target) && start(e, 'move')}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onDoubleClick={(e) => inside(e) && onHead(e.target) && reset()}
          onKeyDown={(e) => {
            // 入力の途中の Esc では閉じない（書きかけの欄が消えるものがある）
            if (inside(e) && e.key === 'Escape' && !e.defaultPrevented && !(e.target as Element).closest('input, textarea, select, [contenteditable]')) onClose();
          }}
        >
          <OffsetContext.Provider value={over ? { over, x: origin.x + at.x, y: origin.y + at.y } : { over, x: 0, y: 0 }}>{children}</OffsetContext.Provider>
          <div
            className={`echo-pet-resize b ${at.corner === 'left' ? 'l' : 'r'}`}
            role="separator"
            aria-label={t('道具の窓の大きさ')}
            title={t('道具の窓の大きさ')}
            onPointerDown={(e) => {
              e.stopPropagation();
              start(e, 'size');
            }}
          />
        </div>,
        host,
      )}
    </div>
  );
}
