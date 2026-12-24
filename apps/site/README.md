# gnosis-echo.com

echo の **ダウンロード・使い方・困ったとき** のサイト（静的）。セールス用のページではない。

```bash
npm run build -w @gnosis-echo/site   # apps/site/dist に書き出す
npm run dev -w @gnosis-echo/site     # 書き出して http://127.0.0.1:4321/ で確認
npm test -w @gnosis-echo/site        # 記事の見出し情報・内部リンク切れを検査
```

- ヘルプ記事は `src/help/*.md`。先頭の `---` の間に `title` / `section`（start・guide・trouble・reference）/
  `order` / `description` / `keywords` / `related` を書く。OS で手順が違うところは `::: os mac` 〜 `:::` /
  `::: os win` 〜 `:::` で囲むと、記事に macOS / Windows の切り替えが出る。
  配っている物の状態で文が変わるところは `::: if <印>` 〜 `:::`（`::: if !<印>` は逆）で囲む。印は `windows-signed`
  （`site.config.mjs` の `windowsSigned`）だけ。**版の数字（x.y.z）は LP・ヘルプの文に書かない**（配っている版はダウンロード欄が出す。テストで止める）。
- 英語版は `/en/` の下に書き出す。記事は `src/help/en/*.md`（日本語と同じファイル名・同じ `section` / `order` / `related`。
  揃っていないと build が失敗する）、ページの文言は `src/pages.mjs` の `TEXT.en`。内部リンクは `/en/help/…` で書く。
  各ページに hreflang と、同じパスのもう一方の言語への切り替えを付ける。ブラウザの言語で自動では飛ばさない。
  **日本語を直したら、同じ変更で英語も直す**（記事は同じ名前の `en/` のファイル、文言は `TEXT.en`）。英語版は日本語版に従うだけで、英語側だけを変えることはしない。
- ダウンロードボタンの行き先は `/dl/latest/<種類>`（dmg / mac-zip / win-setup / win-portable）。Worker が R2 の `latest-mac.yml` / `latest.yml` の
  版を読み、その版のファイル（electron-builder の既定名から種類を当てる）へ転送するので、JS が無くても落とせる。
  版・公開日・大きさは `site.js` が `/api/release` から足す。リリースノートと過去のバージョンのリンクは GitHub の Release（`site.config.mjs` の `releasesRepo`）で、
  リポジトリが public（`released: true`）のときだけ出す。
- 外部フォントは読まない。通信先は測定 ID を渡したときの Google Analytics だけ（`_headers` の CSP で固定）。
- Google Analytics は build 時の環境変数 `GA_MEASUREMENT_ID`（本番はリポジトリ変数 `vars.GA_MEASUREMENT_ID`）が
  あるときだけ入る。リポジトリには書かない（フォークや手元の build のアクセスが混ざらないように）。
  ダウンロードボタン・ほかの形式のクリックは `download_click`（`os` / `asset` / `version` / `direct`）として送る。
  `direct` が false なら Release の添付を当てられず Release ページへ飛んだクリック。
- **ダウンロード数の目標は GA の `app_download`**（キーイベント）。クリックはブロッカーで落ちるので、Worker が `/dl/<ファイル>` を返したときに
  Measurement Protocol でサーバーから送る（`worker/index.mjs`）。数え方は D1 と同じ（HEAD・続きの Range は数えない）で、さらにボットの UA は除く。
  自動更新（`/update/`）は送らない。パラメータは `asset`（dmg / mac-zip / win-setup / win-portable）・`os`・`version`・`cookie`（GA の Cookie があったか）。
  ブラウザの `_ga` Cookie があればその client_id と session_id を付けるので、流入元（参照元・キャンペーン）とつながる。無ければ乱数の client_id。
  IP アドレス・UA は送らない。Worker の変数 `GA_MEASUREMENT_ID`（site.yml が `--var` で渡す）と秘密 `GA_API_SECRET` が揃ったときだけ送る:
  `cd /tmp && CLOUDFLARE_ACCOUNT_ID=<アカウント ID> npx wrangler@4 secret put GA_API_SECRET --config <repo>/apps/site/wrangler.jsonc`
  （GA の 管理 → データストリーム → gnosis-echo.com → Measurement Protocol API secrets で作る）。

## 公開（Cloudflare Workers の静的配信）

Cloudflare Pages は Workers に統合されたので、`wrangler.jsonc` で Worker（Static Assets）として配る。
配布物は R2 のバケット `gnosis-echo-releases`（公開しない）に置き、Worker が `/dl/<ファイル>`（LP）と `/update/<ファイル>`（自動更新の `ECHO_UPDATE_URL=https://gnosis-echo.com/update`）で返す。回数は D1 の `downloads`（日・入口・ファイルごと）に残り、`wrangler d1 execute gnosis-echo-survey --remote --command "SELECT * FROM downloads ORDER BY day DESC"` で見る。人数ではなく回数で、ボットや途中で切れたものも含む。
置くのは `scripts/upload-release.mjs`（Cut Release・release ブランチの Package の publish が流す。docs/release.md「毎日の版出し」。wrangler は 300 MiB までしか置けないので aws CLI で S3 互換 API を叩く）。版入りのファイルを先に、`latest*.yml` を最後に置く（先に置くと、まだ無いファイルを取りに行かせる）。

Worker のコード `worker/index.mjs` の `/api/*` は、今はアプリの初回起動のアンケート（`/api/survey` → D1 `gnosis-echo-survey`）。
アカウントは gnosis の会社アカウント。

```bash
npm run build -w @gnosis-echo/site
# リポジトリ直下の .npmrc（strict-allow-scripts）が wrangler の依存を止めるので、リポジトリの外から実行する
cd /tmp && CLOUDFLARE_ACCOUNT_ID=<gnosis のアカウント ID> npx wrangler@4 deploy --config <repo>/apps/site/wrangler.jsonc
# migrations/ に表を足したときは、deploy の前に
cd /tmp && CLOUDFLARE_ACCOUNT_ID=<gnosis のアカウント ID> npx wrangler@4 d1 migrations apply gnosis-echo-survey --remote --config <repo>/apps/site/wrangler.jsonc
# 集まった答えを見る
cd /tmp && CLOUDFLARE_ACCOUNT_ID=<gnosis のアカウント ID> npx wrangler@4 d1 execute gnosis-echo-survey --remote --config <repo>/apps/site/wrangler.jsonc \
  --command "SELECT role, org_size, source, count(*) n FROM survey GROUP BY 1, 2, 3 ORDER BY n DESC"
```

- workers.dev は使わない（アカウント共通のサブドメインに個人名が入っているため）。公開先は独自ドメインだけ。
- 独自ドメイン（gnosis-echo.com と www）は `wrangler.jsonc` の `routes`（custom_domain）で割り当てる。
  ゾーンは同じ Cloudflare アカウントにあり、DNS レコードと証明書は deploy 時に作られる。
- トップのダウンロード欄は、Worker が R2 を見て出し分ける（配布物があればダウンロード欄、無ければ「準備中」。`worker/index.mjs` の `homePage`）。
  静的なビルドには両方が印つきで入っていて、手元の `serve.mjs` は `SITE_DOWNLOADS=1` でダウンロード欄を出す。
  リポジトリが private の間は `site.config.mjs` の `released: false`（GitHub へのリンクを出さない）。public にしたら `true` にする。
- `_redirects`（`/download` → `/` など）と `_headers`（CSP など）は build が dist に書き出す。

## LP の実画面とペット

- トップの画面は `lp-hero.{ja,en}.webp`（最初の画面）と `lp-step-{pick,read,look,keep}.{ja,en}.webp`（「echo の 3 つの機能」は read・look・keep の 3 つ。pick は今のトップでは使っていない）。16:10 で、今の renderer を架空のサービスのデモで撮る。アプリの画面が変わったら `npm run build -w @gnosis-echo/desktop && node apps/desktop/scripts/lp-shots.mjs` で日英 10 枚を撮り直す（`cwebp` と `ffmpeg` が要る。写す中身は `apps/desktop/scripts/lp-demo.mjs`）。個人の実行中プロジェクトやアカウントは撮らない。写すものを変えたら `src/pages.mjs` の画像の説明（日英）も合わせる。
- 紹介記事の写真（6 枚・日本語）は同じ仕組みで `node apps/desktop/scripts/article-shots.mjs <出力フォルダ>` で撮る（写す中身は `article-demo.mjs`）。できた PNG は記事のページに置き、リポジトリには入れない。
- 右下にいるペットは、アプリ（`apps/desktop` の `Pet` と `.pet-*` の CSS）の写し。アプリの姿を描き直したら `src/pages.mjs` の `PET_SVG` と `site.css` の「ペット」も合わせる。右下のペットは JS があるときだけ出し、動きは開いたとき 1 回だけ（動きを減らす設定では止める）。
- 画像は 1 時間キャッシュされる。同じ名前で差し替えると、反映は最大 1 時間遅れる。
