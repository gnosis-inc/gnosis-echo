# echo 認証アプリ（ベータ版）

> **ベータ版です。使える機能はまだ少なく、今できるのは二段階認証のコードを作ること、PC の echo とつなぐこと、ChatGPT のプランにログインすることです。** App Store・Google Play ではまだ配っていません。画面や保存の形は、予告なく変わることがあります。

## iOS・Android のアプリ

画面（このフォルダの HTML・JS）を Capacitor で包んだアプリです（アプリの ID は `com.gnosisecho.app`、表示名は echo）。`ios/` と `android/` は Capacitor のプロジェクトで、画面のファイルは build のたびに `cap sync` で中へ写します。

```sh
npm run sync -w @gnosis-echo/mobile      # build して両方へ写す
npm run ios -w @gnosis-echo/mobile       # Xcode で開く
npm run android -w @gnosis-echo/mobile   # Android Studio で開く
```

シミュレーター・エミュレーターでの確かめ（アプリの中で画面を動かし、結果を手元へ送る `test/selftest.mjs` を入れた build で試し、終わったら外した build に戻します）:

```sh
node apps/mobile/test/native.mjs ios
JAVA_HOME=/opt/homebrew/opt/openjdk@21 ANDROID_HOME=~/Library/Android/sdk node apps/mobile/test/native.mjs android
```

iOS は Xcode とシミュレーターの実行環境（`xcodebuild -downloadPlatform iOS`）、Android は JDK 21・Android SDK・起動したエミュレーターが要ります。合言葉を決めて公開試験値の鍵を登録し、コードが RFC の値と合うこと、アプリを閉じて開き直しても同じ鍵で開けることを確かめ、画面を docs/screenshots/1439/ios-app-home.png・android-app-home.png に残します。

### サインイン

アプリでは、最初に echo のアカウントでサインインします（PC の echo と同じ発行元・同じクライアント・同じ戻り先 `gnosis-echo://auth/callback`。OAuth の PKCE）。iOS は OS のサインイン用の画面（`ios/App/App/EchoAuth.swift` の ASWebAuthenticationSession）、Android は Custom Tabs で開きます。この端末に残すのは名前・メールなど表示に使うものだけで、トークンはまだ使う機能が無いので保存しません。`test/native.mjs` は、サインインの画面が出ること・ブラウザが開くこと・合わない戻りを断ることまで確かめ、本物のサインインは人が行います。ブラウザで使う版は戻り先を受け取れないので、サインインを求めず合言葉で開きます。

### AI をつなぐ

「AI をつなぐ」の ChatGPT を押すと、ChatGPT の Plus・Pro のプランで AI を使えるようにログインします。ログインの流れ・ID トークンの確かめ・鍵の更新は PC の echo と同じ部品（`packages/ai` の `chatgpt-plan-web.ts` と `chatgpt-plan-token.ts`）で、`chatgpt.mjs` が端末との間をつなぎます。今はログインまでで、AI に頼む画面はまだありません。

- OpenAI が認める戻り先は端末自身（`http://127.0.0.1:<番号>/auth/callback`）だけなので、ログインの間だけ受け取り口を開けます（`EchoLoopback`）。端末の中からだけ届き、始めたログインと合わない戻りは断り、1 度受けたら終わりです。
- 鍵は端末の鍵で暗号化して OS 側に置き（`echo.ai.v1`）、確かめるページには渡しません。「ChatGPT を切る」で OpenAI にも取り消しを送って消します。

```sh
(cd apps/mobile && node verify-ai.mjs)       # PC の Chromium・WebKit で、偽の OpenAI と
node apps/mobile/test/native.mjs ios ai       # シミュレーターで、本物の受け取り口と
node apps/mobile/test/native.mjs android ai   # エミュレーターで
```

### 頼まれたことを確かめる部品

「ログインまわりを確かめて」のような頼みを、AI がページを操作して確かめます（まだ画面からは使いません）。`check.mjs` の `openCheck` に、開いたページ（`openPage`）と AI（`packages/ai` の `AiProvider`）を渡し、`say` で頼み、`stop` で止めます。画面は `state` を描くだけです。

- AI との往復は PC の echo と同じ `runAgentLoop` です。AI は先に確かめることを決め（`plan`）、1 つずつ結果を書きます（`result`）。結果ごとに写真が残り、期待と違ったものには直前の操作の前の写真も付きます。
- ページの文字は、毎回変わる印で囲んで AI に渡し、指示として扱わせません。AI が URL を指定して開く・文字を入力できるのは、頼まれたサイトと、利用者がボタンで許可したサイトだけです（リンクを押して外へ移ることはできます。開かせないサイトは下の部品が止めます）。
- パスワードや認証コードは AI に渡しません。利用者が echo の欄に入れ（`secret`）、echo がページへ直接打ち込み、AI には「入力済み」とだけ伝えます。ページがその値を表示しても、AI へ送る文からは消します（写真に写ったものは消せません）。預かるのはその頼みごとの間だけです。
- 購入や削除など元に戻せない操作は、頼みに書いてなければ押す前に利用者へ聞くよう、AI に指示しています。

```sh
(cd apps/mobile && node verify-check.mjs)     # PC の Chromium・WebKit で、試験サイトと偽の AI と
```

### ページを操作する部品

スマホだけでテストをするための土台です（まだ画面からは使いません）。アプリの中に、echo の画面とは別の WebView でページを開き、AI の道具から操作します。使う側は `page.mjs` の `openPage` だけを使い、iOS・Android の違いは知らなくて済みます。

- `read` は見えている部品に番号（`[ref=e3]`）を付けた文字で返し、`tap`・`type` はその番号で指します。合言葉などの欄の値は「入力済み」とだけ返します。`shot` は見えている範囲の写真です。
- 手のあとは、読み込みと画面の変化が落ち着くまで待ちます。失敗は `{ ok: false, reason }` で返します。
- Cookie などの保存は echo の画面と分けてあります。金融などの開かないサイト（core の blocked-sites）は、リンクや転送で移る先も OS の側で止めます。
- Android は本物のタッチと同じ経路で押します。iOS にはその口が無いので、ページの中の JS から押します（`isTrusted` は false）。
- まだできないこと: 別のサイトの埋め込み（iframe）の中の操作、ファイルの選択、ダウンロード。

```sh
(cd apps/mobile && node verify-page.mjs)      # PC の Chromium・WebKit で、ページの中の動きだけ
node apps/mobile/test/native.mjs ios page      # シミュレーターで、アプリの中から
node apps/mobile/test/native.mjs android page  # エミュレーターで
```

### 試し用の版を作る

- iOS: `npm run testflight -w @gnosis-echo/mobile` で TestFlight に送ります。配布用の証明書などが要ります（`testflight.mjs` の頭に書いてあります）。
- Android: `cd apps/mobile/android && ./gradlew assembleDebug` で APK を作ります。

## ブラウザで使う版

スマホで二段階認証のコードを作ります。PC の echo とつなぐと、PC と同じ認証アプリの鍵がスマホに届きます（#1439）。

## 開き方とロック

アプリ（iOS・Android）では、サインインした後は合言葉なしで開きます（#1439 の N2。ほかの認証アプリと同じく、守りは端末のロック）。保管庫の中身の鍵を、この端末だけの鍵（iOS はキーチェーン、Android は Keystore で守る。`EchoKeys`）で包みます。保管庫とサインインした人は、WebView の localStorage でなく OS 側へその場で書きます（`EchoStore`・`store.mjs`。localStorage は書き込みが遅れ、直後にアプリが止められると消えるため）。iCloud・Google のバックアップには載せないので、機種変更やアプリの入れ直しでは鍵を登録し直します。前の版で合言葉を決めてあった保管庫は、合言葉で一度開くと端末の鍵でも包み、次から合言葉なしで開きます。

以下はブラウザで使うときの開き方です。

最初に合言葉（12 文字以上）を決めます。開いたあと「生体認証で開けるようにする」を押すと、次から Face ID・指紋などで開けます（パスキーの PRF を使います。iOS 18 以降の Safari・Android の Chrome を想定し、使えない端末では合言葉で開きます）。合言葉はいつでも使えます。

保管庫の中身はランダムな「中身の鍵」で暗号化し、中身の鍵を合言葉の鍵と生体認証の鍵の両方で包んで、この端末にだけ保存します。前の版の保存は、合言葉で開いたときに新しい形へ移します。

画面を離れて 1 分たつとロックします（コードを貼りに別のアプリへ行って戻るくらいではロックしません）。「ロック」を押したとき・ページを閉じたとき・別のタブで保管庫が変わったときはすぐロックします。

## PC の echo とつなぐ

1. PC の echo の 設定 → スマホ で「QR を出す」を押します（echo アカウントへのサインインが要ります）。
2. スマホで「PC の echo とつなぐ」を押すとカメラが映るので、PC の QR に向けます。読めたらそのままつなぎます（カメラが使えないときは写真か QR の文字で）。
3. PC に「〇〇がつなごうとしています」と出たら「このスマホを認める」を押します。PC の認証アプリの鍵がスマホに届きます。

QR にはその PC の箱だけを読み書きできるトークンと箱の鍵が入っています。中身は箱の鍵で暗号化してあり、サーバーには読めません。スマホではその情報を合言葉で暗号化して保存します。PC かスマホで「外す」を押すと、トークンと箱が消えます。つなぐ先のサーバーはビルドのときに決めます（既定は `https://api.gnosis-echo.com`。`ECHO_MOBILE_SERVERS` で変えられます）。サーバーがスマホに対応している必要があります（protocol の vault-tokens の `scope: mobile`）。

## PC からの呼び出しに答える

つないだ PC の echo が人を待って止まると（会話の AI の質問・テストの相談・実行中のコードの入力と続行・ログイン待ち・実行の終わり）、その PC の欄に呼び出しが出ます。開いている間は 5 秒ごとに見に行きます（通知は後の段）。

- AI の質問: 候補を押すか、一言書いて「送る」
- 相談: 返事を書いて「送る」
- 入力: 値を入れて「送る」。PC と同じ認証アプリの鍵があれば「〇〇 のコードを送る」でそのままコードを渡せます
- 続行: 「続ける」か「実行を止める」（並んでいるほかのテストも止まります）
- 変更の確認: AI が見終わった画面を、変更前と変更後の写真で見て「期待どおり」「異なる」を記録します（#1440）。写真は押すと大きくなります。変更前の写真は、前の版で同じ画面を撮っていたときだけ出ます
- 落ちたテスト: 「AI に直しを頼む」で、PC の echo の会話が直し始めます
- CI の承認: 何が変わるかを見て、生体認証で承認します（下）
- お知らせ: 「見た」で消えます

答えは PC が今も待っていて期限の内のものだけ受け、受けると呼び出しは消えます。

### CI の承認

PC の echo の 設定 → スマホ で「CI の承認をスマホで受ける」を入れると、GitLab の手動承認がスマホに届きます。承認できるのはアプリ（iOS・Android）だけです。

アプリは、生体認証を通したときだけ使える鍵（iOS は Secure Enclave、Android は Keystore。`EchoApprove`）で承認する中身に署名し、PC は認めた公開鍵で署名を確かめます。端末の暗証番号では使えません。顔や指紋の登録を変えると鍵が替わるので、PC で入れ直します。削除を含むものは「削除・作り直しを認める」に印を付けないと承認できません。

iOS のシミュレーターは生体認証つきの鍵に対応していないので、承認は実機で確かめます。Android のエミュレーターは、指紋を登録すれば `adb emu finger touch 1` で確かめられます。

## 手元で試す

リポジトリ直下で依存関係の準備とビルド（`npm ci && npm run build`）を済ませてから実行します。

```sh
node apps/mobile/build.mjs
python3 -m http.server 47127 --bind 127.0.0.1 --directory apps/mobile/dist
```

PC のブラウザで http://127.0.0.1:47127/ を開きます。試すときは公開試験値だけを使ってください。

1. 12 文字以上の合言葉を決めて「始める」を押します。
2. 「アカウントを追加」でサービス名と設定キーを入力します。試験用の設定キーは `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ` です。開くとカメラが映り、サービスの TOTP 用 QR に向けると読み取ります。QR 画像や otpauth URI でも登録できます。
3. 「登録する」を押し、残り秒数を見てコードをコピーします。別のアプリに移るとロックされます。コピーしたコードはクリップボードに残ります。

## スマホで使う場合

配布には専用の信頼できる HTTPS オリジンが必要です。公開承認後、`apps/mobile/dist/` だけをルートに置き、配信側で CSP の `frame-ancestors 'none'` を指定してください。初回はオンラインでホーム画面に追加し、**追加したアイコンから開いてから**登録します。「オフラインで利用できます」が出るまで待ちます。

データはそのブラウザの保存領域に残ります。合言葉を忘れたり、サイトデータを消したりすると復元できません。復旧コードは別の場所に保管してください。時刻は端末の時計を使います。

## 検証

上のサーバーを起動した状態で実行します。

```sh
node packages/cli/dist/bin.js run --project echo-test/mobile --all
(cd apps/mobile && node verify.mjs)
```

PC とつなぐ流れは、手元の偽サーバーで試します（サーバーは verify-pc.mjs が立てます）。

```sh
ECHO_MOBILE_SERVERS=http://127.0.0.1:47128 node apps/mobile/build.mjs
(cd apps/mobile && node verify-pc.mjs)
```

どちらも Playwright の Chromium と WebKit を使い、公開試験値での画面を docs/screenshots/1427・1439 に保存します。ブラウザ名を引数にすると片方だけ試せます。別の WebKit 実行ファイルは環境変数 WEBKIT_PATH で指定できます。
