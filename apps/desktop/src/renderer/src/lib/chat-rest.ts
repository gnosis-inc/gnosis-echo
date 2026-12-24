/**
 * 会話の切れ目（#1543）。人が「＋」を押さない限り同じ会話が続き、翌日の別の用件まで 1 本につながっていたので、
 * しばらく触れていない会話は閉じて、次は新しい会話から始める（前の会話には 1 回押せば戻れる）。
 */

/** これだけ触れていなければ、次は別の用件とみなす。同じ用件の往復は 30 分以内、別の用件は 2 時間以上あいていた（実際の会話の間隔） */
export const REST_MS = 60 * 60 * 1000;

/** 30 秒ごとの見張りがこれだけ飛んだら、PC がスリープしていた */
export const SLEPT_MS = 5 * 60 * 1000;

/** at = 最後に会話に触れた（開いた・書いた・返事が来た）時刻、unseen = 見ていない間に来た返事・結果がある */
export type ChatContact = { at: number; unseen: boolean };

/** 人が会話に触れた（窓を開いた・アプリに戻った・押した・書いた） */
export const touched = (now: number): ChatContact => ({ at: now, unseen: false });

/** 会話に返事・結果が増えた。looking = 会話の窓が開いていて、アプリが前にある */
export const newsCame = (c: ChatContact, now: number, looking: boolean): ChatContact => ({ at: now, unseen: c.unseen || !looking });

/** 新しい会話に切り替えてよいか。held = 待っていること（考え中・質問・組み立て中・書きかけ）がある */
export const restDue = (c: ChatContact, now: number, held: boolean): boolean => !held && !c.unseen && now - c.at >= REST_MS;

/** 会話 from から to（無ければ新しい会話）へ移ったあとの、離れた会話の並び（最後が離れたばかりの会話） */
export const leaveFor = (left: readonly string[], from: string | undefined, to: string | undefined): string[] =>
  [...left.filter((x) => x !== from), ...(from ? [from] : [])].filter((x) => x !== to);

/** 会話 id に来た更新を画面に出すか。開いていない会話と、離れた会話（新しい会話を書いている間）の分では引き戻さない */
export const showsUpdate = (left: readonly string[], open: string | undefined, id: string): boolean => (open ? open === id : !left.includes(id));
