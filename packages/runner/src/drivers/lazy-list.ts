import type { Locator, Page } from 'playwright';

/**
 * 下まで送ると続きを読み込む一覧（無限スクロール）を読み進める。
 * 読み込み済みの分しか DOM に無いので、確かめたい行が 2 ページ目以降にあると「無い」に見える。
 * 確かめる手（expect…）が、見つからないときに一覧を送って続きを出させるために使う。
 */

/** 送ってから続きが届くのを待つ時間。「無い」の確かめ（readToEnd）は、届かなければもう一度待ってから終わりと見る */
export const GROW_MS = 1500;
const POLL_MS = 150;

// 下の 3 つはブラウザの中で走る（文字列にして送られる）ので、外の定数を参照しない。覚えは window.__echoLazyList に置く


/**
 * スクロールできる領域のうち、まだ下端でないものを下端まで送る。scope があればそれを含む・それに含まれる領域だけ。
 * 送る前の高さと位置を覚えておく（grew で伸びたかを見る・restore で戻す）。送った数を返す
 */
function sendDown(scope: unknown): number {
  const w = globalThis as any;
  const doc = w.document;
  const scrollables: any[] = [doc.scrollingElement, ...doc.querySelectorAll('*')].filter(
    (el: any) =>
      el &&
      el.scrollHeight > el.clientHeight + 2 &&
      (el === doc.scrollingElement || /(auto|scroll|overlay)/.test(w.getComputedStyle(el).overflowY)),
  );
  const s = scope as any;
  const inScope = s ? scrollables.filter((el) => el.contains(s) || s.contains(el)) : scrollables;
  const state = (w.__echoLazyList ??= { saved: new Map(), sent: [] as Array<{ el: any; height: number }> });
  state.sent = [];
  for (const el of inScope) {
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) continue;
    if (!state.saved.has(el)) state.saved.set(el, el.scrollTop);
    state.sent.push({ el, height: el.scrollHeight });
    el.scrollTop = el.scrollHeight;
  }
  return state.sent.length;
}

function grewSinceSend(): boolean {
  const state = (globalThis as any).__echoLazyList;
  return Boolean(state?.sent.some((x: { el: any; height: number }) => x.el.scrollHeight > x.height));
}

function restorePositions(): void {
  const w = globalThis as any;
  const state = w.__echoLazyList;
  if (!state) return;
  for (const [el, top] of state.saved) el.scrollTop = top;
  delete w.__echoLazyList;
}

/** grew = 続きが届いた、quiet = 送ったが待つ間に伸びなかった（遅い一覧かもしれない）、end = どの領域も下端で送れなかった */
export type LoadRound = 'grew' | 'quiet' | 'end';

/**
 * 一覧を 1 回送り、waitMs のうちに続きが届いたか（grew）、届かなかったか（quiet）、どれも下端で送れなかったか（end）を返す。
 * stop が真になったら待つのをやめる（探していたものが出た。grew と同じ扱い）。ms は送ってから grew までにかかった時間
 */
export async function loadMore(
  page: Page,
  scope: Locator | null,
  stop: () => Promise<boolean>,
  deadline: number,
  waitMs = GROW_MS,
): Promise<{ round: LoadRound; ms: number }> {
  const sent = scope
    ? await scope.evaluate(sendDown).catch(() => page.evaluate(sendDown, null))
    : await page.evaluate(sendDown, null);
  if (sent === 0) return { round: 'end', ms: 0 };
  const grew = await waitGrowth(page, stop, Math.min(deadline, Date.now() + waitMs));
  return grew === null ? { round: 'quiet', ms: 0 } : { round: 'grew', ms: grew };
}

/** 最後に送った領域が伸びる（か stop が真になる）のを until まで待つ。伸びたら送ってからの時間、伸びなければ null */
async function waitGrowth(page: Page, stop: () => Promise<boolean>, until: number): Promise<number | null> {
  const started = Date.now();
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (await page.evaluate(grewSinceSend).catch(() => false)) return Date.now() - started;
    if (await stop().catch(() => false)) return Date.now() - started;
  }
  return null;
}

/** 送ったスクロール位置を元に戻す */
export async function restoreScroll(page: Page): Promise<void> {
  await page.evaluate(restorePositions).catch(() => undefined);
}

/**
 * check が真になるまで待つ。最初の grace の間は普通に待ち、それでも駄目なら一覧を送りながら探す。
 * 打ち切りは timeoutMs（ステップの上限）のまま
 */
export async function untilWithMore(page: Page, scope: () => Locator | null, check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const graceEnd = Date.now() + Math.min(2000, timeoutMs / 3);
  const ok = () => check().catch(() => false);
  while (Date.now() < graceEnd) {
    if (await ok()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  let ended = false;
  let lastTry = 0;
  while (Date.now() < deadline) {
    if (await ok()) return true;
    // 終わりまで読んだ後も、後から足される行のために時々送り直す
    if (!ended || Date.now() - lastTry > 2000) {
      lastTry = Date.now();
      // quiet（送ったが伸びない）の次の回は下端なので end になる
      ended = (await loadMore(page, scope(), ok, deadline)).round === 'end';
    } else {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return ok();
}

/**
 * 「無い」ことを確かめるために、一覧を終わりまで読み込む。送って出てきたら 'found'、
 * 終わりまで読んで無ければ 'absent'、上限までに読み終わらなければ 'unfinished'。送った位置は戻す。
 * 一度も送っていないのに出てきたら 'appeared'（一覧の続きではなく、いま出た知らせや読み込み中の印。#1720）
 *
 * 送って GROW_MS のうちに伸びなかっただけでは終わりと言わない（続きが遅く届く一覧で「無い」が通ってしまう。#677）。
 * もう一度、GROW_MS かこの一覧で見た一番遅い読み込みの 2 倍の長い方だけ待ち、それでも伸びなければ終わりと見る。
 * 待つ間に上限が来たら 'unfinished'
 */
export async function readToEnd(page: Page, present: () => Promise<boolean>, deadline: number): Promise<'found' | 'appeared' | 'absent' | 'unfinished'> {
  const has = () => present().catch(() => false);
  let sent = false;
  let slowest = 0;
  const hit = () => (sent ? 'found' : 'appeared');
  try {
    while (Date.now() < deadline) {
      if (await has()) return hit();
      const wait = Math.max(GROW_MS, slowest * 2);
      const { round, ms } = await loadMore(page, null, has, deadline, wait);
      if (round === 'end') return (await has()) ? hit() : 'absent';
      sent = true;
      if (round === 'grew') {
        slowest = Math.max(slowest, ms);
        continue;
      }
      // quiet: 読み込みがまだ途中かもしれない。もう一度待って、遅れて届いたら続ける
      const late = await waitGrowth(page, has, Math.min(deadline, Date.now() + wait));
      if (late !== null) slowest = Math.max(slowest, wait + late);
      else if (Date.now() >= deadline) break;
    }
    return (await has()) ? hit() : 'unfinished';
  } finally {
    await restoreScroll(page);
  }
}
