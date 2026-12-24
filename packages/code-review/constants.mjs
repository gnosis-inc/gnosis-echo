export const MARK = '<!-- echo:review -->';
export const REPLY_MARK = '<!-- echo:reply -->'; // 作り手の返事（必ず直すものへの「直した・直さない（理由）」）
export const MAX_DIFF = 60_000; // 文字。超えた分は担当が worktree から読む（全員に同じ全文を毎回送ると、トークンの大半がここに使われる #747）
export const DIFF_FILE = '.gnosis-echo-review.diff'; // 差分の全文（長い差分を切ったとき、担当が作業フォルダの中で読めるように）
