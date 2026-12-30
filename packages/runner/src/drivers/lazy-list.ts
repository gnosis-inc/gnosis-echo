import type { Locator, Page } from 'playwright';

/**
 * 下まで送ると続きを読み込む一覧（無限スクロール）を読み進める。
 * 読み込み済みの分しか DOM に無いので、確かめたい行が 2 ページ目以降にあると「無い」に見える。
 * 確かめる手（expect…）が、見つからないときに一覧を送って続きを出させるために使う。
 */

/** 送ってから続きが届くのを待つ時間。届かなければその一覧は終わりと見る */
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

export type LoadRound = 'grew' | 'end';

/**
 * 一覧を 1 回送り、続きが届いたか（grew）、どれも下端で伸びなかったか（end）を返す。
 * stop が真になったら待つのをやめる（探していたものが出た）
 */
export async function loadMore(page: Page, scope: Locator | null, stop: () => Promise<boolean>, deadline: number): Promise<LoadRound> {
  const sent = scope
    ? await scope.evaluate(sendDown).catch(() => page.evaluate(sendDown, null))
    : await page.evaluate(sendDown, null);
  if (sent === 0) return 'end';
  const until = Math.min(deadline, Date.now() + GROW_MS);
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (await page.evaluate(grewSinceSend).catch(() => false)) return 'grew';
    if (await stop().catch(() => false)) return 'grew';
  }
  // 送っただけで伸びない一覧は、もう一度送っても 0 件（下端）になるので次の回で end になる
  return 'grew';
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
      ended = (await loadMore(page, scope(), ok, deadline)) === 'end';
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
 */
export async function readToEnd(page: Page, present: () => Promise<boolean>, deadline: number): Promise<'found' | 'appeared' | 'absent' | 'unfinished'> {
  const has = () => present().catch(() => false);
  let sent = false;
  const hit = () => (sent ? 'found' : 'appeared');
  try {
    while (Date.now() < deadline) {
      if (await has()) return hit();
      if ((await loadMore(page, null, has, deadline)) === 'end') return (await has()) ? hit() : 'absent';
      sent = true;
    }
    return (await has()) ? hit() : 'unfinished';
  } finally {
    await restoreScroll(page);
  }
}
