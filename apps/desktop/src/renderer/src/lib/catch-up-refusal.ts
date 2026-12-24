// アプリの画面の「追いつく」が断られた後に、ボタンを戻すか（#1097）。断られた理由は画面に出し、ボタンは引っ込める。
// 重なりを解く・実行が終わるなど原因が無くなったら、同じ画面のまま押し直せるようにする

/** 断られたこと。key は断られたときの状態の鍵、blockedSince はその後に追いつけない状態を一度でも見たか */
export type CatchUpRefusal = { message: string; key: string; blockedSince: boolean };

/** 状態の鍵。相手・手元のコミット、取得の時刻、止める理由、重なるファイルのどれかが変われば変わる */
export function catchUpKeyOf(s: { head: string | null; targetHead: string | null; fetchedAt: string | null; block: string | null; overlaps: string[] } | null): string {
  return s ? `${s.head}:${s.targetHead}:${s.fetchedAt}:${s.block}:${s.overlaps.join(',')}` : '';
}

/**
 * 新しい状態を見たあとの「断られた」。null ならボタンを戻して理由も消す。
 * - 追いつけない状態（重なり・マージの途中など）を見たら、それを覚えて待つ（タイトルバーが理由を出す）
 * - その後に追いつけるに戻った、または断られたときと状態が変わった（取り直した）なら戻す
 * - 断られたときと同じ状態のまま（実行中で断られた直後の取り直し）なら、理由を出したまま待つ
 */
export function nextRefusal(refusal: CatchUpRefusal | null, canFastForward: boolean, key: string): CatchUpRefusal | null {
  if (!refusal) return null;
  if (!canFastForward) return refusal.blockedSince ? refusal : { ...refusal, blockedSince: true };
  return refusal.blockedSince || key !== refusal.key ? null : refusal;
}
