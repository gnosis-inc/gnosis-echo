# Google OAuth の管理メモ / Google OAuth notes

## OAuth クライアント / OAuth client

「Google でログイン」で使う gnosis の OAuth クライアントの管理メモです。

| 項目 | 値 |
|---|---|
| GCP プロジェクト | `gnosis-echo-prod`（番号 843997489977）|
| クライアント名 | `gnosis-echo desktop` |
| 種別 | デスクトップアプリ（ループバックで受ける） |
| スコープ | `drive.file` のみ。`drive.readonly` は制限付きで毎年の CASA 評価が要るので使わない |
| 公開ステータス | 本番環境（2026-11-02 に切り替え） |
| 審査の状態 | ブランドの確認は通過（2026-11-03）。同意画面にアプリ名・ロゴ・ポリシーと規約のリンクが出る。`drive.file` だけなのでデータアクセスの審査は不要 |
| 残りの確かめ | テストユーザーでないアカウントでのログインと添付（「未確認のアプリ」の警告が出ないこと）|

要るもの:

- OAuth クライアント（デスクトップアプリ）の client ID と client secret。デスクトップ種別の secret は Google の前提で秘密扱いではない
- Drive API と Google Picker API の有効化（ファイルを選ぶ画面は Picker API を使う）

値は `packages/core/src/google-oauth.ts` の `BUILT_IN` にあります。secret の行は `gitleaks:allow` で検査から外しています（公開して配る前提の値で、本人の判断）。
別のクライアントで試すときは環境変数 `ECHO_GOOGLE_CLIENT_ID` `ECHO_GOOGLE_CLIENT_SECRET` で渡せます。
API キーは要りません（以前の Web 向けピッカー用だった API キー `gnosis-echo drive picker` は GCP から消してよい。古い版のアプリはそのキーで選ぶので、配布版が行き渡ってから）。

公開ステータスを「テスト」に戻すとリフレッシュトークンが 7 日で切れるので、「本番環境」のまま配ります。

ログインは既定のブラウザで行います。Google は組み込みの WebView での OAuth を断るためです。

## ファイルを選ぶ画面 / Picking files

ファイルを選ぶ画面は、Google の[デスクトップ・モバイル向けのピッカー](https://developers.google.com/workspace/drive/picker/guides/desktop-mobile-picker)です。
ログインと同じ認可の URL に `trigger_onepick=true`・`prompt=consent`・`allow_multiple=true` を付けて開くと、同意のあとに Google の画面でファイルを選べ、
戻り（127.0.0.1 の受信口）に選んだファイルの id（`picked_file_ids`）とコードが返ります。コードを交換したアクセストークンは main の中だけに置き、
選んだファイルを読むのにだけ使います（`access_type=offline` を付けないのでリフレッシュトークンは来ず、保存もしません。「Google でログイン」の保存はそのまま）。
echo はトークン入りのページを出さず、API キーも使いません。

認可の URL は echo のブラウザの共通のセッションに新しいタブで出します（2026-11-04 に本物で、Google がこのタブでの認可を断らないことを確認）。
共通のセッションで Google にログインしてあれば、アカウントを選んで同意するだけで選ぶ画面になります。`login_hint` にログインのメールアドレスを付けます。
選び終える・やめると戻りを受けてタブを閉じ、タブを閉じると「やめた」になります。Google の外のページへ移ったときも「やめた」にします（そのタブは人のものになったので閉じない）。30 分たつと受信口を閉じて「やめた」にします。

同意とファイルの選択は人の判断そのものなので、開いている間そのタブは AI・CLI に読ませず操作させず（`browser read` / `act` / `login` は断る）、通信も一覧に残しません
（戻りの URL に使い捨てのコードが付くため）。守る印は認可の URL の state で、タブを開く前に登録し、その印を含む URL を読み込むタブは読み込みの前から守られます
（`browser/human-only-tabs.ts`。同じ認可の URL を CLI で別のタブに開いても同じ）。

- 選ぶたびに同意の画面が 1 枚はさまります（`prompt=consent` が必須のため）
- 開ける画面は `drive.file` だけ。ほかのスコープとは一緒にできません
- ピッカーで選ぶ・アップロードはできますが、整理・移動・コピーはできません
- フォルダから始めることはできません（`file_ids` は「その id だけを出す」絞り込みで、フォルダを開いた状態にはならない）。
  URL でフォルダを貼ったときにフォルダの中から選べるのは、サービスアカウントの一覧（echo の画面）だけです
- echo のブラウザの Google のアカウントと「Google でログイン」のアカウントが違っていても選べます。読むのはそのとき得たトークンなので添付はできますが、
  同じファイルを後から URL で貼って読むときはログインのアカウントで読むので、違うアカウントで選んだものは「まだ選ばれていない」になります

トークンは 1 時間で切れます。`drive.file` は読み取り専用ではなく、echo が選ばれた・作ったファイルの読み書き・削除ができるので、
漏れたときはその範囲（過去にピッカーで選んだファイルも含む）に効きます。

選ぶ画面のタブは端末を PC に固定します（Google の画面を PC 向けに出す）。

## Windows

- ログインの受信口は 127.0.0.1 だけで待つ。Windows ファイアウォールが有効でも別のプロセスから届く
- Windows の資格情報は 1 件 UTF-16 で 1280 文字まで。ログイン（トークン 512 バイト＋メール）は収まる

## ドメインの所有確認 / Domain verification

Google の確認に要る `gnosis-echo.com` の所有確認の結果です。

| 項目 | 値 |
|---|---|
| 状態 | 確認済み（2026-11-03） |
| Search Console のプロパティ | ドメイン `gnosis-echo.com`（サブドメインも含む） |
| オーナー | GCP プロジェクト `gnosis-echo-prod` のオーナーと同じ Google アカウント |
| 確認方法 | DNS の TXT レコード |
| DNS | Cloudflare |
| レコード | 名前 `@`、種類 `TXT`、値 `google-site-verification=FiVD3V1cfhqzX6uRrszegQFVKMYm4wPh8WAJw870ojg` |

この TXT レコードを消すと確認が外れるので、残してください。
Keep this TXT record: removing it drops the verification.
