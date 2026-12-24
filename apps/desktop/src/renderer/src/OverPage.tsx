import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { dressWindow } from './PopoutWindow';
import { keepScroll } from './lib/keep-scroll.js';

/**
 * ページ（native の view）の上に部品を重ねる（#1525）。
 *
 * ページは DOM より上に描かれるので、DOM のままでは下に隠れる。main が窓のいちばん上に置く透明な view（中身は about:blank）へ、
 * node（React が portal で描いている置き場）を動かす。同じ JS のまま描くので、書きかけの文・添付・選んだ会話はそのまま。
 * ページが見えていない間（遷移図・ダイアログ）は home（元の窓の置き場）に戻し、ダイアログの下に正しく収まるようにする。
 *
 * away = node を別の窓（PopoutWindow）に出している間。こちらからは動かさない。
 * 返すのは今重ねているか。view を開けなかったときは元の窓に置いたまま（failed。ページを切る前のやり方に戻す）
 */
export type OverKind = 'ops' | 'chat' | 'pet' | 'tools' | 'notice' | 'pip' | 'menu';
type Rect = { x: number; y: number; width: number; height: number };

/** echo のアプリの中か（画面だけをふつうのブラウザで描く確かめでは、重ねる相手のページが無い） */
const IN_APP = /\bElectron\//.test(navigator.userAgent);

export function useOverPage({ kind, node, home, wanted, rect, away = false }: { kind: OverKind; node: HTMLElement; home: React.RefObject<HTMLElement | null>; wanted: boolean; rect: Rect | null; away?: boolean }): { over: boolean; failed: boolean } {
  const [doc, setDoc] = useState<Document | null>(null);
  const [failed, setFailed] = useState(false);
  const over = wanted && doc !== null;

  // 一度重ねたら view は残す（ダイアログのたびに作り直すと、見た目の読み込みでちらつく）
  const opened = useRef<{ w: Window; undress: () => void } | null>(null);
  useEffect(() => {
    if (!wanted || opened.current || failed || !IN_APP) return;
    const w = window.open(`about:blank#echo-${kind}`, `echo-over-${kind}-${Date.now()}`);
    if (!w || w.closed) {
      setFailed(true);
      return;
    }
    const undress = dressWindow(w);
    opened.current = { w, undress };
    w.document.documentElement.className = 'over';
    w.document.body.className = 'over';
    w.document.body.dataset.over = kind;
    setDoc(w.document);
  }, [kind, wanted, failed]);
  useEffect(() => {
    const close = () => {
      const o = opened.current;
      opened.current = null;
      if (!o) return;
      if (node.ownerDocument !== document) home.current?.append(node);
      o.undress();
      o.w.close();
    };
    // renderer を読み直すときも残さない
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
      setDoc(null);
    };
  }, []);

  // 置き場ごと動かす。動かすと失う焦点とスクロールの位置は戻す
  useLayoutEffect(() => {
    const to = over ? doc.body : home.current;
    if (away || !to || node.parentNode === to) return;
    const from = node.ownerDocument;
    const focused = node.contains(from.activeElement) && from.hasFocus() ? (from.activeElement as HTMLElement) : null;
    const restore = keepScroll(node);
    to.append(node);
    restore();
    // 元の窓へ戻すのはダイアログ・検索欄が開いたときが多い。そちらがもう焦点を取っていたら奪わない
    if (!focused || (!over && document.activeElement && document.activeElement !== document.body)) return;
    window.echo.overFocus(over ? kind : null);
    focused.focus({ preventScroll: true });
  });

  const key = over && rect ? JSON.stringify(rect) : '';
  useLayoutEffect(() => {
    if (doc) window.echo.overBounds(kind, key ? (JSON.parse(key) as Rect) : null);
  }, [kind, doc, key]);

  return { over, failed };
}
