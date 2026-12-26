import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelHand, ModelInsight, ModelScreen } from '@gnosis-echo/core';
import type { MapProgress, ModelView } from '../../main/map/map-controller';
import type { TestRoute } from '../../main/index';
import { ExploreUsage } from './ExploreUsage.js';
import { type Camera, fitCamera, revealRect, wheelCamera, zoomAt } from './lib/camera';
import { bestRows, boxAt, edgeEnds, freeSpot, orderByDepth, refineBands, savedLayout, shortHand, shortTitle } from './lib/map-layout';
import { type MapPick, type Rect, addPicks, grabbed, idsInRect, moveGrabbed, pickKey, rectOf, togglePick } from './lib/map-picks';
import { screenPathKey } from './lib/history-rows.js';
import './map-panel.css';
import { MapMinimap } from './MapMinimap';
import { locale, t } from './lib/i18n';

/**
 * 遷移図（対象サービスの画面と、画面のあいだの手）。本文の上半分に常に出る（下は会話）。
 * 箱（画面）と線（移動）の図。深さで左から右へ。箱に操作の数の印。
 * 最初は全体が収まる倍率で描く。ドラッグ・ホイールで動かし、ピンチ・⌘/Ctrl + ホイールで指した所を中心に拡大・縮小する（Miro のように）。
 * 遠くから見ている（小さい）ときは写しを外して題名を大きく出す。
 * 左に画面と操作の一覧（畳める）。押すとその箱を選んで見える所まで動かす。
 * ⌘/Ctrl を押しながら箱・一覧・ここでできる操作を押すと、画面と操作を複数選べる（もう一度で外す）。選んだものは会話に添える。
 * テストは遷移図の上の道として重ねる: 右の一覧で選んだテストの道は薄く、指しているテストの道は濃く、
 * 通る順の番号と、最後の実行で落ちた手・画面を赤で。
 * 箱を押すと図の隣（狭いときは下）に詳しい情報を出す: 写し（押す場所に枠）、行き方（開始画面からの移動）、ここでできる操作、行ける先・来る元、
 * 画面・手・要素に付いた気づき（確かめる・消す）、押せる要素（名前の無いボタンの指摘）、開発用の情報（クッキー・ストレージ。値は押すと見える）。
 * 人が直せる（設計: Notion「設計: 遷移図を人が編集できるようにする」）: 上の「画面を足す」、詳しい情報の欄で画面の名前・パス・種類・開始画面・消す、
 * 箱の右の点を行き先の箱へドラッグして線（移動）を引く、「ここから行ける」で移動の名前・行き先・押すもの・消す、箱をドラッグして動かす
 * （位置は共有の model/layout.yaml。「自動で並べる」で消す）。背景のドラッグは図を動かす。
 * 設計: Notion「設計書 / 地図と操作を 1 つにする（モデル）」。データは共有の model/ と手元の _local/model/（main が読む）。
 */

type Account = { id: string; label: string; saved: boolean };
type Kind = 'page' | 'menu' | 'dialog';
const KIND: Record<Kind, string> = { page: t('画面'), menu: t('メニュー'), dialog: t('ダイアログ') };

const kindOf = (s: ModelScreen): Kind => s.kind ?? 'page';
const ctrlText = (c: { role: string; name?: string; selector?: string }) => `${c.role}${c.name ? t('「{name}」', { name: c.name }) : c.selector ? t('（名前なし: {selector}）', { selector: c.selector }) : t('（名前なし）')}`;
const allows = (list: string[] | undefined, account: string) => !list || list.length === 0 || list.includes(account);

/** 移動の「押すもの」の選択肢（要素は役割と名前、名前が無ければ selector で見分ける） */
const VIA_GOTO = 'goto';
const VIA_OTHER = 'other';
const controlKeyOf = (c: { role: string; name?: string; selector?: string }) => `${c.role}|${c.name || c.selector || ''}`;
/** いまの押すもの: URL を開く 1 手・画面の要素を押す 1 手（その要素の鍵）・それ以外（記録した手順など。選び直すまでそのまま） */
const viaOf = (h: ModelHand, controls: ModelScreen['controls']): string => {
  if (h.steps.length !== 1) return VIA_OTHER;
  const st = h.steps[0] as { action: string; role?: string; name?: string; selector?: string };
  if (st.action === 'goto') return VIA_GOTO;
  if (st.action !== 'click') return VIA_OTHER;
  const c = (controls ?? []).find((x) => (st.name ? x.name === st.name && (!st.role || x.role === st.role) : !!st.selector && x.selector === st.selector));
  return c ? controlKeyOf(c) : VIA_OTHER;
};

type Edge = { from: string; to: string; hands: ModelHand[]; stale: boolean; op: boolean };

const INSIGHT_KIND: Record<ModelInsight['kind'], string> = { danger: t('危険操作'), design: t('作るとき'), run: t('実行時'), security: t('セキュリティ') };
/** 画面と、画面から出る手に付いた気づき（手のものは手を添えて） */
const insightsOf = (s: ModelScreen): Array<{ insight: ModelInsight; hand?: ModelHand }> => [
  ...(s.insights ?? []).map((insight) => ({ insight })),
  ...s.hands.flatMap((hand) => (hand.insights ?? []).map((insight) => ({ insight, hand }))),
];

const CARD_W = 184;
const CARD_H = 172;
/** 押したときの修飾キー（足す・外すの判断） */
type Mods = { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean };
const GAP_X = 56;
const GAP_Y = 18;
const PAD = 28;
const LIST_KEY = 'echo.mapList';
const SPEC = { cardW: CARD_W, cardH: CARD_H, gapX: GAP_X, gapY: GAP_Y, pad: PAD };
/** これより小さい倍率では箱を題名だけにする（写しと細かい字は読めないので） */
const FAR = 0.45;

/** 進み具合の行に出す形 */
const usageOf = (p: MapProgress) => ({ count: t('{n} 画面', { n: p.states }), startedAt: p.startedAt, limitMs: p.limitMs });

export function MapPanel(p: {
  accounts: Account[];
  initialAccount: string;
  progress: MapProgress | null;
  /** 実行・記録・ログインのどれかが走っている（操作の実行・消すを止める） */
  busy: boolean;
  /** 操作ごとの最後の実行結果（実行履歴から） */
  latestOf: (handId: string) => { status: 'passed' | 'failed'; runId: string } | undefined;
  /** 操作を 1 件だけ走らせる */
  onRun: (handId: string) => void;
  /** 最後の実行結果（録画・紙芝居。失敗なら AI に直させるところ）を開く */
  onResult: (runId: string, handId: string) => void;
  onDismissError: () => void;
  onDismissNotice: () => void;
  onError: (m: string) => void;
  /** 重ねるテストの道。selected = 右の一覧で選んでいるテスト、focus = いま指しているテスト */
  routes: { selected: TestRoute[]; focus: { title: string; route: TestRoute | null } | null };
  /** 選んでいる画面・操作が変わった（会話の入力欄に添える） */
  onPick?: (picks: MapPick[]) => void;
  /** アプリの中のブラウザがいま開いているパス（現在地。閉じていれば null） */
  now?: string | null;
  /** 今日ブラウザで見た画面のパス（履歴から） */
  seen?: Set<string>;
  /** 画面をアプリの中のブラウザで開く */
  onOpenInBrowser?: (screen: { id: string; path: string; title: string }, account: string) => void;
}) {
  const [account, setAccount] = useState(p.initialAccount);
  const [view, setView] = useState<ModelView | null | undefined>(undefined);
  /** 詳しい情報を出している画面 */
  const [sel, setSel] = useState<string | null>(null);
  const [revealRequest, setRevealRequest] = useState(0);
  const [focusedHand, setFocusedHand] = useState<string | null>(null);
  /** 選んでいる画面・操作（⌘/Ctrl で複数）。詳しい情報は最後に押したものの画面 */
  const [picks, setPicks] = useState<MapPick[]>([]);
  const [hover, setHover] = useState<string | null>(null);
  const [devTab, setDevTab] = useState<'cookies' | 'localStorage' | 'sessionStorage'>('cookies');
  const [reveal, setReveal] = useState<Set<string>>(new Set());
  /** 「消す」の二段階確認（手か気づきの id） */
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  /** 視点。null は図の枠に全体が収まる視点（人が動かすまでは、図や枠の大きさが変わると合わせ直す） */
  const [cam, setCam] = useState<Camera | null>(null);
  /** ドラッグで動かしている最中（押した位置と、その時の視点）。動いたら moved。Shift で始めたら動かさずに囲む（base は囲む前の選択） */
  const drag = useRef<{
    id: number;
    sx: number;
    sy: number;
    c: Camera;
    moved: boolean;
    base?: MapPick[];
    /** 箱を動かしている（動かす箱と、押した時の位置） */
    nodes?: Map<string, { x: number; y: number }>;
    /** 線を引いている（出る画面） */
    from?: string;
  } | null>(null);
  /** 動かしている最中の箱の位置（放したら model/layout.yaml に書く） */
  const [dragPos, setDragPos] = useState<Map<string, { x: number; y: number }> | null>(null);
  /** 引いている最中の線（図の座標） */
  const [wire, setWire] = useState<{ from: string; x: number; y: number; over: string | null } | null>(null);
  /** 足したばかりの画面（名前の欄を選んだ状態で開く） */
  const [fresh, setFresh] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  /** 囲んでいる矩形（図の枠の中の座標） */
  const [marquee, setMarquee] = useState<Rect | null>(null);
  /** 左の一覧。開いているか（この PC で覚える）・どちらの一覧か・絞り込み */
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 1024px)').matches);
  const [listChoice, setListChoice] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem(LIST_KEY);
      return saved === null ? null : saved !== '0';
    } catch {
      return null;
    }
  });
  const listOpen = listChoice ?? !narrow;
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1024px)');
    const update = () => setNarrow(mq.matches);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  const [listTab, setListTab] = useState<'screens' | 'ops'>('screens');
  const [listQuery, setListQuery] = useState('');
  const toggleList = () => {
    setListChoice(() => {
      const o = listOpen;
      try {
        localStorage.setItem(LIST_KEY, o ? '0' : '1');
      } catch {
        // 覚えられなくても開け閉めはできる
      }
      return !o;
    });
  };
  const graphRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  // 写しの縦横比（高さ / 幅）。写しの上に「どこを押すか」を描くのに使う
  const [shotRatio, setShotRatio] = useState<Record<string, number>>({});
  // 「ここを押した」の印。写しは縦長なので、印が見える所まで写しの枠をスクロールする
  const pressedRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const mark = pressedRef.current;
    const wrap = mark?.closest<HTMLElement>('.mp-shotwrap');
    if (mark && wrap) wrap.scrollTop = Math.max(0, mark.offsetTop + mark.offsetHeight / 2 - wrap.clientHeight / 2);
  }, [sel, shotRatio]);

  const renameHand = async (id: string, title: string) => {
    try {
      await window.echo.updateHand(id, { title });
      await load();
    } catch (e) {
      p.onError(e instanceof Error ? e.message : String(e));
    }
  };
  const removeHandNow = async (id: string) => {
    setConfirmRemove(null);
    try {
      await window.echo.removeHand(id);
      await load();
    } catch (e) {
      p.onError(e instanceof Error ? e.message : String(e));
    }
  };

  /** 遷移図を直して読み直す。失敗は上に出す */
  const edit = async <T,>(f: () => Promise<T>): Promise<T | undefined> => {
    try {
      const r = await f();
      await load();
      return r;
    } catch (e) {
      p.onError(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  };
  /** 画面を足す。人が並べた図なら、いま見えている真ん中の近くの空いた所に置く */
  const addScreenNow = async () => {
    const screen = (await edit(() => window.echo.addScreen({ title: t('新しい画面'), path: '/' }))) as ModelScreen | undefined;
    if (!screen) return;
    if (Object.keys(view?.layout ?? {}).length > 0) {
      const center = { x: (box.w / 2 - camera.x) / camera.k - CARD_W / 2, y: (box.h / 2 - camera.y) / camera.k - CARD_H / 2 };
      const at = freeSpot(layout.pos, { w: CARD_W, h: CARD_H }, center, GAP_Y);
      await edit(() => window.echo.setMapLayout({ ...Object.fromEntries(layout.pos), [screen.id]: at }));
    }
    setFresh(screen.id);
    setPicks([{ kind: 'screen', id: screen.id, title: screen.title }]);
    showScreen(screen.id);
  };
  const removeScreenNow = async (id: string) => {
    setConfirmRemove(null);
    await edit(() => window.echo.removeScreen(id));
  };
  /** 欄を離れたら書く（空・同じなら元に戻す） */
  const commitText = (el: HTMLInputElement, before: string, save: (v: string) => Promise<unknown>) => {
    const v = el.value.trim();
    if (v && v !== before) void edit(() => save(v));
    else el.value = before;
  };
  /** Enter で決める・Esc で戻す */
  const textKeys = (before: string) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur();
    if (e.key === 'Escape') {
      e.currentTarget.value = before;
      e.currentTarget.blur();
    }
  };
  const connect = async (from: string, to: string) => {
    const hand = (await edit(() => window.echo.connectScreens(from, to))) as ModelHand | undefined;
    if (hand) showScreen(from);
  };

  const insightAct = async (id: string, act: 'confirm' | 'delete') => {
    setConfirmRemove(null);
    try {
      await (act === 'confirm' ? window.echo.confirmInsight(id) : window.echo.deleteInsight(id));
      await load();
    } catch (e) {
      p.onError(e instanceof Error ? e.message : String(e));
    }
  };

  const load = async () => {
    try {
      const v = (await window.echo.mapGet(account)) as ModelView | null;
      setView(v);
      if (v && !v.model.screens.some((s) => s.id === sel)) setSel(null);
      if (v) {
        const ids = new Set(v.model.screens.flatMap((s) => [`screen:${s.id}`, ...s.hands.map((h) => `op:${h.id}`)]));
        setPicks((ps) => ps.filter((x) => ids.has(pickKey(x))));
      }
    } catch (e) {
      p.onError(e instanceof Error ? e.message : String(e));
      setView(null);
    }
  };
  useEffect(() => {
    setCam(null);
    void load();
  }, [account]);
  // 名前を直したら添える題名も今のものにする
  useEffect(() => {
    const title = new Map<string, string>(
      (view?.model.screens ?? []).flatMap((s) => [[`screen:${s.id}`, s.title] as const, ...s.hands.map((h) => [`op:${h.id}`, h.title] as const)]),
    );
    p.onPick?.(picks.map((x) => ({ ...x, title: title.get(pickKey(x)) ?? x.title })));
  }, [picks, view]);
  // Esc で画面の詳しい情報を閉じ、選んだものを外す（入力中は除く）
  useEffect(() => {
    if (!sel && picks.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, picks.length]);
  // 図の枠の大きさ（全体が収まる倍率を求める）
  useEffect(() => {
    const el = graphRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);
  // 探検が終わったら読み直す
  const wasRunning = useRef(false);
  useEffect(() => {
    if (p.progress?.status === 'running') wasRunning.current = true;
    else if (wasRunning.current) {
      wasRunning.current = false;
      void load();
    }
  }, [p.progress]);

  const model = view?.model ?? { screens: [] };
  const local = view?.local;
  const shots = view?.shots ?? {};
  /** 現在地の画面: ブラウザのパスと同じ path の画面。同じ path に複数あれば、普通の画面・開始画面を優先 */
  const nowId = useMemo(() => {
    if (!p.now) return null;
    const cands = model.screens.filter((s) => screenPathKey(s.path) === p.now && allows(s.accounts, account));
    const rank = (s: ModelScreen) => (s.start ? 0 : kindOf(s) === 'page' ? 1 : 2);
    return [...cands].sort((a, b) => rank(a) - rank(b))[0]?.id ?? null;
  }, [model, p.now, account]);
  /** 今日見た画面の数（遷移図の画面のうち） */
  const seenCount = useMemo(() => (p.seen ? model.screens.filter((s) => p.seen!.has(screenPathKey(s.path))).length : 0), [model, p.seen]);
  const order = useMemo(
    () => [...model.screens].sort((a, b) => (view?.depths[a.id] ?? 99) - (view?.depths[b.id] ?? 99) || a.id.localeCompare(b.id)),
    [view],
  );
  const byId = useMemo(() => new Map(order.map((s) => [s.id, s])), [order]);
  const start = order.find((s) => s.start);

  // 配置: 深さごとの帯。帯の中はつながる相手の近くに並べ（重心で並べてから、入れ替えで交差を減らす）、段数は枠の縦横比に合わせる
  const links = useMemo(() => {
    const out: Array<{ from: string; to: string }> = [];
    for (const sc of model.screens) for (const h of sc.hands) if (h.to && h.to !== sc.id && byId.has(h.to)) out.push({ from: sc.id, to: h.to });
    return out;
  }, [model, byId]);
  const roughBands = useMemo(
    () =>
      orderByDepth(
        order.map((sc) => sc.id),
        (id) => Math.min(view?.depths[id] ?? 99, 9),
        links,
      ),
    [order, view, links],
  );
  // 図を読み込んだときに段数を選ぶ。欄の開閉や窓の伸縮で箱を並べ直さない。
  const [rows, setRows] = useState(5);
  const placedBands = useRef<string[][] | null>(null);
  useEffect(() => {
    if (cam === null && sel === null && box.w > 0 && box.h > 0 && placedBands.current !== roughBands) {
      placedBands.current = roughBands;
      setRows(bestRows(roughBands, box, SPEC));
    }
  }, [roughBands, box, cam === null, sel === null]);
  const bands = useMemo(() => refineBands(roughBands, rows, links, SPEC), [roughBands, rows, links]);
  const baseLayout = useMemo(() => savedLayout(bands, rows, view?.layout ?? {}, SPEC), [bands, rows, view]);
  const layout = useMemo(() => (dragPos ? { ...baseLayout, pos: new Map([...baseLayout.pos, ...dragPos]) } : baseLayout), [baseLayout, dragPos]);
  const arranged = Object.keys(view?.layout ?? {}).length > 0;
  const fit = useMemo(() => fitCamera(box, { w: layout.width, h: layout.height }), [box, layout]);
  const camera = cam ?? fit;
  const camRef = useRef(camera);
  camRef.current = camera;
  const zoomBy = (f: number) => setCam(zoomAt(camera, box.w / 2, box.h / 2, camera.k * f));
  // ホイール: React の onWheel は passive で既定の動き（ページのスクロール・拡大）を止められないので直に付ける
  useEffect(() => {
    const el = graphRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setCam(wheelCamera(camRef.current, e, e.clientX - r.left, e.clientY - r.top));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [view]);
  // ドラッグで動かす。箱の上から始めても動かせる（少し動いたら箱を押したことにしない）。Shift + ドラッグは囲んだ画面を選ぶ
  // 箱の上で押したら箱を動かす（選んだ箱が複数なら一緒に）。箱の右の点からは線を引く。背景は図を動かす
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as Element;
    const from = e.button === 0 ? target.closest<HTMLElement>('[data-connect]')?.dataset.connect : undefined;
    const nodeId = e.button === 0 && !e.shiftKey && !from ? target.closest<HTMLElement>('.mp-node')?.dataset.id : undefined;
    const nodes = nodeId ? grabbed(picks, nodeId, layout.pos) : undefined;
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, c: camera, moved: false, ...(e.button === 0 && e.shiftKey ? { base: picks } : {}), ...(nodes ? { nodes } : {}), ...(from ? { from } : {}) };
  };
  /** 枠の上の点 → 図の座標 */
  const toWorld = (el: Element, clientX: number, clientY: number, c: Camera) => {
    const g = el.getBoundingClientRect();
    return { x: (clientX - g.left - c.x) / c.k, y: (clientY - g.top - c.y) / c.k };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      if (!d.base && !d.nodes && !d.from) setPanning(true);
      // 動かしている間に全体を合わせ直さない（箱が動くたびに倍率が変わらないように）
      if (cam === null) setCam(d.c);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (d.from) {
      const at = toWorld(e.currentTarget, e.clientX, e.clientY, d.c);
      const over = boxAt(layout.pos, { w: CARD_W, h: CARD_H }, at, order.map((x) => x.id));
      setWire({ from: d.from, ...at, over: over === d.from ? null : over });
      return;
    }
    if (d.nodes) {
      setDragPos(moveGrabbed(d.nodes, dx, dy, d.c.k));
      return;
    }
    if (d.base) {
      const g = e.currentTarget.getBoundingClientRect();
      const r = rectOf(d.sx - g.left, d.sy - g.top, e.clientX - g.left, e.clientY - g.top);
      setMarquee(r);
      // 枠の座標 → 図の座標にして、掛かった箱を囲む前の選択に足す
      const world = { x: (r.x - d.c.x) / d.c.k, y: (r.y - d.c.y) / d.c.k, w: r.w / d.c.k, h: r.h / d.c.k };
      const hit = idsInRect(layout.pos, { w: CARD_W, h: CARD_H }, world);
      setPicks(addPicks(d.base, hit.map((id) => ({ kind: 'screen' as const, id, title: byId.get(id)?.title ?? id }))));
      return;
    }
    setCam({ ...d.c, x: d.c.x + dx, y: d.c.y + dy });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setPanning(false);
    setMarquee(null);
    if (d.from) {
      const to = wire?.over;
      setWire(null);
      if (d.moved && to) void connect(d.from, to);
    }
    if (d.nodes && d.moved && dragPos) {
      const next = Object.fromEntries(layout.pos);
      void edit(() => window.echo.setMapLayout(next)).finally(() => setDragPos(null));
    } else if (d.nodes) setDragPos(null);
    // 動かしたあとの click（箱を押した・空きを押して閉じた）を無かったことにする
    if (d.moved) {
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    }
  };

  // テストの道の重ね描き。選んだテストの道（薄い）と指しているテストの道（濃い・順番・落ちた所）
  const overlay = useMemo(() => {
    const selScreens = new Set(p.routes.selected.flatMap((r) => r.screens));
    const selHands = new Set(p.routes.selected.flatMap((r) => r.hands));
    const f = p.routes.focus?.route ?? null;
    const order = new Map((f?.screens ?? []).map((id, i) => [id, i + 1]));
    return {
      focusing: p.routes.focus !== null,
      selScreens,
      selHands,
      focusHands: new Set(f?.hands ?? []),
      order,
      failHands: new Set(f?.failedHands ?? []),
      failScreens: new Set(f?.failedScreens ?? []),
    };
  }, [p.routes]);

  // 線。同じ 2 箱の間の線は 1 本にまとめる（全部が古ければ古い線）。別の画面へ行く操作も点線で描く（テストの道がつながって見える）
  const edges = useMemo(() => {
    const m = new Map<string, Edge>();
    for (const s of model.screens) {
      for (const h of s.hands) {
        if (!h.to || h.to === s.id || !byId.has(h.to)) continue;
        const k = `${s.id}>${h.to}`;
        const hit = m.get(k);
        if (hit) {
          hit.hands.push(h);
          hit.stale = hit.stale && !!h.stale;
          hit.op = hit.op && h.kind !== 'move';
        } else m.set(k, { from: s.id, to: h.to, hands: [h], stale: !!h.stale, op: h.kind !== 'move' });
      }
    }
    return [...m.values()];
  }, [model, byId]);
  /** 移動の線だけ（行ける先・来る元・写しの枠） */
  const moves = useMemo(
    () => edges.map((e) => ({ ...e, hands: e.hands.filter((h) => h.kind === 'move') })).filter((e) => e.hands.length > 0),
    [edges],
  );

  /** 開始画面からの行き方（通れる移動だけ）。無ければ null */
  const routeOf = (to: string): Array<{ from: ModelScreen; hand: ModelHand }> | null => {
    if (!start) return null;
    if (start.id === to) return [];
    const prev = new Map<string, { from: ModelScreen; hand: ModelHand }>();
    const seen = new Set([start.id]);
    const queue = [start.id];
    while (queue.length) {
      const at = queue.shift()!;
      const s = byId.get(at);
      if (!s || !allows(s.accounts, account)) continue;
      for (const h of s.hands) {
        if (h.kind !== 'move' || h.stale || !h.to || seen.has(h.to) || !allows(h.accounts, account)) continue;
        seen.add(h.to);
        prev.set(h.to, { from: s, hand: h });
        if (h.to === to) {
          const out: Array<{ from: ModelScreen; hand: ModelHand }> = [];
          for (let cur = to; cur !== start.id; ) {
            const step = prev.get(cur)!;
            out.unshift(step);
            cur = step.from.id;
          }
          return out;
        }
        queue.push(h.to);
      }
    }
    return null;
  };

  /** 手の id → その手がある画面 */
  const handScreen = useMemo(() => new Map(model.screens.flatMap((sc) => sc.hands.map((h) => [h.id, sc.id] as const))), [model]);
  const screenOf = (x: MapPick) => (x.kind === 'screen' ? x.id : handScreen.get(x.id));
  const clear = () => {
    setSel(null);
    setFocusedHand(null);
    setPicks([]);
  };
  /** 押した。⌘/Ctrl・Shift なら足す・外す。外したら詳しい情報は残っている最後のものの画面にする */
  const pick = (x: MapPick, e?: Mods) => {
    const add = !!e && (e.metaKey || e.ctrlKey || e.shiftKey);
    const next = togglePick(picks, x, add);
    setPicks(next);
    if (next.some((y) => pickKey(y) === pickKey(x))) {
      const sc = screenOf(x);
      if (sc) showScreen(sc, x.kind === 'op' ? x.id : undefined);
    } else {
      const last = next[next.length - 1];
      setSel(last ? (screenOf(last) ?? null) : null);
      setFocusedHand(last?.kind === 'op' ? last.id : null);
    }
  };
  const select = (id: string, e?: Mods) => pick({ kind: 'screen', id, title: byId.get(id)?.title ?? id }, e);
  const pickOp = (h: ModelHand, e?: Mods) => pick({ kind: 'op', id: h.id, title: h.title }, e);
  /** Mac の Ctrl + クリックは右クリックになって click が来ないので、こちらで足す・外す */
  const ctrlPick = (f: (e: React.MouseEvent) => void) => (e: React.MouseEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    f(e);
  };
  const pickedScreens = new Set(picks.filter((x) => x.kind === 'screen').map((x) => x.id));
  const pickedOps = new Set(picks.filter((x) => x.kind === 'op').map((x) => x.id));
  /** 箱を選んで、詳しい情報の分を除いた枠の中に見えるようにする */
  const showScreen = (id: string, handId?: string) => {
    setSel(id);
    setFocusedHand(handId ?? null);
    setRevealRequest((n) => n + 1);
  };

  // 欄が開いて図の枠が縮んだあとに、選んだ箱を見える位置へ動かす。
  useEffect(() => {
    const ps = sel ? layout.pos.get(sel) : undefined;
    if (!ps || cam === null) return;
    const next = revealRect(camera, box, { ...ps, w: CARD_W, h: CARD_H });
    if (next !== camera) setCam(next);
  }, [sel, box, layout, revealRequest]);

  const vp = local?.explored?.viewport ?? { width: 1280, height: 720 };
  // 写しはページ全体（縦長）。幅はビューポート、高さは写しの縦横比から出す（古い写しは見えている範囲だけ）
  const shotHeight = (id: string) => (shotRatio[id] ? vp.width * shotRatio[id] : vp.height);
  const onShotLoad = (id: string) => (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (!img.naturalWidth) return;
    const r = img.naturalHeight / img.naturalWidth;
    setShotRatio((m) => (m[id] === r ? m : { ...m, [id]: r }));
  };
  // 写しの外にある要素（古い写しで下の方にあったもの）は描かない
  const onShot = (id: string, b: { y: number }) => b.y < shotHeight(id);
  const pct = (id: string, b: { x: number; y: number; w: number; h: number }) => {
    const h = shotHeight(id);
    return {
      left: `${(b.x / vp.width) * 100}%`,
      top: `${(b.y / h) * 100}%`,
      width: `${(b.w / vp.width) * 100}%`,
      height: `${(b.h / h) * 100}%`,
    };
  };

  const s = sel ? byId.get(sel) : undefined;
  const selectedInsights = s ? insightsOf(s).filter(({ hand }) => !focusedHand || hand?.id === focusedHand) : [];
  const lit = sel ?? hover;
  const outs = s ? moves.filter((e) => e.from === s.id) : [];
  const ins = s ? moves.filter((e) => e.to === s.id) : [];
  const ops = s ? s.hands.filter((h) => h.kind === 'op') : [];
  const moveHands = s ? s.hands.filter((h) => h.kind === 'move') : [];
  const route = s ? routeOf(s.id) : null;
  const exploring = p.progress?.status === 'running';
  const stats = useMemo(() => {
    let moves = 0;
    let opsN = 0;
    let stale = 0;
    for (const sc of model.screens)
      for (const h of sc.hands) {
        if (h.stale) stale++;
        else if (h.kind === 'move') moves++;
        else opsN++;
      }
    return { moves, ops: opsN, stale };
  }, [model]);
  const storage = s ? local?.screens[s.id]?.storage : undefined;
  // 左の一覧（画面は図の並び順、操作は画面の並び順）
  const q = listQuery.trim().toLowerCase();
  const hit = (...texts: Array<string | undefined>) => !q || texts.some((t) => t?.toLowerCase().includes(q));
  const listScreens = useMemo(() => bands.flat().map((id) => byId.get(id)!).filter(Boolean), [bands, byId]);
  const listOps = useMemo(
    () => listScreens.flatMap((sc) => sc.hands.filter((h) => h.kind === 'op').map((h) => ({ screen: sc, hand: h }))),
    [listScreens],
  );

  const explore = () => {
    p.onDismissError();
    p.onDismissNotice();
    void window.echo.mapExplore(account).catch((e: unknown) => p.onError(e instanceof Error ? e.message : String(e)));
  };
  const originText = (o: ModelScreen['origin'] | ModelHand['origin']) =>
    o?.by === 'job' ? t('仕事で発見') : o?.by === 'import' ? t('操作から移した') : o?.by === 'human' ? t('人が書いた') : '';

  return (
    <section className="mappanel" aria-label={t('遷移図')}>
      <header className="mp-top">
        {view && model.screens.length > 0 && (
          <button className={`mp-listbtn ${listOpen ? 'on' : ''}`} title={t('一覧')} aria-label={t('一覧')} aria-pressed={listOpen} onClick={toggleList}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
        )}
        <h2>{t('遷移図')}</h2>
        {p.routes.focus ? (
          <span className="mp-focus">{p.routes.focus.title}{p.routes.focus.route ? '' : t(' · 遷移図の上の道がありません')}</span>
        ) : view ? (
          <span className="mp-meta">
            {t('画面 {screens} · 移動 {moves} · 操作 {ops}', { screens: model.screens.length, moves: stats.moves, ops: stats.ops })}
            {stats.stale ? t(' · 古い手 {n}', { n: stats.stale }) : ''}
            {local?.explored
              ? t(' · {at} に探検（{s} 秒{partial}）', { at: new Date(local.explored.at).toLocaleString(locale()), s: Math.round(local.explored.durationMs / 1000), partial: local.explored.partial ? t('・上限で途中まで') : '' })
              : t(' · このアカウントではまだ探検していません')}
            {seenCount > 0 ? t(' · 今日見た {seen} / {total}', { seen: seenCount, total: model.screens.length }) : ''}
          </span>
        ) : (
          <span className="mp-meta">{view === undefined ? t('読み込んでいます…') : t('まだ遷移図がありません')}</span>
        )}
        {p.accounts.length > 1 && (
          <label className="mp-acc">
            {t('誰として')}
            <select value={account} onChange={(e) => setAccount(e.target.value)}>
              {p.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="mp-space" />
        {exploring && p.progress && (
          <span className="mp-meta">
            <ExploreUsage usage={usageOf(p.progress)} />
          </span>
        )}
        <span className="mp-legend">
          <i className="page" />{t('画面')} <i className="menu" />{t('メニュー')} <i className="dialog" />{t('ダイアログ')}
        </span>
        {view && (
          <button disabled={p.busy} onClick={() => void addScreenNow()}>
            {t('画面を足す')}
          </button>
        )}
        {arranged && (
          <button title={t('人が並べた位置を消して、自動の並べ方に戻す')} onClick={() => void edit(() => window.echo.setMapLayout({})).then(() => setCam(null))}>
            {t('自動で並べる')}
          </button>
        )}
        {exploring ? (
          <button onClick={() => void window.echo.mapCancel()}>{t('探検を止める')}</button>
        ) : (
          <button onClick={explore}>{local?.explored ? t('探検し直す') : t('探検する')}</button>
        )}
        {view && model.screens.length > 0 && (
          <span className="mp-zoom">
            <button title={t('縮小')} aria-label={t('縮小')} onClick={() => zoomBy(1 / 1.25)}>
              −
            </button>
            <button title={t('全体を表示')} aria-label={t('全体を表示')} className={cam === null ? 'on' : ''} onClick={() => setCam(null)}>
              {Math.round(camera.k * 100)}%
            </button>
            <button title={t('拡大')} aria-label={t('拡大')} onClick={() => zoomBy(1.25)}>
              {t('＋')}
            </button>
          </span>
        )}
      </header>
      {view && view.problems.length > 0 && (
        <div className="mp-problems" role="alert">
          {t('遷移図に直すところがあります:')} {view.problems.slice(0, 3).join(' / ')}
          {view.problems.length > 3 ? t(' …ほか {n}', { n: view.problems.length - 3 }) : ''}
        </div>
      )}

      {!view || model.screens.length === 0 ? (
        <div className="mp-empty">
          {view === undefined ? null : exploring ? (
            <p>{t('探検しています…')}</p>
          ) : (
            <>
              <p>{t('遷移図はまだありません')}</p>
              <button className="primary" onClick={explore}>
                {t('探検する')}
              </button>

            </>
          )}
        </div>
      ) : (
        <div className={`mp-body ${listOpen ? 'has-list' : ''} ${s ? 'has-detail' : ''}`}>
          {listOpen && (
            <nav className="mp-side" aria-label={t('画面と操作の一覧')}>
              <div className="mp-tabs">
                <button className={listTab === 'screens' ? 'on' : ''} onClick={() => setListTab('screens')}>
                  {t('画面 {n}', { n: model.screens.length })}
                </button>
                <button className={listTab === 'ops' ? 'on' : ''} onClick={() => setListTab('ops')}>
                  {t('操作 {n}', { n: listOps.length })}
                </button>
              </div>
              <input
                className="mp-side-q"
                type="search"
                placeholder={t('絞り込む')}
                aria-label={t('絞り込む')}
                value={listQuery}
                onChange={(e) => setListQuery(e.target.value)}
              />
              <ul className="mp-side-list">
                {listTab === 'screens'
                  ? listScreens
                      .filter((sc) => hit(sc.title, sc.id, sc.path))
                      .map((sc) => (
                        <li key={sc.id}>
                          <button
                            className={`${pickedScreens.has(sc.id) ? 'on' : ''} ${hover === sc.id ? 'hl' : ''}`}
                            onClick={(e) => select(sc.id, e)}
                            onContextMenu={ctrlPick((e) => select(sc.id, e))}
                            onMouseEnter={() => setHover(sc.id)}
                            onMouseLeave={() => setHover((h) => (h === sc.id ? null : h))}
                          >
                            <i className={`mp-dot ${kindOf(sc)}`} />
                            <span className="mp-side-t">{sc.title}</span>
                            {sc.start && <span className="mp-side-s">{t('開始')}</span>}
                          </button>
                        </li>
                      ))
                  : listOps
                      .filter(({ screen, hand }) => hit(hand.title, screen.title, hand.id))
                      .map(({ screen, hand }) => {
                        const last = p.latestOf(hand.id);
                        return (
                          <li key={hand.id}>
                            <button
                              className={`${pickedOps.has(hand.id) ? 'on' : ''} ${hand.stale ? 'stale' : ''}`}
                              onClick={(e) => pickOp(hand, e)}
                              onContextMenu={ctrlPick((e) => pickOp(hand, e))}
                              onMouseEnter={() => setHover(screen.id)}
                              onMouseLeave={() => setHover((h) => (h === screen.id ? null : h))}
                            >
                              <i className={`mp-dot ${last ? (last.status === 'passed' ? 'ok' : 'ng') : 'none'}`} />
                              <span className="mp-side-t">
                                {hand.title}
                                <small>{screen.title}</small>
                              </span>
                            </button>
                          </li>
                        );
                      })}
              </ul>
            </nav>
          )}
          <div className="mp-map-area">
          <div
            className={`mp-graph ${panning ? 'panning' : ''}`}
            ref={graphRef}
            style={{ backgroundPosition: `${camera.x}px ${camera.y}px`, backgroundSize: `${24 * camera.k}px ${24 * camera.k}px` }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onClick={(e) => !e.shiftKey && !(e.target as Element).closest('.mp-node, .mp-connect') && clear()}
            onDoubleClick={(e) => !(e.target as Element).closest('.mp-node') && setCam(null)}
          >
            <div
              className={`mp-canvas ${camera.k < FAR ? 'far' : ''}`}
              style={{ width: layout.width, height: layout.height, transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.k})` }}
            >
              <svg className="mp-edges" width={layout.width} height={layout.height} aria-hidden="true">
                <defs>
                  {/* 線と矢印は倍率によらず画面の上で同じ太さ・大きさに描く（引いて見ても消えない） */}
                  <marker
                    id="mp-arr"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerUnits="userSpaceOnUse"
                    markerWidth={8 / camera.k}
                    markerHeight={8 / camera.k}
                    orient="auto-start-reverse"
                  >
                    <path d="M0 0L10 5L0 10z" fill="context-stroke" />
                  </marker>
                </defs>
                {edges.map((e) => {
                  const a = layout.pos.get(e.from);
                  const b = layout.pos.get(e.to);
                  if (!a || !b) return null;
                  const { back, x1, y1, x2, y2 } = edgeEnds(a, b, SPEC);
                  const d = back
                    ? `M${x1} ${y1} C ${x1} ${y1 - 40}, ${x2} ${y2 - 40}, ${x2} ${y2}`
                    : `M${x1} ${y1} C ${x1 + GAP_X / 2} ${y1}, ${x2 - GAP_X / 2} ${y2}, ${x2} ${y2}`;
                  // 選んだ箱（無ければ指している箱）につながる線を目立たせる
                  const on = lit !== null && (e.from === lit || e.to === lit);
                  const inFocus = e.hands.some((h) => overlay.focusHands.has(h.id));
                  const inSel = e.hands.some((h) => overlay.selHands.has(h.id));
                  const failed = e.hands.some((h) => overlay.failHands.has(h.id));
                  const routeCls = failed ? 'fail' : inFocus ? 'focus' : overlay.focusing ? 'dim' : inSel ? 'route' : '';
                  return (
                    <g key={`${e.from}>${e.to}`}>
                      <path
                        d={d}
                        className={`mp-edge ${on ? 'on' : lit ? 'dim' : ''} ${routeCls} ${e.stale ? 'stale' : ''} ${e.op ? 'op' : ''}`}
                        vectorEffect="non-scaling-stroke"
                        markerEnd="url(#mp-arr)"
                      />
                    </g>
                  );
                })}
                {wire &&
                  (() => {
                    const a = layout.pos.get(wire.from);
                    if (!a) return null;
                    const b = wire.over ? layout.pos.get(wire.over) : undefined;
                    const x2 = b ? b.x : wire.x;
                    const y2 = b ? b.y + CARD_H / 2 : wire.y;
                    return <path d={`M${a.x + CARD_W} ${a.y + CARD_H / 2} L${x2} ${y2}`} className="mp-edge mp-wire" vectorEffect="non-scaling-stroke" markerEnd="url(#mp-arr)" />;
                  })()}
              </svg>
              {order.map((st) => {
                const ps = layout.pos.get(st.id)!;
                const k = kindOf(st);
                const controls = st.controls ?? [];
                const nameless = controls.filter((c) => !c.name).length;
                const nOps = st.hands.filter((h) => h.kind === 'op' && !h.stale).length;
                const shot = shots[st.id];
                const step = overlay.order.get(st.id);
                const routeCls = overlay.failScreens.has(st.id)
                  ? 'fail'
                  : step !== undefined
                    ? 'focus'
                    : overlay.focusing
                      ? 'dim'
                      : overlay.selScreens.has(st.id)
                        ? 'route'
                        : '';
                const opInFocus = st.hands.some((h) => h.kind === 'op' && (overlay.focusHands.has(h.id) || pickedOps.has(h.id)));
                const notes = insightsOf(st);
                const danger = notes.some((n) => n.insight.kind === 'danger');
                const isNow = nowId === st.id;
                const isSeen = p.seen?.has(screenPathKey(st.path)) ?? false;
                return (
                  <button
                    key={st.id}
                    className={`mp-node kind-${k} ${sel === st.id || pickedScreens.has(st.id) ? 'sel' : ''} ${hover === st.id || wire?.over === st.id ? 'hl' : ''} ${allows(st.accounts, account) ? '' : 'off'} ${routeCls} ${isNow ? 'now' : ''} ${isSeen ? 'seen' : ''}`}
                    style={{ left: ps.x, top: ps.y, width: CARD_W, height: CARD_H }}
                    onClick={(e) => select(st.id, e)}
                    onContextMenu={ctrlPick((e) => select(st.id, e))}
                    onMouseEnter={() => setHover(st.id)}
                    onMouseLeave={() => setHover((h) => (h === st.id ? null : h))}
                    aria-label={`${st.id} ${st.title}`}
                    data-id={st.id}
                  >
                    {shot ? <img className="mp-thumb" alt="" src={`data:image/jpeg;base64,${shot}`} /> : <div className="mp-thumb" />}
                    {isNow && <span className="mp-now" title={t('ブラウザがいま開いている画面')} />}
                    {step !== undefined ? (
                      <span className="mp-step">{step}</span>
                    ) : (
                      st.start && <span className="mp-start">{t('開始画面')}</span>
                    )}
                    {nOps > 0 && (
                      <span className={`mp-ops ${opInFocus ? 'on' : ''}`} title={t('ここでできる操作')}>
                        {t('操作 {n}', { n: nOps })}
                      </span>
                    )}
                    {notes.length > 0 && (
                      <span className={`mp-notes ${danger ? 'danger' : ''} ${nOps > 0 ? 'below' : ''}`} title={notes.map((n) => n.insight.title).join('\n')}>
                        {t('気づき {n}', { n: notes.length })}
                      </span>
                    )}
                    <span className="mp-cap">
                      <span className="mp-ttl">{st.title}</span>
                      <span className="mp-ttl-short">{shortTitle(st.title)}</span>
                      <span className="mp-row">
                        <span className={`mp-kind ${k}`}>{KIND[k]}</span>
                        <span>{st.id}</span>
                        <span>{t('· 要素 {n}', { n: controls.length })}</span>
                        {nameless > 0 && <span title={t('名前の無いボタン')}>{t('· 名前なし {n}', { n: nameless })}</span>}
                      </span>
                    </span>
                  </button>
                );
              })}
              {/* 線を引く点。選んだ箱と指している箱の右に出し、行き先の箱までドラッグする */}
              {[...new Set([sel, hover, wire?.from].filter((id): id is string => !!id))].map((id) => {
                const ps = layout.pos.get(id);
                if (!ps) return null;
                const size = Math.min(14 / camera.k, 40);
                return (
                  <span
                    key={`connect-${id}`}
                    className="mp-connect"
                    data-connect={id}
                    title={t('ドラッグして行き先の画面へ線を引く')}
                    style={{ left: ps.x + CARD_W - size / 2, top: ps.y + CARD_H / 2 - size / 2, width: size, height: size }}
                    onMouseEnter={() => setHover(id)}
                    onMouseLeave={() => setHover((h) => (h === id ? null : h))}
                  />
                );
              })}
              {/* 選んだ（指した）箱から出ていく線の名前は、行き先の箱の上端に札で載せる（線の上に置くと集まった線の名前が重なる） */}
              {lit &&
                edges
                  .filter((e) => e.from === lit)
                  .map((e) => {
                    const b = layout.pos.get(e.to);
                    if (!b) return null;
                    const insightCount = e.hands.reduce((count, hand) => count + (hand.insights?.length ?? 0), 0);
                    return (
                      <button
                        key={`${e.from}>${e.to}`}
                        className="mp-hand-tag"
                        style={{ left: b.x, top: b.y, width: CARD_W, fontSize: Math.min(11 / camera.k, 24) }}
                        onPointerDown={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          select(e.from);
                          setFocusedHand(e.hands[0].id);
                        }}
                      >
                        <span title={e.hands.map((h) => h.title).join('\n')}>
                          {shortHand(e.hands[0].title)}
                          {e.hands.length > 1 ? ` ×${e.hands.length}` : ''}
                          {e.stale ? t('（古い）') : ''}
                        </span>
                        {insightCount > 0 && <span className="mp-hand-insights">{t('気づき {n}', { n: insightCount })}</span>}
                      </button>
                    );
                  })}
            </div>
            {marquee && <div className="mp-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
          </div>
          <div className="mp-overview">
            <MapMinimap layout={layout} spec={SPEC} box={box} camera={camera}
              selected={new Set(picks.map((x) => screenOf(x)).filter((id): id is string => !!id))}
              active={sel} onMove={setCam} onFit={() => setCam(null)} />
          </div>
          </div>

          {s && (
          <aside className="mp-detail" aria-label={s.title}>
              <>
                <div>
                  <button className="drawer-close mp-detail-close" title={t('閉じる (Esc)')} onClick={clear}>
                    ✕
                  </button>
                  <div className="mp-row">
                    <span className={`mp-kind ${kindOf(s)}`}>{KIND[kindOf(s)]}</span>
                    <span className="mp-path">
                      {s.id} · {s.path}
                    </span>
                    {originText(s.origin) && <span className="mp-chip">{originText(s.origin)}</span>}
                    {s.accounts && s.accounts.length > 0 && <span className="mp-chip">{t('{accounts} が届く', { accounts: s.accounts.join(t('・')) })}</span>}
                  </div>
                  <h3>
                    <input
                      className="mp-title-edit"
                      key={s.id + s.title}
                      defaultValue={s.title}
                      aria-label={t('画面の名前')}
                      autoFocus={fresh === s.id}
                      onFocus={(e) => {
                        if (fresh === s.id) {
                          e.target.select();
                          setFresh(null);
                        }
                      }}
                      onBlur={(e) => commitText(e.target, s.title, (title) => window.echo.updateScreen(s.id, { title }))}
                      onKeyDown={textKeys(s.title)}
                    />
                  </h3>
                  <div className="mp-screen-edit">
                    <label>
                      {t('パス')}
                      <input
                        key={s.id + s.path}
                        defaultValue={s.path}
                        aria-label={t('画面のパス')}
                        onBlur={(e) => commitText(e.target, s.path, (path) => window.echo.updateScreen(s.id, { path }))}
                        onKeyDown={textKeys(s.path)}
                      />
                    </label>
                    <select aria-label={t('画面の種類')} value={kindOf(s)} onChange={(e) => void edit(() => window.echo.updateScreen(s.id, { kind: e.target.value as Kind }))}>
                      {(Object.keys(KIND) as Kind[]).map((k) => (
                        <option key={k} value={k}>
                          {KIND[k]}
                        </option>
                      ))}
                    </select>
                    {!s.start && (
                      <button className="link" onClick={() => void edit(() => window.echo.updateScreen(s.id, { start: true }))}>
                        {t('開始画面にする')}
                      </button>
                    )}
                    {s.start && model.screens.length > 1 ? (
                      <button className="link mp-muted" onClick={() => p.onError(t('開始画面は消せません。先に別の画面を開始画面にしてください'))}>
                        {t('画面を消す')}
                      </button>
                    ) : confirmRemove === s.id ? (
                      <button className="link ng" onClick={() => void removeScreenNow(s.id)}>
                        {t('本当に消す')}
                      </button>
                    ) : (
                      <button className="link" title={t('この画面を遷移図から消す（来る移動も消える）')} onClick={() => setConfirmRemove(s.id)}>
                        {t('画面を消す')}
                      </button>
                    )}
                  </div>
                  {p.onOpenInBrowser && (
                    <div className="mp-detail-actions">
                      <button className="primary" disabled={p.busy} onClick={() => p.onOpenInBrowser?.({ id: s.id, path: s.path, title: s.title }, account)}>
                        {nowId === s.id ? t('ブラウザへ') : t('ブラウザで開く')}
                      </button>
                      {p.seen?.has(screenPathKey(s.path)) && <span className="mp-chip">{t('今日見た')}</span>}
                    </div>
                  )}
                </div>

                {shots[s.id] && (
                  <div className="mp-shotwrap">
                    <div className="mp-shotpage">
                    <img className="mp-shot" alt={t('{title} の写し', { title: s.title })} src={`data:image/jpeg;base64,${shots[s.id]}`} onLoad={onShotLoad(s.id)} />
                    {outs.flatMap((e) =>
                      e.hands.map((h) => {
                        const box = local?.hands[h.id]?.box;
                        return box && onShot(s.id, box) ? (
                          <button
                            key={h.id}
                            className={`mp-mark ${hover === e.to ? 'on' : ''}`}
                            style={pct(s.id, box)}
                            title={`${h.title} → ${e.to}`}
                            onMouseEnter={() => setHover(e.to)}
                            onMouseLeave={() => setHover(null)}
                            onClick={() => select(e.to)}
                          >
                            <span className="mp-tag">→ {byId.get(e.to)?.title ?? e.to}</span>
                          </button>
                        ) : null;
                      }),
                    )}
                    </div>
                  </div>
                )}
                <div className="mp-sec">
                  <h4>
                    {t('セキュリティ')}
                    <small>
                      {(() => {
                        const n = insightsOf(s).filter(({ insight }) => insight.kind === 'security').length;
                        if (view?.securityUnread?.includes(s.id)) return t('この PC の記録を読めません');
                        return n > 0 ? t('この PC で {n} 件', { n }) : view?.securityChecked?.includes(s.id) ? t('この PC では気になる点なし') : t('この PC では未確認');
                      })()}
                    </small>
                  </h4>
                </div>
                {(insightsOf(s).length > 0 || focusedHand) && (
                  <div className="mp-sec">
                    <h4>
                      {t('気づき')}<small>{t('{n} 件', { n: selectedInsights.length })}</small>
                    </h4>
                    <select aria-label={t('気づきの付け先')} value={focusedHand ?? ''} onChange={(event) => setFocusedHand(event.target.value || null)}>
                      <option value="">{t('画面とすべての手')}</option>
                      {s.hands.map((hand) => <option key={hand.id} value={hand.id}>{t('{title}（{n} 件）', { title: hand.title, n: hand.insights?.length ?? 0 })}</option>)}
                    </select>
                    {selectedInsights.length === 0 && <p className="mp-empty-line">{t('この手の気づきはありません')}</p>}
                    <ul className="mp-insights">
                      {selectedInsights.map(({ insight: i, hand }) => (
                        <li key={i.id} className={`kind-${i.kind} ${i.status !== 'active' ? 'pending' : ''}`}>
                          <div className="mp-insight-head">
                            <span className={`mp-insight-kind kind-${i.kind}`}>{INSIGHT_KIND[i.kind]}</span>
                            {i.status === 'unconfirmed' && <span className="mp-opens">{t('未確認')}</span>}
                            {i.status === 'stale' && <span className="mp-opens">{t('要確認')}</span>}
                            <span className="mp-insight-title">{i.title}</span>
                          </div>
                          {(hand || i.target || i.account) && (
                            <div className="mp-insight-on">
                              {hand && <span className="mp-chip">{t('手 {title}', { title: hand.title })}</span>}
                              {i.target && <span className="mp-chip">{ctrlText(i.target)}</span>}
                              {i.account && <span className="mp-chip">{p.accounts.find((a) => a.id === i.account)?.label ?? i.account}</span>}
                            </div>
                          )}
                          {i.body && <p className="mp-insight-body">{i.body}</p>}
                          <span className="mp-acts">
                            {i.status !== 'active' && (
                              <button className="link" disabled={p.busy} onClick={() => void insightAct(i.id, 'confirm')}>
                                {t('確かめた')}
                              </button>
                            )}
                            {confirmRemove === i.id ? (
                              <button className="link ng" onClick={() => void insightAct(i.id, 'delete')}>
                                {t('本当に消す')}
                              </button>
                            ) : (
                              <button className="link" disabled={p.busy} onClick={() => setConfirmRemove(i.id)}>
                                {t('消す')}
                              </button>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mp-sec">
                  <h4>{t('行き方')}</h4>
                  <div className="mp-via">
                    {s.start ? (
                      <span className="mp-chip">{t('開始画面 {path}', { path: s.path })}</span>
                    ) : route === null ? (
                      <span className="mp-chip">{t('行き方がありません')}</span>
                    ) : (
                      route.map((r, i) => (
                        <button key={i} className="mp-chip" title={r.hand.id} onClick={() => select(r.from.id)}>
                          {r.from.title} → {r.hand.title}
                        </button>
                      ))
                    )}
                  </div>
                  {(() => {
                    const last = route?.[route.length - 1];
                    const box = last ? local?.hands[last.hand.id]?.box : undefined;
                    const fromShot = last ? shots[last.from.id] : undefined;
                    if (!last || !fromShot || !box || !onShot(last.from.id, box)) return null;
                    return (
                      <div className="mp-shotwrap">
                        <div className="mp-shotpage">
                          <img className="mp-shot" alt={t('{title} の写し', { title: last.from.title })} src={`data:image/jpeg;base64,${fromShot}`} onLoad={onShotLoad(last.from.id)} />
                          <button ref={pressedRef} className="mp-mark pressed" style={pct(last.from.id, box)} onClick={() => select(last.from.id)} title={last.hand.title}>
                            <span className="mp-tag">{t('ここを押した')}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div className="mp-sec">
                  <h4>
                    {t('ここでできる操作')}<small>{t('{n} 件', { n: ops.length })}</small>
                  </h4>
                  {ops.length === 0 && <span className="mp-empty-line">{t('まだありません。AI で作るか記録すると、ここに並びます')}</span>}
                  <ul className="mp-list">
                    {ops.map((h) => {
                      const last = p.latestOf(h.id);
                      return (
                        <li
                          key={h.id}
                          className={`${h.stale ? 'stale' : ''} ${pickedOps.has(h.id) ? 'picked' : ''}`}
                          onClick={(e) => {
                            // ⌘/Ctrl で押すと選ぶ（名前の欄やボタンは除く）
                            if ((e.metaKey || e.ctrlKey || e.shiftKey) && !(e.target as Element).closest('input, button')) pickOp(h, e);
                          }}
                          onContextMenu={ctrlPick((e) => !(e.target as Element).closest('input, button') && pickOp(h, e))}
                        >
                          <span className="mp-role">{h.id}</span>
                          <span className="mp-name">
                            <input
                              className="mp-title-edit"
                              key={h.id + h.title}
                              defaultValue={h.title}
                              title={t('名前（押して直す）')}
                              onBlur={(e) => {
                                const v = e.target.value.trim();
                                if (v && v !== h.title) void renameHand(h.id, v);
                                else e.target.value = h.title;
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                                if (e.key === 'Escape') {
                                  (e.target as HTMLInputElement).value = h.title;
                                  (e.target as HTMLInputElement).blur();
                                }
                              }}
                            />
                            <small>
                              {t('{n} 手', { n: h.steps.length })}{h.cleanup?.length ? t('・後始末 {n} 手', { n: h.cleanup.length }) : ''}
                              {h.makes ? t('・作る: {list}', { list: Object.keys(h.makes).join(t('・')) }) : ''}
                              {h.to && h.to !== s.id ? t('・→ {to}', { to: byId.get(h.to)?.title ?? h.to }) : ''}
                              {h.accounts ? t('・{v}', { v: h.accounts.map((a) => p.accounts.find((x) => x.id === a)?.label ?? a).join(t('・')) }) : ''}
                              {originText(h.origin) ? t('・{v}', { v: originText(h.origin) }) : ''}
                            </small>
                          </span>
                          {h.stale && <span className="mp-opens">{t('古い')}</span>}
                          {h.changes?.length ? <span className="mp-chip">{t('変える状態:')} {h.changes.join(t('・'))}</span> : null}
                          <span className="mp-acts">
                            <button className="link" disabled={p.busy} title={t('この操作を 1 件だけ走らせる')} onClick={() => p.onRun(h.id)}>
                              {t('実行')}
                            </button>
                            {last && (
                              <button
                                className={`link ${last.status === 'failed' ? 'ng' : 'ok'}`}
                                title={last.status === 'failed' ? t('最後の実行は失敗。結果を開いて直す') : t('最後の実行の結果')}
                                onClick={() => p.onResult(last.runId, h.id)}
                              >
                                {last.status === 'failed' ? t('✗ 直す') : t('✓ 結果')}
                              </button>
                            )}
                            {confirmRemove === h.id ? (
                              <button className="link ng" onClick={() => void removeHandNow(h.id)}>
                                {t('本当に消す')}
                              </button>
                            ) : (
                              <button className="link" disabled={p.busy} title={t('この操作を遷移図から消す（使っているテストは直すところになる）')} onClick={() => setConfirmRemove(h.id)}>
                                {t('消す')}
                              </button>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="mp-sec">
                  <h4>
                    {t('ここから行ける')}<small>{t('{n} 件', { n: moveHands.length })}</small>
                  </h4>
                  {moveHands.length === 0 && <span className="mp-empty-line">{t('なし')}</span>}
                  <ul className="mp-list mp-moves">
                    {moveHands.map((h) => {
                      const to = h.to ? byId.get(h.to) : undefined;
                      const via = viaOf(h, s.controls);
                      return (
                        <li key={h.id} className={`${h.stale ? 'stale' : ''} ${hover === h.to ? 'on' : ''}`} onMouseEnter={() => h.to && setHover(h.to)} onMouseLeave={() => setHover(null)}>
                          <span className="mp-role">{h.stale ? t('古い') : t('移動')}</span>
                          <span className="mp-name">
                            <input
                              className="mp-title-edit"
                              key={h.id + h.title}
                              defaultValue={h.title}
                              aria-label={t('移動の名前')}
                              onBlur={(e) => commitText(e.target, h.title, (title) => window.echo.updateHand(h.id, { title }))}
                              onKeyDown={textKeys(h.title)}
                            />
                            <span className="mp-move-edit">
                              <select aria-label={t('行き先')} value={h.to ?? ''} onChange={(e) => void edit(() => window.echo.updateMove(h.id, { to: e.target.value }))}>
                                {order
                                  .filter((x) => x.id !== s.id)
                                  .map((x) => (
                                    <option key={x.id} value={x.id}>
                                      {t('→ {title}', { title: x.title })}
                                    </option>
                                  ))}
                              </select>
                              <select
                                aria-label={t('押すもの')}
                                value={via}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (v === VIA_OTHER) return;
                                  const c = v === VIA_GOTO ? null : (s.controls ?? []).find((x) => controlKeyOf(x) === v);
                                  if (c === undefined) return;
                                  void edit(() => window.echo.updateMove(h.id, { control: c ? { role: c.role, name: c.name, ...(c.selector ? { selector: c.selector } : {}) } : null }));
                                }}
                              >
                                <option value={VIA_GOTO}>{t('URL を開く')}</option>
                                {via === VIA_OTHER && <option value={VIA_OTHER}>{t('記録した手順')}</option>}
                                {(s.controls ?? [])
                                  .filter((c, i, all) => (c.name || c.selector) && all.findIndex((x) => controlKeyOf(x) === controlKeyOf(c)) === i)
                                  .map((c) => (
                                    <option key={controlKeyOf(c)} value={controlKeyOf(c)}>
                                      {t('{control}を押す', { control: ctrlText(c) })}
                                    </option>
                                  ))}
                              </select>
                            </span>
                          </span>
                          <span className="mp-acts">
                            {to && (
                              <button className="link" title={t('行き先の画面を見る')} onClick={() => select(to.id)}>
                                {t('見る')}
                              </button>
                            )}
                            {confirmRemove === h.id ? (
                              <button className="link ng" onClick={() => void removeHandNow(h.id)}>
                                {t('本当に消す')}
                              </button>
                            ) : (
                              <button className="link" disabled={p.busy} title={t('この移動を遷移図から消す')} onClick={() => setConfirmRemove(h.id)}>
                                {t('消す')}
                              </button>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  {order.length > 1 && (
                    <select
                      className="mp-add-move"
                      aria-label={t('行き先を足す')}
                      value=""
                      onChange={(e) => e.target.value && void connect(s.id, e.target.value)}
                    >
                      <option value="">{t('＋ 行き先を足す')}</option>
                      {order
                        .filter((x) => x.id !== s.id)
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.title}
                          </option>
                        ))}
                    </select>
                  )}
                </div>
                {ins.length > 0 && (
                  <div className="mp-sec">
                    <h4>
                      {t('ここへ来る')}<small>{t('{n} 件', { n: ins.length })}</small>
                    </h4>
                    <div className="mp-via">
                      {ins.map((e) => (
                        <button key={e.from} className="mp-chip" onClick={() => select(e.from)}>
                          {byId.get(e.from)?.title ?? e.from} → {e.hands[0].title}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="mp-sec">
                  <h4>
                    {t('押せる要素')}<small>{(s.controls ?? []).length}</small>
                  </h4>
                  {(s.controls ?? []).some((c) => !c.name) && (
                    <div className="mp-finding">
                      <b>{t('名前の無いボタンが {n} 個', { n: (s.controls ?? []).filter((c) => !c.name).length })}</b>
                      {t('あります。アイコンだけで、読み上げでも AI の読み取りでも何のボタンか分かりません。aria-label を付けると、テストも人も助かります。')}
                    </div>
                  )}
                  <ul className="mp-list">
                    {(s.controls ?? []).map((c, i) => (
                      <li key={i}>
                        <span className="mp-role">{c.role}</span>
                        <span className="mp-name">
                          {c.name || t('（名前なし）')}
                          {!c.name && <code>{c.selector}</code>}
                        </span>
                        {c.opens && <span className="mp-opens">{t('開く')}</span>}
                      </li>
                    ))}
                  </ul>
                </div>

                {storage && (
                  <details key={`${account}:${s.id}`} className="mp-sec mp-dev-section">
                    <summary>{t('開発用の情報')}</summary>
                    <h4>{t('この画面を撮った時点・{account}', { account: p.accounts.find((a) => a.id === account)?.label ?? account })}</h4>
                    <div className="mp-tabs">
                      <button className={devTab === 'cookies' ? 'on' : ''} onClick={() => setDevTab('cookies')}>
                        {t('クッキー {n}', { n: storage.cookies.length })}
                      </button>
                      <button className={devTab === 'localStorage' ? 'on' : ''} onClick={() => setDevTab('localStorage')}>
                        localStorage {Object.keys(storage.localStorage).length}
                      </button>
                      <button className={devTab === 'sessionStorage' ? 'on' : ''} onClick={() => setDevTab('sessionStorage')}>
                        sessionStorage {Object.keys(storage.sessionStorage).length}
                      </button>
                    </div>
                    <table className="mp-dev">
                      <tbody>
                        {(devTab === 'cookies'
                          ? storage.cookies.map((c) => ({
                              k: c.name,
                              v: c.value,
                              extra: `${c.domain}${c.httpOnly ? ' · HttpOnly' : ''}${c.secure ? ' · Secure' : ''}${c.expires > 0 ? t(' · 〜{date}', { date: new Date(c.expires * 1000).toLocaleString(locale()) }) : t(' · セッション')}`,
                            }))
                          : Object.entries(storage[devTab]).map(([k, v]) => ({ k, v, extra: '' }))
                        ).map((r) => {
                          const key = `${devTab}:${r.k}`;
                          const shown = reveal.has(key);
                          return (
                            <tr key={key}>
                              <td className="k">
                                {r.k}
                                {r.extra && <small>{r.extra}</small>}
                              </td>
                              <td className="v">
                                {shown ? (
                                  <code>{r.v}</code>
                                ) : (
                                  <button
                                    className="link"
                                    onClick={() => setReveal((prev) => new Set(prev).add(key))}
                                    title={t('資格情報を含むことがあるので、押すまで伏せています')}
                                  >
                                    {t('●●●（{n} 文字）見る', { n: r.v.length })}
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </details>
                )}
              </>
          </aside>
          )}
        </div>
      )}
    </section>
  );
}
