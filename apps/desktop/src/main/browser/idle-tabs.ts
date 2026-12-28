/** 放置を見るのに要るタブの様子 */
export type IdleTabView = {
  id: string;
  /** 最後に使われた時刻 */
  usedAt: number;
  /** いま人の前に出ている */
  shown: boolean;
  /** AI が使っている途中・お気に入りの常駐タブ・人が開いた PR の確認のタブ・自動の確認が動いているタブ（放置では閉じない） */
  pinned: boolean;
  /** 立てたのは 人 / AI・CLI / テストの実行（終わって残したもの） */
  by: 'human' | 'ai' | 'run';
};

/**
 * 1 つのブラウザ（セッション）の中で、放ってあるので閉じてよいタブ。AI・CLI のタブは aiBefore より前から、
 * ほかは before より前から使われていないもの。
 * 人のタブのうち最後に使った 1 枚はいくら放っておいても残す。閉じるとブラウザごと左の欄から消え、
 * 目を離した間にテスト先が減ったように見える（#1578）
 */
export function idleTabIds(tabs: IdleTabView[], before: number, aiBefore: number): string[] {
  const at = (t: IdleTabView) => (t.shown ? Infinity : t.usedAt);
  const last = tabs.filter((t) => t.by === 'human' && !t.pinned).reduce<IdleTabView | null>((a, t) => (a && at(a) >= at(t) ? a : t), null);
  return tabs.filter((t) => !t.pinned && !t.shown && t !== last && t.usedAt < (t.by === 'ai' ? aiBefore : before)).map((t) => t.id);
}
