# 開かせないサイト

[← 開発ガイド](development.md)

echo はブラウザを操作し、ログインを覚えて流せる（パスワードを預かる）し、AI がボタンを押せる。
本物のお金・本人の情報・止まると困る設定に触れるサイトでそれをさせないため、次のサイトは echo の中では開けない。

銀行・証券/FX・暗号資産・クレジットカード・決済/送金・行政の手続き・公営競技の投票・パスワード管理・
ドメイン/DNS の管理・会計/給与・通販のログインと購入

## どこで止めるか

| 場所 | 止め方 |
| --- | --- |
| echo-browser（`apps/desktop/src/main/browser/browser-host.ts`） | URL 欄・リンク・転送は移動が確定する前に止め、止めた画面（data: の HTML）を出す。URL 欄には止めた元の URL が出る。埋め込み・fetch などそれ以外の要求は `session.webRequest` で外へ出さない。止めた画面は履歴・遷移図・開いたページに入れない |
| ランナー（テスト・探検・ログイン・記録・取り込み） | どの入口もコンテキストは `newEchoContext`（`packages/runner/src/echo-context.ts`）で作り、その中で止める。画面は止めた画面（403）に差し替え、それ以外は `blockedbyclient` で落とす |

照合と止めた画面は `packages/core/src/blocked-sites.ts`、一覧は `packages/core/src/blocked-sites-list.ts`。

## 一覧の管理

一覧は `BLOCKED_SITES`（分類ごとの `{ domain, name }`）。`name` は止めた画面に出る。

- ドメインとその下（サブドメイン）がまとめて止まる。親を載せたら子は載せない
- 小文字・スキームなし・末尾の「.」なし（`packages/core/test/blocked-sites.test.mjs` が確かめる）
- 金融以外の顔も持つドメイン（郵便・通販・ポータル）は金融の部分のサブドメインだけ（例: `jp-bank.japanpost.jp`、`securities.dmm.com`）
- 分けられないもの（通販のログイン・購入）は `paths` でパスの頭を絞る（例: Amazon は `/ap/`・`/gp/buy/` など）。`paths` のある項目の下には別の項目を載せてよい
- 決済代行（カード決済の画面・サンドボックス）は対象のサービスの購入の流れでテストに通るので載せない（PayPal は `www.paypal.com` だけで、`sandbox.paypal.com` は通す）
- 対象のサービスの SSO で通るログイン（Google・Microsoft・Apple）は載せない
- クラウドの管理画面（AWS・Azure・Google Cloud・Cloudflare のダッシュボード）は載せない。検証する対象のサービスの裏側（ログ・環境変数・デプロイ・DNS・請求先）を echo の中で見に行き、テストでも確かめるため。会話の AI・CLI・テスト（ランナー）のどこからでも開ける。お名前.com などのドメイン登録業者は止めたまま
- 足した・外したら `npm test -w @gnosis-echo/core` を通し、PR に理由を書く

利用者の設定では外せない。解除の問い合わせ（止めた画面の「解除を問い合わせる」・ヘルプの「問い合わせる…」）は
`SUPPORT_EMAIL` に届き、一覧から外すかどうかを我々が決める。
