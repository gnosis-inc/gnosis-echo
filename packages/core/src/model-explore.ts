import { t } from './i18n';
import { DEFAULT_ACCOUNT, type Step } from './schema';
import {
  allowsAccount,
  findScreen,
  newModelId,
  startScreen,
  type Model,
  type ModelControl,
  type ModelHand,
  type ModelScreen,
  type ScreenKind,
} from './model';
import type { ModelLocal } from './model-local';
import { screenPathKey } from './shot-diff';
import { controlStep, fingerprintSource, screenFingerprint, similarScreens, viaChangesState, type SiteMapControl, type SiteMapEdge, type SiteMapState } from './site-map';

/**
 * 探検の結果（ランナーの --map が流す画面の状態と遷移）を、共有の遷移図と手元の情報に書き込む。
 *
 * - 同じ指紋か「ほぼ同じ画面」（similarScreens）は既にある画面に畳む。新しい画面と移動だけ足す
 * - 人が描いた画面（見分けの素材が無い）は、同じパス・同じ種類の画面が見つかったらそこに重ねる
 * - 全体の探検の開始画面は、遷移図の開始画面そのもの（見た目が変わっていれば見分けの素材を更新する）
 * - 全体の探検で、押し尽くした画面にある探検由来の移動のうち、今回通らなかったものは消さずに「古い」の印を付ける
 *   （操作やテストが指しているため）。また通れば印は消える
 * - 届いたアカウントを画面と手の accounts に足す（既定アカウントは「全員」のまま）
 * - 写し・読み取り・クッキー・深さは手元（ModelLocal）へ
 */

export type Exploration = {
  states: SiteMapState[];
  edges: SiteMapEdge[];
  skipped: Array<{ stateId: string; control: SiteMapControl; reason: string }>;
  /** 押す候補を試し終えた状態（complete = 上限で途中にならなかった） */
  expanded: Array<{ stateId: string; complete: boolean }>;
  exploredAt: string;
  durationMs: number;
  partial: boolean;
  viewport?: { width: number; height: number };
  /** 開始画面からの全体の探検か（false = ある画面から先だけ） */
  full: boolean;
};

export type ApplyResult = {
  /** 書き直す画面（足した・変わった） */
  changed: ModelScreen[];
  added: ModelScreen[];
  staled: ModelHand[];
  /** 探検の状態 id → 画面 id */
  matched: Map<string, string>;
  /** 画面 id → 写し（base64） */
  shots: Record<string, string>;
};

export type IdGen = (kind: 'screen' | 'hand') => string;

const sigOf = (st: SiteMapState): string => st.signature ?? fingerprintSource(st.path, st.ariaExcerpt);

export function screenKindOf(aria: string, opened: boolean): ScreenKind {
  if (/^\s*- dialog\b/m.test(aria)) return 'dialog';
  if (opened && /^\s*- menu\b|^\s+- menuitem\b/m.test(aria)) return 'menu';
  return 'page';
}

export function toModelControl(c: SiteMapControl): ModelControl {
  return { role: c.role, name: c.name, selector: c.selector, ...(c.href ? { href: c.href } : {}), ...(c.opens ? { opens: true } : {}) };
}

/** 要素の同一性（役割と名前、名前が無ければ位置の番号を落とした selector） */
export function controlKey(c: Pick<SiteMapControl, 'role' | 'name' | 'selector'>): string {
  return c.name ? `${c.role}|${c.name}` : `${c.role}|${(c.selector ?? '').replace(/:nth-of-type\(\d+\)/g, '')}`;
}

function handKey(h: ModelHand): string | null {
  const st = h.steps[0];
  if (!st || st.action !== 'click' || h.steps.length !== 1) return null;
  if (st.role && st.name) return `${st.role}|${st.name}`;
  if (st.selector) return `button|${st.selector.replace(/:nth-of-type\(\d+\)/g, '')}`;
  return null;
}

export function handTitleOf(c: Pick<SiteMapControl, 'role' | 'name'>): string {
  return c.name ? t('「{name}」を押す', { name: c.name }) : c.role === 'link' ? t('名前の無いリンクを押す') : t('名前の無いボタンを押す');
}

/** 届いたアカウントを足す（既定アカウントは「全員」のまま） */
function admit(list: string[] | undefined, account: string, fresh: boolean): string[] | undefined {
  if (account === DEFAULT_ACCOUNT) return list;
  if (fresh) return [account];
  if (!list) return list;
  return list.includes(account) ? list : [...list, account];
}

/** 指紋が同じか、ほぼ同じ画面を探す */
export function findScreenLike(model: Model, path: string, signature: string, fingerprint?: string): ModelScreen | undefined {
  const fp = fingerprint ?? screenFingerprint(signature);
  const exact = model.screens.find((s) => s.signature && screenFingerprint(s.signature) === fp);
  if (exact) return exact;
  const here = { path, source: signature };
  return model.screens.find((s) => s.signature && s.path === path && similarScreens({ path: s.path, source: s.signature }, here));
}

export function applyExploration(model: Model, local: ModelLocal, x: Exploration, account: string, opts: { now?: string; newId?: IdGen } = {}): ApplyResult {
  const now = opts.now ?? new Date().toISOString();
  const newId = opts.newId ?? newModelId;
  const matched = new Map<string, string>();
  const changed = new Set<string>();
  const added: ModelScreen[] = [];
  const shots: Record<string, string> = {};

  // ---- 画面 ----
  const states = [...x.states].sort((a, b) => a.depth - b.depth);
  for (const st of states) {
    const sig = sigOf(st);
    const isRoot = x.full && st.depth === 0 && st.via.length === 0 && !st.viaSteps;
    let screen = findScreenLike(model, st.path, sig, st.fingerprint);
    if (isRoot) {
      const start = startScreen(model);
      if (start) screen = start;
    }
    const kind = screenKindOf(st.ariaExcerpt, st.via.length > 0);
    // 人が描いた・ブラウザで開いた画面（見分けの素材がまだ無い）は、同じパス・同じ種類なら重ねる（題は人のまま）
    if (!screen) screen = model.screens.find((s) => !s.signature && screenPathKey(s.path) === screenPathKey(st.path) && (s.kind ?? 'page') === kind);
    if (!screen) {
      screen = {
        id: newId('screen'),
        title: st.title,
        path: st.path,
        ...(kind !== 'page' ? { kind } : {}),
        ...(isRoot ? { start: true } : {}),
        signature: sig,
        controls: st.controls.map(toModelControl),
        origin: { by: 'explore', at: now },
        hands: [],
      };
      const accounts = admit(undefined, account, true);
      if (accounts) screen.accounts = accounts;
      model.screens.push(screen);
      added.push(screen);
    } else {
      // 探検の方がよく知っていることは更新する（題は人が付け直しているかもしれないので残す）
      screen.signature = sig;
      screen.path = st.path;
      screen.controls = st.controls.map(toModelControl);
      if (kind !== 'page') screen.kind = kind;
      else delete screen.kind;
      const accounts = admit(screen.accounts, account, false);
      if (accounts) screen.accounts = accounts;
    }
    changed.add(screen.id);
    matched.set(st.id, screen.id);
    local.screens[screen.id] = { url: st.url, depth: st.depth, ariaExcerpt: st.ariaExcerpt, storage: st.storage, seenAt: now };
    if (st.shot) shots[screen.id] = st.shot;
  }

  // ---- 移動（辺 → 手）----
  const observed = new Set<string>();
  for (const e of x.edges) {
    const from = matched.get(e.from);
    const to = matched.get(e.to);
    if (!from || !to || from === to) continue;
    const screen = findScreen(model, from);
    if (!screen) continue;
    const key = controlKey(e.control);
    let hand = screen.hands.find((h) => h.kind === 'move' && h.to === to && handKey(h) === key);
    if (!hand) {
      hand = { id: newId('hand'), kind: 'move', title: handTitleOf(e.control), to, steps: [controlStep(e.control)], origin: { by: 'explore', at: now } };
      const accounts = admit(undefined, account, true);
      if (accounts) hand.accounts = accounts;
      screen.hands.push(hand);
    } else {
      delete hand.stale;
      const accounts = admit(hand.accounts, account, false);
      if (accounts) hand.accounts = accounts;
    }
    observed.add(hand.id);
    changed.add(screen.id);
    local.hands[hand.id] = e.control.box ? { box: e.control.box } : {};
  }

  // ---- 通らなかった移動に古い印 ----
  const staled: ModelHand[] = [];
  if (x.full) {
    for (const ex of x.expanded) {
      if (!ex.complete) continue;
      const sid = matched.get(ex.stateId);
      const screen = sid ? findScreen(model, sid) : undefined;
      if (!screen) continue;
      for (const h of screen.hands) {
        if (h.kind !== 'move' || h.origin?.by !== 'explore' || h.stale || observed.has(h.id) || !allowsAccount(h.accounts, account)) continue;
        h.stale = true;
        staled.push(h);
        changed.add(screen.id);
      }
    }
  }

  // ---- 手元 ----
  if (x.full) {
    local.explored = { at: x.exploredAt, durationMs: x.durationMs, partial: x.partial, ...(x.viewport ? { viewport: x.viewport } : {}) };
    local.skipped = [];
  }
  for (const s of x.skipped.slice(0, 300)) {
    const sid = matched.get(s.stateId);
    if (sid) local.skipped.push({ screen: sid, control: toModelControl(s.control), reason: s.reason });
  }
  if (local.skipped.length > 300) local.skipped = local.skipped.slice(-300);

  return { changed: [...changed].map((id) => findScreen(model, id)!).filter(Boolean), added, staled, matched, shots };
}

/** いまの画面が遷移図のどの画面か。指紋が同じか、ほぼ同じ画面なら返す */
export function matchScreen(model: Model, pathname: string, aria: string): ModelScreen | null {
  const sig = fingerprintSource(pathname, aria);
  const fp = screenFingerprint(sig);
  const exact = model.screens.find((s) => s.signature && screenFingerprint(s.signature) === fp);
  if (exact) return exact;
  const here = { path: pathname, source: sig };
  // AI 向けの読み取りは探検の読み取りと細部が違うので、少し緩めに見る
  for (const s of model.screens) {
    if (!s.signature || s.path !== pathname) continue;
    if (similarScreens({ path: s.path, source: s.signature }, here, 0.7)) return s;
  }
  return null;
}

export type JobScreenInput = {
  url: string;
  pathname: string;
  title: string;
  /** 探検と同じ形の読み取り（plainAria 済み） */
  aria: string;
  controls: SiteMapControl[];
  shot?: string;
  /** どの画面から、どの手で来たか（分からなければ開始画面から、手は無し） */
  from: { screenId: string | null; steps: Step[] };
  jobId: string;
};

/**
 * 仕事（AI のループ）が見つけた、遷移図に無い画面を足す。来た画面からの手（入力や作成を含むなら操作、
 * 含まなければ移動）も足す。来た画面が分からず、開始画面も無ければ手は足さない（画面だけ）
 */
export function addJobScreen(
  model: Model,
  local: ModelLocal,
  account: string,
  input: JobScreenInput,
  opts: { now?: string; newId?: IdGen } = {},
): { screen: ModelScreen; hand?: ModelHand; changed: ModelScreen[]; shot?: string } {
  const now = opts.now ?? new Date().toISOString();
  const newId = opts.newId ?? newModelId;
  const kind = screenKindOf(input.aria, true);
  const screen: ModelScreen = {
    id: newId('screen'),
    title: input.title,
    path: input.pathname,
    ...(kind !== 'page' ? { kind } : {}),
    signature: fingerprintSource(input.pathname, input.aria),
    controls: input.controls.map(toModelControl),
    origin: { by: 'job', at: now, from: input.jobId },
    hands: [],
  };
  const accounts = admit(undefined, account, true);
  if (accounts) screen.accounts = accounts;
  model.screens.push(screen);
  local.screens[screen.id] = {
    url: input.url,
    depth: (input.from.screenId ? local.screens[input.from.screenId]?.depth ?? 0 : 0) + 1,
    ariaExcerpt: input.aria.slice(0, 6_000),
    storage: { cookies: [], localStorage: {}, sessionStorage: {} },
    seenAt: now,
  };
  const changed = [screen];
  const from = (input.from.screenId ? findScreen(model, input.from.screenId) : undefined) ?? startScreen(model);
  const steps = input.from.steps.filter((s, i) => !(i === 0 && s.action === 'goto' && from?.start));
  if (!from || steps.length === 0) return { screen, changed, shot: input.shot };
  const hand: ModelHand = {
    id: newId('hand'),
    kind: viaChangesState(steps) ? 'op' : 'move',
    title: t('{title} へ', { title: screen.title }),
    to: screen.id,
    steps,
    origin: { by: 'job', at: now, from: input.jobId },
  };
  if (accounts) hand.accounts = [...accounts];
  from.hands.push(hand);
  changed.push(from);
  return { screen, hand, changed, shot: input.shot };
}
