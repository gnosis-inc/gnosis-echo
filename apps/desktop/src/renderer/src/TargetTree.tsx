import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BrowserChoice } from '../../main/browser/target-menu';
import type { SessionTreeTarget } from '../../main/chat/chat-types';
import { t } from './lib/i18n.js';
import { TargetIcon } from './TargetIcon.js';
import { moveTarget, sideFoot } from './lib/side-foot.js';


/** AI がそこでしていること（人の手待ちならそれも）。会話だけなら「AI が作業中」 */
function doingLabel(target: SessionTreeTarget): string {
  const what = target.doing?.length ? target.doing.join(t('・')) : t('AI が作業中');
  return target.waiting ? t('{what} · 返事を待っています', { what }) : what;
}

/** 開いていない間に AI の確認が終わり、まだ見ていない変更の数（#1750） */
const newChangesLabel = (n: number) => t('確認が終わった変更 {n} 件', { n });

/**
 * 左の欄の一番下の印: いま開いていないテスト先で AI が動いている（左端の帯の点の代わり）。押すと共通の画面「テスト先」。
 * 1 つでも返事を待っていれば待ちの色にし、読み上げの名前もそれにする（作業中に紛れて見落とさない）
 */
export function ElsewhereWork(p: { tree: SessionTreeTarget[]; onOpen: () => void }) {
  const { busy, waiting } = sideFoot(p.tree);
  if (busy === 0) return null;
  const label = waiting ? t('別のテスト先で AI が返事を待っています') : t('別のテスト先で AI が作業中');
  const title = p.tree.filter((x) => !x.current && x.working).map((x) => `${x.name} · ${doingLabel(x)}`).join('\n');
  return (
    <button type="button" className="bside-elsewhere" title={title} aria-label={label} onClick={p.onOpen}>
      <i className={`trail-dot ai ${waiting ? 'wait' : ''}`} aria-hidden />
      <span>{busy}</span>
    </button>
  );
}

/**
 * 共通の画面「テスト先」（設定 ▸ アプリ ▸ テスト先）: 全部のテスト先を 1 つの表で見て、開く（タブを前に出す）・並べ替える・設定・外す・足す。
 * 並べ替えは行を掴んでドラッグ。キーボードでは行の左端の持ち手で ↑/↓。
 * ほかの行の操作は全部画面のボタン（右クリックだけ今までのテスト先のメニュー。ブランチの切り替えは左の欄のテスト先名の横の ⋯）。
 * テスト先は左端に常に並べず（#1265）、ふだんは左の欄の一番上のアイコンから選ぶ。ここは管理するときだけ開く
 */
export function TargetsPanel(p: {
  tree: SessionTreeTarget[];
  onOpen: (path: string) => void;
  onAdd: () => void;
  onTargetMenu: (path: string, at: { x: number; y: number }) => void;
  /** そのテスト先の設定（対象サービス・ログイン情報 …）へ。開いていないテスト先は開いてから */
  onSettings: (path: string) => void;
  /** 一覧から外す（テスト先のフォルダ・会話は消さない。⋯ の「一覧から外す」と同じ） */
  onRemove: (path: string) => void;
  /** 並べ替えた後の並び（path の列）。左の欄のアイコン・まとまりもこの順 */
  onReorder: (order: string[]) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ path: string; after: boolean } | null>(null);
  const movable = p.tree.length > 1;
  const end = () => {
    setDragging(null);
    setDropAt(null);
  };
  const afterOf = (e: React.DragEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  return (
    <section>
      <div className="targets-add">
        <button type="button" onClick={p.onAdd}>{t('＋ テスト先を足す')}</button>
      </div>
      <ul className="targets-list" aria-label={t('テスト先の一覧')}>
        {p.tree.map((target, i) => (
          <li
            key={target.path}
            className={`targets-row ${dragging === target.path ? 'dragging' : ''} ${dropAt?.path === target.path && dragging !== target.path ? (dropAt.after ? 'drop-after' : 'drop-before') : ''}`}
            draggable={movable}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('application/x-gnosis-echo-target', target.path);
              setDragging(target.path);
            }}
            onDragOver={(e) => {
              if (!dragging) return;
              // 掴んでいる行に戻ったら、前に出した落とす先の線を消す（離しても動かない）
              if (dragging === target.path) {
                if (dropAt) setDropAt(null);
                return;
              }
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              const after = afterOf(e);
              if (dropAt?.path !== target.path || dropAt.after !== after) setDropAt({ path: target.path, after });
            }}
            onDrop={(e) => {
              if (!dragging || dragging === target.path) return;
              e.preventDefault();
              p.onReorder(moveTarget(p.tree.map((x) => x.path), dragging, target.path, afterOf(e)));
              end();
            }}
            onDragEnd={end}
            onContextMenu={(e) => {
              e.preventDefault();
              p.onTargetMenu(target.path, { x: e.clientX, y: e.clientY });
            }}
          >
            {movable && (
              <button
                type="button"
                className="targets-grip"
                title={t('ドラッグか ↑↓ キーで並べ替え')}
                aria-label={t('{name}を並べ替える（↑↓ キー）', { name: target.name })}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                  e.preventDefault();
                  const to = p.tree[e.key === 'ArrowUp' ? i - 1 : i + 1];
                  if (to) p.onReorder(moveTarget(p.tree.map((x) => x.path), target.path, to.path, e.key === 'ArrowDown'));
                }}
              >
                <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
                  <circle cx="2.5" cy="3" r="1.3" /><circle cx="7.5" cy="3" r="1.3" />
                  <circle cx="2.5" cy="8" r="1.3" /><circle cx="7.5" cy="8" r="1.3" />
                  <circle cx="2.5" cy="13" r="1.3" /><circle cx="7.5" cy="13" r="1.3" />
                </svg>
              </button>
            )}
            <span className="targets-icon" aria-hidden>
              <TargetIcon target={target} />
            </span>
            <span className="targets-name" title={target.name}>{target.name}</span>
            <span className="targets-state">
              {target.working && <i className={`trail-dot ai ${target.waiting ? 'wait' : ''}`} aria-hidden />}
              {target.working && <span className="targets-work">{doingLabel(target)}</span>}
              {target.newChanges ? <span className="targets-work">{newChangesLabel(target.newChanges)}</span> : null}
            </span>
            <span className="targets-btns">
              {/* 「開く」= そのテスト先のタブを前に出す（無ければ 1 枚開く）。「いま開いているテスト先」の印は出さない（#1346 段 5） */}
              <button type="button" onClick={() => p.onOpen(target.path)} aria-label={t('{name}を開く', { name: target.name })}>
                {t('開く')}
              </button>
              <button type="button" onClick={() => p.onRemove(target.path)} aria-label={t('{name}を一覧から外す', { name: target.name })}>
                {t('外す')}
              </button>
              <button type="button" onClick={() => p.onSettings(target.path)} aria-label={t('{name}の設定', { name: target.name })}>
                {t('設定')}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * 左の欄のテスト先のまとまりの見出し（#1346 段 5）。どのテスト先も同じ形: アイコン・名前（押すとそのテスト先のタブを前に出す）・
 * 札（このブランチだけの対象 URL など）・歯車（そのテスト先の設定）・⋯ と右クリック（テスト先のメニュー）。
 * 本文に開くもののボタン（views）は前に出しているテスト先だけに出す。ほかのテスト先は名前を押して前に出す。
 * 歯車と ⋯ も、ほかのテスト先ではマウスを乗せるか焦点が入ったときだけ見せる（styles.css。読み上げと操作はいつでもできる）
 */
export function TargetHead(p: {
  target: Pick<SessionTreeTarget, 'path' | 'name' | 'icon' | 'look'>;
  badge?: string | null;
  onOpen: (path: string) => void;
  /** 中ボタンで押した: このテスト先だけ閉じる（一覧には残る） */
  onClose: (path: string) => void;
  onTargetMenu: (path: string, at: { x: number; y: number }) => void;
  onSettings: (path: string) => void;
  /** 名前の下に並べる、本文に開くもの（ブラウザ・変更・テスト）のボタン */
  views?: ReactNode;
  /** 名前の横の ＋（このテスト先のブラウザで新しいタブ。ブラウザの見出しを省いたとき） */
  plus?: ReactNode;
}) {
  const { target } = p;
  return (
    <>
    <div
      className="stree-head"
      // タブと同じく、ホイールクリック（中ボタン）で閉じる（#1555）。押した時点で自動スクロールを止める
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        p.onClose(target.path);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        p.onTargetMenu(target.path, { x: rect.left, y: rect.bottom });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        // 外側（タブの並び）の右クリックのメニューを出さない
        e.stopPropagation();
        p.onTargetMenu(target.path, { x: e.clientX, y: e.clientY });
      }}
    >
      <span className="stree-icon" aria-hidden><TargetIcon target={target} /></span>
      <button type="button" className="stree-name" title={target.name} onClick={() => p.onOpen(target.path)}>
        {target.name}
      </button>
      {p.badge && <span className="stree-badge">{p.badge}</span>}
      <span className="stree-acts">
        <button type="button" className="stree-gear" title={t('テスト先の設定')} aria-label={t('{name}の設定', { name: target.name })} onClick={() => p.onSettings(target.path)}>
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </svg>
        </button>
        <button type="button" className="stree-gear stree-menu" title={t('テスト先のメニュー')} aria-label={t('{name}のメニュー', { name: target.name })} aria-haspopup="menu" onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          p.onTargetMenu(target.path, { x: rect.left, y: rect.bottom });
        }}>
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" />
          </svg>
        </button>
      </span>
      {p.plus}
    </div>
    {p.views}
    </>
  );
}

/** WebContentsView が重ならないよう、左の欄では欄の幅に収める。 */
export function TargetMenu(p: {
  dir: string;
  rows: import('../../main/browser/target-menu').TargetContextRow[];
  x: number;
  y: number;
  onAction: (a: { type: string; dir: string; browser?: BrowserChoice }) => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const side = document.elementFromPoint(p.x, p.y)?.closest('.bside');
    el.showPopover();
    const right = side?.getBoundingClientRect().right ?? innerWidth;
    el.style.left = Math.max(4, Math.min(p.x, right - el.offsetWidth - 4)) + 'px';
    el.style.maxHeight = Math.max(innerHeight - p.y - 4, p.y - 4) + 'px';
    el.querySelector('button')?.focus();
    return () => el.hidePopover();
  }, [p.rows, p.x, p.y]);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.top = Math.max(4, Math.min(p.y, innerHeight - el.offsetHeight - 4)) + 'px';
  }, [expanded, p.y, p.rows]);
  const pick = (action: { type: string; dir: string; browser?: BrowserChoice }) => {
    ref.current?.hidePopover();
    p.close();
    p.onAction(action);
  };
  return (
    <div ref={ref} role="menu" aria-label={t('テスト先のメニュー')} popover="auto" className="target-menu"
      onToggle={(e) => { if (e.newState === 'closed') p.close(); }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.hidePopover(); }}
      onKeyDown={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const items = Array.from(e.currentTarget.querySelectorAll('button'));
        const i = items.indexOf(e.target as HTMLButtonElement);
        items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
      }}>
      {p.rows.map((r, i) => {
        if ('separator' in r) return <hr key={i} />;
        if ('submenu' in r) return (
          <div key={i}>
            <button role="menuitem" aria-expanded={expanded === i} onClick={() => setExpanded(expanded === i ? null : i)}>{r.label} {expanded === i ? '▾' : '▸'}</button>
            {expanded === i && r.submenu.map((x, j) => <button role="menuitem" key={j} title={x.label} onClick={() => pick(x.action)}>{x.label}</button>)}
          </div>
        );
        const action = 'action' in r ? r.action : { type: 'open' in r ? 'target-external' : 'new-target-tab', dir: p.dir };
        return <button key={i} role="menuitem" onClick={() => pick(action)}>{r.label}</button>;
      })}
    </div>
  );
}

/**
 * 左の欄の一番上: 登録したテスト先をアイコンのタイルで並べる（Dia のお気に入りに倣う #1433）。
 * 押すとそのテスト先へ（共通の画面「テスト先」の「開く」と同じ）。前に出しているテスト先は枠、AI が動いていれば右上に点。
 * 右クリック・Shift+F10 はテスト先のメニュー、ドラッグ・Alt+←/→ で並べ替え（設定の「テスト先」と同じ並び）。
 * 管理（足す・外す・設定）は共通の画面に置いたまま。テスト先が無ければ段ごと出さない
 */
export function TargetFavorites(p: {
  tree: SessionTreeTarget[];
  onOpen: (path: string) => void;
  onTargetMenu: (path: string, at: { x: number; y: number }) => void;
  onReorder: (order: string[]) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ path: string; after: boolean } | null>(null);
  if (p.tree.length === 0) return null;
  const end = () => {
    setDragging(null);
    setDropAt(null);
  };
  const afterOf = (e: React.DragEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX > r.left + r.width / 2;
  };
  return (
    <ul className="bside-favs" aria-label={t('テスト先')}>
      {p.tree.map((target) => {
        // 読み上げの名前は「○○に切り替える」（見出しのテスト先名のボタンと同じ名前にしない）。ホバーは名前（AI の作業も）
        const title = [target.name, ...(target.working ? [doingLabel(target)] : []), ...(target.newChanges ? [newChangesLabel(target.newChanges)] : [])].join(' · ');
        const label = t('{name}に切り替える', { name: target.name });
        const mark = dropAt?.path === target.path && dragging !== target.path ? (dropAt.after ? 'drop-after' : 'drop-before') : '';
        return (
          <li key={target.path} className={mark}>
            <button
              type="button"
              className={`bside-fav ${target.current ? 'on' : ''} ${dragging === target.path ? 'dragging' : ''}`}
              title={title}
              aria-label={label}
              aria-current={target.current ? 'true' : undefined}
              draggable
              onClick={() => p.onOpen(target.path)}
              onKeyDown={(e) => {
                // キーボードでも右クリックと同じメニュー（見出しと同じ Shift+F10・メニューキー）と、Alt+←/→ で並べ替え
                if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                  e.preventDefault();
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  p.onTargetMenu(target.path, { x: rect.left, y: rect.bottom });
                  return;
                }
                if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
                e.preventDefault();
                const order = p.tree.map((x) => x.path);
                const i = order.indexOf(target.path);
                const to = order[e.key === 'ArrowLeft' ? i - 1 : i + 1];
                if (to) p.onReorder(moveTarget(order, target.path, to, e.key === 'ArrowRight'));
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                p.onTargetMenu(target.path, { x: e.clientX, y: e.clientY });
              }}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-gnosis-echo-target', target.path);
                setDragging(target.path);
              }}
              onDragOver={(e) => {
                if (!dragging || dragging === target.path) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const after = afterOf(e);
                if (dropAt?.path !== target.path || dropAt.after !== after) setDropAt({ path: target.path, after });
              }}
              onDrop={(e) => {
                if (!dragging || dragging === target.path) return;
                e.preventDefault();
                p.onReorder(moveTarget(p.tree.map((x) => x.path), dragging, target.path, afterOf(e)));
                end();
              }}
              onDragEnd={end}
            >
              <TargetIcon target={target} />
              {target.working && <i className={`trail-dot ai ${target.waiting ? 'wait' : ''}`} aria-hidden />}
              {target.newChanges ? <span className="bside-fav-new" aria-hidden>{target.newChanges > 99 ? '99+' : target.newChanges}</span> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

