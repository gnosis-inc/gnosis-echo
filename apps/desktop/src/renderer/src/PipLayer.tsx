import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useOverPage } from './OverPage';

/** 窓の右下からの距離。右はペットの場所を空ける（styles.css の .pip-slot .pip と同じ） */
const RIGHT = 82;
const BOTTOM = 12;

/**
 * 実況の小窓（テストが自前のブラウザで走っている間、右下に出す写し）を、ページの上に浮かせる（#1525）。
 * 前は重なる分だけページを切っていたので、テストが始まるたびにページの幅が変わって並びが崩れた。
 *
 * overPage = ページ（native の view）が見えているか。away = echo を畳んで外の小窓に出しているか（置き場は PopoutWindow が動かす）。
 * children には、重ねられず今までどおりページを切るときだけ true を渡す（小窓に data-keep-out を付ける）
 */
export function PipLayer({ host, overPage, away, children }: { host: HTMLElement; overPage: boolean; away: boolean; children: (keepOut: boolean) => ReactNode }) {
  const homeRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [area, setArea] = useState({ width: window.innerWidth, height: window.innerHeight });
  const shown = size.width > 0 && size.height > 0;
  const { over, failed } = useOverPage({
    kind: 'pip',
    node: host,
    home: homeRef,
    wanted: overPage && !away && shown,
    away,
    rect: shown ? { x: area.width - RIGHT - size.width, y: area.height - BOTTOM - size.height, ...size } : null,
  });

  useLayoutEffect(() => {
    const onResize = () => setArea({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 小窓の大きさは中身で決まる（拡大・対応待ちの入力欄）。隠れている view では ResizeObserver が動かないので、中身の増減でも測る。
  // 出てくるときの動き（transform）に惑わされないよう、offset で測る
  useLayoutEffect(() => {
    if (away) return;
    const view = (host.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
    let seen: Element | null = null;
    const measure = () => {
      const el = host.firstElementChild as HTMLElement | null;
      if (el !== seen) {
        ro.disconnect();
        if (el) ro.observe(el);
        seen = el;
      }
      const next = { width: el?.offsetWidth ?? 0, height: el?.offsetHeight ?? 0 };
      setSize((s) => (s.width === next.width && s.height === next.height ? s : next));
    };
    const ro = new view.ResizeObserver(measure);
    const mo = new MutationObserver(measure);
    mo.observe(host, { childList: true, subtree: true, characterData: true, attributeFilter: ['class'] });
    measure();
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [host, over, away]);

  return (
    <>
      <div ref={homeRef} className="pip-slot" />
      {createPortal(children(failed), host)}
    </>
  );
}
