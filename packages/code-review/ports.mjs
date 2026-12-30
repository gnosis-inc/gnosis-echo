/**
 * AI の口。プロンプト・読む作業フォルダ・JSON Schema を受け取り、JSON の答えを返す。
 * @typedef {(prompt: string, tree: string, schema: object) => Promise<object>} Engine
 *
 * forge の口。段 1 では GitHub の引数・返り値・副作用をそのまま保持する。
 * loadPr が作る一時フォルダー（一時の索引から書き出したもの。worktree ではない）は呼び手が cleanup() で片付ける。中断でも消える（src/temp-tree.mjs）。
 * writeBack の verifyCurrent は通常レビューの公開直前だけ版と取り込み先を再確認する。
 * handover は既存どおり秘密を検査して承認待ちの記録を更新し、マージしない。
 * @typedef {object} Forge
 * @property {typeof import('./github.mjs').loadPr} loadPr
 * @property {typeof import('./github.mjs').approved} [approved] 外の人の PR の今の版に承認があるか。無い forge（GitLab）では --external が要り、必ず 3
 * @property {typeof import('./github.mjs').previousReview} previousReview
 * @property {typeof import('./github.mjs').writeBack} writeBack
 * @property {typeof import('./github.mjs').markReviewed} markReviewed
 * @property {typeof import('./github.mjs').mergeIfAllowed} mergeIfAllowed
 * @property {typeof import('./github.mjs').handover} handover
 */
export {};
