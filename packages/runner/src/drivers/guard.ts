import type { Page } from 'playwright';
import { t } from '../i18n';

/**
 * ブラウザが返事をしなくなった（固まった）こと。
 *
 * Playwright には上限の無い待ちがある（locator.count() / isVisible() / evaluate() は
 * フレームの実行文脈が来るまで待つし、CDP の往復にも上限が無い）。描画プロセスが止まると
 * それらは永久に戻ってこない。Windows で 3 本同時に走らせたとき、goto が落ちた後の
 * ログイン画面の見立てで固まり、「実行中」のまま 30 分動かなかった。
 *
 * これを受けた側は、そのタブ（ブラウザ）を使い続けずに手放す。固まった可能性のあるものを
 * 持ったまま次の手に進むのが、記録も知らせも止まる原因だった。
 */
export class BrowserStuckError extends Error {
  readonly stuck = true as const;
  constructor(message: string) {
    super(message);
    this.name = 'BrowserStuckError';
  }
}

export function isStuck(e: unknown): e is BrowserStuckError {
  return e instanceof BrowserStuckError || (typeof e === 'object' && e !== null && (e as { stuck?: unknown }).stuck === true);
}

/** タブが返事をするかの確かめに使う上限。健全なタブなら数十 ms で戻る */
export const RESPOND_MS = 10_000;
/** ブラウザ・コンテキスト・タブを開く処理の上限（初回起動の遅い PC でも足りる値） */
export const OPEN_MS = 60_000;
/** 閉じる処理の上限。固まったブラウザを閉じるのに付き合わない */
export const CLOSE_MS = 10_000;

/**
 * 上限つきで待つ。超えたら BrowserStuckError で落とす。
 * 元の待ちは止められないので放置する（race で結果を捨てるだけ。後で落ちても unhandled にはならない）。
 */
export function withDeadline<T>(p: Promise<T>, ms: number, what: () => string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BrowserStuckError(what())), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

/** 手の中で timeout を何回まで使うか。click は位置取り + click、drag は掴む・落とす先の待ち + 位置取り、upload は filechooser + click + 入力、awaitUserInput は人の待ち + 入力 */
const TIMEOUT_USES: Record<string, number> = { click: 2, hover: 2, drag: 4, upload: 3, download: 3, awaitUserInput: 2, expectDownload: 2 };

/**
 * 1 つの手に許す時間の上限。手の中の待ちはどれも timeout 以内に落ちるはずなので、
 * それを使う回数分を過ぎても戻ってこないのはブラウザが固まっている
 * （描画が止まったタブでは page.goto が自分の timeout でも落ちずに戻ってこなかった。実測）。
 * download は受け取り（転送）の分が timeout の外にあるので、大きなファイルを切らないよう余裕を多めに取る。
 * expectAi は親の AI の答え（JUDGE_CHECK_MS まで）を timeout の外で待つ。expectDownload も PDF のページを描き（timeout まで）、
 * points なら同じく AI の答えを待つ（#1183）。
 */
export function stepCeilingMs(action: string, timeoutMs: number): number {
  return (TIMEOUT_USES[action] ?? 1) * timeoutMs + (action === 'download' ? 60_000 : action === 'expectAi' || action === 'expectDownload' ? 180_000 : 10_000);
}

/** タブが返事をするか。JS を 1 つ評価して RESPOND_MS 以内に戻れば生きている */
export async function responds(page: Page, ms = RESPOND_MS): Promise<boolean> {
  if (page.isClosed()) return false;
  try {
    await withDeadline(page.evaluate('1'), ms, () => t('タブが {s} 秒たっても返事をしません', { s: Math.round(ms / 1000) }));
    return true;
  } catch {
    return false;
  }
}

/** 閉じる・止める類を、上限つきで、失敗を無視して行う（固まったものに付き合わない） */
export async function quietly(fn: () => Promise<unknown>, ms = CLOSE_MS): Promise<void> {
  try {
    await withDeadline(fn(), ms, () => t('閉じる処理が終わりません'));
  } catch {
    /* 閉じ損ねは結果に影響しない */
  }
}

export type OpenOptions = {
  /** ログ用の呼び名（「member」のブラウザ、等） */
  what: string;
  attempts?: number;
  openMs?: number;
  /** 返事を待つ上限（テストで短くする用） */
  respondMs?: number;
  log?: (message: string) => void;
};

/**
 * ブラウザ側のもの（コンテキスト＋タブ）を開き、タブが返事をするのを確かめてから渡す。
 * 開く処理が戻ってこない・開いたタブが返事をしない・開くのに失敗した、なら閉じて開き直す（attempts 回まで）。
 * それでも駄目なら最後の理由つきで BrowserStuckError。
 *
 * open には何回目かを渡す。2 回目以降はブラウザ本体から開き直すかを呼び手が決められる。
 */
export async function openResponsive<T>(
  open: (attempt: number) => Promise<T>,
  pageOf: (t: T) => Page,
  discard: (t: T) => Promise<void>,
  { what, attempts = 3, openMs = OPEN_MS, respondMs = RESPOND_MS, log = () => {} }: OpenOptions,
): Promise<T> {
  let reason = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const opened = await withDeadline(open(attempt), openMs, () => t('{what}を開く処理が {s} 秒たっても終わりません', { what, s: Math.round(openMs / 1000) }));
      if (await responds(pageOf(opened), respondMs)) return opened;
      reason = t('{what}を開きましたが、タブが返事をしません', { what });
      await quietly(() => discard(opened));
    } catch (e) {
      reason = e instanceof Error ? e.message.split('\n')[0] : String(e);
    }
    if (attempt < attempts) log(t('{reason}。開き直します（{n} 回目）', { reason, n: attempt + 1 }));
  }
  throw new BrowserStuckError(t('{what}が立ち上がりません（{n} 回試しました）: {reason}', { what, n: attempts, reason }));
}
