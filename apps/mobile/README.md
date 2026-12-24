# echo 認証アプリ（ベータ版）

> **ベータ版です。使える機能はまだ少なく、今できるのは二段階認証のコードを作ることと、PC の echo とつなぐことです。** App Store・Google Play ではまだ配っていません。画面や保存の形は、予告なく変わることがあります。

スマホで二段階認証のコードを作ります。PC の echo とつなぐと、PC と同じ認証アプリの鍵がスマホに届きます（#1439）。

## PC の echo とつなぐ

1. PC の echo の 設定 → スマホ で「QR を出す」を押します（echo アカウントへのサインインが要ります）。
2. スマホで「PC の echo とつなぐ」を押し、PC の QR を撮って「つなぐ」を押します。
3. PC に「〇〇がつなごうとしています」と出たら「このスマホを認める」を押します。PC の認証アプリの鍵がスマホに届きます。

QR にはその PC の箱だけを読み書きできるトークンと箱の鍵が入っています。中身は箱の鍵で暗号化してあり、サーバーには読めません。スマホではその情報を合言葉で暗号化して保存します。PC かスマホで「外す」を押すと、トークンと箱が消えます。つなぐ先のサーバーはビルドのときに決めます（既定は `https://api.gnosis-echo.com`。`ECHO_MOBILE_SERVERS` で変えられます）。サーバーがスマホに対応している必要があります（protocol の vault-tokens の `scope: mobile`）。

## 手元で試す

リポジトリ直下で依存関係の準備とビルド（`npm ci && npm run build`）を済ませてから実行します。

```sh
node apps/mobile/build.mjs
python3 -m http.server 47127 --bind 127.0.0.1 --directory apps/mobile/dist
```

PC のブラウザで http://127.0.0.1:47127/ を開きます。試すときは公開試験値だけを使ってください。

1. 12 文字以上の合言葉を決めて「始める」を押します。
2. 「アカウントを追加」でサービス名と設定キーを入力します。試験用の設定キーは `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ` です。サービス発行の TOTP 用 QR 画像や otpauth URI でも登録できます。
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
