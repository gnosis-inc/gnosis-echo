import { cdpKey } from '../browser/page-driver.ts';

/** 映した画面への人の操作（LoginScreen と同じ形。座標は画面に対する割合） */
export type MirrorInput =
  | { kind: 'mouse'; event: 'move' | 'down' | 'up'; x: number; y: number; button?: 'left' | 'right' | 'middle'; clickCount?: number }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'key'; event: 'down' | 'up'; key: string }
  | { kind: 'text'; text: string }
  | { kind: 'nav'; action: 'back' | 'forward' | 'reload' };

/** アプリの窓（CDP の page）。devtools などアプリの画面でないものは除く */
export type AppPage = { id: string; title: string; url: string; ws: string };

export type MirrorFrame = { data: string; width: number; height: number };

const MODS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
/** macOS の ⌘ のショートカットは、キーを送っただけでは編集の命令にならない（Playwright と同じく命令を添える） */
const MAC_COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', x: 'cut', z: 'undo', Z: 'redo' };

/** CDP の /json/list から、映せるアプリの窓だけを選ぶ */
export function appPages(list: unknown): AppPage[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((t: { type?: unknown; id?: unknown; title?: unknown; url?: unknown; webSocketDebuggerUrl?: unknown }) =>
    t.type === 'page' && typeof t.id === 'string' && typeof t.webSocketDebuggerUrl === 'string' && typeof t.url === 'string' && !t.url.startsWith('devtools://')
      ? [{ id: t.id, title: typeof t.title === 'string' ? t.title : '', url: t.url, ws: t.webSocketDebuggerUrl }]
      : [],
  );
}

/** 人の操作を CDP の命令にする。キーは修飾キーの押し下げを mods に持つ（呼ぶ側が持ち回る） */
export function inputCommands(input: MirrorInput, size: { width: number; height: number }, mods: { value: number }, mac: boolean): [string, Record<string, unknown>][] {
  const at = (x: number, y: number) => ({ x: Math.round(Math.min(1, Math.max(0, x)) * size.width), y: Math.round(Math.min(1, Math.max(0, y)) * size.height) });
  switch (input.kind) {
    case 'mouse': {
      const p = at(input.x, input.y);
      const button = input.button ?? 'left';
      const buttons = button === 'left' ? 1 : button === 'right' ? 2 : 4;
      if (input.event === 'move') return [['Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, modifiers: mods.value }]];
      return [['Input.dispatchMouseEvent', { type: input.event === 'down' ? 'mousePressed' : 'mouseReleased', ...p, button, buttons: input.event === 'down' ? buttons : 0, clickCount: input.clickCount ?? 1, modifiers: mods.value }]];
    }
    case 'wheel':
      return [['Input.dispatchMouseEvent', { type: 'mouseWheel', ...at(input.x, input.y), deltaX: input.dx, deltaY: input.dy, modifiers: mods.value }]];
    case 'text':
      return [['Input.insertText', { text: input.text }]];
    case 'nav':
      // アプリに履歴の戻る・進むは無い。読み直しだけ
      return input.action === 'reload' ? [['Page.reload', {}]] : [];
    case 'key': {
      const mod = MODS[input.key];
      if (mod) {
        mods.value = input.event === 'down' ? mods.value | mod : mods.value & ~mod;
        return [['Input.dispatchKeyEvent', { type: input.event === 'down' ? 'rawKeyDown' : 'keyUp', key: input.key, code: `${input.key}Left`, modifiers: mods.value }]];
      }
      const k = cdpKey(input.key === ' ' ? 'Space' : input.key, mac);
      if (!k) return input.event === 'down' && [...input.key].length === 1 ? [['Input.insertText', { text: input.key }]] : [];
      // 修飾キー付きの文字は打たない（ショートカット）
      const { text, ...rest } = k;
      const typed = text && (mods.value & 7) === 0 ? { text, unmodifiedText: text } : {};
      const base = { ...rest, modifiers: mods.value };
      if (input.event === 'up') return [['Input.dispatchKeyEvent', { type: 'keyUp', ...base }]];
      const command = mac && (mods.value & 4) !== 0 ? MAC_COMMANDS[(mods.value & 8) !== 0 && input.key.toLowerCase() === 'z' ? 'Z' : input.key.toLowerCase()] : undefined;
      return [['Input.dispatchKeyEvent', { type: 'text' in typed ? 'keyDown' : 'rawKeyDown', ...base, ...typed, ...(command ? { commands: [command] } : {}) }]];
    }
  }
}

/**
 * アプリの窓 1 枚を映す。CDP の screencast で画面を受け、人の操作を Input で送る。
 * アプリの窓は見えなくしてあるので、ページにはフォーカスがある振りをさせる（無いと入力欄が反応しないアプリがある）
 */
export class AppMirror {
  private ws: WebSocket;
  private seq = 0;
  /** 受けた画面の大きさ（CSS px） */
  size = { width: 1280, height: 800 };
  private mods = { value: 0 };
  private closed = false;

  readonly page: AppPage;
  private onFrame: (f: MirrorFrame) => void;
  private onGone: () => void;

  constructor(page: AppPage, onFrame: (f: MirrorFrame) => void, onGone: () => void) {
    this.page = page;
    this.onFrame = onFrame;
    this.onGone = onGone;
    this.ws = new WebSocket(page.ws);
    this.ws.addEventListener('open', () => {
      this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      this.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
    });
    this.ws.addEventListener('message', (e) => this.message(String(e.data)));
    this.ws.addEventListener('close', () => {
      if (!this.closed) this.onGone();
    });
    this.ws.addEventListener('error', () => undefined);
  }

  private send(method: string, params: Record<string, unknown>): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ id: ++this.seq, method, params }));
  }

  private message(raw: string): void {
    let m: { method?: string; params?: { data?: string; sessionId?: number; metadata?: { deviceWidth?: number; deviceHeight?: number } } };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.method === 'Page.screencastFrame' && m.params?.data) {
      this.send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
      const w = m.params.metadata?.deviceWidth, h = m.params.metadata?.deviceHeight;
      if (w && h) this.size = { width: w, height: h };
      this.onFrame({ data: m.params.data, width: this.size.width, height: this.size.height });
    }
  }

  input(input: MirrorInput): void {
    for (const [method, params] of inputCommands(input, this.size, this.mods, process.platform === 'darwin')) this.send(method, params);
  }

  close(): void {
    this.closed = true;
    this.send('Page.stopScreencast', {});
    this.ws.close();
  }
}

export type Rect = { x: number; y: number; width: number; height: number };
/** 窓 1 枚: 本体のページと、その上に重ねた埋め込みのページ（bounds は本体の中の場所、CSS px） */
export type AppWindowLayers = { id: string; title: string; main: AppPage; views: { page: AppPage; bounds: Rect }[] };

const isRect = (r: unknown): r is Rect =>
  !!r && typeof r === 'object' && ['x', 'y', 'width', 'height'].every((k) => typeof (r as Record<string, unknown>)[k] === 'number');

/**
 * フックが答えた窓の並び（本体と埋め込みの URL・題名・場所）を、CDP のページに結びつける。
 * CDP のページには窓との関係が無いので URL と題名で合わせる（同じものが 2 つあれば先に来た方から）。
 * フックが答えない（つながっていない）ときは、ページを 1 枚ずつ窓として扱う
 */
export function windowLayers(pages: AppPage[], layout: unknown): AppWindowLayers[] {
  const plain = () => pages.map((p) => ({ id: p.id, title: p.title, main: p, views: [] }));
  if (!Array.isArray(layout)) return plain();
  const used = new Set<string>();
  const take = (want: { url?: unknown; title?: unknown }): AppPage | null => {
    const free = pages.filter((p) => !used.has(p.id) && p.url === want.url);
    const hit = free.find((p) => p.title === want.title) ?? free[0] ?? null;
    if (hit) used.add(hit.id);
    return hit;
  };
  const out: AppWindowLayers[] = [];
  for (const w of layout as { url?: unknown; title?: unknown; views?: unknown }[]) {
    if (!w || typeof w !== 'object') continue;
    const main = take(w);
    if (!main) continue;
    const views = (Array.isArray(w.views) ? w.views : []).flatMap((v: { url?: unknown; title?: unknown; bounds?: unknown }) => {
      if (!v || !isRect(v.bounds)) return [];
      const page = take(v);
      return page ? [{ page, bounds: v.bounds }] : [];
    });
    out.push({ id: main.id, title: typeof w.title === 'string' && w.title ? w.title : main.title, main, views });
  }
  return out.length > 0 ? out : plain();
}

/** 本体の上の点（CSS px）がどのページに当たるか。後ろに重ねたものが上。当たったページと、その中の割合の座標 */
export function hitLayer(w: AppWindowLayers, x: number, y: number, size: { width: number; height: number }): { id: string; x: number; y: number } {
  for (const v of [...w.views].reverse()) {
    const b = v.bounds;
    if (b.width > 0 && b.height > 0 && x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return { id: v.page.id, x: (x - b.x) / b.width, y: (y - b.y) / b.height };
  }
  return { id: w.main.id, x: x / size.width, y: y / size.height };
}
