import { t } from './i18n';
import { DEFAULT_ACCOUNT, type Step } from './schema';
import { handKindOf, newModelId, startScreen, type Model, type ModelHand, type ModelScreen } from './model';
import { screenForPath, screenPathKey } from './shot-diff';

/**
 * アプリの中のブラウザで人がした操作を、遷移図へ自動で反映する（純粋な計算。書くのは呼ぶ側）。
 *
 * - 対象の中で開いた画面が遷移図に無ければ画面を足す（path と題だけ。見分けの素材は探検が後で埋める）
 * - ある画面で手を重ねて別の画面へ移ったら、その手の列を「出る手」として足す（同じ手が既にあれば足さず、行き先だけ補う）
 * - 入力した値は `{{名前}}` にして遷移図には残さない。パスワード欄（記録では値が空）を含む手は遷移図に上げない（ログインはアカウントの仕事）
 * - `/items/123` と `/items/456` のように番号・id の部分だけ違うパスは同じ画面とみなす（画面を増やさない）
 */
export type ReflectMove = {
  /** 手をした画面（開いた・URL を打ったなど、元の画面が無い移動は null） */
  from: { path: string; title?: string } | null;
  /** 着いた画面 */
  to: { path: string; title?: string };
  /** from でした手（最後の手で移動した）。無ければ [] */
  steps: Step[];
  account: string;
};

export type ReflectResult = {
  /** 書き直す画面（足した・手を足した・行き先を補った） */
  write: ModelScreen[];
  /** 足した画面 */
  addedScreens: ModelScreen[];
  /** 足した手（出る画面と一緒に） */
  addedHand: { screen: ModelScreen; hand: ModelHand } | null;
  /** 手を足さなかった理由 */
  skipped?: 'no-steps' | 'secret' | 'exists' | 'outside';
};

/** 番号・uuid・長い 16 進の部分を落としたパスの形（同じ種類の画面を 1 つにまとめる） */
export function pathShape(p: string): string {
  return screenPathKey(p)
    .split('/')
    .map((seg) => (/^\d+$/.test(seg) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg) || /^[0-9a-f]{8,}$/i.test(seg) ? '*' : seg))
    .join('/');
}

/** このパスの画面。同じ path が無ければ、形が同じ画面（メニュー・ダイアログより画面を優先） */
export function screenForPathLike(model: Model, pathname: string): ModelScreen | null {
  const exact = screenForPath(model, screenPathKey(pathname));
  if (exact) return exact;
  const shape = pathShape(pathname);
  const cands = model.screens.filter((s) => pathShape(s.path) === shape);
  const rank = (s: ModelScreen) => (s.start ? 0 : (s.kind ?? 'page') === 'page' ? 1 : 2);
  return [...cands].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** 手の同一性（値と文を除いた、動作と要素の列） */
export function handStepsKey(steps: Step[]): string {
  return steps
    .map((s) => {
      const st = s as Step & { role?: string; name?: string; selector?: string; key?: string; path?: string };
      const sel = (st.selector ?? '').replace(/:nth-of-type\(\d+\)/g, '');
      return `${st.action}|${st.role ?? ''}|${st.name ?? ''}|${st.name ? '' : sel}|${st.key ?? ''}|${st.path ?? ''}`;
    })
    .join('>');
}

/** 入力の値を `{{名前}}` に（名前は手の文「〜」に入力する から。重なれば 2・3 を付ける）。値が空の入力（パスワード欄）があれば null */
export function maskStepValues(steps: Step[]): { steps: Step[]; values: string[] } | null {
  const values: string[] = [];
  const out: Step[] = [];
  for (const st of steps) {
    if (st.action !== 'fill') {
      out.push(st);
      continue;
    }
    if (!('value' in st) || st.value === undefined) {
      out.push(st);
      continue;
    }
    if (st.value === '') return null;
    // 手の文は記録スクリプトが書く（日本語の「〜」に入力する。英語なら "〜" の引用）
    const m = /「(.+?)」に入力する/.exec(st.describe) ?? /"(.+?)"/.exec(st.describe);
    let name = (m?.[1] ?? t('値')).replace(/[{}]/g, '').trim() || t('値');
    const base = name;
    for (let i = 2; values.includes(name); i++) name = `${base}${i}`;
    values.push(name);
    out.push({ ...st, value: `{{${name}}}` } as Step);
  }
  return { steps: out, values };
}

/** 画面の題。無い・URL や host そのもの（<title> が無いページは Chromium が URL を題にする）なら path */
export function cleanTitle(title: string | undefined, path: string): string {
  const s = (title ?? '').trim();
  if (!s) return path;
  if (/^(https?:\/\/)?[\w.-]+(:\d+)?(\/\S*)?$/.test(s) && /[.:]/.test(s)) return path;
  return s;
}

function admit(account: string): { accounts?: string[] } {
  return account === DEFAULT_ACCOUNT ? {} : { accounts: [account] };
}

export function reflectMove(model: Model, move: ReflectMove, opts: { now?: string; newId?: (kind: 'screen' | 'hand') => string } = {}): ReflectResult {
  const now = opts.now ?? new Date().toISOString();
  const newId = opts.newId ?? newModelId;
  const write = new Map<string, ModelScreen>();
  const addedScreens: ModelScreen[] = [];
  const ensure = (at: { path: string; title?: string }, first: boolean): ModelScreen => {
    const hit = screenForPathLike(model, at.path);
    if (hit) return hit;
    const path = screenPathKey(at.path);
    const screen: ModelScreen = {
      id: newId('screen'),
      title: cleanTitle(at.title, path),
      path,
      ...(first && !startScreen(model) ? { start: true } : {}),
      ...admit(move.account),
      origin: { by: 'human', at: now, note: t('ブラウザで開いた画面') },
      hands: [],
    };
    model.screens.push(screen);
    write.set(screen.id, screen);
    addedScreens.push(screen);
    return screen;
  };

  const from = move.from ? ensure(move.from, model.screens.length === 0) : null;
  const to = ensure(move.to, model.screens.length === 0);
  const done = (skipped?: ReflectResult['skipped'], addedHand: ReflectResult['addedHand'] = null): ReflectResult => ({ write: [...write.values()], addedScreens, addedHand, ...(skipped ? { skipped } : {}) });

  if (!from || move.steps.length === 0) return done('no-steps');
  const masked = maskStepValues(move.steps);
  if (!masked) return done('secret');
  const key = handStepsKey(masked.steps);
  const same = from.hands.find((h) => handStepsKey(h.steps) === key);
  if (same) {
    if (!same.to && to.id !== from.id) {
      same.to = to.id;
      write.set(from.id, from);
    }
    return done('exists');
  }
  const last = [...masked.steps].reverse().find((s) => s.action === 'click' || s.action === 'press') ?? masked.steps[masked.steps.length - 1];
  const fills = masked.steps.filter((s) => s.action === 'fill' || s.action === 'select').length;
  const hand: ModelHand = {
    id: newId('hand'),
    kind: handKindOf({ steps: masked.steps, from: from.id, to: to.id }),
    title: fills > 0 ? t('入力して{step}', { step: last.describe }) : last.describe,
    to: to.id,
    steps: masked.steps,
    ...admit(move.account),
    origin: { by: 'human', at: now, note: t('ブラウザでの操作から') },
  };
  from.hands.push(hand);
  write.set(from.id, from);
  return done(undefined, { screen: from, hand });
}
