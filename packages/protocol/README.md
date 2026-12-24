# @gnosis-echo/protocol

gnosis-echo のデスクトップとサーバーの約束ごと。gnosis が運営するサーバーは非公開ですが、
ここに書いたとおりに作れば、自前のサーバーにデスクトップをつなげられます。

- 型と定数: `src/spec.ts`
- 適合テスト: `src/check.ts`（`checkServer`）。どのサーバーにも当てられ、gnosis のサーバーも CI で同じものを通す
- 約束ごとを変えるときは、先にここ（規格・型・適合テスト）を変える。サーバーの実装はそのあと

## 考え方

- **サーバーは薄く**: 中身は読まないバイト列として預かるだけ。何を置くか・暗号化・まとめ方はデスクトップが決める
- **一部だけ作ってもよい**: サーバーは対応している機能だけを申告し、デスクトップは申告された機能だけを使う
- **サインインは OIDC**: 発行元は差し替えられる。サーバーはデスクトップが付けてくる Bearer（JWT）を発行元の JWKS で確かめる
- **課金の判定はサーバーが毎回する**: 使えない利用者には `403 not_available` を返すだけ。プランを見る・支払いの画面を開く口（`billing`）は gnosis のサーバーだけが申告し、自前のサーバーは作らなくてよい

## 版と対応機能の申告

`GET /.well-known/gnosis-echo`（認証なし）

```json
{ "protocol": 1, "features": ["blobs"], "auth": { "issuer": "https://…", "clientId": "…" } }
```

- `protocol`: 版（今は 1）。互換の無い変更で上げ、デスクトップは今の版と 1 つ前の版に対応する
- `features`: 対応している機能。今あるのは `blobs`・`workspaces`・`workspace-blobs`・`webhook`・`code-review`・`mail`・`mail-connectors`・`vault-tokens`・`mobile`・`ai`・`billing`・`credits`
- `auth`: サインインの発行元。省けばデスクトップの設定のものを使う

`GET /health` は 200 を返す（認証なし）。

## サインイン

`/v1/` の下はすべて `Authorization: Bearer <アクセストークン>` が必要。無い・確かめられないなら `401 unauthorized`。

`GET /v1/me` → `{ "sub": "<ユーザー>" }`

## blobs（ユーザーごとの箱）

サインインしたユーザーごとの箱に、名前つきのバイト列を世代つきで出し入れする。他のユーザーの箱は見えない（同じ名前でも 404）。

| | 要るもの | 結果 |
| --- | --- | --- |
| `GET /v1/blobs?prefix=a/b&after=<名前>` | | `{ "items": [{ "name", "generation", "size", "updated" }], "next"? }` |
| `GET /v1/blobs/<name>` | | 中身。`ETag: "<世代>"` |
| `PUT /v1/blobs/<name>` | `If-None-Match: *`（作る）か `If-Match: "<世代>"`（書き換え） | `{ "generation" }`。`ETag` にも同じ世代 |
| `DELETE /v1/blobs/<name>` | `If-Match: "<世代>"` | 204 |

- 世代は 10 進の数字の文字列で、書くたびに変わる。`"0"` は「まだ無い」
- 書き換え・削除に世代が無ければ `428 precondition_required`。合わなければ `412 conflict`（別の端末が先に書いた。読み直してまとめてから書き直す）
- 名前は `/` 区切りで 8 段・512 文字まで。1 段は `A-Za-z0-9_-` で始まり `.` を含めてよい（100 文字まで）。`.` で始まる段と `.__gen` で終わる段は `400 bad_name`
- 大きすぎる中身は `413 too_large`（上限はサーバーが決める）
- 一覧は名前の順に、サーバーが決めた件数まで（gnosis のサーバーは 1000 件）。続きがあれば `next`（そのページの最後の名前）が付くので、`after=<next>` で続きを読む。`next` が無ければそこまでで全部。デスクトップは最後まで読み、続きが進まないサーバーでは途中の一覧を使わない
- 箱の合計の大きさと件数に上限がある（サーバーが決める。gnosis のサーバーは 50 MB・2000 件）。無料の箱を証拠の置き場にしないため。超える `PUT` は `403 over_quota`（新しく作るときの件数・書き換えた後の大きさで決める）
- `GET /v1/usage` → `{ "bytes", "limit", "objects", "maxObjects" }`（使った大きさ・件数と、その上限。`0` は上限なし）。`blobs` の申告に含める

## workspaces / workspace-blobs（チームで結果を共有する箱）

ワークスペースはサインインの発行元の組織（Clerk なら Organization）。チームで実行記録と証拠を見るための箱を、ワークスペースごとに持つ（有料の「結果の共有」）。
所属していないワークスペースは、有っても無くても、どの口も `404`。

`GET /v1/workspaces`（`workspaces`）→ `{ "items": [{ "id", "name", "role" }] }`。`role` は `admin` か `member`（発行元の独自の役はサーバーがどちらかに寄せる）。

`workspace-blobs` の口は、名前の規則・世代・一覧の続きが `blobs` と同じ。一覧の 1 件には書いた人の `by`（sub。サーバーが付けるので偽れない）が付く。

| | 要るもの | 結果 |
| --- | --- | --- |
| `GET /v1/workspaces/<id>/blobs?prefix=&after=` | | `{ "items": [{ "name", "generation", "size", "updated", "by" }], "next"? }` |
| `GET /v1/workspaces/<id>/blobs/<name>` | | 中身。`ETag: "<世代>"` |
| `PUT /v1/workspaces/<id>/blobs/<name>` | `If-None-Match: *` **だけ**（追記だけ） | `{ "generation" }`。`ETag` にも同じ世代 |
| `DELETE /v1/workspaces/<id>/blobs/<name>[?reason=quota]` | `If-Match: "<世代>"` | 204。消した跡が残る |
| `GET /v1/workspaces/<id>/deletions?prefix=&after=` | | 消した跡（下） |
| `GET /v1/workspaces/<id>/usage` | | `{ "bytes", "limit", "objects", "contract", "plan"?, "evidenceDays"? }` |

- **追記だけ**: 記録を後から書き換えさせない。もうあれば `412 conflict`（再送なら済みとみなしてよい）。`If-Match` は `403 forbidden` / `detail: append_only`。どちらも無ければ `428 precondition_required`
- **契約は書くたびに確かめる**: 無い・切れたら `403 not_available` / `detail: no_contract`。読む・一覧・消す・使った量・消した跡は契約が無くてもできる（預けた物は引き上げられる）
- **容量**: 超える `PUT` は `403 over_quota`。アプリは古い証拠から消して空ける（`?reason=quota`）。消せる候補は「自分が書いた実行」か「自分が管理者ならすべて」に絞り、空けきれなければ記録だけを送る
- **消せるのは書いた本人（一覧の `by`）か管理者（`role: admin`）だけ**。ほかは `403 forbidden` / `detail: not_writer`。`reason` は `deleted`（既定）か `quota`。ほかの値は `400 bad_request`
- **期限**: 証拠を残す日数（`evidenceDays`）を過ぎたら、サーバーが `runs/<runId>/evidence/` の下だけを消す。`run.json`・`records/`・`files/` は期限では消さない
- `files/`（検証用ファイル）はアプリがワークスペースの鍵で暗号化して送る。容量に数え、期限では消さず、片付けは人が消す
- `usage` の `limit` は容量（バイト。`0` は上限なし）。`contract` は `active`（契約あり）/ `none`（無い・切れた。書けない）/ `not_required`（契約を見ないサーバー。セルフホストで DB を置かないときなど）。`plan` は契約のプラン、`evidenceDays` は証拠を残す日数（`0` か無ければ消さない）

消した跡は `{ "items": [{ "seq", "name", "size", "by", "deletedBy", "deletedAt", "reason" }], "next"? }`。古い順にサーバーが決めた件数まで（gnosis のサーバーは 1000 件）、続きは `after=<next>`。
`seq` は 20 桁の 10 進の文字列（文字の順 = 並び）。`reason` は `deleted` / `quota` / `expired`（期限でサーバーが消した。`deletedBy` は `""`）。
消えた証拠を開いたときは `deletions?prefix=runs/<runId>/evidence/` を見て、`quota` / `expired` なら「容量・期限の都合で消えました」と出せる。

## vault-tokens（アプリの無いところから共有の秘密を読む）

CI はアプリもサインインの画面も持たない。デスクトップは CI の鍵ごとに「箱」（blobs の `vault/ci/<box>/` の下）を作り、テスト先ごとに選んだ秘密だけを、その箱だけの鍵で暗号化して置く（サーバーは中を読めない）。サーバーはその箱を読むだけのトークンを出す。箱を開く鍵はデスクトップが作って人に渡し、サーバーには送らない。

| | 本文 | 結果 |
| --- | --- | --- |
| `POST /v1/vault-tokens`（サインインのトークンで） | `{ "box", "label"?, "scope"? }` | 201 `{ "id", "token", "box", "label", "createdAt" }`。`token` はこのときだけ返す |
| `GET /v1/vault-tokens` | | `{ "items": [{ "id", "box", "label", "createdAt", "lastUsedAt" }] }`（`token` は含めない） |
| `DELETE /v1/vault-tokens/<id>` | | 204。そのあと、そのトークンは 401 |

- `token` は `echo_vault_` で始まる
- トークンでできるのは、作った人の箱の `GET /v1/blobs?prefix=vault/ci/<box>/…` と `GET /v1/blobs/vault/ci/<box>/…` だけ。書き込み・削除・ほかの場所（ほかの箱・共有の本体 `vault/` の残り）・`/v1/me`・ワークスペース・トークンの管理には 401
- `box` は `A-Za-z0-9_-` で 64 文字まで。余計な項目・形の違う本文は `400 bad_request`
- 1 人 20 個まで。超えると `403 not_available`
- サーバーはトークンそのものを残さない（指紋だけを残して照らし合わせる）
- 取り消しはデスクトップが「トークンを消す」と「箱を消す」を組でする。すでに CI が読んだ秘密は戻らないので、漏れたときに中身の秘密（パスワード・AI のキー）を替えるかは人が決める

### scope: mobile（スマホの箱）

`mobile` を申告するサーバーは、`scope: "mobile"` のトークンも作る。PC の echo がスマホをつなぐとき箱（`mobile/<box>/`）を 1 つ作り、その箱だけを触れるトークンと箱の鍵を QR でスマホへ渡す。中身は箱の鍵（AES-256-GCM）で暗号化してあり、サーバーは読めない。

- できるのは、作った人の箱の `GET /v1/blobs?prefix=mobile/<box>/…` と、`GET`・`PUT`・`DELETE /v1/blobs/mobile/<box>/…` だけ。ほかは 401
- `scope` を省いたら `ci`（今までと同じ）。一覧の項目にも `scope` を出す（`ci` は省いてよい）
- スマホの画面は別のサイト（gnosis は `https://gnosis-echo.com`）に置くので、決めた置き場の origin から来た mobile のトークンの要求に CORS で応える。許すのは `Authorization`・`Content-Type`・`If-Match`・`If-None-Match`、見せるのは `ETag`。`OPTIONS` の事前確認にも答える。サインインのトークンの要求には CORS を出さない

## webhook（外からテストを始める）

デプロイのあとに CI から POST して、サーバーでテストを始める口。デスクトップは受信ポートを開かないので、この口はサーバーにだけある（v0.4）。

守ること:

- **受けるのはテスト id・タグ・対象の commit（ブランチ）・名前だけ**。開く URL・テスト先・変数・秘密の差し替えは受けない（知らない項目があれば `400 bad_request`）。対象の URL・アカウント・秘密は、サーバーに登録してあるプロジェクトのものを使う
- **commit は登録したブランチから辿れるものだけ**。fork の PR のコミットは元のリポジトリからも取り出せるので、どのコミットでも受けると、そこに書かれた `tests/` の URL・手順のままサーバーで動いてしまう。辿れなければ走らせず `rejected` / `definition_not_found`
- **開かせないサイトの決まりと origin の縛りはサーバーでも効かせる**。開かせないサイト（デスクトップの `blocked-sites-list` と同じ一覧）と、内部・リンクローカル・localhost のアドレス（`10.x`・`169.254.x`・`127.x` など。サーバーの中の認証情報や内部の画面が記録に出ないように）は開かない。判定は始めるときだけでなく、デスクトップと同じくページを移るたびに行い、当たったら止める（最初から当たるなら `rejected` / `blocked_site`、途中なら `failed`）。秘密は登録のときに結び付けた origin 以外のページに入れない
- **トークンは「テストを始めるだけ」の実行トークン**。サインインのトークンとは別に作り、プロジェクト 1 つに縛る。`/v1/me` や blobs には使えない（401）。1 時間あたりの回数に上限があり（超えたら `429 rate_limited`。`400` で断った依頼は数えない）、取り消せる。トークンをいくつも作って上限を抜けられないように、サーバーはプロジェクトごと・利用者ごとの回数と、トークンの数にも上限を持つ（値はサーバーが決める。トークンの数を超えたら `400 bad_request`）。サーバーはトークンをハッシュにして保存し、照合にかかる時間が中身で変わらないようにする
- **サーバーで回せる利用者か（契約）は始めるたびに確かめる**。使えなければ `POST /v1/runs` は `403 not_available`（トークンを作った後に契約が切れても、そのトークンで回らない）
- **テスト先が本人のものであること**は、プロジェクトを登録する約束（後で足す）で確かめる前提（ドメインの持ち主の確認）。サーバーが他人のサイトへのログインの試行に使われないため
- **結果はアプリ・CLI と同じランナー・同じ記録の形**（trigger は `webhook`、host は `server`）。終わったら全体の判定 `result`（`passed` / `failed` / `incomplete`）を付け、CI はそれで終了コードを決める。合うテストが 0 件なら `rejected` / `no_tests`（「ぜんぶ」や「成功」に化けさせない）
- **無人で秘密を使う範囲はまだ決めていない**（セキュリティ体制の未決 4）。決まるまで、秘密が要るテストはサーバーで走らせず、その記録を `skipped` にする。`skipped` を含む実行の `result` は `incomplete`（成功にしない）

### 実行トークン（サインインのトークンで）

| | 本文 | 結果 |
| --- | --- | --- |
| `POST /v1/run-tokens` | `{ "project", "label"?, "limitPerHour"? }` | 201 `{ "id", "token", "project", "label", "limitPerHour", "createdAt" }`。`token` はこのときだけ返す |
| `GET /v1/run-tokens?project=` | | `{ "items": [{ "id", "project", "label", "limitPerHour", "createdAt", "lastUsedAt" }] }`（`token` は含めない） |
| `DELETE /v1/run-tokens/<id>` | | 204。そのあと、そのトークンで始めようとすると 401 |

- `project` はサーバーに登録してあるプロジェクトの id。自分のでなければ 404（登録の約束は別。サーバー実行の着手時に足す）。この 3 つ以外の項目は `400 bad_request`
- `token` は `echo_run_` で始まる（サインインのトークンと見分け、秘密の検査が見つけられるように）
- `limitPerHour` は 1〜60。省けばサーバーの既定

### 始める・結果を読む（実行トークンで）

| | 本文 | 結果 |
| --- | --- | --- |
| `POST /v1/runs` | `{ "tests"?: [id], "tags"?: [tag], "commit"?, "branch"?, "label"? }` | 202 `{ "id", "state": "queued" }` |
| `GET /v1/runs/<id>` | | 下の形。サインインのトークン（プロジェクトの持ち主）でも読める。他人のは 404 |

- `tests` と `tags` はどちらか 1 つ（両方は 400）。どちらも無ければぜんぶ。`tests` は `tests/<id>.yaml` の id（英数字と `. _ -`、200 個まで）、`tags` は小文字の英数字と `- _`（32 文字・16 個まで。テストにタグを持たせる形は #563 で、ここと同じにする）
- `commit` / `branch` は「どの定義で」（`tests/` を読む版）。登録したブランチから辿れるものだけ。記録の `definition` に入る
- 本文の検査は `runRequestProblem`（`src/spec.ts`）。サーバーも同じものを通せる
- 上限を超えたら `429 rate_limited`、`Retry-After` に待つ秒数。プロジェクトの持ち主がサーバーで回せない（契約など）なら `403 not_available`

```json
{
  "id": "…", "project": "…", "state": "finished", "result": "failed", "trigger": "webhook", "host": { "kind": "server" },
  "definition": { "commit": "…", "branch": "main" }, "label": "deploy 123",
  "createdAt": "…", "startedAt": "…", "finishedAt": "…",
  "records": [
    { "test": "login", "testTitle": "ログインできる", "status": "passed", "startedAt": "…", "finishedAt": "…" },
    { "test": "checkout", "testTitle": "購入できる", "status": "failed", "startedAt": "…", "finishedAt": "…",
      "failure": { "summary": "確認の画面で「注文する」が見つからない", "category": "product" }, "url": "https://…" }
  ]
}
```

- `state`: `queued` → `running` → `finished`。走らせなかったら `rejected` と `reason`（`no_tests` / `definition_not_found` / `blocked_site` / `cancelled` / `internal`）
- `result`（`finished` / `rejected` のとき）: 1 件以上がすべて `passed` なら `passed`。`failed` か `cancelled` があるか `rejected` なら `failed`。`failed` は無いが `skipped` があれば `incomplete`。`finished` で記録が 0 件はあり得ない（`rejected` / `no_tests`）。整合の検査は `runResultProblem`（`src/spec.ts`）
- `records[].status` はデスクトップの記録と同じ `passed` / `failed` / `cancelled` / `skipped`。`failure` は一言と区分（デスクトップの失敗の判定と同じ `login` / `test` / `product` / `environment` / `unknown`）、`url` はアプリで開く先。どちらも任意
- 証拠（録画・スクショ）の取り出しはこの版には無い

### CI から呼ぶ（fork の PR に渡らない書き方・落ちたら CI も落とす）

実行トークンは、fork からの PR のワークフローに渡らない置き方をする。GitHub Actions なら `push` で動かし、`pull_request_target` は使わない（`deployment_status` も、fork の PR のプレビューにデプロイを作るサービスがあるので使わない）。`environment` に秘密を置けば、その環境へのデプロイを承認した人の回にしか渡らない。`permissions: {}` で GITHUB_TOKEN の権限も外す。
始めるだけで終わらせず、`GET /v1/runs/<id>` を待って `result` が `passed` でなければ CI を落とす（`202` が返っただけで緑にしない）。

```yaml
on:
  push:
    branches: [main]   # fork の PR では動かない。pull_request_target・deployment_status は使わない
permissions: {}
jobs:
  echo:
    runs-on: ubuntu-latest
    environment: production   # 秘密はこの環境に置く（承認した人の回にしか渡らない）
    steps:
      - name: テストを始めて、終わるまで待つ
        env:
          ECHO_SERVER: https://my-server.example
          ECHO_RUN_TOKEN: ${{ secrets.ECHO_RUN_TOKEN }}
        run: |
          auth="Authorization: Bearer $ECHO_RUN_TOKEN"
          id=$(curl -fsS -X POST "$ECHO_SERVER/v1/runs" -H "$auth" -H "Content-Type: application/json" \
            -d "{\"tags\":[\"smoke\"],\"commit\":\"$GITHUB_SHA\",\"branch\":\"$GITHUB_REF_NAME\",\"label\":\"deploy $GITHUB_RUN_NUMBER\"}" | jq -r .id)
          for i in $(seq 1 120); do
            run=$(curl -fsS "$ECHO_SERVER/v1/runs/$id" -H "$auth")
            state=$(jq -r .state <<<"$run")
            if [ "$state" = finished ] || [ "$state" = rejected ]; then
              jq -r '[.result, .reason // empty, (.records[] | "\(.status)\t\(.test)\t\(.failure.summary // "")")] | join("\n")' <<<"$run"
              [ "$(jq -r .result <<<"$run")" = passed ] && exit 0 || exit 1
            fi
            sleep 10
          done
          echo "timed out"; exit 1
```

GitLab CI なら、変数を **Protected**（保護ブランチの回にしか渡らない）＋ **Masked** にし、`only: - main` のジョブから呼ぶ。トークンが漏れたら `DELETE /v1/run-tokens/<id>` で取り消して作り直す。

## billing（ワークスペースのプランと支払いの画面）

有料の機能（ワークスペースの箱・echo-mail・vpn）を使えるかは、サーバーがそのたびに決める（使えなければ `403 not_available`）。この口はその判定を変えず、今のプランを見せ、支払い・解約の画面（決済会社のページ）の URL を返すだけ。デスクトップは URL を **OS の既定のブラウザ** で開き（echo のブラウザでは開かない）、戻ってきたら読み直すだけで何も書かない。支払いの結果はサーバーが決済会社の通知で書く。

| | 誰が | 結果 |
| --- | --- | --- |
| `GET /v1/workspaces/<id>/billing` | 所属している人 | `{ "plan", "status", "active", "until"?, "periodEnd"?, "cancelAt"?, "customer", "canManage", "plans": [{ "id", "name", "features", "price"? }] }` |
| `POST /v1/workspaces/<id>/billing/checkout` `{ "plan" }` | 管理者だけ | `{ "kind": "checkout" \| "portal", "url" }`。使える契約があれば `portal`（二重に契約させない） |
| `POST /v1/workspaces/<id>/billing/portal` | 管理者だけ | `{ "url" }`。支払いを始めていなければ `403 not_available`（`detail: no_customer`） |

- 管理者でなければ `403 forbidden`（`detail: not_admin`）。所属していなければ 404
- `status` は `none`（契約したことが無い）・`active`・`trialing`・`past_due` / `unpaid`（支払いの失敗。`until` まで使える）・`canceled` など。`active` が「今、有料の機能が開いているか」
- `features` は `storage`・`mail`・`vpn`。`price.amount` は最小の単位（円なら円）
- 本文の検査は `billingStatusProblem`

## credits（ワークスペースのクレジット）

使った分だけサーバー費用がかかる機能（AI など）を、ワークスペース共通のクレジットでまかなうサーバーが申告する。使えるかはサーバーがそのたびに決め、残りが無ければその機能の口が `403 not_available`（`detail: no_credits`）を返す（足されるまで）。この口は残りと内訳を見せるだけで、何も変えない。クレジットでまかなわないサーバー（自前のサーバーなど）は申告しなくてよく、デスクトップはそのとき欄を出さない。

| | 誰が | 結果 |
| --- | --- | --- |
| `GET /v1/workspaces/<id>/credits` | 所属している人 | `{ "available", "overdraft", "grants": [{ "source", "amount", "remaining", "grantedAt", "expiresAt"?, "note"? }], "usage": { "month", "features": { "<機能>": <量> } } }` |

- 所属していなければ 404
- `available` は今使える量（束の残りの合計 − 借り越し）。0 以下なら、クレジットでまかなう機能は `no_credits` で断られる
- `overdraft` は借り越し。送り始めた要求は最後まで返すので残りを超えることがあり、その分は次に足された束から返す
- `grants` は残りのある束。期限の近い順（期限なしは最後）で、使った分もこの順に引く。期限を過ぎた束・使い切った束は返さない。`source` は `plan`（プランの毎期の分）・`purchase`（買い足し）・`campaign`・`compensation`（補填）・`trial`（お試し）。知らない値が来ても読めるようにする
- `usage` は今月（UTC の `YYYY-MM`）の機能ごとの使った量（クレジット）。機能の名前（`ai`・`vpn`・`sms` など）はサーバーが決める
- 1 クレジットの値打ちはサーバーが決める（gnosis のサーバーは、お客さんが払う 1 円）。デスクトップは「クレジット」とだけ出し、通貨に換えない
- 本文の検査は `creditsProblem`。適合テストは `checkServer` の `workspace` があれば読むだけ確かめる（gnosis のサーバーは、初めて読んだワークスペースにお試しの分を足す）

## code-review（コードレビューの配布）

札・受け手・心拍・貸し出し・結果の約束は [code-review.md](code-review.md)。型と入力検査は `src/code-review.ts`、適合テストは `checkServer` の `codeReview` オプションで有効にします。

## ai（サーバーが用意する AI）

利用者が API キーを用意せず、サインインのトークンとワークスペースの契約で AI を使う口。本文は Anthropic Messages / OpenAI Chat Completions の形のままで、SDK の base URL を差し替えるだけで話せる。
口・断り方・数え方・中身の扱い（保存しない・ログに出さない）は [ai.md](ai.md)。型と検査は `src/ai.ts`、適合テストは `checkServer` の `ai` オプション。

## エラー

本文は `{ "error": "<コード>" }`。`bad_request` は `detail` に何が違うかを、`forbidden`・`not_available` は理由を添える。

| 状態 | コード |
| --- | --- |
| 400 | `bad_name`・`bad_request` |
| 401 | `unauthorized` |
| 403 | `not_available`（プランなど、この利用者には使えない。契約が無いワークスペースの箱は `detail: no_contract`、クレジットの残りが無いワークスペースは `detail: no_credits`）・`over_quota`（箱の上限を超える。消せば書ける）・`forbidden`（権限が無い。`detail` に `append_only` / `not_writer` / `not_admin` など） |
| 404 | `not_found` |
| 405 | `method_not_allowed` |
| 412 | `conflict` |
| 413 | `too_large` |
| 428 | `precondition_required` |
| 429 | `rate_limited`（`Retry-After` に秒） |
| 500 | `internal` |

## 適合テストを当てる

```js
import { checkServer } from '@gnosis-echo/protocol';
const results = await checkServer({
  url: 'https://my-server.example',
  token: '<アクセストークン>',
  otherToken: '<別のユーザーのもの（任意）>',
  workspace: '<token のユーザーが所属し、書けるワークスペースの id（任意。あれば workspace-blobs・credits も確かめる）>',
  memberToken: '<そのワークスペースの管理者でないメンバーのもの（任意。あれば他人のものを消せないことも確かめる）>',
  project: '<登録してあるプロジェクトの id（任意。あれば webhook も確かめる）>',
  unavailableProject: '<同じユーザーの、サーバーで回せないプロジェクトの id（任意。あれば 403 も確かめる）>',
  waitMs: 60_000, // webhook で始めた実行が終わるのを待つ上限
});
```

書き込みは箱の中の `echo-check/<乱数>/` の下だけで行い、終わったら消します。
ワークスペースの箱は追記だけなので、消した跡はワークスペースに残ります。`workspace` には検査専用のワークスペースを渡してください。
webhook は、上限 1 回の実行トークンを 1 つ作り（返事が約束と違っても取り消す）、タグ `echo-check`・名前 `echo-check` で実行を 1 つ始め、終わるまで待って（`waitMs`）判定が記録と合っているかを見ます（合うテストが無ければ `no_tests` で終わります。時間内に終わらなければ合格にしません）。実行トークンで `/v1/me` と blobs を読めないことも確かめます。
実行の記録は追記だけなので、プロジェクトにそのまま残ります。`project` には検査専用に登録したプロジェクトを渡してください（`echo-check` タグのテストがあるプロジェクトだと、そのテストが本当に動きます）。

## echo-mail（`mail`）

サーバーが配るテスト用の受信箱です（有料）。テスト先のアカウントに `<code>+<任意>@<domain>` を登録すると、そのアカウントに届いたメールをテスト（`expectMessage`）やログインのコードに使えます。型と形の検査は `src/mail.ts`。

| API | 返すもの |
| --- | --- |
| `GET /v1/workspaces/:id/mail/inbox` | `{ address, code, domain, retentionDays, limits: { messages, bytes }, usage: { month, messages, bytes, dropped } }`。無ければ作る |
| `PATCH /v1/workspaces/:id/mail/inbox` | `{ retentionDays: 1..7 }`（管理者）。預かっている分の期限も引き直す |
| `POST /v1/workspaces/:id/mail/inbox/rotate` | 符号を作り直す（管理者）。前のアドレスには届かなくなる |
| `GET /v1/workspaces/:id/mail/messages?since=&limit=` | `{ items: [{ id, to, from, subject, text, truncated?, auth: { spf, dkim, dmarc }, size, receivedAt, expiresAt }], dropped }` |
| `DELETE /v1/workspaces/:id/mail/messages/:mid` | 1 通消す（所属していれば契約が無くても消せる）。無ければ 404 |
| `DELETE /v1/workspaces/:id/mail/messages` | 全部消す（管理者） |

- **契約は毎回**: 受け取る時も読む時も、そのたびにサーバーが契約を確かめます（トークンの中の値では開けない）。契約が無い・切れたワークスペース宛ては保存せずに捨て、inbox / messages の GET は 403 `not_available` / `detail: no_contract` です。未認証は 401、非所属は 404
- **読み方**: `since` は**厳密に後**、古い順（同じ時刻は `id` 順）、既定 50 件・最大 200 件。`id` と `receivedAt` はサーバーが付けます（送り手の `Date` ではない）。待つときは待ち始めの時刻で重ねて読み、`id` で既読を外します。最後の `receivedAt` をそのまま次の `since` にしない（同じ時刻の後着を落とす）。返った数が `limit` なら残りがあるかもしれません（ページの続きは無い）
- **預かるもの**: 宛先・送り主・件名・本文の文字（text/plain。無ければ HTML を文字に）・SPF / DKIM / DMARC の結果だけ。添付と生の MIME は持ちません。保存は既定 7 日で、期限が過ぎたら読めません
- **上限**: ワークスペースごとの月の通数・大きさ（`limits`。0 は上限なし）。超えた分は捨てて `dropped` に数えます
- **コードの取り出しはデスクトップ**: サーバーは本文を読み解きません。本文・件名・宛先・コードをログに残しません
- 適合テストは `mail: { workspace }`（契約のある検査用ワークスペース）を渡したときだけ当てます。読むだけで、符号の作り直し・保存期間の変更・全部消すは当てません。`unsubscribedWorkspace` を渡すと 403 `no_contract` も確かめます

## 有料メール連携（`mail-connectors`）

所属の一覧（`GET /v1/workspaces`）は上の workspaces と同じです。
`GET /v1/workspaces/:id/mail/connectors/:provider`（`google` / `microsoft`）は、所属・DB の有効契約・運営が公開した provider 設定を毎回確認し、`{ clientId, clientSecret?, tenant? }` を `Cache-Control: no-store` で返します。Google の clientSecret は **Desktop app の公開登録値**であり、秘密を保持する Web app の credential は返しません。

未認証は 401、非所属は 404、契約なし・失効は 403 `not_available` / `detail: no_contract`、未公開 provider は 403 `not_available` / `detail: provider_unavailable`、契約照合障害は 500 です。クライアントは接続時と受信時に照合し、保存済みアクセストークンを持っていても確認を省略しません。設定変更時は再接続を求めます。

この API にメール本文・アドレス・OAuth の認可コード・更新トークンは送りません。メールは端末から provider に直接読みに行きます。無料の Mailpit・自前 IMAP 接続はこの API とサインインを必要としません。Cloudflare の受信箱や受信ドメインの設定も不要です。
