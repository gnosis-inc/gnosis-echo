/**
 * echo の画面の拡大率を、元の窓の <html> の --ui-zoom に写す。
 * 窓のボタン（信号機など）は拡大率で大きさが変わらないので、その分の空きを styles.css がここから計算する。
 */
let zoom = 1;

export function setUiZoom(value: number, root: { style: { setProperty(name: string, value: string): void } }): void {
  zoom = value > 0 ? value : 1;
  root.style.setProperty('--ui-zoom', String(zoom));
}

/** 画面の座標（screenX / Y）で測ったドラッグの量 → CSS px。screenX / Y には拡大率が掛からない */
export const dragPx = (from: number, to: number): number => (to - from) / zoom;

export type ZoomKeyInput = { key: string; code: string; meta: boolean; control: boolean; alt: boolean };

/**
 * echo の画面の拡大のキー（⌥⌘+ / ⌥⌘- / ⌥⌘0。Windows / Linux は Ctrl+Alt）。
 * JIS 配列の + はメニューの accelerator では拾えないので、キーの入力で見る
 * 画面（App の keydown）とページ（main の browser-host）が同じ判定を使う
 */
export function uiZoomKey(input: ZoomKeyInput, mac: boolean): 1 | -1 | 0 | null {
  if (!input.alt) return null;
  if (mac ? !input.meta || input.control : !input.control || input.meta) return null;
  if (mac) {
    // Option を押すと文字が変わるので、キーの場所で見る
    if (['Equal', 'Semicolon', 'NumpadAdd'].includes(input.code)) return 1;
    if (['Minus', 'NumpadSubtract'].includes(input.code)) return -1;
    return ['Digit0', 'Numpad0'].includes(input.code) ? 0 : null;
  }
  // AltGr は Ctrl+Alt として届く。AltGr で打つ文字（ドイツ語配列の } など）を奪わないよう、文字で見る
  if (['+', '=', ';'].includes(input.key)) return 1;
  if (input.key === '-') return -1;
  return input.key === '0' ? 0 : null;
}
