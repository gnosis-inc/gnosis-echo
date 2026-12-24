/**
 * 映した Android の画面への人の操作を、adb の命令に直す（純粋。#1005）。
 * 押してから離すまでの動きで tap と swipe を分ける（押している間の状態は呼ぶ側が持ち回る）。
 */
import type { MirrorInput } from './app-mirror.ts';

/** 押している指（down の位置と時刻。離したときに tap か swipe かを決める） */
export type Touch = { x: number; y: number; at: number; lastX: number; lastY: number } | null;

/** 呼ぶ側が持ち回る状態（押している指と、押している修飾キー） */
export type InputState = { touch: Touch; mods: Set<string> };

export function newInputState(): InputState {
  return { touch: null, mods: new Set() };
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/** これより動かなければ tap（端末の px） */
const TAP_SLOP = 12;

/** よく使うキーの keyevent（https://developer.android.com/reference/android/view/KeyEvent） */
const KEYCODES: Record<string, number> = {
  Enter: 66,
  Backspace: 67,
  Tab: 61,
  Escape: 111,
  Delete: 112,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93,
};
const KEYCODE_BACK = 4;

/**
 * `adb shell input text` に渡す文字。adb shell は端末のシェルを通すので一重引用で包み、空白は %s にする。
 * ASCII の印字できる文字だけ打てる（input text の制限）。打てない文字があれば null
 */
export function adbText(text: string): string | null {
  if (!text || !/^[\x20-\x7e]+$/.test(text)) return null;
  const spaced = text.replace(/%/g, '\\%').replace(/ /g, '%s');
  return `'${spaced.replace(/'/g, `'\\''`)}'`;
}

/** 端末に打てない文字（ASCII の印字できる文字・改行以外。日本語など）を含む操作か。画面で知らせるのに使う */
export function textUnsupported(input: MirrorInput): boolean {
  const text = input.kind === 'text' ? input.text : input.kind === 'key' && input.event === 'down' && [...input.key].length === 1 ? input.key : '';
  return /[^\x20-\x7e\r\n]/.test(text);
}

/**
 * 人の操作 1 つを、adb の引数の並び（`adb -s <serial>` の後ろ）にする。何も送らないなら空。
 * size は端末の画面の px（割合の座標をこれで直す）
 */
export function androidCommands(input: MirrorInput, size: { width: number; height: number }, state: InputState, now: number): string[][] {
  const at = (x: number, y: number) => ({ x: Math.round(Math.min(1, Math.max(0, x)) * (size.width - 1)), y: Math.round(Math.min(1, Math.max(0, y)) * (size.height - 1)) });
  switch (input.kind) {
    case 'mouse': {
      // 右・中のボタンは端末に無い
      if ((input.button ?? 'left') !== 'left') return [];
      const p = at(input.x, input.y);
      if (input.event === 'down') {
        state.touch = { x: p.x, y: p.y, at: now, lastX: p.x, lastY: p.y };
        return [];
      }
      const t = state.touch;
      if (!t) return [];
      if (input.event === 'move') {
        t.lastX = p.x;
        t.lastY = p.y;
        return [];
      }
      state.touch = null;
      if (Math.hypot(p.x - t.x, p.y - t.y) < TAP_SLOP) return [['shell', 'input', 'tap', String(t.x), String(t.y)]];
      const ms = Math.min(2000, Math.max(100, now - t.at));
      return [['shell', 'input', 'swipe', String(t.x), String(t.y), String(p.x), String(p.y), String(ms)]];
    }
    case 'wheel': {
      // ホイールの下向き = 指を上へ滑らせる。動きは画面の 4 割まで
      const p = at(input.x, input.y);
      const limit = Math.round(size.height * 0.4);
      const dy = Math.max(-limit, Math.min(limit, Math.round(input.dy)));
      const dx = Math.max(-limit, Math.min(limit, Math.round(input.dx)));
      if (dx === 0 && dy === 0) return [];
      const to = at((p.x - dx) / Math.max(1, size.width - 1), (p.y - dy) / Math.max(1, size.height - 1));
      return [['shell', 'input', 'swipe', String(p.x), String(p.y), String(to.x), String(to.y), '200']];
    }
    case 'text': {
      // 改行は Enter として送る（貼り付けた複数行）。打てない文字が混ざれば何も送らない（textUnsupported で知らせる）
      if (textUnsupported(input)) return [];
      const out: string[][] = [];
      input.text.split(/\r\n|\r|\n/).forEach((line, i) => {
        if (i > 0) out.push(['shell', 'input', 'keyevent', String(KEYCODES.Enter)]);
        const text = adbText(line);
        if (text) out.push(['shell', 'input', 'text', text]);
      });
      return out;
    }
    case 'nav':
      return input.action === 'back' ? [['shell', 'input', 'keyevent', String(KEYCODE_BACK)]] : [];
    case 'key': {
      if (MODIFIERS.has(input.key)) {
        if (input.event === 'down') state.mods.add(input.key);
        else state.mods.delete(input.key);
        return [];
      }
      if (input.event !== 'down') return [];
      // ⌘・Ctrl・Alt を押しながらのキーは echo 側のショートカット。端末には打たない（Shift は大文字のために通す）
      if ([...state.mods].some((m) => m !== 'Shift')) return [];
      const code = KEYCODES[input.key];
      if (code !== undefined) return [['shell', 'input', 'keyevent', String(code)]];
      // 修飾キー以外の 1 文字は文字として打つ
      const text = [...input.key].length === 1 ? adbText(input.key) : null;
      return text ? [['shell', 'input', 'text', text]] : [];
    }
  }
}
