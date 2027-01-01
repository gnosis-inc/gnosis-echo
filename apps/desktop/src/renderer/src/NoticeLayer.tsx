import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useOverPage } from './OverPage';
import { dragPx } from './lib/ui-zoom.js';
import { clampNoticePlace, DEFAULT_NOTICE_PLACE, noticeLimits, type NoticePlace } from './lib/notice-place.js';
import './notice-layer.css';

/**
 * ブラウザの通知を、ページの上に浮かせる（#1547）。
 *
 * 前はブラウザの上に行として足していたので、出るたびにページが下へ押されて縮んだ。会話の窓と同じく、ページの上の透明な view に
 * 重ねる（OverPage）。view は中身の大きさぴったりにして、まわりのページは今までどおり押せるようにする。
 *
 * - 出す側は中身を <Notice> で包むだけ。NoticeLayer が出ている間（ブラウザを見ている間）は浮き、無ければその場に行として出る
 * - 場所は本文の左下（右下はペット）。つまんで動かせて、場所は覚える
 */
const PLACE_KEY = 'echo.noticePlace';
export const NoticeHost = createContext<HTMLElement | null>(null);

export function Notice({ children }: { children: ReactNode }) {
  const host = useContext(NoticeHost);
  return host ? createPortal(children, host) : <>{children}</>;
}

function readPlace(): NoticePlace {
  try {
    const v = JSON.parse(localStorage.getItem(PLACE_KEY) ?? 'null') as NoticePlace | null;
    if (v && Number.isFinite(v.left) && Number.isFinite(v.bottom)) return { left: v.left, bottom: v.bottom };
  } catch {
    // 読めなければ左下から
  }
  return DEFAULT_NOTICE_PLACE;
}

/** overPage = ページ（native の view）が見えているか。onHost で、<Notice> の描き先を親（NoticeHost）へ渡す */
export function NoticeLayer({ overPage, onHost }: { overPage: boolean; onHost: (host: HTMLElement | null) => void }) {
  const homeRef = useRef<HTMLDivElement>(null);
  const host = useMemo(() => {
    const d = document.createElement('div');
    d.className = 'notice-float';
    return d;
  }, []);
  const [area, setArea] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const [height, setHeight] = useState(0);
  const [place, setPlace] = useState(readPlace);

  useLayoutEffect(() => {
    onHost(host);
    return () => onHost(null);
  }, [host, onHost]);

  // 左の欄の幅・上の帯の高さが変わると位置だけ動くことがあるので、描くたびにも測る（変わったときだけ直す）
  const measureArea = () => {
    const r = homeRef.current?.getBoundingClientRect();
    if (r) setArea((a) => (a.x === r.left && a.y === r.top && a.width === r.width && a.height === r.height ? a : { x: r.left, y: r.top, width: r.width, height: r.height }));
  };
  useLayoutEffect(measureArea);
  useEffect(() => {
    const ro = new ResizeObserver(measureArea);
    ro.observe(homeRef.current!);
    return () => ro.disconnect();
  }, []);

  const { width, maxHeight } = noticeLimits(area);
  const at = clampNoticePlace(place, area, { width, height });
  const { over, failed } = useOverPage({
    kind: 'notice',
    node: host,
    home: homeRef,
    wanted: overPage && height > 0 && width > 0,
    rect: height > 0 ? { x: area.x + at.left, y: area.y + area.height - at.bottom - height, width, height } : null,
  });

  useLayoutEffect(() => {
    Object.assign(host.style, { width: `${width}px`, maxHeight: `${maxHeight}px`, left: over ? '0' : `${at.left}px`, bottom: over ? 'auto' : `${at.bottom}px`, top: over ? '0' : 'auto' });
    if (failed && height > 0) host.dataset.keepOut = '';
    else delete host.dataset.keepOut;
  }, [host, width, maxHeight, at.left, at.bottom, over, failed, height]);

  // 中身の高さ。隠れている view では ResizeObserver が動かないので、中身の増減（MutationObserver）でも測る。
  // 見た目の読み込みで変わる分は、今いる窓の ResizeObserver が拾う
  useLayoutEffect(() => {
    const measure = () => setHeight(host.childElementCount > 0 ? Math.ceil(host.getBoundingClientRect().height) : 0);
    measure();
    const view = (host.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
    const ro = new view.ResizeObserver(measure);
    ro.observe(host);
    const mo = new MutationObserver(measure);
    mo.observe(host, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [host, over, width, maxHeight]);

  // つまんで動かす（4px 動くまでは押しただけ。ボタンの上からでも動かせ、動かしたら押したことにしない）。view はドラッグに付いて動くので、動いた量は画面の座標で測る。
  // 中身は portal で来るので React の親子ではつながらない。置き場に直接付ける
  const now = useRef({ at, area, size: { width, height } });
  now.current = { at, area, size: { width, height } };
  useEffect(() => {
    let drag: { x: number; y: number; from: NoticePlace; to: NoticePlace; moved: boolean } | null = null;
    let dropped = false;
    let view: Window | null = null;
    const release = () => {
      view?.removeEventListener('pointermove', move);
      view?.removeEventListener('pointerup', up);
      view?.removeEventListener('pointercancel', up);
      view = null;
    };
    const down = (e: PointerEvent) => {
      dropped = false;
      release();
      drag = null;
      if (e.button !== 0 || (e.target as Element).closest('input, select, textarea')) return;
      drag = { x: e.screenX, y: e.screenY, from: now.current.at, to: now.current.at, moved: false };
      // 素早く引くと、つかむ前に外へ出る。押している間は、今いる窓全体で動きを拾う
      view = host.ownerDocument.defaultView ?? window;
      view.addEventListener('pointermove', move);
      view.addEventListener('pointerup', up);
      view.addEventListener('pointercancel', up);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const dx = dragPx(drag.x, e.screenX);
      const dy = dragPx(drag.y, e.screenY);
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        host.setPointerCapture(e.pointerId);
      }
      drag.to = clampNoticePlace({ left: drag.from.left + dx, bottom: drag.from.bottom - dy }, now.current.area, now.current.size);
      setPlace(drag.to);
    };
    const up = () => {
      release();
      if (drag?.moved) {
        dropped = true;
        try {
          localStorage.setItem(PLACE_KEY, JSON.stringify(drag.to));
        } catch {
          // 覚えられなくても動かせる
        }
      }
      drag = null;
    };
    // 動かし終えた指離しで、「クリックで閉じる」やボタンを起こさない
    const click = (e: MouseEvent) => {
      if (dropped) e.stopPropagation();
      dropped = false;
    };
    host.addEventListener('pointerdown', down);
    host.addEventListener('click', click, true);
    return () => {
      release();
      host.removeEventListener('pointerdown', down);
      host.removeEventListener('click', click, true);
    };
  }, [host]);

  return <div ref={homeRef} className="notice-home" />;
}
