/**
 * AI の操作位置を、本物のタブの上に枠で出す（#1420 段 2。設計は Notion「検証はブラウザの本物のタブで見せる」）。
 *
 * - 描くのは CDP の Overlay.highlightNode（DevTools の要素の強調と同じ）。ページの DOM には何も足さない
 * - 命令はタブの持ち主のデバッガー（sessionId なし）から送る。Playwright のセッションとは別なので、ページからもテストからも見えない
 * - Overlay は Page.captureScreenshot にも写るので、テストが撮る前に消し、撮った後に戻す（hideWhile）
 * - 枠は要素について動き、画面が移れば消える（Overlay の性質）。次の操作で付け替える
 * electron は型だけ（node:test で偽のタブを渡して確かめる）。
 */

export type PointerTab = {
  isDestroyed: () => boolean;
  debugger: { sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown> };
};

const CONFIG = {
  showInfo: false,
  showStyles: false,
  showAccessibilityInfo: false,
  // AI の印の色（renderer の --ai。ページの外側の枠・札と揃える #1517）
  contentColor: { r: 224, g: 112, b: 42, a: 0.12 },
  borderColor: { r: 224, g: 112, b: 42, a: 1 },
};

/** AI が触った点（ページの CSS px）の知らせ。ページの上のカーソル（ai-cursor.ts）が受ける */
export type TouchListener = (tab: PointerTab, point: { x: number; y: number }, press: boolean) => void;
let onTouch: TouchListener | null = null;
export function listenTouch(listener: TouchListener): void {
  onTouch = listener;
}
export function touched(tab: PointerTab, x: number, y: number, press = false): void {
  onTouch?.(tab, { x, y }, press);
}

type State = { ready?: Promise<void>; node?: number; kind?: 'pointer' | 'text'; hidden: number; timer?: ReturnType<typeof setTimeout>; focusing?: boolean; focusAgain?: boolean };
const states = new WeakMap<PointerTab, State>();

const stateOf = (tab: PointerTab): State => {
  let s = states.get(tab);
  if (!s) states.set(tab, (s = { hidden: 0 }));
  return s;
};

const send = (tab: PointerTab, method: string, params: Record<string, unknown> = {}) => tab.debugger.sendCommand(method, params);

async function ready(tab: PointerTab, s: State): Promise<void> {
  // Overlay は DOM が要る。タブごとに 1 回だけ（失敗したら次の操作で試し直す）
  s.ready ??= (async () => {
    await send(tab, 'DOM.enable');
    await send(tab, 'Overlay.enable');
  })().catch((e) => {
    s.ready = undefined;
    throw e;
  });
  await s.ready;
}

async function show(tab: PointerTab, s: State, node: number, kind: 'pointer' | 'text', lingerMs?: number): Promise<void> {
  const same = s.node === node && s.kind === kind;
  s.node = node;
  s.kind = kind;
  if (s.timer) clearTimeout(s.timer);
  s.timer = undefined;
  if (s.hidden === 0 && !same) await send(tab, 'Overlay.highlightNode', { backendNodeId: node, highlightConfig: CONFIG });
  if (lingerMs) s.timer = setTimeout(() => void clearPointer(tab), lingerMs);
}

/** 押した位置（ページの CSS ピクセル）の要素を囲む。lingerMs を渡すと、その間に次の操作が無ければ消す */
export async function pointAt(tab: PointerTab, x: number, y: number, lingerMs?: number): Promise<void> {
  if (tab.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const s = stateOf(tab);
  try {
    await ready(tab, s);
    const hit = (await send(tab, 'DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: false, ignorePointerEventsNone: true })) as { backendNodeId?: number };
    if (typeof hit?.backendNodeId === 'number') await show(tab, s, hit.backendNodeId, 'pointer', lingerMs);
  } catch {
    // 印は見せるためだけのもの。取れなくても操作は止めない
  }
}

/**
 * 文字を打った先（フォーカスのある要素）を囲む。Tab などで欄が変わることがあるので毎回引き直すが、
 * 1 文字ずつ届くキーで命令が溜まらないよう、引いている間に来た分は終わった後に 1 回だけ引き直す
 */
export async function pointFocused(tab: PointerTab, lingerMs?: number): Promise<void> {
  if (tab.isDestroyed()) return;
  const s = stateOf(tab);
  if (s.focusing) {
    s.focusAgain = true;
    return;
  }
  s.focusing = true;
  try {
    do {
      s.focusAgain = false;
      await focusedOnce(tab, s, lingerMs);
    } while (s.focusAgain && !tab.isDestroyed());
  } finally {
    s.focusing = false;
  }
}

async function focusedOnce(tab: PointerTab, s: State, lingerMs?: number): Promise<void> {
  try {
    await ready(tab, s);
    const r = (await send(tab, 'Runtime.evaluate', { expression: 'document.activeElement', returnByValue: false })) as { result?: { objectId?: string } };
    const objectId = r?.result?.objectId;
    if (!objectId) return;
    try {
      const d = (await send(tab, 'DOM.describeNode', { objectId })) as { node?: { backendNodeId?: number } };
      const node = d?.node?.backendNodeId;
      if (typeof node !== 'number') return;
      const moved = s.node !== node;
      await show(tab, s, node, 'text', lingerMs);
      // 打つ命令には位置が無いので、欄の真ん中を引いて知らせる
      if (moved && onTouch) {
        const box = (await send(tab, 'DOM.getBoxModel', { backendNodeId: node })) as { model?: { content?: number[] } };
        const q = box?.model?.content;
        if (q?.length === 8) touched(tab, (q[0] + q[4]) / 2, (q[1] + q[5]) / 2);
      }
    } finally {
      void send(tab, 'Runtime.releaseObject', { objectId }).catch(() => undefined);
    }
  } catch {
    // 印は見せるためだけのもの。取れなくても操作は止めない
  }
}

/** 枠を消し、覚えていた要素も忘れる（人がタブを触ったとき・会話の AI の操作が止んだとき） */
export async function clearPointer(tab: PointerTab): Promise<void> {
  const s = states.get(tab);
  if (!s || s.node === undefined) return;
  if (s.timer) clearTimeout(s.timer);
  s.timer = undefined;
  s.node = undefined;
  s.kind = undefined;
  if (tab.isDestroyed() || s.hidden > 0) return;
  await send(tab, 'Overlay.hideHighlight').catch(() => undefined);
}

/** スクショの間だけ枠を消す（テストの証拠・見た目の確認に写さない）。撮った後、枠があれば戻す */
export async function hideWhile<T>(tab: PointerTab, fn: () => Promise<T>): Promise<T> {
  // 枠がまだ無くても数える（撮っている間に、引いていた枠が出ないように。show は hidden の間は描かない）
  const s = states.get(tab);
  if (!s || tab.isDestroyed()) return fn();
  s.hidden++;
  try {
    if (s.hidden === 1 && s.node !== undefined) await send(tab, 'Overlay.hideHighlight').catch(() => undefined);
    return await fn();
  } finally {
    s.hidden--;
    if (s.hidden === 0 && s.node !== undefined && !tab.isDestroyed()) {
      await send(tab, 'Overlay.highlightNode', { backendNodeId: s.node, highlightConfig: CONFIG }).catch(() => undefined);
    }
  }
}

