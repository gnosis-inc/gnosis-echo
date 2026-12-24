/**
 * 探検の順番（同時に 1 つ）。自動の探検の頼みが来たとき、走っている探検に対してどうするかを決める。
 * 計算だけ（Electron を読まない）なので node:test で確かめられる。
 */

/** 走っている探検（auto = テスト先を開いた・ログインを保存した直後に自動で始めたもの） */
export type RunningExplore = { projectRoot: string; accountId: string; auto: boolean };

/**
 * 自動の探検の頼みをどう扱うか。
 * start = すぐ走らせる / skip = 同じものが走っている / wait = 今のが終わってから / replace = 今のをやめて先に走らせる
 */
export function autoExploreAction(running: RunningExplore | null, want: { projectRoot: string; accountId: string }): 'start' | 'skip' | 'wait' | 'replace' {
  if (!running) return 'start';
  if (running.projectRoot === want.projectRoot) return running.accountId === want.accountId ? 'skip' : 'wait';
  // 別のテスト先を自動で探検している間に開いたテスト先は、今見ている方を先にする。人や仕事が始めた探検はやめない
  return running.auto ? 'replace' : 'wait';
}

/**
 * 待たせる自動の探検の並びに足す。同じテスト先・アカウントの頼みは 1 つにまとめ、
 * replace（開いたテスト先を先にする）は先頭、wait は後ろに置く。
 */
export function enqueueAuto<T extends { projectRoot: string; accountId: string }>(waiting: readonly T[], req: T, action: 'wait' | 'replace'): T[] {
  const rest = waiting.filter((w) => !(w.projectRoot === req.projectRoot && w.accountId === req.accountId));
  return action === 'replace' ? [req, ...rest] : [...rest, req];
}
