import { useEffect, useRef, useState } from 'react';
import { applyTheme } from './lib/theme';
import { parsePopoutBounds, popoutFeatures, type PopoutBounds } from './lib/popout';

/**
 * 窓の名前の頭（main はこれで始まる名前の about:blank だけ開かせる。src/main/index.ts）。
 * 開くたびに名前を変える（同じ名前だと、閉じきっていない前の窓が使い回されて開かないことがある）
 */
const POPOUT_NAME = 'echo-side';
const BOUNDS_KEY = 'echo.sidePopout';

/** 開いている別窓の document（元の窓の document.querySelector では、別窓に動かした部品は見つからない） */
const popoutDocs = new Set<Document>();

/** 元の窓と、開いている別窓の中から探す */
export function queryAnyWindow<T extends Element>(selector: string): T | null {
  for (const doc of [document, ...popoutDocs]) {
    const el = doc.querySelector<T>(selector);
    if (el) return el;
  }
  return null;
}

/** 今焦点のある窓（元の窓か別窓）。クリップボードなど、押した窓でしか使えないものに使う */
export function focusedWindow(): Window {
  for (const doc of popoutDocs) if (doc.hasFocus() && doc.defaultView) return doc.defaultView;
  return window;
}

/** 元の窓・別窓のどちらにあっても、その窓を前に出して焦点を移す */
export function focusAnyWindow(selector: string): void {
  const el = queryAnyWindow<HTMLElement>(selector);
  if (!el) return;
  const view = el.ownerDocument.defaultView;
  // ページの上に重ねた部品は同じ窓の中の view なので、main に焦点を移してもらう（window.focus() では移らない）
  const over = el.ownerDocument.body.dataset.over;
  if (over === 'ops' || over === 'chat' || over === 'pet' || over === 'tools' || over === 'notice' || over === 'pip' || over === 'menu') window.echo.overFocus(over);
  else if (view && view !== window) view.focus();
  el.focus();
}

/** 読み込み済みの link の中身。まだ・読めない（別の origin）なら null */
function readRules(link: HTMLLinkElement): string | null {
  try {
    return link.sheet ? [...link.sheet.cssRules].map((r) => r.cssText).join('\n') : null;
  } catch {
    return null;
  }
}

/** 見た目（style・link）を別窓へ写す。link は別窓の about:blank から読めるよう絶対の URL にする */
function copyStyle(node: Node, doc: Document): Node | null {
  if (node instanceof HTMLStyleElement) {
    const s = doc.createElement('style');
    s.textContent = node.textContent;
    return s;
  }
  if (node instanceof HTMLLinkElement && node.rel === 'stylesheet') {
    // 元の窓で読めている中身をそのまま写す（読み直しを待つ間、見た目が無いまま出ない）。
    // echo のテストが通信に割り込んでいると、重ねた view からの file: の読み込みは止まったまま返らない（読み直しに頼らない）
    const rules = readRules(node);
    if (rules) {
      const s = doc.createElement('style');
      s.textContent = rules;
      return s;
    }
    const l = doc.createElement('link');
    l.rel = 'stylesheet';
    l.href = node.href;
    return l;
  }
  return null;
}

/**
 * 開いた about:blank を、元の窓と同じ見た目・同じ手応えにする（別窓と、ページの上に重ねる部品で共通）。返すのは後片付け。
 */
export function dressWindow(w: Window): () => void {
  const doc = w.document;
  popoutDocs.add(doc);
  doc.documentElement.lang = document.documentElement.lang;
  // 固定した配色も写し、設定で変えたら一緒に切り替える
  const copyTheme = () => applyTheme(document.documentElement.dataset.theme, doc.documentElement);
  copyTheme();
  const themeWatch = new MutationObserver(copyTheme);
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  // 画像などの相対 URL を元の窓と同じ場所から読む
  const base = doc.createElement('base');
  base.href = document.baseURI;
  doc.head.append(base);
  // 写した見た目の元を覚え、元の窓で足し外しされたら（開発中の差し替え・後から読む部品）追いかける
  const copies = new Map<Node, Node>();
  const add = (n: Node) => {
    const c = copyStyle(n, doc);
    if (c) {
      copies.set(n, c);
      doc.head.append(c);
    }
  };
  document.head.childNodes.forEach(add);
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData' || (r.type === 'childList' && r.target !== document.head)) {
        // style の中身が書き換わった
        const el = r.target instanceof Node && r.target.parentNode instanceof HTMLStyleElement ? r.target.parentNode : r.target;
        const c = copies.get(el);
        if (c) c.textContent = el.textContent;
        continue;
      }
      r.removedNodes.forEach((n) => {
        (copies.get(n) as ChildNode | undefined)?.remove();
        copies.delete(n);
      });
      r.addedNodes.forEach(add);
    }
  });
  mo.observe(document.head, { childList: true, subtree: true, characterData: true });
  // キー（ショートカット・Esc）と「外を押したら閉じる」は元の窓の window / document で受けている。
  // 別窓で起きた分も同じ相手に届ける（target はそのまま、相手が preventDefault したら元の出来事も止める）
  const forward = (e: Event) => {
    const mods = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    const m = e as KeyboardEvent & MouseEvent;
    for (const k of Object.keys(mods) as (keyof typeof mods)[]) mods[k] = m[k];
    const base = { ...mods, bubbles: true, cancelable: true, composed: true };
    const copy =
      e.type.startsWith('key')
        ? new KeyboardEvent(e.type, { ...base, key: m.key, code: m.code, location: m.location, repeat: m.repeat, isComposing: m.isComposing })
        : new MouseEvent(e.type, { ...base, button: m.button, buttons: m.buttons, clientX: m.clientX, clientY: m.clientY, screenX: m.screenX, screenY: m.screenY, detail: m.detail });
    if (e.type.startsWith('key')) Object.defineProperty(copy, 'keyCode', { value: m.keyCode });
    Object.defineProperty(copy, 'target', { value: e.target });
    document.dispatchEvent(copy);
    if (copy.defaultPrevented) e.preventDefault();
  };
  w.addEventListener('keydown', forward);
  w.addEventListener('mousedown', forward);
  return () => {
    popoutDocs.delete(doc);
    mo.disconnect();
    themeWatch.disconnect();
  };
}

/**
 * node（React が portal で描いている置き場）を別の窓へ動かす。同じ JS のまま描くので、状態・手続きは元の窓と同じものを使い、
 * 動かしても作り直さない（元の窓へ戻すのは呼ぶ側）。人が窓を閉じたら onClose。この部品を外すと窓を閉じる。
 * 窓の位置と大きさは覚えておき、次も同じ場所に開く
 */
export function PopoutWindow({
  title,
  width,
  node,
  onClose,
  onWindow,
  name = POPOUT_NAME,
  boundsKey = BOUNDS_KEY,
  place = 'side',
}: {
  title: string;
  width: number;
  /** 窓の名前の頭（main が開かせる窓の種類を見分ける。右の欄は echo-side、実況の外の小窓は echo-pip） */
  name?: string;
  /** 位置と大きさを覚えておく鍵 */
  boundsKey?: string;
  /** 覚えた場所が無いときの置き方。side = 元の窓の右端、main = main に任せる（実況の小窓は画面の右下） */
  place?: 'side' | 'main';
  node: HTMLElement;
  onClose: () => void;
  /** 開いた窓（閉じたら null）。元の窓から前に出すのに使う */
  onWindow?: (w: Window | null) => void;
}) {
  const [popup, setPopup] = useState<Window | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onWindowRef = useRef(onWindow);
  onWindowRef.current = onWindow;

  useEffect(() => {
    let saved: PopoutBounds | null = null;
    try {
      saved = parsePopoutBounds(localStorage.getItem(boundsKey));
    } catch {
      // 覚えていなければ既定の場所に開く
    }
    const near = { x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight };
    const features = place === 'main' && !saved ? 'popup=yes' : popoutFeatures(saved, near, width);
    const w = window.open('', `${name}-${Date.now()}`, features);
    if (!w || w.closed) {
      onCloseRef.current();
      return;
    }
    const doc = w.document;
    const undress = dressWindow(w);
    doc.body.className = 'popout';
    const root = doc.createElement('div');
    root.className = 'popout-root';
    doc.body.append(root);
    // 戻す先（元の窓の置き場）を覚えてから動かす
    const home = node.parentNode;
    root.append(node);
    // 窓が消える前に、その場で元の窓へ戻す（消えた窓の中に残すと、戻しても押せなくなる）
    const bringBack = () => {
      if (node.ownerDocument === doc) home?.appendChild(node);
    };

    let closingByUs = false;
    const remember = () => {
      try {
        localStorage.setItem(boundsKey, JSON.stringify({ x: w.screenX, y: w.screenY, width: w.outerWidth, height: w.outerHeight }));
      } catch {
        // 覚えられなくても開け閉めはできる
      }
    };
    const onHide = () => {
      undress();
      remember();
      bringBack();
      if (!closingByUs) onCloseRef.current();
    };
    w.addEventListener('pagehide', onHide);
    setPopup(w);
    onWindowRef.current?.(w);
    return () => {
      undress();
      onWindowRef.current?.(null);
      closingByUs = true;
      setPopup(null);
      if (!w.closed) {
        remember();
        bringBack();
        w.close();
      }
    };
    // 開いている間に幅が変わっても開き直さない（最初の大きさにだけ使う）
  }, []);

  useEffect(() => {
    if (popup) popup.document.title = title;
  }, [popup, title]);

  return null;
}
