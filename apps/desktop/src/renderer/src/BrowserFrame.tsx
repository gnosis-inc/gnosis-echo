import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { BrowserState } from '../../main/browser/browser-host';
import type { UrlSuggestion } from '@gnosis-echo/core';
import { pageRectAvoiding } from './lib/keep-out.js';
import type { AiAtWork } from './lib/ai-at-work.js';
import { t } from './lib/i18n.js';
import { loadErrorReason } from './lib/load-error.js';
import { Notice } from './NoticeLayer';
import { MailCodeChooser, type MailCodeActions } from './MailCodeBar';
import { networkPreset } from '@gnosis-echo/core/conditions';
import { formatRate, type NetSpeed } from '@gnosis-echo/core/net-speed';
import { formatBytes, memoryHeadline, type TabMemory } from '@gnosis-echo/core/tab-memory';
import { formatDuration, timingMs, type ActionTiming } from '@gnosis-echo/core/action-timing';

/**
 * アプリの中のブラウザ（echo-browser）の枠。
 *
 * ページそのものは main が native の view（WebContentsView）で描く。ここは枠の頭（← → ⟳・URL・アイコン）とお気に入りの列、
 * 下の列を描き、タブとセッション（アカウント・端末）・ブランチは左の欄（BrowserSide）、ページが入る場所の位置と大きさを測って main に伝える。
 * native の view の上に DOM は重ねられないので、ページの上に出すもの（⋯）は native のメニュー、
 * スマホのパスキーの QR は、main が view を隠している間ここに出す。
 */
export type FrameMenu = 'more' | 'fill' | 'panes' | 'speed' | 'memory' | 'timing';

/** メニュー・ページのキーからの頼みごと（n は毎回変わる。同じ頼みが続いても効くように） */
export type FrameCommand = { type: 'url' | 'find' | 'find-close' | 'find-next' | 'find-prev'; n: number };

/** 下の列の道具のアイコン（14px、線） */
const TOOL_ICONS: Record<'console' | 'net' | 'speed' | 'memory' | 'timing' | 'fill' | 'panes' | 'auth' | 'data', React.ReactNode> = {
  auth: <path d="M3 6.5 H11 V12.5 H3 Z M4.8 6.5 V4.5 A2.2 2.2 0 0 1 9.2 4.5 V6.5 M7 8.8 V10.2" />,
  data: <path d="M2.5 3.5 C2.5 1.8 11.5 1.8 11.5 3.5 C11.5 5.2 2.5 5.2 2.5 3.5 V10.5 C2.5 12.2 11.5 12.2 11.5 10.5 V3.5 M2.5 7 C2.5 8.7 11.5 8.7 11.5 7" />,
  speed: <path d="M2 10.5 A5 5 0 1 1 12 10.5 M7 10 L9.5 6" />,
  timing: <path d="M7 13 A5 5 0 1 1 7 3 A5 5 0 0 1 7 13 M7 5.5 V8 L8.5 9 M5.5 1 H8.5" />,
  memory: <path d="M3.5 3.5 H10.5 V10.5 H3.5 Z M5.5 1.5 V3.5 M8.5 1.5 V3.5 M5.5 10.5 V12.5 M8.5 10.5 V12.5 M1.5 5.5 H3.5 M1.5 8.5 H3.5 M10.5 5.5 H12.5 M10.5 8.5 H12.5" />,
  console: <path d="M1.5 2.5 H12.5 V11.5 H1.5 Z M4 5.5 L6 7 L4 8.5 M7.5 9 H10" />,
  net: <path d="M4.5 2 V12 M2.5 10 L4.5 12 L6.5 10 M9.5 12 V2 M7.5 4 L9.5 2 L11.5 4" />,
  fill: <path d="M1.5 3.5 H8.5 M1.5 7 H6 M1.5 10.5 H4.5 M7 11.5 L7.5 9.5 L11.5 5.5 L13 7 L9 11 Z" />,
  panes: <path d="M1.5 2.5 H12.5 V11.5 H1.5 Z M7 2.5 V11.5" />,
};

function ToolIcon({ kind }: { kind: keyof typeof TOOL_ICONS }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      {TOOL_ICONS[kind]}
    </svg>
  );
}

/** URL 欄の予測の出どころ。cover は予測を出す間ページ（view）を隠して、その写しを返す */
export type UrlSuggestSource = {
  local: (input: string) => Promise<UrlSuggestion[]>;
  search: (input: string) => Promise<string[]>;
  cover: (on: boolean) => Promise<string | null>;
};

/** 予測の 1 行。go は URL 欄に入れて開くもの */
type SuggestRow = { kind: 'typed' | 'visit' | 'bookmark' | 'search'; go: string; title?: string };

/** ページの上のモーダル: Tab は中のボタンの間だけを回り、Escape は閉じる（やめる・保存しない） */
function trapModalKeys(e: React.KeyboardEvent<HTMLElement>, close: () => void): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    close();
    return;
  }
  if (e.key !== 'Tab') return;
  const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
  if (list.length === 0) return;
  const i = list.indexOf(document.activeElement as HTMLButtonElement);
  e.preventDefault();
  list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length].focus();
}

export function BrowserFrame({
  pane = 'a',
  state,
  onNav,
  onReload,
  onGo,
  onBounds,
  onMenu,
  onAttach,
  aiWork,
  wait,
  onWaitDone,
  onWaitCancel,
  sideOpen,
  onToggleSide,
  deviceSize,
  sync,
  onVerify,
  onNet,
  onConsole,
  onAuth,
  onData,
  tool,
  speed,
  readMemory,
  timings,
  section,
  onMark,
  onMakeTest,
  onPasskey,
  command,
  onFind,
  onFindStop,
  onZoomReset,
  onSavedLogin,
  onChooseLogin,
  accountLabelOf,
  onSavePrompt,
  mailCode,
  suggest,
  tutorial,
  marks,
  ops,
}: {
  /** どちらのペインか（焦点がこの枠にあるときの ⌘1〜9・隣のタブがどちらに効くか） */
  pane?: 'a' | 'b';
  state: BrowserState | null;
  onNav: (action: 'back' | 'forward' | 'reload') => void;
  /** 更新ボタンの右クリックのメニュー: キャッシュを使わずに（hard）・このサイトの Cookie とキャッシュを消して（clear）読み直す */
  onReload?: (how: 'hard' | 'clear') => void;
  onGo: (url: string) => void;
  onBounds: (rect: { x: number; y: number; width: number; height: number }) => void;
  /** native のメニュー（⋯ と、下の列の 入力・並べる など） */
  onMenu: (which: FrameMenu, at: { x: number; y: number }) => void;
  /** いまの画面を会話に添える */
  onAttach: () => void;
  /** 見えているタブを今 AI が動かしている（ページの外側に枠、上の列に札と止める #1517）。無ければ出さない */
  aiWork?: AiAtWork | null;
  /** テストの実行のタブで、操作の一覧（ページに重ねる RunOpsLayer）を開け閉めする。ほかのタブでは渡さない */
  ops?: { layer: ReactNode; onToggle: () => void } | null;
  /** 人のログインを待っている（ログイン画面でなくなり Cookie が付けば自動で続く） */
  wait?: { label: string; then?: string } | null;
  onWaitDone?: () => void;
  onWaitCancel?: () => void;
  /** 左の欄（セッションとタブ）を出しているか・開け閉め（ペイン A だけ） */
  sideOpen?: boolean;
  onToggleSide?: () => void;
  /** 端末のふりをしているときの画面の大きさ。ページの置き場をこの大きさにして真ん中に置く */
  deviceSize?: { width: number; height: number } | null;
  /** 2 つ並べているときの「入力の同期」（片方でした手をもう片方にも入れる） */
  sync?: { on: boolean; onToggle: () => void } | null;
  /** 「要素を見る」の道具を出す／しまう */
  onVerify?: (on: boolean) => void;
  /** 下の列の「通信」を押した（右タブ「通信」へ） */
  onNet?: () => void;
  /** チュートリアルの帯（試すページを見ている間）。at は今の節（0 から） */
  tutorial?: { at: number; total: number; onEnd: () => void } | null;
  /** 下の列の console を押した（開発者ツール） */
  onConsole?: () => void;
  /** 下の列の「認証」「データ」を押した（右の道具の欄。右タブを廃止したので入口はここ #1436） */
  onAuth?: () => void;
  onData?: () => void;
  /** 右の道具の欄に開いている道具（押した道具を「出している」と見せる） */
  tool?: { id: string; need?: boolean } | null;
  /** 見えているセッションの下りの速さ（無ければ出さない） */
  speed?: NetSpeed | null;
  /** 見えているタブのメモリを読む（開いている間 2 秒ごと） */
  readMemory?: () => Promise<TabMemory | null>;
  /** 見えているタブの操作の時間計測（新しい順） */
  timings?: ActionTiming[] | null;
  /** いまの区切り（名前と手数）。区切りを打つ・いまの区切りを AI にテストにしてもらう */
  section?: { title: string | null; steps: number } | null;
  onMark?: (title: string) => void;
  onMakeTest?: () => void;
  /** スマホのパスキーの QR の画面: やめる・この PC に作る */
  onPasskey?: (choice: 'echo' | 'cancel') => void;
  command?: FrameCommand | null;
  /** ページ内を検索（next = 同じ言葉で次へ、forward=false で前へ） */
  onFind?: (text: string, opts?: { forward?: boolean; next?: boolean }) => void;
  /** 検索をやめる（focusPage = ページに焦点を戻す） */
  onFindStop?: (focusPage: boolean) => void;
  onZoomReset?: () => void;
  /** 共通のセッション: 保存したログインを入れる（true）・案内を閉じる（false） */
  onSavedLogin?: (fill: boolean) => void;
  /** 名前の無いブラウザのログイン画面で、使うログイン情報（アカウント）を選んだ */
  onChooseLogin?: (account: string) => void;
  accountLabelOf?: (id: string) => string;
  /** 共通のセッションでログインできたあとの「保存しますか」に答える（save = 保存する） */
  onSavePrompt?: (save: boolean) => void;
  /** コードの入力待ちで、メールのコードを受信口に任せる（#845） */
  mailCode?: MailCodeActions;
  /** URL 欄で打ちかけの入力から予測を出す */
  suggest?: UrlSuggestSource;
  /** 枠の頭のすぐ下の列（お気に入り。Chrome のブックマークバーの位置） */
  marks?: ReactNode;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  // メールのコード（#845）: 帯の一言と「任せる」のボタン。選ぶ間は帯の中身を入れ替える
  const mc = state?.mailCode ?? null;
  const [choosing, setChoosing] = useState(false);
  const canChoose = Boolean(mailCode && state?.autoLogin === 'handed' && (mc?.phase === 'offer' || mc?.phase === 'handed'));
  useEffect(() => {
    if (!canChoose) setChoosing(false);
  }, [canChoose]);
  /** 名前の無いブラウザのログイン画面で選べるログイン情報 */
  const loginChoices = (onChooseLogin && state?.loginChoices) || [];
  const mailLine =
    mc?.phase === 'waiting'
      ? t('{inbox} に届くコードを待っています', { inbox: mc.inbox ?? '' })
      : mc?.phase === 'typed'
        ? t('メールのコードを入れました')
        : mc?.phase === 'done'
          ? t('ログインできました')
          : mc?.phase === 'handed' && mc.why && state?.autoLogin === 'handed'
            ? `${t('コードの入力待ち')} · ${mc.why}`
            : null;
  const mailButton = canChoose ? (
    <button type="button" onClick={() => setChoosing(true)}>
      {mc?.phase === 'offer' ? t('メールのコードを任せる') : t('受信口を選ぶ')}
    </button>
  ) : null;
  const urlRef = useRef<HTMLInputElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  /** ページ内の検索欄（null = 閉じている）。閉じても言葉は覚えておき、次に開いたときに選んで出す */
  const [finding, setFinding] = useState<string | null>(null);
  const lastFind = useRef('');
  const [editing, setEditing] = useState<string | null>(null);
  const [marking, setMarking] = useState<string | null>(null);
  const url = state?.url ?? '';
  // 予測: 人が打った文字（typed）と、上下の矢印で選んでいる行（0 = 先頭の打った文字の行）
  const [typed, setTyped] = useState<string | null>(null);
  const [localRows, setLocalRows] = useState<UrlSuggestion[]>([]);
  const [searchRows, setSearchRows] = useState<string[]>([]);
  const [pick, setPick] = useState(0);
  const [coverShot, setCoverShot] = useState<string | null>(null);
  const covered = useRef(false);

  useEffect(() => {
    setPick(0);
    if (!suggest || !typed?.trim()) {
      setLocalRows([]);
      setSearchRows([]);
      return;
    }
    let stale = false;
    void suggest.local(typed).then((r) => {
      if (!stale) setLocalRows(r);
    });
    // 外への問い合わせは打ち終わるのを少し待つ
    const timer = setTimeout(() => {
      void suggest.search(typed).then((r) => {
        if (!stale) setSearchRows(r);
      });
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [suggest, typed]);

  const rows: SuggestRow[] = [];
  if (typed?.trim() && (localRows.length > 0 || searchRows.length > 0)) {
    rows.push({ kind: 'typed', go: typed.trim() });
    for (const r of localRows) rows.push({ kind: r.kind, go: r.url, title: r.title });
    for (const q of searchRows) if (q !== typed.trim()) rows.push({ kind: 'search', go: q });
  }
  const listOpen = rows.length > 1;

  // 予測の一覧はページ（native の view）の下に隠れるので、出す間は view を隠して写しを出す
  useEffect(() => {
    if (!suggest || listOpen === covered.current) return;
    covered.current = listOpen;
    if (listOpen) {
      void suggest.cover(true).then((shot) => {
        if (covered.current) setCoverShot(shot);
      });
    } else {
      setCoverShot(null);
      void suggest.cover(false);
    }
  }, [suggest, listOpen]);
  useEffect(
    () => () => {
      if (covered.current) void suggest?.cover(false);
    },
    [suggest],
  );

  const endEdit = (input?: HTMLInputElement) => {
    setEditing(null);
    setTyped(null);
    input?.blur();
  };
  const goRow = (row: SuggestRow, input?: HTMLInputElement) => {
    onGo(row.go);
    endEdit(input);
  };

  // ページが入る場所を測って main に伝える（大きさが変わるたび）。
  // ページの上に重ねられなかった部品（data-keep-out）があれば、ページの下端をその上で切る（ページの下に隠れないように）
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => schedule());
    const watched = new Set<Element>();
    let last = '';
    let frame = 0;
    // DOM の変化は多い（実況のコマなど）ので、1 コマに 1 回だけ測り、変わったときだけ伝える
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(report);
    };
    const report = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const keepOuts = [...document.querySelectorAll('[data-keep-out]')].map((k) => {
        if (!watched.has(k)) {
          watched.add(k);
          ro.observe(k);
        }
        const b = k.getBoundingClientRect();
        return { x: b.left, y: b.top, width: b.width, height: b.height };
      });
      const next = pageRectAvoiding({ x: r.left, y: r.top, width: r.width, height: r.height }, keepOuts);
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      onBounds(next);
    };
    report();
    ro.observe(el);
    // 浮きものが出る・消える
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-keep-out', 'class', 'style'] });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [onBounds]);

  useEffect(() => {
    if (!command) return;
    if (command.type === 'url') {
      urlRef.current?.focus();
      urlRef.current?.select();
    } else if (command.type === 'find') {
      setFinding((f) => f ?? lastFind.current);
      requestAnimationFrame(() => {
        findRef.current?.focus();
        findRef.current?.select();
      });
      if (lastFind.current) onFind?.(lastFind.current);
    } else if (command.type === 'find-close') setFinding(null);
    else if (lastFind.current) {
      if (finding === null) setFinding(lastFind.current);
      onFind?.(lastFind.current, { next: true, forward: command.type === 'find-next' });
    }
    // command が変わったときだけ（n で毎回変わる）
  }, [command]);

  const closeFind = () => {
    setFinding(null);
    onFindStop?.(true);
  };

  const shown = editing ?? url.replace(/^https?:\/\//, '');
  const menuAt = (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: r.left, y: r.bottom + 2 };
  };
  // 更新ボタンの右クリックのメニュー。ページ（native）より上に出せないので、開いている間は data-over-page でページを隠す。外を押す・Esc で閉じる
  const [reloadMenu, setReloadMenu] = useState<{ x: number; y: number } | null>(null);
  const reloadMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!reloadMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!reloadMenuRef.current?.contains(e.target as Node)) setReloadMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReloadMenu(null);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    reloadMenuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [reloadMenu]);
  const pickReload = (how: 'normal' | 'hard' | 'clear') => {
    setReloadMenu(null);
    if (how === 'normal') onNav('reload');
    else onReload?.(how);
  };
  const throttle = networkPreset(state?.conditions.network);
  // 見えているタブのメモリ（開いている間 2 秒ごと。タブが替わったらすぐ読み直す）
  const [memory, setMemory] = useState<TabMemory | null>(null);
  const memoryTab = state?.open ? (state.tabs.find((t) => t.active)?.id ?? null) : null;
  useEffect(() => {
    setMemory(null);
    if (!memoryTab || !readMemory) return;
    let alive = true;
    const read = () =>
      void readMemory()
        .then((m) => alive && setMemory(m))
        .catch(() => undefined);
    read();
    const timer = setInterval(read, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [memoryTab, readMemory]);
  const memoryBytes = memoryHeadline(memory);
  // 測っている最中は秒を進めて描く
  const timing = timings?.[0] ?? null;
  const [timingNow, setTimingNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timing?.running) return;
    const timer = setInterval(() => setTimingNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [timing?.id, timing?.running]);

  return (
    <section className="bframe" data-pane={pane} aria-label={t('ブラウザ')}>
      <div className="bf-bar">
        {onToggleSide && (
          <button type="button" className={`bf-icon bf-side-toggle ${sideOpen ? 'on' : ''}`} title={t('ブラウザとタブ')} aria-label={t('ブラウザとタブ')} aria-pressed={Boolean(sideOpen)} onClick={onToggleSide}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="1.5" y="2.5" width="11" height="9" rx="1.5" /><path d="M5 2.5 L5 11.5" /></svg>
          </button>
        )}
        <button type="button" className="bf-icon" title={t('戻る')} aria-label={t('戻る')} disabled={!state?.canGoBack} onClick={() => onNav('back')}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M9 2 L4 7 L9 12" /></svg>
        </button>
        <button type="button" className="bf-icon" title={t('進む')} aria-label={t('進む')} disabled={!state?.canGoForward} onClick={() => onNav('forward')}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2 L10 7 L5 12" /></svg>
        </button>
        <button type="button" className="bf-icon" title={state?.loading ? t('読み込み中') : t('再読み込み')} aria-label={t('再読み込み')}
          onClick={() => onNav('reload')}
          onContextMenu={(e) => {
            // 右クリック: 普通の・キャッシュを使わない・Cookie とキャッシュを消しての読み直し（#1246）
            e.preventDefault();
            if (onReload) setReloadMenu(reloadMenu ? null : menuAt(e));
          }}
          onKeyDown={(e) => {
            // キーボードのメニューキー（Shift+F10・ContextMenu）でも同じメニュー
            if (!onReload || !(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return;
            e.preventDefault();
            setReloadMenu(reloadMenu ? null : menuAt(e));
          }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M11.5 7 A4.5 4.5 0 1 1 9.8 3.5 M9.8 1.5 L9.8 3.8 L7.5 3.8" /></svg>
        </button>
        {reloadMenu && (
          <div ref={reloadMenuRef} className="bf-folder-pop bf-reload-menu" role="menu" aria-label={t('再読み込み')} data-over-page="" style={{ left: reloadMenu.x, top: reloadMenu.y }}>
            <button type="button" role="menuitem" className="bf-mark row" onClick={() => pickReload('normal')}>
              {t('再読み込み')}
            </button>
            <button type="button" role="menuitem" className="bf-mark row" onClick={() => pickReload('hard')}>
              {t('キャッシュを使わずに再読み込み')}
            </button>
            <button type="button" role="menuitem" className="bf-mark row" disabled={!/^https?:/.test(url)} onClick={() => pickReload('clear')}>
              {t('Cookie とキャッシュを消して再読み込み')}
            </button>
          </div>
        )}
        <div className="bf-url-wrap">
          <input
            ref={urlRef}
            className="bf-url"
            type="text"
            aria-label="URL"
            aria-expanded={listOpen}
            aria-autocomplete="list"
            value={shown}
            spellCheck={false}
            onFocus={(e) => {
              setEditing(url);
              requestAnimationFrame(() => e.target.select());
            }}
            onChange={(e) => {
              setEditing(e.target.value);
              setTyped(e.target.value);
            }}
            onBlur={() => endEdit()}
            onKeyDown={(e) => {
              const input = e.target as HTMLInputElement;
              if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && listOpen) {
                e.preventDefault();
                const next = e.key === 'ArrowDown' ? Math.min(rows.length - 1, pick + 1) : Math.max(0, pick - 1);
                setPick(next);
                setEditing(next === 0 ? (typed ?? '') : rows[next]!.go);
              } else if (e.key === 'Enter' && editing !== null) {
                goRow(listOpen && pick > 0 && rows[pick] ? rows[pick] : { kind: 'typed', go: editing }, input);
              } else if (e.key === 'Escape') {
                if (listOpen) {
                  setTyped(null);
                  setEditing(typed ?? editing);
                } else endEdit(input);
              }
            }}
          />
          {listOpen && (
            <ul className="bf-suggest" role="listbox" aria-label={t('予測')}>
              {rows.map((r, i) => (
                <li
                  key={`${r.kind}:${r.go}`}
                  role="option"
                  aria-selected={i === pick}
                  className={i === pick ? 'on' : undefined}
                  onMouseDown={(e) => {
                    // 欄から focus を外さない（外すと一覧が閉じる）
                    e.preventDefault();
                    goRow(r);
                    (document.activeElement as HTMLElement | null)?.blur();
                  }}
                  onMouseEnter={() => setPick(i)}
                >
                  <SuggestIcon kind={r.kind === 'typed' ? (looksLikeUrl(r.go) ? 'url' : 'search') : r.kind} />
                  {r.kind === 'visit' || r.kind === 'bookmark' ? (
                    <>
                      <span className="bf-suggest-title">{r.title || r.go.replace(/^https?:\/\//, '')}</span>
                      {r.title && <span className="bf-suggest-url">{r.go.replace(/^https?:\/\//, '')}</span>}
                    </>
                  ) : (
                    <span className="bf-suggest-title">{r.go}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        {state && state.zoom !== 100 && (
          <button type="button" className="bf-zoom" title={t('元の大きさに')} onClick={onZoomReset}>
            {state.zoom}%
          </button>
        )}
        {aiWork && (
          <span className={`bf-ai${aiWork.doing ? ` ${aiWork.doing}` : ''}`} role="status" data-testid="ai-at-work" title={aiWork.now || undefined}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 0.8 L7.2 4.8 L11.2 6 L7.2 7.2 L6 11.2 L4.8 7.2 L0.8 6 L4.8 4.8 Z" /></svg>
            <span className="bf-ai-label">
              {aiWork.run
                ? t('テストが操作しています')
                : aiWork.doing === 'think'
                  ? t('AI が考えています…')
                  : aiWork.doing === 'read'
                    ? t('AI が画面を読んでいます')
                    : t('AI が操作しています')}
            </span>
            {aiWork.doing && aiWork.now && (
              <span className="bf-ai-now">{aiWork.doing === 'act' ? aiWork.now : t('直前: {step}', { step: aiWork.now })}</span>
            )}
            {aiWork.halt && (
              <button type="button" className="bf-ai-stop" onClick={aiWork.halt}>
                {t('止める')}
              </button>
            )}
          </span>
        )}
        {ops && (
          <button type="button" className={`bf-icon bf-ops ${ops.layer ? 'on' : ''}`} title={t('操作の一覧')} aria-label={t('操作の一覧')} aria-pressed={Boolean(ops.layer)} onClick={ops.onToggle}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5.5 3.5 H12 M5.5 7 H12 M5.5 10.5 H12 M2 3.5 H2.6 M2 7 H2.6 M2 10.5 H2.6" /></svg>
          </button>
        )}
        {onVerify && (
          <button type="button" className={`bf-icon bf-verify ${state?.verify ? 'on' : ''}`} title={t('要素を見る')} aria-label={t('要素を見る')} aria-pressed={Boolean(state?.verify)} disabled={!state?.open} onClick={() => onVerify(!state?.verify)}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 5 V2 H5 M9 2 H12 V5 M12 9 V12 H9 M5 12 H2 V9" /><path d="M6 6 L10.5 8 L8.3 8.8 L7.5 11 Z" /></svg>
          </button>
        )}
        {sync && (
          <button type="button" className={`bf-icon bf-sync ${sync.on ? 'on' : ''}`} title={t('入力の同期')} aria-label={t('入力の同期')} aria-pressed={sync.on} onClick={sync.onToggle}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5.5 8.5 L8.5 5.5 M6 4 L7.5 2.5 A2.3 2.3 0 0 1 11.5 6.5 L10 8 M8 10 L6.5 11.5 A2.3 2.3 0 0 1 2.5 7.5 L4 6" /></svg>
          </button>
        )}
        <button type="button" className="bf-icon" title={t('会話に添える')} aria-label={t('会話に添える')} disabled={!state?.open} onClick={onAttach}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2.5 L12 2.5 L12 9.5 L6 9.5 L3 12 L3 9.5 L2 9.5 Z" /></svg>
        </button>
        <button type="button" className="bf-icon" title={t('その他')} aria-label={t('その他')} onClick={(e) => onMenu('more', menuAt(e))}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="dots"><circle cx="3" cy="7" r="1.3" /><circle cx="7" cy="7" r="1.3" /><circle cx="11" cy="7" r="1.3" /></svg>
        </button>
      </div>
      {marks}
      {finding !== null && (
        <div className="bf-find" role="search">
          <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><circle cx="6" cy="6" r="4" /><path d="M9 9 L12.5 12.5" /></svg>
          <input
            ref={findRef}
            type="text"
            aria-label={t('ページ内を検索')}
            placeholder={t('ページ内を検索')}
            spellCheck={false}
            value={finding}
            onChange={(e) => {
              setFinding(e.target.value);
              lastFind.current = e.target.value;
              onFind?.(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && finding) onFind?.(finding, { next: true, forward: !e.shiftKey });
              else if (e.key === 'Escape') closeFind();
            }}
          />
          <span className="bf-find-count">{finding && state?.find ? `${state.find.active} / ${state.find.matches}` : ''}</span>
          <button type="button" className="bf-icon" title={t('前へ')} aria-label={t('前へ')} disabled={!finding} onClick={() => finding && onFind?.(finding, { next: true, forward: false })}>
            <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 9 L7 5 L11 9" /></svg>
          </button>
          <button type="button" className="bf-icon" title={t('次へ')} aria-label={t('次へ')} disabled={!finding} onClick={() => finding && onFind?.(finding, { next: true })}>
            <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 5 L7 9 L11 5" /></svg>
          </button>
          <button type="button" className="bf-icon" title={t('閉じる')} aria-label={t('閉じる')} onClick={closeFind}>
            <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
          </button>
        </div>
      )}
      <Notice>
      {choosing && mailCode ? (
        <MailCodeChooser actions={mailCode} onBack={() => setChoosing(false)} />
      ) : wait ? (
        <div className={`bf-wait${mailButton ? ' bf-wait-mail' : ''}`} role="status">
          <i className="sdot wait" />
          <span className="bf-wait-text">
            {mailLine ?? (state?.autoLogin === 'running'
              ? t('「{label}」として自動でログインしています', { label: wait.label })
              : state?.autoLogin === 'handed'
                ? t('「{label}」のコードの入力待ち', { label: wait.label })
              : state?.autoLogin === 'failed'
                ? t('自動でログインできませんでした。「{label}」としてログインしてください', { label: wait.label })
                : t('「{label}」としてログインしてください', { label: wait.label }))}
            {wait.then ? t('（{then}）', { then: wait.then }) : ''}
          </span>
          <span className="sp" />
          {mailButton}
          <button type="button" onClick={onWaitDone}>
            {t('ログインできた')}
          </button>
          <button type="button" onClick={onWaitCancel}>
            {t('やめる')}
          </button>
          {state?.autoLogin === 'handed' && onSavedLogin && (
            <button type="button" className="bf-icon" title={t('コードの入力待ちをやめる')} aria-label={t('コードの入力待ちをやめる')} onClick={() => onSavedLogin(false)}>
              <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
            </button>
          )}
        </div>
      ) : state?.autoLogin === 'running' || mc?.phase === 'done' ? (
        <div className="bf-wait" role="status">
          <i className={`sdot ${mc?.phase === 'done' ? 'ok' : 'wait'}`} />
          <span>{mailLine ?? t('ログインしています')}</span>
        </div>
      ) : state?.autoLogin === 'handed' ? (
        <div className={`bf-wait${mailButton ? ' bf-wait-mail' : ''}`} role="status">
          <i className="sdot wait" />
          <span className="bf-wait-text">{mailLine ?? t('コードの入力待ち')}</span>
          <span className="sp" />
          {mailButton}
          {onSavedLogin && (
            <button type="button" className="bf-icon" title={t('コードの入力待ちをやめる')} aria-label={t('コードの入力待ちをやめる')} onClick={() => onSavedLogin(false)}>
              <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
            </button>
          )}
        </div>
      ) : state?.autoLogin === 'failed' || (state?.savedLogin && onSavedLogin) || loginChoices.length > 0 ? (
        <div className={`bf-wait bf-saved-login${loginChoices.length > 0 ? ' bf-login-choices' : ''}`} role="status">
          {state?.autoLogin === 'failed' && <i className="sdot ng" />}
          <span>
            {state?.autoLogin === 'failed'
              ? state.loginLost
                ? t('パスワードの保存が消えています。ログインし直してください')
                : t('ログインできませんでした')
              : loginChoices.length > 0
                ? t('保存したログイン')
                : t('{host} の保存したログイン', { host: state?.savedLogin ?? '' })}
          </span>
          <span className="sp" />
          {loginChoices.map((id) => (
            <button key={id} type="button" className="bf-login-choice" title={accountLabelOf?.(id) ?? id} onClick={() => onChooseLogin?.(id)}>
              {accountLabelOf?.(id) ?? id}
            </button>
          ))}
          {state?.savedLogin && onSavedLogin && (
            <>
              <button type="button" onClick={() => onSavedLogin(true)}>
                {t('ログインする')}
              </button>
              <button type="button" className="bf-icon" title={t('閉じる')} aria-label={t('閉じる')} onClick={() => onSavedLogin(false)}>
                <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
              </button>
            </>
          )}
        </div>
      ) : null}
      {tutorial && (
        <div className="bf-tut" role="status">
          <span className="bf-tut-label">{t('チュートリアル {n} / {total}', { n: tutorial.at + 1, total: tutorial.total })}</span>
          <span className="sp" />
          <button type="button" onClick={tutorial.onEnd}>
            {tutorial.at + 1 === tutorial.total ? t('終わる') : t('スキップ')}
          </button>
        </div>
      )}
      </Notice>
      <div className={`bf-stage ${deviceSize ? 'device' : ''}`}>
      {ops?.layer}
      <div ref={bodyRef} className={`bf-body${aiWork ? ' ai-on' : ''}`} style={deviceSize ? { width: deviceSize.width, height: deviceSize.height } : undefined}>
        {coverShot && !state?.passkey && !state?.loadError && (
          <div className="bf-frozen">
            <img src={coverShot} alt="" />
          </div>
        )}
        {state?.passkey ? (
          <div className="bf-passkey" role="dialog" aria-modal="true" aria-label={t('スマホのパスキー')} onKeyDown={(e) => trapModalKeys(e, () => onPasskey?.('cancel'))}>
            {state.passkey.backdrop && <img className="bf-passkey-backdrop" src={state.passkey.backdrop} alt="" />}
            <div className="bf-passkey-card">
              <div className="bf-passkey-title">{state.passkey.kind === 'create' ? t('スマホにパスキーを作る') : t('スマホのパスキーでログイン')}</div>
              <div className="bf-passkey-rp">{state.passkey.rpId}</div>
              <div className={`bf-passkey-qr ${state.passkey.step !== 'scan' ? 'used' : ''}`}>{state.passkey.qr && <img src={state.passkey.qr} alt={t('QR コード')} />}</div>
              <div className="bf-passkey-step" role="status">
                <i className="sdot wait" />
                {state.passkey.step === 'scan' ? t('スマホのカメラで読む') : state.passkey.step === 'connecting' ? t('スマホとつないでいます') : t('スマホで確認')}
              </div>
              <div className="bf-passkey-actions">
                {state.passkey.canUseEcho && state.passkey.step === 'scan' && (
                  <button type="button" onClick={() => onPasskey?.('echo')}>
                    {t('この PC に作る')}
                  </button>
                )}
                <button type="button" autoFocus onClick={() => onPasskey?.('cancel')}>
                  {t('やめる')}
                </button>
              </div>
            </div>
          </div>
        ) : state?.savePrompt && onSavePrompt ? (
          <div className="bf-passkey" role="dialog" aria-modal="true" aria-label={t('パスワードを保存')} onKeyDown={(e) => trapModalKeys(e, () => onSavePrompt(false))}>
            {state.savePrompt.backdrop && <img className="bf-passkey-backdrop" src={state.savePrompt.backdrop} alt="" />}
            <div className="bf-passkey-card">
              <div className="bf-passkey-title">{t('パスワードを保存しますか')}</div>
              <div className="bf-passkey-rp">{state.savePrompt.host}</div>
              <div className="bf-passkey-actions">
                <button type="button" className="primary" autoFocus onClick={() => onSavePrompt(true)}>
                  {t('保存する')}
                </button>
                <button type="button" onClick={() => onSavePrompt(false)}>
                  {t('保存しない')}
                </button>
              </div>
            </div>
          </div>
        ) : state?.open && state.loadError ? (
          <div className="bf-failed" role="alert">
            <div className="bf-failed-title">{t('ページを開けませんでした')}</div>
            <div>{loadErrorReason(state.loadError.code)}</div>
            <div className="bf-failed-url">{state.loadError.url}</div>
            <button type="button" disabled={state.loading} onClick={() => onNav('reload')}>
              {t('もう一度開く')}
            </button>
          </div>
        ) : state?.open ? null : (
          <div className="bf-blank">{state === null ? t('開いています…') : t('ブラウザは閉じています')}</div>
        )}
      </div>
      </div>
      <div className="bf-foot">
        <button type="button" className={`bf-tool ${state && state.consoleErrors > 0 ? 'ng' : ''}`} title="console" aria-label="console" disabled={!state?.open || !onConsole} onClick={onConsole}>
          <ToolIcon kind="console" />
          {state?.consoleErrors ?? 0}
        </button>
        <button type="button" data-tool="net" className={`bf-tool ${tool?.id === 'net' ? 'on' : ''}`} title={t('通信')} aria-label={t('通信')} data-tutorial="network" disabled={!onNet} onClick={onNet}>
          <ToolIcon kind="net" />
          <span className="bf-tool-label">{t('通信')}</span>
          {state && state.failedRequests > 0 && <b className="ng">{t('失敗 {n}', { n: state.failedRequests })}</b>}
          {state && state.netRules > 0 && <span className="bf-cond">{t('細工 {n}', { n: state.netRules })}</span>}
        </button>
        {onAuth && (
          <button type="button" data-tool="auth" className={`bf-tool ${tool?.id === 'auth' ? 'on' : ''}`} title={t('認証')} aria-label={t('認証')} onClick={onAuth}>
            <ToolIcon kind="auth" />
            <span className="bf-tool-label">{t('認証')}</span>
            {tool?.need && <i className="sb-dot ask" />}
          </button>
        )}
        {onData && (
          <button type="button" data-tool="data" className={`bf-tool ${tool?.id === 'data' ? 'on' : ''}`} title={t('データ')} aria-label={t('データ')} disabled={!state?.open} onClick={onData}>
            <ToolIcon kind="data" />
            <span className="bf-tool-label">{t('データ')}</span>
          </button>
        )}
        <button type="button" className={`bf-tool bf-speed ${throttle ? 'on' : ''}`} title={t('通信速度')} aria-label={t('通信速度')} disabled={!state?.open} onClick={(e) => onMenu('speed', menuAt(e))}>
          <ToolIcon kind="speed" />
          <span className={`bf-rate ${speed && speed.bps > 0 ? 'live' : ''}`}>↓ {formatRate(speed ? speed.bps || speed.last : 0)}</span>
          {throttle && <span className="bf-cond">{throttle.label}</span>}
        </button>
        <button type="button" className={`bf-tool bf-timing ${timing?.running ? 'live' : ''}`} title={t('時間')} aria-label={t('時間')} disabled={!state?.open} onClick={(e) => onMenu('timing', menuAt(e))}>
          <ToolIcon kind="timing" />
          <span className="bf-dur">{timing ? formatDuration(timingMs(timing, Math.max(timingNow, timing.start))) : t('時間')}</span>
        </button>
        <button type="button" className="bf-tool" title={t('メモリ')} aria-label={t('メモリ')} disabled={!state?.open || !readMemory} onClick={(e) => onMenu('memory', menuAt(e))}>
          <ToolIcon kind="memory" />
          <span className="bf-mem">{memoryBytes !== undefined ? formatBytes(memoryBytes) : t('メモリ')}</span>
        </button>
        <button type="button" className="bf-tool" title={t('入力')} aria-label={t('入力')} disabled={!state?.open} onClick={(e) => onMenu('fill', menuAt(e))}>
          <ToolIcon kind="fill" />
          <span className="bf-tool-label">{t('入力')}</span>
        </button>
        <button type="button" className={`bf-tool ${sync ? 'on' : ''}`} title={t('並べる')} aria-label={t('並べる')} disabled={!state?.open} onClick={(e) => onMenu('panes', menuAt(e))}>
          <ToolIcon kind="panes" />
          <span className="bf-tool-label">{sync ? (sync.on ? t('並べている · 同期') : t('並べている')) : t('並べる')}</span>
        </button>
        <span className="sp" />
        {section && onMark && (
          marking !== null ? (
            <input
              className="hist-mark-input"
              type="text"
              aria-label={t('区切りの名前')}
              placeholder={t('区切りの名前')}
              autoFocus
              value={marking}
              onChange={(e) => setMarking(e.target.value)}
              onBlur={() => setMarking(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  onMark(marking);
                  setMarking(null);
                } else if (e.key === 'Escape') setMarking(null);
              }}
            />
          ) : (
            <>
              {onMakeTest && (
                <button type="button" className="bf-foot-btn" data-tutorial="form" disabled={section.steps === 0} onClick={onMakeTest}>
                  {t('テストに')}
                </button>
              )}
              <button type="button" className="bf-foot-btn" onClick={() => setMarking('')}>
                {t('区切り')}
              </button>
            </>
          )
        )}
      </div>
    </section>
  );
}

/** スキーム付き・ホスト名らしい（空白が無く . か : を含む）。打った文字の行の印を決めるだけ */
function looksLikeUrl(text: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(text) || (!/\s/.test(text) && /[.:]/.test(text));
}

function SuggestIcon({ kind }: { kind: 'url' | 'visit' | 'bookmark' | 'search' }) {
  return (
    <svg className="bf-suggest-icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      {kind === 'search' ? (
        <path d="M6 2 A4 4 0 1 1 6 10 A4 4 0 1 1 6 2 M9 9 L12.5 12.5" />
      ) : kind === 'url' ? (
        <path d="M7 1.5 A5.5 5.5 0 1 1 7 12.5 A5.5 5.5 0 1 1 7 1.5 M1.5 7 L12.5 7 M7 1.5 C4.5 4 4.5 10 7 12.5 M7 1.5 C9.5 4 9.5 10 7 12.5" />
      ) : kind === 'bookmark' ? (
        <path d="M3.5 1.5 L10.5 1.5 L10.5 12.5 L7 9.8 L3.5 12.5 Z" />
      ) : (
        <path d="M7 1.5 A5.5 5.5 0 1 1 7 12.5 A5.5 5.5 0 1 1 7 1.5 M7 4 L7 7 L9.2 8.4" />
      )}
    </svg>
  );
}
