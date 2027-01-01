import type { Step } from '@gnosis-echo/core';
import { mirrorScript } from './mirror-script.ts';
import { pointAt, pointFocused, touched } from './ai-pointer.ts';
import { maskTotpText } from './totp-qr.ts';
import { t } from '../i18n.ts';

/**
 * 会話の AI が、人の見ている echo-browser のタブを読む・操作する（テストではなく、頼まれた操作をその場でする）。
 *
 * - 読むのは記録スクリプトの __echoOutline（押せる要素・見えている文字。名前の決め方が記録と同じなので、
 *   行の role + 名前をそのまま手の指し先にできる）
 * - 押す・打つ・キーは CDP の Input で起こす（人の操作と同じ本物のイベント。ページの作ったイベントを無視する
 *   画面でも効く）。記録スクリプトにも人の操作と同じように捕まるので、AI がした操作も履歴に残り、後からテストにできる
 * - <select> の選択は native のポップアップを CDP で操作できないので、入力の同期と同じ mirrorScript
 * - 要素は出るまで少し待つ（押した直後の描き直し・読み込み）。手のあとは読み込みが落ち着くまで待つ
 * electron は型だけ（node:test で鍵の組み立てを確かめられる）。
 */

/** contextIsolation のとき preload（記録スクリプト）が動く世界の番号（browser-host と同じ） */
const PRELOAD_WORLD_ID = 999;
/** 要素が出るまで待つ上限 */
const FIND_WAIT_MS = 8_000;
const POLL_MS = 200;
/** 手のあと、読み込みが落ち着くまで待つ上限 */
const SETTLE_MS = 15_000;

/** 読む・操作するのに使う分だけ。ブラウザのタブ（WebContents）のほか、映しているアプリの窓（app/app-page.ts）も同じ形で渡す */
export type DrivenPage = {
  getURL: () => string;
  getTitle: () => string;
  isLoading: () => boolean;
  isDestroyed: () => boolean;
  executeJavaScriptInIsolatedWorld: (worldId: number, scripts: { code: string }[], userGesture?: boolean) => Promise<unknown>;
  debugger: { isAttached: () => boolean; attach: (version?: string) => void; sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown> };
};

export type PageView = { url: string; title: string; outline: string };

/** Step のほかに、ブラウザのボタンの操作 */
export type DriveStep = Step | { action: 'back' | 'forward' | 'reload'; describe: string };
export type DriveResult = { ok: true; note?: string } | { ok: false; reason: string };
/** opens = タブ・開閉するメニューなど、押しても表示を切り替えるだけの部品 */
export type ActionTarget = { name: string; type: string; autocomplete: string; href: string; dialog: string; opens?: boolean; input?: { name: string; empty: boolean; unique: boolean } };
export type ActionGuard = (target: ActionTarget | null) => string | null;

/** 開くこと・戻る等はタブの持ち主（browser-host）がする（履歴の「移動」の扱いをそろえるため） */
export type DriveHost = {
  go: (url: string) => Promise<void>;
  navigate: (action: 'back' | 'forward' | 'reload') => void;
  baseUrl: string;
  /** upload の file を上げてよい実体に（code-runs/… と files/… だけ）。無ければ upload はできない */
  uploadPath?: (ref: string) => { path: string } | { problem: string };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const inPage = async <T>(wc: DrivenPage, code: string, gesture = false): Promise<T | null> => {
  try {
    return (await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code }], gesture)) as T;
  } catch {
    return null;
  }
};

export async function readPage(wc: DrivenPage, max = 40_000): Promise<PageView> {
  await settle(wc);
  const outline = await inPage<string>(wc, `window.__echoOutline ? window.__echoOutline(${max}) : ''`);
  // 2 段階認証の設定画面の鍵（文字・otpauth:// のリンク）は AI に渡さない
  return { url: maskTotpText(wc.getURL()), title: wc.getTitle(), outline: outline ? maskTotpText(outline) : t('（読める要素がありません）') };
}

/** 読み込み中なら終わるまで（上限つき）。終わってから描き直しの分だけ少し待つ */
async function settle(wc: DrivenPage): Promise<void> {
  const deadline = Date.now() + SETTLE_MS;
  await sleep(150);
  while (!wc.isDestroyed() && wc.isLoading() && Date.now() < deadline) await sleep(POLL_MS);
  await sleep(250);
}

const hasTarget = (s: Record<string, unknown>) => Boolean(s.selector || s.role || s.text);
const targetOf = (s: Record<string, unknown>) => JSON.stringify({ selector: s.selector, role: s.role, name: s.name, text: s.text, exact: s.exact });

type Located = { x: number; y: number; covered: boolean; disabled: boolean };

/**
 * 要素が出るまで待ち、見える所へ動かして、押す点（見えている範囲の CSS px）を返す。
 * wait が 'clickable' なら押せる状態（無効でない・上に別の要素が重なっていない）、'enabled' なら無効でなくなるまで、
 * 同じ上限まで待つ（入力欄は浮くラベル等が重なって見えることが多いので、重なりは見ない）。
 * 待っても押せる状態にならなければ、その状態のまま返す（呼ぶ側が理由をつけて失敗にする）
 */
async function locate(wc: DrivenPage, step: Record<string, unknown>, cancelled: () => boolean, wait: 'none' | 'enabled' | 'clickable' = 'none'): Promise<Located | null> {
  const at = step.at && typeof step.at === 'object' ? JSON.stringify(step.at) : 'null';
  const code = `(() => {
  const el = window.__echoFind ? window.__echoFind(${targetOf(step)}) : null;
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  const at = ${at};
  const x = r.left + r.width * (at ? at.x : 0.5);
  const y = r.top + r.height * (at ? at.y : 0.5);
  let top = document.elementFromPoint(x, y);
  // 文書からは host が返るので、押す点の最前面まで open root を降りる。
  while (top && top.shadowRoot) {
    const inner = top.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === top) break;
    top = inner;
  }
  // 重なっているのが同じ入力欄の label（見た目だけのチェックボックス等）なら、押せば同じことになる
  const sameControl = (t) => Boolean(el.labels && Array.from(el.labels).some((l) => l.contains(t)));
  const containsComposed = (outer, inner) => {
    for (let cur = inner; cur; cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host)) {
      if (cur === outer) return true;
    }
    return false;
  };
  const covered = Boolean(top && !containsComposed(el, top) && !containsComposed(top, el) && !sameControl(top));
  const disabled = Boolean(el.disabled || el.closest('[aria-disabled="true"]') || (el.closest('fieldset') && el.closest('fieldset').disabled));
  return { x, y, covered, disabled };
})()`;
  const deadline = Date.now() + FIND_WAIT_MS;
  let last: Located | null = null;
  for (;;) {
    if (cancelled() || wc.isDestroyed()) return null;
    const p = await inPage<Located>(wc, code);
    if (p) {
      if (wait === 'none' || (!p.disabled && (wait === 'enabled' || !p.covered))) {
        // 選ぶ・キーのように押さない手も、触る所を見せる
        touched(wc, p.x, p.y);
        return p;
      }
      last = p;
    }
    if (Date.now() > deadline) return last;
    await sleep(POLL_MS);
  }
}

/** 押せる状態にならなかった理由（押せるなら null） */
export function blockedReason(p: { covered: boolean; disabled: boolean }): string | null {
  if (p.disabled) return t('無効（押せない状態）のままでした（入力が足りないか、読み直して状態を確かめる）');
  if (p.covered) return t('上に別の要素（ダイアログ等）が重なっていて押せませんでした（読み直して、見えている方を指す）');
  return null;
}

/** 会話の AI・CLI の操作の枠は、次の操作が無ければこれだけ経って消す（人のタブに残し続けない） */
const POINTER_LINGER_MS = 5000;

const cdp = async (wc: DrivenPage, method: string, params: Record<string, unknown>): Promise<void> => {
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  // 知らせるだけ（待たない）。押した命令で画面が移っても、触った所が残る
  if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') touched(wc, Number(params.x), Number(params.y), true);
  await wc.debugger.sendCommand(method, params);
  // 押す・打つ先をタブの上に枠で出す（ai-pointer.ts。テストの実行は中継の側で同じことをする）。
  // 入力の命令を通した後に、待たずに（押す前に別の命令を待つと、実アプリでテストの押下が届かなかった）
  if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') void pointAt(wc, Number(params.x), Number(params.y), POINTER_LINGER_MS);
  else if (method === 'Input.insertText' || (method === 'Input.dispatchKeyEvent' && params.type !== 'keyUp')) void pointFocused(wc, POINTER_LINGER_MS);
};

/**
 * 指し先のファイルの欄に印を付ける（指し先がファイルの欄でなければ、その中・ラベルの先・ページに 1 つだけある欄）。
 * 印の値を返す。見つからない・決まらないときは理由（'none' | 'many'）
 */
const markFileInput = (target: string, mark: string): string => `(() => {
  const t = ${target};
  const isFile = (e) => e && e.tagName === 'INPUT' && e.type === 'file';
  const el = t && window.__echoFind ? window.__echoFind(t) : null;
  let input = isFile(el) ? el : null;
  if (!input && el) input = el.querySelector?.('input[type=file]') || (isFile(el.control) ? el.control : null) || el.closest?.('label')?.querySelector('input[type=file]') || null;
  if (!input) {
    const all = Array.from(document.querySelectorAll('input[type=file]'));
    if (all.length === 0) return 'none';
    if (all.length > 1) return 'many';
    input = all[0];
  }
  if (input.disabled) return 'disabled';
  input.setAttribute('data-echo-upload', ${JSON.stringify(mark)});
  return input.multiple ? 'multiple' : 'single';
})()`;

/** 印を付けたファイルの欄にファイルを入れる（CDP。人がファイルを選んだのと同じく change が起きる） */
async function setFiles(wc: DrivenPage, mark: string, paths: string[]): Promise<boolean> {
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  const doc = (await wc.debugger.sendCommand('DOM.getDocument', { depth: 0 })) as { root: { nodeId: number } };
  const q = (await wc.debugger.sendCommand('DOM.querySelector', { nodeId: doc.root.nodeId, selector: `[data-echo-upload="${mark}"]` })) as { nodeId: number };
  if (!q.nodeId) return false;
  await wc.debugger.sendCommand('DOM.setFileInputFiles', { nodeId: q.nodeId, files: paths });
  await wc.debugger.sendCommand('DOM.removeAttribute', { nodeId: q.nodeId, name: 'data-echo-upload' }).catch(() => undefined);
  return true;
}

const KEY_CODES: Record<string, [number, string?]> = {
  Enter: [13, '\r'],
  Tab: [9],
  Escape: [27],
  Backspace: [8],
  Delete: [46],
  Space: [32, ' '],
  ArrowUp: [38],
  ArrowDown: [40],
  ArrowLeft: [37],
  ArrowRight: [39],
  Home: [36],
  End: [35],
  PageUp: [33],
  PageDown: [34],
};

export type CdpKey = { key: string; code: string; windowsVirtualKeyCode: number; modifiers: number; text?: string };

/**
 * Playwright と同じ書き方のキー（Enter・Shift+Tab・ControlOrMeta+a）を CDP の Input.dispatchKeyEvent の中身に。
 * modifiers は Alt=1・Ctrl=2・Meta=4・Shift=8。修飾キー付きの文字は文字を打たない（ショートカット）
 */
export function cdpKey(spec: string, mac: boolean): CdpKey | null {
  const parts = spec.split('+').filter(Boolean);
  const name = parts[parts.length - 1];
  if (!name) return null;
  const mods = parts.slice(0, -1);
  let modifiers = 0;
  for (const m of mods) {
    if (m === 'Alt') modifiers |= 1;
    else if (m === 'Control') modifiers |= 2;
    else if (m === 'Meta') modifiers |= 4;
    else if (m === 'Shift') modifiers |= 8;
    else if (m === 'ControlOrMeta') modifiers |= mac ? 4 : 2;
    else return null;
  }
  const known = KEY_CODES[name];
  if (known) {
    const [vk, text] = known;
    return { key: name === 'Space' ? ' ' : name, code: name, windowsVirtualKeyCode: vk, modifiers, ...(text && (modifiers & 7) === 0 ? { text } : {}) };
  }
  if (name.length === 1) {
    const upper = name.toUpperCase();
    const code = /[A-Z]/.test(upper) ? `Key${upper}` : /[0-9]/.test(name) ? `Digit${name}` : '';
    return { key: name, code, windowsVirtualKeyCode: upper.charCodeAt(0), modifiers, ...((modifiers & 7) === 0 ? { text: name } : {}) };
  }
  return null;
}

async function pressKey(wc: DrivenPage, spec: string): Promise<boolean> {
  const k = cdpKey(spec, process.platform === 'darwin');
  if (!k) return false;
  const { text, ...rest } = k;
  await cdp(wc, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...rest, ...(text ? { text, unmodifiedText: text } : {}) });
  await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...rest });
  return true;
}

/** 1 文字ずつキーを打つ（1 桁ずつの欄で、打つと次の欄へ進むページにも届く） */
export async function typeKeys(wc: DrivenPage, text: string): Promise<void> {
  for (const ch of text) await pressKey(wc, ch);
}

/** CDP の buttons（押している間のボタンの組）。left = 1・right = 2・middle = 4 */
const BUTTONS = { left: 1, right: 2, middle: 4 } as const;

/**
 * button: right は右クリック（右クリックのメニュー）、middle はホイールクリック（#1464）。省略は左。
 * double はダブルクリック（clickCount 1 → 2 と続けて押す。2 回目で dblclick が起きる）
 */
async function clickAt(wc: DrivenPage, x: number, y: number, hoverOnly = false, button: keyof typeof BUTTONS = 'left', double = false): Promise<void> {
  await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  if (hoverOnly) return;
  for (let clickCount = 1; clickCount <= (double ? 2 : 1); clickCount++) {
    await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: BUTTONS[button], clickCount });
    await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount });
  }
}

/** 入力欄にフォーカスして中身を全部選ぶ（打つと置き換わる） */
const focusAndSelect = (target: string) => `(() => {
  const el = window.__echoFind ? window.__echoFind(${target}) : null;
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (el.isContentEditable) {
    const r = document.createRange();
    r.selectNodeContents(el);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  } else if (typeof el.select === 'function') {
    el.select();
  }
  return document.activeElement === el || el.contains(document.activeElement);
})()`;

const valueOf = (target: string) => `(() => {
  const el = window.__echoFind ? window.__echoFind(${target}) : null;
  if (!el) return null;
  return el.isContentEditable ? el.innerText : el.value;
})()`;

const focusOnly = (target: string) => `(() => {
  const el = window.__echoFind ? window.__echoFind(${target}) : null;
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.focus();
  return true;
})()`;

/** 手を 1 つ起こして、落ち着くまで待つ。reason は手の文を繰り返さない（呼ぶ側が「手の文: 理由」にする） */
export async function drivePage(wc: DrivenPage, step: DriveStep, host: DriveHost, cancelled: () => boolean, guard?: ActionGuard): Promise<DriveResult> {
  const s = step as Record<string, unknown> & { action: string; describe: string };
  const notFound: DriveResult = { ok: false, reason: t('要素が見つかりませんでした（読み直して名前を確かめる）') };
  try {
    if (cancelled()) return { ok: false, reason: t('自動確認を停止しました') };
    // Check again after waiting for the control. The checked node and its label
    // must still match; a redraw cannot silently substitute a different action.
    const stamp = `echo-${Date.now()}-${Math.random()}`;
    const inspect = async (remember = false, point?: Located, focused = false): Promise<void> => {
      if (!guard) return;
      const probe = await inPage<{ target: ActionTarget | null; same: boolean }>(wc, `(() => {
        const found = window.__echoFind ? window.__echoFind(${targetOf(s)}) : null;
        // shadow root の上では host へ出て続ける（押す点が部品の中の slot 等でも同じボタンになる）
        // 木の上に何も無いときは、記録と同じく slot を通って部品の中の押せる要素を探す
        const control = (el) => {
          const want = 'button,a,input,select,textarea,[role="button"],[role="link"]';
          for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement || cur.getRootNode().host) if (cur.matches(want)) return cur;
          for (let cur = el; cur && cur.nodeType === 1; cur = cur.assignedSlot || cur.parentElement || cur.getRootNode().host) if (cur.matches(want)) return cur;
          return el;
        };
        // 押す点の最前面。文書からは host が返るので、locate と同じく open root を降りる
        const deepAt = (x, y) => {
          let top = document.elementFromPoint(x, y);
          while (top && top.shadowRoot) {
            const inner = top.shadowRoot.elementFromPoint(x, y);
            if (!inner || inner === top) break;
            top = inner;
          }
          return top;
        };
        const el = control(found);
        // 危ない操作の判定に使う文字は、open な shadow root・slot の中まで全部読む（見た目で隠れた文字も含め、多めに読む側に倒す）。
        // 前の読み方（innerText 等）は捨てずに先に置き、部品の中の文字は「境目に空白なし」と「空白あり」の両方を足す
        const deepText = (node, sep) => {
          if (!node) return '';
          if (node.nodeType === 3) return node.textContent || '';
          if (node.nodeType !== 1 && node.nodeType !== 11) return '';
          if (node.nodeType === 1 && /^(SCRIPT|STYLE|TEMPLATE)$/.test(node.tagName)) return '';
          if (node.tagName === 'SLOT') {
            const assigned = node.assignedNodes({ flatten: true });
            if (assigned.length) return assigned.map((n) => deepText(n, sep)).join(sep);
          }
          return Array.from((node.shadowRoot || node).childNodes).map((n) => deepText(n, sep)).join(sep);
        };
        const deepBoth = (node) => [deepText(node, ''), deepText(node, ' ')].map((t) => t.replace(/\\s+/g, ' ').trim().slice(0, 4000)).join(' ');
        const composedClosest = (start, sel) => {
          for (let cur = start; cur && cur.nodeType === 1; cur = cur.assignedSlot || cur.parentElement || cur.getRootNode().host) if (cur.matches(sel)) return cur;
          return null;
        };
        const hasShadow = (n) => Boolean(n && (n.shadowRoot || n.querySelector('slot') || Array.from(n.querySelectorAll('*')).some((c) => c.shadowRoot)));
        const lightName = el ? el.getAttribute('aria-label') || el.innerText || (['submit','button','reset'].includes(el.type) ? el.value : '') || Array.from(el.labels || []).map(l => l.innerText).join(' ') || el.getAttribute('placeholder') || '' : '';
        const dialogEl = el ? composedClosest(el, '[role="dialog"],dialog') : null;
        const target = el ? {
          name: hasShadow(el) ? lightName + ' ' + deepBoth(el) : lightName,
          type: el.type || '', autocomplete: el.autocomplete || '',
          href: composedClosest(el, 'a')?.href || '',
          opens: !(el.type === 'submit' && el.form) && el.matches('[role="tab"],summary,[aria-haspopup]:not([aria-haspopup="false"]),[aria-expanded]'),
          dialog: dialogEl ? (dialogEl.innerText || '').slice(0, 4000) + (hasShadow(dialogEl) || dialogEl.getRootNode().host ? ' ' + deepBoth(dialogEl) : '') : '',
        } : null;
        if (${Boolean(s.reviewInput)} && target) {
          const name = window.__echoTarget?.(el)?.name || '';
          const matches = Array.from(document.querySelectorAll('input,textarea')).filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' && window.__echoTarget?.(node)?.name === name);
          target.input = { name, empty: el.value === '', unique: matches.length === 1 && matches[0] === el };
        }
        const mark = window.__echoActionGuard;
        const fingerprint = JSON.stringify(target);
        const point = ${point ? JSON.stringify({ x: point.x, y: point.y }) : 'null'};
        const same = (!${Boolean(s.reviewInput)} || location.href === ${JSON.stringify(s.reviewInputUrl ?? '')}) && (${remember} || Boolean(mark && mark.stamp === ${JSON.stringify(stamp)} && mark.el === el && mark.url === location.href && mark.fingerprint === fingerprint && (!point || control(deepAt(point.x, point.y)) === el) && (!${focused} || document.activeElement === el)));
        if (${remember}) window.__echoActionGuard = { stamp: ${JSON.stringify(stamp)}, el, url: location.href, fingerprint };
        return { target, same };
      })()`);
      if (!probe?.same || cancelled()) throw new Error(t('操作対象が変わりました。画面を読み直してください'));
      const reason = guard(probe.target);
      if (reason) throw new Error(reason);
    };
    await inspect(true);
    switch (s.action) {
      case 'goto': {
        // 開く先は Step の path。url と書かれても受ける（CLI を使うエージェントがよく書く）
        const raw = String(s.path ?? s.url ?? '').trim();
        if (!raw) return { ok: false, reason: t('開く URL がありません') };
        let url: string;
        try {
          url = new URL(raw, host.baseUrl).toString();
        } catch {
          return { ok: false, reason: t('「{url}」は URL として読めません', { url: raw }) };
        }
        // AI・CLI が開けるのは Web のページだけ（file: 等で手元のファイルを読ませない #1368）。人が URL 欄に打つのは別の口
        if (!/^https?:$/.test(new URL(url).protocol)) {
          return { ok: false, reason: t('開けるのは http:// か https:// のページだけです: {url}', { url: raw }) };
        }
        await host.go(url);
        break;
      }
      case 'back':
      case 'forward':
      case 'reload':
        host.navigate(s.action);
        break;
      case 'click':
      case 'hover': {
        const p = await locate(wc, s, cancelled, s.action === 'click' ? 'clickable' : 'none');
        if (!p) return notFound;
        const blocked = s.action === 'click' ? blockedReason(p) : null;
        if (blocked) return { ok: false, reason: blocked };
        await inspect(false, p);
        await clickAt(wc, p.x, p.y, s.action === 'hover', s.action === 'click' && typeof s.button === 'string' && s.button in BUTTONS ? (s.button as keyof typeof BUTTONS) : 'left', s.action === 'click' && s.double === true);
        break;
      }
      case 'fill': {
        if (s.valueFrom) return { ok: false, reason: t('秘密の値（valueFrom）は入れられません。利用者に入れてもらう') };
        const value = String(s.value ?? '');
        const target = targetOf(s);
        const p = await locate(wc, s, cancelled, 'enabled');
        if (!p) return notFound;
        if (p.disabled) return { ok: false, reason: t('入力欄が無効（入れられない状態）のままでした') };
        await inspect();
        if (!(await inPage<boolean>(wc, focusAndSelect(target)))) return notFound;
        await inspect(false, undefined, Boolean(s.reviewInput));
        if (value) await cdp(wc, 'Input.insertText', { text: value });
        else await pressKey(wc, 'Backspace');
        // ページにフォーカスが無いと打った文字が届かないことがある。そのときは入力の同期と同じやり方で入れる
        const now = await inPage<string>(wc, valueOf(target));
        if (!s.reviewInput && now !== null && now.replace(/\s+/g, ' ').trim() !== value.replace(/\s+/g, ' ').trim()) {
          if ((await inPage<string>(wc, mirrorScript(s as Step), true)) !== 'ok') return { ok: false, reason: t('値を入れられませんでした') };
        }
        if (s.reviewInput) {
          // Preserve native rejection/maxlength behavior; never force the payload into the DOM.
          if (cancelled()) return { ok: false, reason: t('自動確認を停止しました') };
          await pressKey(wc, 'Tab');
          await settle(wc);
          const validity = await inPage<{ length: number; valid: boolean; failures: string[] }>(wc, `(() => { const el = window.__echoFind?.(${target}), mark = window.__echoActionGuard; return el && el.validity && mark?.el === el && mark.url === location.href ? { length: el.value.length, valid: el.validity.valid, failures: ['valueMissing','typeMismatch','patternMismatch','tooLong','tooShort','rangeUnderflow','rangeOverflow','stepMismatch','badInput','customError'].filter(key => el.validity[key]) } : null; })()`);
          return { ok: true, note: validity ? JSON.stringify({ inputValidation: validity }) : 'Input tried; field no longer available for native validation.' };
        }
        break;
      }
      case 'select': {
        if (!(await locate(wc, s, cancelled))) return notFound;
        // 人と同じく先にフォーカスを移す（前の入力欄の change = 記録の「入力」が、選ぶより先に出る）
        await inPage<boolean>(wc, focusOnly(targetOf(s)));
        await inspect();
        const r = await inPage<string>(wc, mirrorScript(s as Step), true);
        if (r !== 'ok') return { ok: false, reason: t('「{value}」を選べませんでした（選べるものを読み直す）', { value: String(s.value ?? '') }) };
        break;
      }
      case 'press': {
        if (hasTarget(s)) {
          if (!(await locate(wc, s, cancelled))) return notFound;
          if (!(await inPage<boolean>(wc, focusOnly(targetOf(s))))) return notFound;
        }
        await inspect();
        if (!(await pressKey(wc, String(s.key ?? '')))) return { ok: false, reason: t('キー「{key}」は押せません（Enter・Tab・Escape・矢印・Shift+Tab・ControlOrMeta+a など）', { key: String(s.key ?? '') }) };
        break;
      }
      case 'scroll': {
        const by = typeof s.by === 'number' ? s.by : null;
        const to = s.to === 'start' || s.to === 'end' ? s.to : null;
        const target = hasTarget(s) ? targetOf(s) : 'null';
        const ok = await inPage<boolean>(
          wc,
          `(() => {
  const t = ${target};
  const el = t ? (window.__echoFind ? window.__echoFind(t) : null) : document.scrollingElement || document.documentElement;
  if (!el) return false;
  const to = ${JSON.stringify(to)};
  const by = ${JSON.stringify(by)};
  if (to === 'end') el.scrollTop = el.scrollHeight;
  else if (to === 'start') el.scrollTop = 0;
  else if (by !== null) el.scrollBy(0, by);
  else if (t) el.scrollIntoView({ block: 'center' });
  else el.scrollBy(0, innerHeight * 0.8);
  return true;
})()`,
        );
        if (!ok) return notFound;
        break;
      }
      case 'upload': {
        // 上げるファイルは file（1 つ）か files（複数）。実体は host が許した 2 か所（code-runs/・files/）からだけ
        const refs = (Array.isArray(s.files) ? s.files : [s.file]).filter((v): v is string => typeof v === 'string' && v.trim() !== '');
        if (refs.length === 0) return { ok: false, reason: t('上げるファイル（file）がありません') };
        if (!host.uploadPath) return { ok: false, reason: t('このブラウザではファイルを上げられません') };
        const paths: string[] = [];
        for (const ref of refs) {
          const r = host.uploadPath(ref);
          if ('problem' in r) return { ok: false, reason: r.problem };
          paths.push(r.path);
        }
        // ファイルの欄は隠してあることが多いので、見える所へは動かさない（markFileInput が欄を決める）
        await inspect();
        const mark = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        const kind = await inPage<string>(wc, markFileInput(hasTarget(s) ? targetOf(s) : 'null', mark));
        if (kind === 'none' || kind === null) return { ok: false, reason: t('ファイルを選ぶ欄が見つかりませんでした') };
        if (kind === 'many') return { ok: false, reason: t('ファイルを選ぶ欄が複数あります。どの欄かを role と名前・selector で指す') };
        if (kind === 'disabled') return { ok: false, reason: t('ファイルを選ぶ欄が無効（選べない状態）でした') };
        if (kind === 'single' && paths.length > 1) return { ok: false, reason: t('この欄は 1 つしか選べません。1 つずつ上げる') };
        if (!(await setFiles(wc, mark, paths))) return { ok: false, reason: t('ファイルを選ぶ欄が見つかりませんでした') };
        break;
      }
      default:
        return { ok: false, reason: t('「{action}」はこのブラウザではまだできません（押す・入れる・選ぶ・キー・スクロール・ファイルを上げる・開く・戻る・進む・再読み込み）', { action: s.action }) };
    }
    await settle(wc);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: t('できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }) };
  }
}
