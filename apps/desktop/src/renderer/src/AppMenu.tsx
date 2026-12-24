import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import './app-menu.css';
import { useOverPage } from './OverPage';
import { t } from './lib/i18n.js';

/**
 * Windows / Linux のヘッダー左端のメニューボタン（Zed と同じ ☰）。mac は OS のメニューバーにあるので出さない。
 * 中身は main のアプリメニューそのもので、ネイティブの popup は使わず自前で描く。
 * 項目にマウスを合わせるとサブメニューが横に開き、押すと main がその項目を実行する。外を押すか Esc で閉じる。
 *
 * ページは native の view で DOM より上に描かれるので、メニューはページの上の透明な view に重ねる（OverPage.tsx。#1567）。
 * view はボタンの下から窓いっぱいに敷く。サブメニューがどこに開いても切れず、ページの上を押しても閉じられる
 */

type Node = Awaited<ReturnType<typeof window.echo.getAppMenu>>[number];
type Rect = { x: number; y: number; width: number; height: number };

export function AppMenu() {
  const [items, setItems] = useState<Node[] | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLDivElement>(null);
  /** キーで開いたか（開いたら最初の項目へ焦点を移す） */
  const byKey = useRef(false);
  const host = useMemo(() => {
    const d = document.createElement('div');
    d.className = 'appmenu-host';
    return d;
  }, []);
  const close = () => setItems(null);
  /** 敷く場所（ボタンの左下から窓の右下まで） */
  const measure = () => {
    const r = wrap.current?.getBoundingClientRect();
    if (r) setRect({ x: r.left, y: r.bottom, width: window.innerWidth - r.left, height: window.innerHeight - r.bottom });
  };
  const open = async () => {
    const next = await window.echo.getAppMenu();
    measure();
    setItems(next);
  };
  // view は先に用意しておく。押している最中に作ると、焦点が動いてそのクリックが消えることがある
  const { over, failed } = useOverPage({ kind: 'menu', node: host, home, wanted: true, rect: items ? rect : null });

  // 重ねられなかったときは、開いている間だけページを隠す（data-over-page は足し外しで見るので、変わったら作り直す）
  const hidePage = failed ? '' : undefined;

  useEffect(() => {
    if (!items) return;
    // 重ねた view の中で押した分も document に届く（PopoutWindow の dressWindow）。別の文書の要素なので instanceof では見ない
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.('.am-list, .hd-menu')) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', measure);
    };
  }, [items]);
  useLayoutEffect(() => {
    if (!items || !byKey.current) return;
    byKey.current = false;
    if (over) window.echo.overFocus('menu');
    host.querySelector<HTMLElement>('.am-item:not(:disabled)')?.focus();
  }, [items, over]);

  return (
    <div className="appmenu" ref={wrap}>
      <button
        className={`hd-menu ${items ? 'on' : ''}`}
        title={t('メニュー')}
        aria-label={t('メニュー')}
        aria-haspopup="menu"
        aria-expanded={items !== null}
        // 開いた時点の中身（最近のプロジェクト・有効／無効）を毎回取り直す
        onClick={(e) => {
          byKey.current = e.detail === 0;
          if (items) close();
          else void open();
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <div ref={home} />
      {createPortal(
        items && (
          <div key={String(failed)} data-over-page={hidePage}>
            <MenuList
              items={items}
              onPick={(id) => {
                // 先に閉じて、焦点を元の窓へ戻してから実行する
                flushSync(close);
                void window.echo.clickAppMenu(id);
              }}
            />
          </div>
        ),
        host,
      )}
    </div>
  );
}

function MenuList({ items, onPick, sub }: { items: Node[]; onPick: (id: string) => void; sub?: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <div className={`am-list ${sub ? 'sub' : ''}`} role="menu">
      {items.map((it) =>
        it.type === 'separator' ? (
          <div key={it.id} className="am-sep" role="separator" />
        ) : (
          <div key={it.id} className="am-row" onMouseEnter={() => setOpenId(it.submenu ? it.id : null)}>
            <button
              className={`am-item ${openId === it.id ? 'on' : ''}`}
              role="menuitem"
              disabled={!it.enabled}
              onClick={() => (it.submenu ? setOpenId(it.id) : onPick(it.id))}
            >
              <span className="am-check">{it.checked && (it.type === 'checkbox' || it.type === 'radio') ? '✓' : ''}</span>
              <span className="am-label">{it.label}</span>
              {it.accelerator && <span className="am-key">{it.accelerator}</span>}
              {it.submenu && <span className="am-arrow">›</span>}
            </button>
            {it.submenu && openId === it.id && <MenuList items={it.submenu} onPick={onPick} sub />}
          </div>
        ),
      )}
    </div>
  );
}
