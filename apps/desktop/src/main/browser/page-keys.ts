// ページに焦点があるときのキー。アプリ側のショートカット（⌘F = 一覧の検索、⌘1〜5 = パネル）と重なるものは
// メニューの accelerator にできないので、ページの before-input-event で拾う。
// 拡大もここ: JIS 配列の ⌘;・⌘⇧;（+）はメニューの accelerator では拾えない（ページには届く）

export type PageKey =
  | { type: 'find' }
  /** n 番目のタブ（9 は最後のタブ。普通のブラウザと同じ） */
  | { type: 'tab'; n: number }
  | { type: 'tab-step'; delta: 1 | -1 }
  /** 拡大・縮小（0 = 元の大きさ） */
  | { type: 'zoom'; dir: 1 | -1 | 0 }
  /** echo の画面そのものの拡大・縮小（ページは変えない） */
  | { type: 'ui-zoom'; dir: 1 | -1 | 0 }
  /** 検索しているときの Esc（検索欄を閉じる） */
  | { type: 'find-close' };

export type InputLike = { type: string; key: string; code: string; meta: boolean; control: boolean; shift: boolean; alt: boolean };

export function pageKey(input: InputLike, mac: boolean): PageKey | null {
  if (input.type !== 'keyDown') return null;
  const mod = mac ? input.meta : input.control;
  const other = mac ? input.control : input.meta;
  // Ctrl+PageUp / PageDown（Windows・Linux の普通のブラウザ。mac でも Chrome は効く）
  if (input.control && !input.meta && !input.alt && !input.shift && (input.key === 'PageUp' || input.key === 'PageDown')) {
    return { type: 'tab-step', delta: input.key === 'PageUp' ? -1 : 1 };
  }
  if (!mod || other) return null;
  if (!input.shift && !input.alt && input.key.toLowerCase() === 'f') return { type: 'find' };
  if (!input.alt && (['+', '=', ';'].includes(input.key) || input.code === 'Equal' || input.code === 'Semicolon' || input.code === 'NumpadAdd')) return { type: 'zoom', dir: 1 };
  if (!input.alt && (input.key === '-' || input.code === 'Minus' || input.code === 'NumpadSubtract')) return { type: 'zoom', dir: -1 };
  if (!input.shift && !input.alt && (input.code === 'Digit0' || input.code === 'Numpad0')) return { type: 'zoom', dir: 0 };
  if (!input.shift && !input.alt && /^[1-9]$/.test(input.key)) return { type: 'tab', n: Number(input.key) };
  // ⌘⇧[ / ⌘⇧]（mac の普通のブラウザ）・⌥⌘← / ⌥⌘→（Chrome）。JIS 配列は [ ] の場所が US と違うので、code でなく文字で見る
  if (mac && input.shift && !input.alt && ['[', '{', ']', '}'].includes(input.key)) return { type: 'tab-step', delta: input.key === '[' || input.key === '{' ? -1 : 1 };
  // ⌥⌘↑ / ⌥⌘↓（タブは左の欄に縦に並ぶので上下。Arc と同じ）
  if (mac && input.alt && !input.shift && (input.key === 'ArrowUp' || input.key === 'ArrowDown')) return { type: 'tab-step', delta: input.key === 'ArrowUp' ? -1 : 1 };
  if (mac && input.alt && !input.shift && (input.key === 'ArrowLeft' || input.key === 'ArrowRight')) return { type: 'tab-step', delta: input.key === 'ArrowLeft' ? -1 : 1 };
  return null;
}

/** 拡大の段（Chrome と同じ並び） */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** 1 段大きく・小さく（いまが段の間なら、その向きの次の段） */
export function nextZoom(now: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((z) => z > now + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((z) => z < now - 0.001) ?? ZOOM_STEPS[0];
}
