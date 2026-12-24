import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { t } from './lib/i18n.js';

/**
 * ログイン用ブラウザの画面。ブラウザは裏で動いていて、ここに映した画面の上での
 * クリック・入力をそのまま伝える（別のウィンドウを探して行き来させない）。
 *
 * 入力は画面に重ねた透明な入力欄で受ける（かな漢字変換・貼り付けを受けるため）。
 * 受けた値はブラウザに渡すだけで、ここには残さない。
 */

/** ログイン用ブラウザの画面の 1 コマと、ページの大きさ。 */
export type LoginFrame = { src: string; width: number; height: number };

/** ログイン用ブラウザへの操作（core の LoginInput と同形）。座標は画面に対する割合。 */
export type LoginInput =
  | {
      kind: 'mouse';
      event: 'move' | 'down' | 'up';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle';
      clickCount?: number;
    }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'key'; event: 'down' | 'up'; key: string }
  | { kind: 'text'; text: string }
  | { kind: 'nav'; action: 'back' | 'forward' | 'reload' };

const BUTTONS = ['left', 'middle', 'right'] as const;

export function LoginScreen({
  frame,
  aspect,
  onInput,
  blankText = t('ログイン画面を開いています…'),
  label = t('ログイン画面'),
  children,
  onResize,
}: {
  frame: LoginFrame | null;
  /** 画面がまだ無い間の縦横比（幅 / 高さ）。 */
  aspect: number;
  onInput: (input: LoginInput) => void;
  /** 画面がまだ無い間の文 */
  blankText?: string;
  /** 何の画面か（読み上げ用） */
  label?: string;
  /** 画面の上に重ねるもの（相談で AI が気にしている要素の枠など）。操作の邪魔をしないよう pointer-events: none で描く */
  children?: React.ReactNode;
  /**
   * 渡すと、置かれた枠いっぱいに広がり、枠の大きさ（CSS px）を知らせる（ブラウザのページをその大きさにする）。
   * 大きさが届くまでの画面は、縦横比を保って枠に収める。
   */
  onResize?: (width: number, height: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);
  const lastMove = useRef(0);
  /** 押したままのキーとボタン。離す前に画面を離れても、押しっぱなしにしない。 */
  const downKeys = useRef(new Set<string>());
  const downButton = useRef<(typeof BUTTONS)[number] | null>(null);

  const ready = frame !== null;
  useEffect(() => {
    if (ready) keys.current?.focus();
  }, [ready]);

  // 枠の大きさを測って知らせる。ウィンドウを動かしている間は送らず、止まってから 1 回
  const fitBox = useRef<HTMLDivElement>(null);
  const resize = useRef(onResize);
  resize.current = onResize;
  const fit = onResize !== undefined;
  useEffect(() => {
    const el = fitBox.current;
    if (!fit || !el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sent = '';
    const send = () => {
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight);
      if (w <= 0 || h <= 0 || `${w}x${h}` === sent) return;
      sent = `${w}x${h}`;
      resize.current?.(w, h);
    };
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(send, sent ? 200 : 0);
    });
    ro.observe(el);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [fit]);

  const at = (e: { clientX: number; clientY: number }) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || r.width === 0 || r.height === 0) return { x: 0, y: 0 };
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const releaseKeys = () => {
    for (const key of downKeys.current) onInput({ kind: 'key', event: 'up', key });
    downKeys.current.clear();
  };
  const releaseButton = (e: { clientX: number; clientY: number }) => {
    if (!downButton.current) return;
    onInput({ kind: 'mouse', event: 'up', ...at(e), button: downButton.current });
    downButton.current = null;
  };

  const ar = frame ? frame.width / frame.height : aspect;
  // 枠に合わせるときは、縦横どちらかが枠いっぱいになる大きさ（大きさが届けば両方いっぱいになる）
  const screen = (
    <div
      ref={box}
      className={`lscreen ${focused ? 'on' : ''}`}
      style={{
        aspectRatio: String(ar),
        ...(fit ? { width: `min(100cqw, calc(100cqh * ${ar}))` } : {}),
      }}
      onMouseDown={(e) => {
        if (!ready) return;
        const button = BUTTONS[e.button] ?? 'left';
        downButton.current = button;
        onInput({ kind: 'mouse', event: 'down', ...at(e), button, clickCount: Math.max(1, e.detail) });
      }}
      onMouseUp={(e) => {
        if (!ready || !downButton.current) return;
        onInput({
          kind: 'mouse',
          event: 'up',
          ...at(e),
          button: downButton.current,
          clickCount: Math.max(1, e.detail),
        });
        downButton.current = null;
      }}
      onMouseMove={(e) => {
        if (!ready || Date.now() - lastMove.current < 40) return;
        lastMove.current = Date.now();
        onInput({ kind: 'mouse', event: 'move', ...at(e) });
      }}
      onMouseLeave={releaseButton}
      onWheel={(e) => {
        if (ready) onInput({ kind: 'wheel', ...at(e), dx: e.deltaX, dy: e.deltaY });
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {frame ? (
        <img src={frame.src} alt={t('{label}（ブラウザ）', { label })} draggable={false} />
      ) : (
        <div className="live-blank">{blankText}</div>
      )}
      {children}
      <textarea
        ref={keys}
        id="login-screen"
        className="lscreen-keys"
        aria-label={t('{label}への入力', { label })}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        disabled={!ready}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          releaseKeys();
        }}
        onKeyDown={(e) => {
          // かな漢字変換の途中のキーは変換側のもの。確定した文字だけを送る
          if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
          // 貼り付けは paste で文字として受ける
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') return;
          e.preventDefault();
          downKeys.current.add(e.key);
          onInput({ kind: 'key', event: 'down', key: e.key });
        }}
        onKeyUp={(e) => {
          if (!downKeys.current.has(e.key)) return;
          e.preventDefault();
          // macOS は ⌘ を押している間、文字キーを離したことを知らせない。⌘ を離した時にまとめて離す
          if (e.key === 'Meta') {
            releaseKeys();
            return;
          }
          downKeys.current.delete(e.key);
          onInput({ kind: 'key', event: 'up', key: e.key });
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData('text');
          if (text) onInput({ kind: 'text', text });
        }}
        onCompositionEnd={(e) => {
          if (e.data) onInput({ kind: 'text', text: e.data });
          e.currentTarget.value = '';
        }}
        onInput={(e) => {
          if ((e.nativeEvent as InputEvent).isComposing) return;
          const el = e.currentTarget;
          if (el.value) onInput({ kind: 'text', text: el.value });
          el.value = '';
        }}
      />
      {ready && !focused && <div className="lscreen-hint">{t('画面をクリックすると入力できます')}</div>}
    </div>
  );
  return fit ? (
    <div ref={fitBox} className="lscreen-fit">
      {screen}
    </div>
  ) : (
    screen
  );
}

/**
 * 普通のブラウザの「戻る・進む・再読み込み」。映した画面を囲む枠の頭（「ブラウザ」や相談の頭）に置く。
 * 映した画面の札に付けると、枠が二重に見えて札が浮いて見えるので、枠の側に置く。
 * 押しても映した画面の入力欄のフォーカスは外さない（続けて打てるように）。
 */
export function BrowserNav({ ready, onInput }: { ready: boolean; onInput: (input: LoginInput) => void }) {
  const nav = (action: 'back' | 'forward' | 'reload') => {
    onInput({ kind: 'nav', action });
    document.querySelector<HTMLTextAreaElement>('.lscreen-keys')?.focus();
  };
  const items = [
    ['back', '←', t('戻る')],
    ['forward', '→', t('進む')],
    ['reload', '↻', t('再読み込み')],
  ] as const;
  return (
    <div className="browser-nav" role="toolbar" aria-label={t('ブラウザの操作')}>
      {items.map(([action, glyph, title]) => (
        <button
          key={action}
          type="button"
          disabled={!ready}
          title={title}
          aria-label={title}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => nav(action)}
        >
          {glyph}
        </button>
      ))}
    </div>
  );
}
