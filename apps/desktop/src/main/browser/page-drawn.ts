import { t } from '../i18n.ts';

/** ページ（webContents）のうち、ここで使うところだけ（テストで差し替える） */
export type DrawnPage = {
  isDestroyed(): boolean;
  getBackgroundThrottling(): boolean;
  setBackgroundThrottling(allowed: boolean): void;
  executeJavaScript(code: string): Promise<unknown>;
};

/** 描かせ直してから見え方を確かめる間（Electron 44 では 1 回目で visible になる） */
const DRAW_WAIT_MS = 1000;
const DRAW_POLL_MS = 50;
/** 描かせている間のページと、戻す値 */
const waking = new WeakMap<DrawnPage, { count: number; before: boolean }>();

export const HIDDEN_WINDOW_REASON = (): string => t('echo のウィンドウが隠れていて、ページが描かれていません。echo を前に出してから頼む');

const shown = async (wc: DrawnPage): Promise<boolean> => {
  try {
    return (await wc.executeJavaScript('document.visibilityState')) === 'visible';
  } catch {
    // 読めないページ（移動の途中など）は見えているものとして進める（手の側が読めないことを返す）
    return true;
  }
};

/**
 * 見えているはずのタブを、その間だけ描かせる。
 * macOS では echo のウィンドウがほかのアプリの裏・最小化・別のデスクトップにあると、ページが隠れた扱いになって描画が止まる。
 * そのまま押すと押したことにはなるが画面は進まず（requestAnimationFrame が止まる）、撮ると落ちる（UnknownVizError）。
 * 描画の抑えを外すとページは見えている扱いに戻る（Electron 44 で確かめた）ので、手の間だけ外して元に戻す。
 * run の woke = いま描かせ直した（すぐ撮ると 1 つ前の絵が返ることがある）。戻しても描けないままなら drawn は false（呼ぶ側は成功と返さず理由を返す）
 */
export async function whileDrawn<T>(wc: DrawnPage, run: (woke: boolean) => Promise<T>): Promise<{ drawn: true; value: T } | { drawn: false }> {
  if (!waking.has(wc) && (await shown(wc))) return { drawn: true, value: await run(false) };
  // 重なって呼ばれたら（写しと手など）、最後の 1 つが終わってから元に戻す
  const held = waking.get(wc) ?? { count: 0, before: wc.getBackgroundThrottling() };
  held.count += 1;
  waking.set(wc, held);
  wc.setBackgroundThrottling(false);
  try {
    let ok = false;
    for (const t0 = Date.now(); !wc.isDestroyed(); ) {
      if (await shown(wc)) {
        ok = true;
        break;
      }
      if (Date.now() - t0 > DRAW_WAIT_MS) break;
      await new Promise((r) => setTimeout(r, DRAW_POLL_MS));
    }
    if (!ok) return { drawn: false };
    return { drawn: true, value: await run(true) };
  } finally {
    held.count -= 1;
    if (held.count === 0) {
      waking.delete(wc);
      if (!wc.isDestroyed()) wc.setBackgroundThrottling(held.before);
    }
  }
}
