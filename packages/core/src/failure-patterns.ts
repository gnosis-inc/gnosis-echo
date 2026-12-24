/**
 * 落ちた理由を分ける当て文字（failure-reasons.ts の classifyError が上から順に使う）。
 * ランナーの文は実行したときの言語で残るので、日本語と英語の両方を書く（画面には出さない）。
 */
// ログイン切れ・ブラウザが落ちたは、ランナーがエラーの頭に付ける文と、Playwright の「<呼んだもの>: <決まった文>」の行頭だけに当てる。
// 文の途中まで見ると、確かめる手の期待した文字（Text "Page crashed" was not found など）を拾ってしまう
export const LOGIN = /^(「[^」\n]*」が)?ログイン画面で止まりました|^("[^"\n]*" s|S)topped at a login screen/m;
export const CRASHED =
  /^(「[^」\n]*」の)?ブラウザが応答しなくなりました|^The browser (for "[^"\n]*" )?stopped responding|^([\w.]+: )?(Target page, context or browser has been closed|Target closed|Target crashed|Page crashed|Browser has been closed|Browser closed)/m;
// テストの書き方・サイトを開けないも、ランナー・Playwright が出す文の行頭だけに当てる
// （確かめる手の期待した文字に net::ERR_… や「要素の指定がありません」が入っていても拾わない）
export const DEFINITION = new RegExp(
  [
    '^ステップ "[^"\\n]*" に要素の指定がありません',
    '^Step "[^"\\n]*" has no element target',
    '^drag に落とす先（to）の要素の指定がありません',
    '^drag has no drop target',
    '^fill に value も valueFrom もありません',
    '^fill has neither value nor valueFrom',
    '^ファイルが見つかりません: files/',
    '^File not found: files/',
    '^files/.* は名札だけで、本体を置き場から取れていません',
    '^files/.* is only a tag and its content could not be fetched',
    '^files/.* は名札と揃っていないので上げません',
    '^files/.* does not match its tag, so it is not uploaded',
    '^file はプロジェクトの files/ 配下を指してください',
    "^file must point inside the project's files/",
    '^baseline は looks/ の中を指してください',
    '^baseline must point inside looks/',
    '^Electron のアプリでは相対の goto は使えません',
    '^Relative goto cannot be used',
    '^Electron のアプリには保存した秘密を入力できません',
    '^Saved secrets cannot be entered',
    '^page は Electron のアプリのテストだけで使えます',
    '^page can only be used in tests of an Electron app',
    '^expectAi（AI で確かめる手）は AI に頼む口のある実行だけで動きます',
    '^expectAi \\(a check by the AI\\) only works in runs that can ask an AI',
  ].join('|'),
  'm',
);
// 設定で止めたサイト（blocked-sites）はテストを直しても治らないので、テストの書き方ではなくこちら
export const UNREACHABLE = /^([\w.]+: )?net::ERR_|^([\w.]+: )?(connect|getaddrinfo) (ECONNREFUSED|ENOTFOUND|EAI_AGAIN)|^このサイトは開けません|^This site cannot be opened/m;
export const ELEMENT = /waiting for (locator|getBy)|待っても見えませんでした|did not appear within|did not become visible within|要素の位置が取れません|位置が取れません|element is not (visible|attached|enabled)|strict mode violation/i;
export const TIMEOUT = /Timeout \d+ms exceeded|時間切れ|timed out/i;
