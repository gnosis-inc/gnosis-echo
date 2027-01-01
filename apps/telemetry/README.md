# 利用状況の受け口

同意した人の匿名の利用状況を受け取り、BigQuery に追記する小さなサービス（Cloud Run）です。何を受け取るかは `packages/core/src/telemetry.ts` の許可リストで決まり、IP アドレスは保存しません。

## 作り方

```bash
P=gnosis-echo-prod
R=asia-northeast1

bq --project_id=$P --location=$R mk --dataset telemetry
# 受け取ってから 365 日でパーティションごと消える（プライバシーポリシーの「13 か月以内」）
bq --project_id=$P mk --table --time_partitioning_field received_at --time_partitioning_type DAY \
  --time_partitioning_expiration 31536000 --require_partition_filter=true \
  telemetry.events apps/telemetry/bigquery/events.schema.json

# 権限はこの表への追記だけ
gcloud iam service-accounts create telemetry-intake --project=$P
SA=telemetry-intake@$P.iam.gserviceaccount.com
bq --project_id=$P add-iam-policy-binding --member=serviceAccount:$SA --role=roles/bigquery.dataEditor telemetry.events

gcloud artifacts repositories create telemetry --project=$P --location=$R --repository-format=docker
IMAGE=$R-docker.pkg.dev/$P/telemetry/telemetry:$(git rev-parse --short HEAD)

npm run build -w @gnosis-echo/core && npm run bundle -w @gnosis-echo/telemetry
gcloud auth print-access-token | docker login -u oauth2accesstoken --password-stdin $R-docker.pkg.dev
docker buildx build --platform=linux/amd64 --provenance=false -t $IMAGE --load apps/telemetry
docker push $IMAGE

gcloud run deploy telemetry --project=$P --region=$R --image=$IMAGE --service-account=$SA \
  --set-env-vars=TELEMETRY_TABLE=$P.telemetry.events \
  --max-instances=1 --concurrency=20 --cpu=1 --memory=256Mi
```

`--source` のデプロイは使いません。ソースを Cloud Storage に上げるので、VPC Service Controls の境界で止まります（イメージなら境界を変えずに入れられます）。

この時点ではまだ公開していません（`--no-invoker-iam-check` を付けない）。

**公開の前に、必ず IP アドレスをログから外します。** Cloud Run のリクエストログには送り元の IP が入ります（プライバシーポリシーの「保存しません」を守るため）。

```bash
gcloud logging sinks update _Default --project=$P --add-exclusion=name=telemetry-requests,filter='resource.type="cloud_run_revision" AND resource.labels.service_name="telemetry" AND log_id("run.googleapis.com/requests")'
gcloud logging sinks list --project=$P   # _Required と _Default のほかに行き先があれば、同じ除外を足す

# 効くまで数分かかる。5 分待ってから、自分の権限で 1 件送り、2 分後に何も出ないことを確かめる
URL=$(gcloud run services describe telemetry --project=$P --region=$R --format='value(status.url)')
curl -X POST -H "Authorization: Bearer $(gcloud auth print-identity-token)" -d '{"events":[]}' $URL
gcloud logging read 'resource.labels.service_name="telemetry" AND httpRequest.remoteIp:*' --project=$P --freshness=2m

# 何も出なければ公開する
gcloud run services update telemetry --project=$P --region=$R --no-invoker-iam-check
```

`--max-instances=1` は費用の上限でもあります。1 分あたりの回数を 1 台のメモリで数えるので、増やすと上限も増えます。

URL は `packages/core/src/telemetry.ts` の `TELEMETRY_URL` です。

## クラッシュの要約を Issue にする（`/crash`）

アプリが送るクラッシュの要約（許可リストは `packages/core/src/crash-report.ts`）を、`CRASH_REPO` に label `crash` の Issue として立てます。
同じ指紋の Issue があれば作らず、1 日 1 回だけコメントを足します（閉じた Issue は開き直さず「閉じた後にまた起きました」とコメント）。
作る Issue は全体で 1 時間 10 件・コメントは 30 件・同じ IP からは 1 時間 20 回まで。開発版（0.0.x）からは受けません。
`CRASH_REPO` か `GITHUB_TOKEN` が無い間は、受け取って捨てます。

トークンは対象のリポジトリだけに絞った fine-grained のもの（Issues: Read and write だけ）にし、Secret Manager に置きます。

```bash
gh label create crash -R gnosis-inc/gnosis-echo --description 'アプリが自動で送ったクラッシュの要約' --color B60205
printf '%s' "$TOKEN" | gcloud secrets create crash-github-token --project=$P --data-file=-
gcloud secrets add-iam-policy-binding crash-github-token --project=$P --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor
gcloud run services update telemetry --project=$P --region=$R --image=$IMAGE \
  --update-env-vars=CRASH_REPO=gnosis-inc/gnosis-echo --update-secrets=GITHUB_TOKEN=crash-github-token:latest
```

## 確かめ方

### 手元で（本番の表に試しを混ぜない）

受け口の検査（`createIntake`）だけを手元で動かし、配布版をそこへ向けます。別の userData で起こすので、入れてあるアプリの設定や同意は変わりません。

```bash
npm run build -w @gnosis-echo/core
node apps/telemetry/scripts/local-intake.mjs /tmp/echo-telemetry/rows.jsonl 18555

# 別の端末で（Windows は gnosis-echo.exe に同じ引数）
ECHO_TELEMETRY_URL=http://127.0.0.1:18555/ /Applications/gnosis-echo.app/Contents/MacOS/gnosis-echo --user-data-dir=/tmp/echo-telemetry/userData
```

- 初回の画面で協力を選ぶと、60 秒後（か終了のとき）に `rows.jsonl` へ `telemetry_consent_changed` と、その日に使った印の `app_used` が付く。起動の記録（`app_opened`）は同意を聞く前に作られて捨てられるので、この起動では届かない。同じ `--user-data-dir` でもう一度起こすと、60 秒後に `app_opened`（ブラウザが開けば `browser_opened` も）が届く。本文は `rows.jsonl.requests.log` に残るので、URL・パス・名前が混ざっていないことも見える
- 送らないを選ぶと、60 秒以上待っても終了しても、起こし直しても `rows.jsonl.requests.log` に 1 行も付かない
- 同梱の CLI は入れてあるアプリの `settings.json` の同意を読む: `ECHO_TELEMETRY_URL=http://127.0.0.1:18555/ /Applications/gnosis-echo.app/Contents/Resources/runner/cli.cjs help` で `cli_command` が 1 件

### 本番で

本物の受け口は空の送信に 204、GET に 405 を返します（`curl -X POST -d '{"events":[]}' <URL>`）。届いたかは、その台の `userData/settings.json` にある `telemetry.installId` で表を引きます。

```bash
bq --project_id=gnosis-echo-prod --location=asia-northeast1 query --use_legacy_sql=false \
  --parameter=install_id:STRING:<installId> < apps/telemetry/bigquery/arrived.sql
```

受け口は検査で落としたイベントも 204 で返す（送る側に送り直させない）ので、受け口の版が古くて新しいイベントを捨てていても外からは分かりません。許可リストを広げたら、この照会で新しいイベントの名前が出ることまで見ます。

## 集計

送り直しは BigQuery が短い間だけ 1 件にまとめます。確実ではないので、回数を数えるときは `event_id` で重複を除きます。表は `received_at` で区切ってあるので、照会には必ず `received_at` の条件を入れます（`bigquery/*.sql` はどれも入れてあります）。

| 見たいもの | 照会 |
| --- | --- |
| 1 台から届いたか | `bigquery/arrived.sql` |
| 使った日（日ごとの台数）と起動 | `bigquery/daily-users.sql` |
| テストの実行（始め方ごとの、始まった回数と終わり方） | `bigquery/runs.sql` |
| AI がテストを作れたか・直せたか | `bigquery/ai-jobs.sql` |
| 使った機能（週ごと・イベントごとの台数と回数） | `bigquery/features.sql` |
| 続けて使っているか（初めて使った週ごとの、n 週後の戻り） | `bigquery/retention.sql` |

```bash
bq --project_id=gnosis-echo-prod --location=asia-northeast1 query --use_legacy_sql=false < apps/telemetry/bigquery/daily-users.sql
```

### 付け方が変わった版（前後の数字をそのまま比べない）

**0.2.10** で付け方を変えました（同意の版 3、#1743）。開発版にも `0.2.10-dev.` で始まる前の付け方のものがあります（少なくとも `0.2.10-dev.20270101` まで）。
版の番号ではなく、下の「見分け方」で分けてください。前の版のアプリの記録も、受け口は受け取り続けます。

| 見たいもの | 前の版 | 0.2.10 から | 見分け方 |
| --- | --- | --- | --- |
| 使った日 | 無し（`app_opened` は起動したときだけ） | `app_used`。窓を前に出し、5 分以内に PC を触っている日に付く。起動し直すと同じ日に重なるので、台数で数える | 名前 |
| 実行の始まり | 断られた実行でも付き、裏の実行・再開・変更の確認では付かない | 実際に始まった回だけ、どの始め方でも 1 件 | `by` がある |
| 実行の終わり | 裏の実行では付かない | 始まった回に 1 件。途中でアプリが終わった回だけ無い（続きを流すと `by: resume` の新しい回になる） | `by` がある |
| AI がテストを作る | `ai_generate`。`ok` は「作り始めた」 | `ai_job_started` と `ai_job_finished`（`kind: build`）。テスト 1 件ごと | 名前 |
| AI がテストを直す | `ai_fix`。`error` に止めた分と、始められなかった分も入る | `ai_job_started` と `ai_job_finished`（`kind: fix`） | 名前 |
| ブラウザを開いた | 画面が自動で開いた分も同じに数える | `by: person`（人が開いた）と `by: auto` | `by` がある |

日と週の区切りは、アプリの `usageDay`（core）と照会のどちらも日本時間です。

`/crash` の GitHub 呼び出しは検索・Issue 作成・コメントを合わせて、全 IP 合計で 1 分 10 回・1 時間 100 回までです。
失敗した呼び出しも数え、上限に達した報告には 429 を返して再送を待ちます。
Issue 作成 10 回/時・コメント 30 回/時・同一 IP 20 回/時の上限も別に適用します。
これらの枠は 1 台のメモリ内で数えるため、再起動でリセットされます。`--max-instances=1` を維持してください。

## イベント追加時の公開ゲート（#944）

アプリにイベントを足す PR では受け口の更新を先に準備し、配布前に次を完了する。
204 は「保存できた件数」ではない。未対応・不正なイベントだけでも 204 になる。

1. 現在の本番 revision / image digest と、入口・検査・依存の差分を確認する。
2. `npm run build -w @gnosis-echo/core` のあと、公開するバンドルを生成する。
   #944 の限定更新は `node apps/telemetry/scripts/bundle-usage-only.mjs`。
   稼働版 b15b12d の入口を使い、現行の検査だけを束ねる（`/crash` は公開しない）。
   `dist/usage-only.json` に元の版・検査・バンドルの SHA-256 を残す。
   入口・intakeのハッシュ固定は意図したゲート。変更時は本番反映の範囲を見直してから更新する。
   完全版を公開するときはこの手順を通常の `bundle` とそのバンドル検査へ切り替える。
3. `npm test -w @gnosis-echo/telemetry`。`bundle.test.mjs` は生成済みバンドルの
   HTTP 入口を通し、BigQuery の insertAll へ渡る全種類の行・値を確認する。
   外向き通信は全てモックし、未知の宛先は失敗する。新イベントの追加時はこの検体にも足す。
4. 検査した限定版は `dist/usage-only.js`、通常の `bundle` は `dist/index.js` に分ける。
   テストは一時フォルダへ出力し、公開物を上書きしない。限定版のDockerビルドには必ず
   `--build-arg TELEMETRY_BUNDLE=dist/usage-only.js` を付ける。image digest を指定して反映し、IPログ除外・権限・費用上限を維持する。
5. 同意済み配布アプリと同梱CLIで実操作し、`arrived.sql` で各イベントの保存を確認する。
   合成イベントの送信だけで代用しない。確認用 ID・event_id は担当の非公開台帳に記録し、
   公開記録には版・時刻・イベント別件数だけを残す。
6. 未回答・不同意・停止後に送信しないこともローカルで検査する。
   復旧時刻より前の新イベント0件は欠測とし、数日後・1週間後を担当と日付つきで追跡する。
   集計は `bigquery/recovery.sql` に期間と除外IDを渡す。台数を人数に読み替えない。

今回の本番反映と観察は [復旧記録](recovery-944.md) を参照。

限定版を梱包する例（本番更新前にバンドルとイメージのdigestを記録する）:

```bash
npm run build -w @gnosis-echo/core
node apps/telemetry/scripts/bundle-usage-only.mjs
npm test -w @gnosis-echo/telemetry
docker buildx build --platform=linux/amd64 --provenance=false \
  --build-arg TELEMETRY_BUNDLE=dist/usage-only.js -t "$IMAGE" --load apps/telemetry
```
