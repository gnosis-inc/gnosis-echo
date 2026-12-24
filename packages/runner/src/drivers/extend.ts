import type { Page } from 'playwright';
import type { Step } from '@gnosis-echo/core';
import { withDeadline } from './guard';

/**
 * 時間切れの延長（#528）。長い上限を付けた確認の手（AI の分析・生成の完了待ち等）が時間切れになったら、
 * すぐ失敗にせず、画面を AI に見せて「まだ処理が進んでいるか」を判断させる。進んでいれば同じ手をもう一度だけ待つ。
 *
 * - 対象は、extendWhileProgressing を付け、プロジェクトの stepTimeoutMs より長い timeoutMs を付けた確認の手だけ
 *   （もう一度走らせても何も変えない手。付けていない手の合否は変えない）
 * - AI に送るものから入力欄の値を伏せる（写しは入力欄と埋め込みのページを塗る・読み取り・URL は送らない）。
 *   ログイン画面は送らない
 * - AI を呼ぶ前に、直前の数十秒で画面が変わったかを見る。まったく変わっていなければ呼ばずに失敗のまま
 * - 判断はアプリ（親）に頼む。頼む口が無い実行（CLI だけ等）では延長しない
 */

/** 延長で足す待ち時間 */
export const EXTEND_MS = 20 * 60_000;
/** 時間切れのどれだけ前の画面と比べるか */
export const LOOK_BACK_MS = 30_000;
/** 親の答えを待つ上限。返らなければ延長しない */
export const JUDGE_WAIT_MS = 3 * 60_000;

const RECHECKABLE = new Set(['expectVisible', 'expectHidden', 'expectText', 'expectUrl']);

export type ProgressQuestion = { index: number; describe: string; waitedMs: number; url: string; aria: string; shot?: string };
export type ProgressVerdict = { progressing: boolean; reason: string };
/** 親（アプリ）に画面を見せて判断を頼む */
export type JudgeProgress = (q: ProgressQuestion) => Promise<ProgressVerdict>;

export type ExtendOptions = {
  judge: JudgeProgress;
  /** 足す待ち時間（テストで短くする用） */
  extendMs?: number;
  lookBackMs?: number;
};

/** この手は時間切れのときに延長を考えてよいか */
export function canExtend(step: Step, stepTimeoutMs: number): boolean {
  const opted = (step as { extendWhileProgressing?: boolean }).extendWhileProgressing === true;
  return opted && RECHECKABLE.has(step.action) && step.timeoutMs !== undefined && step.timeoutMs > stepTimeoutMs;
}

/**
 * 入力欄（打った値・秘密が見えうる所）は塗って撮る。埋め込みのページ（iframe）は中の入力欄を塗れないので、枠ごと塗る
 * （中に入れ子の iframe があっても外の枠で隠れる）
 */
const INPUTS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
// 入力欄は丸ごと塗るので、カーソルを隠すためにページのstyle属性を変更しない（変更監視との誤検知を避ける）。
const snap = (page: Page) =>
  withDeadline(page.screenshot({ type: 'jpeg', quality: 60, caret: 'initial', mask: [page.locator(INPUTS), page.locator('iframe, frame')], maskColor: '#888' }), 10_000, () => 'screenshot');

/** 進捗表示の更新は許し、撮影中にマスク対象が差し替わった資料は送らない。 */
async function watchMaskedControls(page: Page): Promise<() => Promise<boolean>> {
  const handle = await withDeadline(page.evaluateHandle<{ finish(): boolean }>(`(() => {
    const selector = ${JSON.stringify(`${INPUTS}, iframe, frame`)};
    let changed = false;
    const containsControl = (node) => node instanceof Element && (node.matches(selector) || !!node.querySelector(selector));
    const inControl = (node) => !!(node instanceof Element ? node : node.parentElement)?.closest(selector);
    const mark = (records) => {
      if (records.some((r) => inControl(r.target) ||
        (r.type === 'attributes' && containsControl(r.target)) ||
        (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].some(containsControl)))) changed = true;
    };
    const positions = () => [...document.querySelectorAll(selector)].map((el) => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    });
    const before = JSON.stringify(positions());
    const observer = new MutationObserver(mark);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    return { finish() {
      mark(observer.takeRecords());
      observer.disconnect();
      return changed || before !== JSON.stringify(positions());
    } };
  })()`), 10_000, () => 'watch masked controls');
  return async () => {
    try {
      return await withDeadline(handle.evaluate((state) => state.finish()), 10_000, () => 'check masked controls');
    } finally {
      void handle.dispose().catch(() => undefined);
    }
  };
}

/**
 * 手を待っている間に、時間切れの lookBackMs 前の画面を撮っておく。止める関数と、撮れた写しを返す。
 * 撮れなかった（ページが閉じた等）なら before は無いまま（比べられないので AI に聞く）
 */
export function watchBefore(page: Page, timeoutMs: number, lookBackMs = LOOK_BACK_MS): { before: () => Buffer | undefined; stop: () => void } {
  let shot: Buffer | undefined;
  const timer = setTimeout(() => {
    snap(page).then((b) => (shot = b), () => undefined);
  }, Math.max(0, timeoutMs - lookBackMs));
  return { before: () => shot, stop: () => clearTimeout(timer) };
}

export type ExtendDecision = { extend: true; reason: string } | { extend: false; why: 'still' | 'judged'; reason: string };

/**
 * 時間切れの画面を見て、延長するかを決める。画面が前の写しと同じなら AI に聞かずに延長しない
 */
export async function decideExtension(
  page: Page,
  q: { index: number; describe: string; waitedMs: number },
  before: Buffer | undefined,
  judge: JudgeProgress,
  maySend: () => Promise<boolean>,
  onAsk: () => void = () => {},
): Promise<ExtendDecision> {
  let navigated = false;
  const onNavigate = () => { navigated = true; };
  const url = page.url();
  page.on('framenavigated', onNavigate);
  let finish: (() => Promise<boolean>) | undefined;
  try {
    finish = await watchMaskedControls(page);
    // 人にログインを頼めるかに関係なく、取得前と送信直前の両方で確認する。
    if (!(await maySend()) || navigated) throw new Error('Progress view is not safe to send');
    // マスク付きの写しを確保できなければ、別の読取結果だけで判断へ進まない。
    const now = await snap(page);
    if (before && before.equals(now)) return { extend: false, why: 'still', reason: '' };
    if (!(await maySend()) || navigated || page.url() !== url) throw new Error('Progress view changed while capturing');
    const controlsChanged = await finish();
    finish = undefined;
    if (controlsChanged || navigated) throw new Error('Progress controls changed while capturing');
    onAsk();
    // 読み取りでは textarea の子行や contenteditable の値を確実に区別できないので送らない。
    const verdict = await judge({ ...q, url: '', aria: '', shot: now.toString('base64') });
    return verdict.progressing ? { extend: true, reason: verdict.reason } : { extend: false, why: 'judged', reason: verdict.reason };
  } finally {
    page.off('framenavigated', onNavigate);
    if (finish) await finish().catch(() => undefined);
  }
}
