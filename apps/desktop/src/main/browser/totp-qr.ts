import type { NativeImage } from 'electron';
import jsQR from 'jsqr';
import { parseTotp } from '@gnosis-echo/core';

/**
 * 2 段階認証の設定画面に出る QR コード（otpauth://totp/...）を、ページの写しから読む。
 * 鍵が文字で出ないサイトでも、echo の中だけで認証アプリの鍵を登録できるようにする（#470）。
 * 写しは読むだけで、どこにも残さない。
 */

/** other.secret = 認証アプリの鍵らしい（otpauth://）が、ここでは使えない形（hotp・読めない鍵） */
export type QrRead = { kind: 'totp'; uri: string; label?: string } | { kind: 'other'; secret?: boolean } | { kind: 'none' };

/**
 * 画素（RGBA か BGRA。白黒の QR を読むので R と B の並びは問わない）から QR を探す。
 * otpauth://totp で読める鍵なら totp、QR はあるが認証アプリの鍵でないなら other
 */
export function readTotpQr(pixels: Uint8Array | Uint8ClampedArray, width: number, height: number, invert = true): QrRead {
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return { kind: 'none' };
  const data = pixels instanceof Uint8ClampedArray ? pixels : new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, width * height * 4);
  // 暗い画面に白い QR を出すサイトもあるので、反転も試す
  const found = jsQR(data, width, height, { inversionAttempts: invert ? 'attemptBoth' : 'dontInvert' });
  if (!found) return { kind: 'none' };
  const text = found.data.trim();
  if (!/^otpauth:\/\/totp\//i.test(text) || !parseTotp(text)) return /^otpauth:/i.test(text) ? { kind: 'other', secret: true } : { kind: 'other' };
  return { kind: 'totp', uri: text, label: labelOf(text) };
}

/** 画面に出す名前（発行元とアカウント名。鍵は出さない） */
function labelOf(uri: string): string | undefined {
  try {
    const u = new URL(uri);
    const name = decodeURIComponent(u.pathname.replace(/^\//, '')).trim();
    const issuer = u.searchParams.get('issuer')?.trim();
    if (issuer && name && !name.startsWith(`${issuer}:`)) return `${issuer}: ${name}`;
    return name || issuer || undefined;
  } catch {
    return undefined;
  }
}

/** 焦点のある欄（同じ origin の iframe・shadow DOM の中まで辿る）。中を読めない枠に焦点があれば null（そこへは打たない） */
const FOCUSED_JS = `const focused = () => {
    let a = document.activeElement;
    for (let i = 0; a && i < 10; i++) {
      if (a.tagName === 'IFRAME' || a.tagName === 'FRAME') {
        let d = null;
        try { d = a.contentDocument; } catch {}
        if (!d) return null;
        a = d.activeElement;
      } else if (a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      else break;
    }
    return a && (a.tagName === 'IFRAME' || a.tagName === 'FRAME') ? null : a;
  };`;

/** 打つ欄の印の期限（記録が欄を離れたときに届く分まで。過ぎた後の人の入力はふつうに記録する） */
export const TYPED_MARK_MS = 30_000;

/**
 * コードを打つ欄に焦点を置く。置けたら true。焦点が同じ origin の iframe・shadow DOM の中なら、その中の欄を見る。
 * 中を読めない枠（別の origin。埋め込みのチャット・決済など）に焦点があれば打たない（鍵を覚えたサイトの外に渡さない）。
 * 焦点が無ければ one-time-code → 数字の短い欄 → 名前がコードらしい欄の順で、見えている空の欄を選ぶ。
 * 値の入ったパスワード欄・検索欄のような関係ない欄には打たない（見つからなければ false で人に欄を押してもらう）。
 * 1 桁ずつの欄は組の先頭から（前の値は組ごと消す）、ふつうの欄は前の値を消してから打つ。
 * 打つ欄（1 桁ずつなら組の全部）は __echoTypedCode に期限つきで入れる。記録の側がメニューから打ったコードと見分け
 * （履歴に残さない・手順ではコードの欄にする）、打つ前の 1 文字ごとに焦点がこの欄にあるかを CODE_FOCUS_OK で確かめる
 */
export const focusCodeField = (replace = false) => `(() => {
  ${FOCUSED_JS}
  const text = (e) => e && e.tagName === 'INPUT' && ['text', 'tel', 'number', 'password', ''].includes(e.type);
  const usable = (e) => e && !e.disabled && !e.readOnly;
  if (document.activeElement && !focused()) return false;
  const a = focused();
  let c = null;
  if (usable(a) && text(a) && !(a.type === 'password' && a.value)) c = a;
  else {
    const shown = (e) => e.getClientRects().length > 0;
    const fields = [...document.querySelectorAll('input')].filter((e) => usable(e) && text(e) && e.type !== 'password' && shown(e));
    const empty = fields.filter((e) => !e.value);
    const named = (e) => /otp|totp|mfa|2fa|two.?factor|one.?time|verif|token|passcode|code|認証|コード|確認/i.test([e.name, e.id, e.placeholder, e.getAttribute('aria-label') || ''].join(' '));
    const short = (e) => e.inputMode === 'numeric' || (e.maxLength >= 1 && e.maxLength <= 8);
    c = (${replace} && (fields.find((e) => e.autocomplete === 'one-time-code') || fields.find((e) => short(e) && named(e)))) || empty.find((e) => e.autocomplete === 'one-time-code') || empty.find((e) => short(e) && named(e)) || empty.find(short) || empty.find(named) || null;
  }
  if (!c) return false;
  const win = c.ownerDocument.defaultView;
  const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set;
  const clear = (e) => {
    if (!e.value) return;
    set.call(e, '');
    e.dispatchEvent(new Event('input', { bubbles: true }));
  };
  let group = [c];
  if (c.maxLength === 1) {
    const root = c.form || c.parentElement;
    if (root) group = [...root.querySelectorAll('input')].filter((e) => e.maxLength === 1 && usable(e) && text(e));
    if (!group.includes(c)) group = [c];
  }
  group.forEach(clear);
  c = group[0];
  const marks = win.__echoTypedCode || (win.__echoTypedCode = new WeakMap());
  const until = Date.now() + ${TYPED_MARK_MS};
  group.forEach((e) => marks.set(e, until));
  c.focus();
  // 焦点を置いたときのページの処理で、別の欄・中を読めない枠へ移っていたら打たない
  const now = focused();
  return Boolean(now && group.includes(now));
})()`;

export const FOCUS_CODE_FIELD = focusCodeField();

/** いまの焦点が、FOCUS_CODE_FIELD が印を付けた欄か（打つ前の 1 文字ごとに見る。別の枠・欄へ移っていれば打つのをやめる） */
export const CODE_FOCUS_OK = `(() => {
  ${FOCUSED_JS}
  const a = focused();
  const marks = a && a.ownerDocument.defaultView.__echoTypedCode;
  return Boolean(marks && marks.get && (marks.get(a) || 0) > Date.now());
})()`;

/**
 * 写しを残す・渡す前に、認証アプリの鍵（QR・文字）が画面に出ていないかを見る。pageText = そのページの見えている文字。
 * 出ているとみなすのは: 文字に鍵（otpauth:// か、2 段階認証の設定画面の鍵らしい英数字）がある／認証アプリの QR が読める／
 * 2 段階認証の設定画面で何かの QR がある（QR が並ぶと読めた 1 つだけでは鍵の QR を見落とすため）。
 * QR は縮める倍率によって読めたり読めなかったりするので 2 つの幅で見て、暗い画面の白い QR のために小さい方は反転も見る
 * （実際のページで 1 枚 50 ms 前後）。full = 元の大きさでも見る（元の大きさのまま渡す写し用）
 */
export function secretOnShot(img: NativeImage, pageText: string, full = false): boolean {
  if (maskTotpText(pageText) !== pageText) return true;
  const setup = TWO_FACTOR_WORDS.test(pageText);
  const w = img.getSize().width;
  if (w <= 0) return false;
  const tries: Array<[NativeImage, boolean]> = GUARD.filter(([width]) => width < w).map(([width, invert]) => [img.resize({ width }), invert]);
  if (full || tries.length < GUARD.length) tries.unshift([img, true]);
  return tries.some(([im, invert]) => {
    const r = scan(im, invert);
    return r.kind === 'totp' || (r.kind === 'other' && (r.secret === true || setup));
  });
}

/** 写しに認証アプリの QR が写っているか（ページの文字を読めない写し用） */
export function hasTotpQr(img: NativeImage, full = false): boolean {
  return secretOnShot(img, '', full);
}

/** ページの見えている文字（写しの守り用。長いページは先頭だけ） */
export const PAGE_TEXT_JS = `(document.body ? document.body.innerText : '').slice(0, 200000)`;

/** [幅, 反転も見るか] */
const GUARD: Array<[number, boolean]> = [
  [1024, false],
  [640, true],
];

/** 写しから QR を読む。読めないときは縮めてもう一度（細かすぎる高密度の写し用） */
export function readQrFromImage(img: NativeImage): QrRead {
  let best: QrRead = { kind: 'none' };
  const w = img.getSize().width;
  for (const im of [img, ...[1024, 640].filter((x) => x < w).map((width) => img.resize({ width }))]) {
    const r = scan(im, true);
    if (r.kind === 'totp') return r;
    if (r.kind === 'other') best = r;
  }
  return best;
}

function scan(im: NativeImage, invert: boolean): QrRead {
  const bmp = im.toBitmap();
  const { width, height } = im.getSize();
  // toBitmap は画面の倍率の画素数で返ることがあるので、数から幅を出す
  const scale = Math.sqrt(bmp.length / 4 / Math.max(1, width * height)) || 1;
  return readTotpQr(bmp, Math.round(width * scale), Math.round(height * scale), invert);
}

/** 2 段階認証の設定画面らしい語（このときだけ、文字で出た鍵らしい英数字も伏せる） */
const TWO_FACTOR_WORDS = /otpauth|authenticator|two.?factor|2fa|mfa|totp|setup key|secret key|2 ?段階|二段階|認証アプリ|多要素/i;
const MASK = '[secret hidden]';
/** 鍵として伏せる長さ（base32 で 16 文字 = 80 ビット。これより短い鍵は認証アプリでもまず使われない） */
const KEY_MIN = 16;

/**
 * ページの文字を AI・会話に渡す前に、認証アプリの鍵を伏せる。otpauth:// はいつでも。
 * 2 段階認証の設定画面らしいときは、文字で出た鍵らしい英数字（数字の有無・長さによらない）も伏せる:
 * 大文字だけか小文字だけの base32 の 16 文字以上の語、または同じ長さ・同じ大小文字の組を空白かハイフンで区切って並べた 16 文字以上
 */
export function maskTotpText(text: string): string {
  const out = text.replace(/otpauth:\/\/[^\s"'<>)\]]+/gi, MASK);
  if (!TWO_FACTOR_WORDS.test(text)) return out;
  return out.replace(/\b[a-z2-7]+(?:[ -][a-z2-7]+)*\b/gi, maskRun);
}

/** 区切られた語の並びのうち、鍵らしい所だけを伏せる */
function maskRun(run: string): string {
  const parts = run.split(/([ -])/);
  const words = parts.filter((_, k) => k % 2 === 0);
  const out: string[] = [];
  const caseOf = (w: string) => (w === w.toUpperCase() ? 'u' : w === w.toLowerCase() ? 'l' : 'm');
  for (let i = 0; i < words.length; ) {
    // i から、同じ長さ・同じ大小文字の組が続く所まで（最後の 1 つは短くてよい）
    const len = words[i].length;
    let j = i + 1;
    if (len >= 2 && len <= 8 && caseOf(words[i]) !== 'm') {
      while (j < words.length && words[j].length === len && caseOf(words[j]) === caseOf(words[i])) j++;
      if (j < words.length && j - i >= 2 && words[j].length < len && caseOf(words[j]) === caseOf(words[i])) j++;
    }
    const total = words.slice(i, j).reduce((n, w) => n + w.length, 0);
    // 鍵は大文字だけか小文字だけ（backupCodeDescription のような名前は伏せない）
    const key = (j - i >= 2 && total >= KEY_MIN) || (j - i === 1 && len >= KEY_MIN && caseOf(words[i]) !== 'm');
    out.push(key ? MASK : words.slice(i, j).map((w, k) => (k === 0 ? w : parts[2 * (i + k) - 1] + w)).join(''));
    if (j < words.length) out.push(parts[2 * j - 1]);
    i = j;
  }
  return out.join('');
}
