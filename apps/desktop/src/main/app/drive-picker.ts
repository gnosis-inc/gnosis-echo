import { cancelGoogleSignIn, pickGoogleDriveFiles } from '@gnosis-echo/core';
import { holdForHuman } from '../browser/human-only-tabs.ts';

/**
 * Google ドライブのファイルを選ぶ画面（デスクトップ向けのピッカー）を echo のブラウザのタブ（共通のセッション）に出す。
 * 中身は Google の認可の URL（trigger_onepick）で、同意のあとに Google の画面でファイルを選ぶと 127.0.0.1 の受信口へ戻る。
 * echo はトークン入りのページを出さない。共通のセッションには echo のブラウザでの Google のログインがあるので、そのまま使う。
 * 同意と選択は人の判断そのものなので、その間このタブは AI・CLI に読ませず操作させない（通信も一覧に残さない）。
 * 守る印は認可の URL の state。タブを開く前に登録し、その印を含む URL を読み込むタブは（別のタブに同じ URL を開いても）読み込みの前から守られる。
 * タブを閉じた・Google の外のページへ移ったら「やめた」（移ったタブは閉じない）、戻りを受けたらタブを閉じる。
 */

/** ピッカーを出すタブの扱い（echo のブラウザ） */
export type PickerTabs = {
  /** 共通のセッションに新しいタブで開いて見せ、そのタブの id を返す（開けなければ null） */
  open: (url: string) => Promise<string | null>;
  has: (id: string) => boolean;
  /** そのタブのいまの URL（無ければ null） */
  url: (id: string) => string | null;
  show: (id: string) => void;
  close: (id: string) => void;
};

/** core の流れ（差し替えられる。テストは Google に繋がない） */
export type PickFlow = { pick: typeof pickGoogleDriveFiles; cancelAll: () => void };
const coreFlow: PickFlow = { pick: pickGoogleDriveFiles, cancelAll: cancelGoogleSignIn };

/** 開いているピッカーのタブ。同時に開くのは 1 つだけ（2 回目は今のタブを見せる） */
let busy: { tabId: string | null } | null = null;
/** タブが閉じられた・別のページへ移ったかを見る間隔 */
const WATCH_MS = 500;

/** 認可の URL の state（人だけのタブの印）。無ければ URL 全体 */
export function markerOf(url: string): string {
  try {
    return new URL(url).searchParams.get('state') || url;
  } catch {
    return url;
  }
}

/** 認可の流れの中で通るページ（Google の各画面と、戻りの受信口）。読み込み中（空・about:blank）はまだ分からないので中とみなす */
export function insideAuthFlow(url: string | null): boolean {
  if (url === null) return false;
  if (url === '' || url === 'about:blank') return true;
  try {
    const u = new URL(url);
    return u.hostname === '127.0.0.1' || /(^|\.)(google\.com|googleusercontent\.com|gstatic\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
}

/** ピッカーを開き、選ばれたファイルの id を返す（やめた・タブを閉じたら null）。もう開いていれば、それを見せるだけで null */
export async function pickDriveFiles(tabs: PickerTabs, flow: PickFlow = coreFlow): Promise<string[] | null> {
  if (busy) {
    if (busy.tabId && tabs.has(busy.tabId)) tabs.show(busy.tabId);
    return null;
  }
  const mine: { tabId: string | null } = { tabId: null };
  busy = mine;
  // open の中（閉包）で入れるので、入れ物にする（TS が null に絞り込まないように）
  const hold: { watch: ReturnType<typeof setInterval> | null; release: (() => void) | null; left: boolean } = { watch: null, release: null, left: false };
  try {
    const ids = await flow.pick({
      open: async (url, cancel) => {
        // 守りはタブを開く（読み込む）前に
        hold.release = holdForHuman(markerOf(url));
        mine.tabId = await tabs.open(url);
        if (!mine.tabId) throw new Error('browser');
        const tabId = mine.tabId;
        hold.watch = setInterval(() => {
          if (!tabs.has(tabId)) return cancel();
          if (!insideAuthFlow(tabs.url(tabId))) {
            // 人が別のページへ移った（タブはその人のものになったので閉じない）
            hold.left = true;
            cancel();
          }
        }, WATCH_MS);
      },
    });
    return ids && ids.length > 0 ? ids : null;
  } catch (e) {
    if (e instanceof Error && e.message === 'browser') return null;
    throw e;
  } finally {
    if (hold.watch) clearInterval(hold.watch);
    hold.release?.();
    if (mine.tabId && !hold.left && tabs.has(mine.tabId)) tabs.close(mine.tabId);
    busy = null;
  }
}
