# #944 利用状況の復旧記録

## 復旧したもの

2026-11-15 **17:23:21.706 JST（08:23:21.706 UTC）** に Cloud Run `telemetry`
の100%を `telemetry-00002-w9t` に切り替えた。旧版は `telemetry-00001-q5b` / `b15b12d`。

- image: `asia-northeast1-docker.pkg.dev/gnosis-echo-prod/telemetry/telemetry:944-usage-05c1ff80`
- digest: `sha256:da73e837cf38a80521bc9ecd451dd02f2190fa60138ebfb75a6e3f01ef0d6557`
- バンドル SHA-256: `05c1ff803c71ce0b7a36f2031ea96b30a177c57e3acf1045e8bb6d2981aae5c3`
- 検査の元: `4437aecf21a6de6a997553a7a169d1adfded9934` の core を tsc したもの。
  検査 JS SHA-256: `e7425455c56d6326e81013bef2370ea14221453056a33313882118afaff8239a`。
- 入口は `b15b12dd5c795288afb3ec53aa565cd22b712d47`、intake は同版から差分なし。
  クラッシュの受け口など対象外の変更は含めていない。既存の `/crash` 未対応は継続する。
- サービスアカウント・環境変数・1台上限・同時20・CPU1・256Miを維持。
  GitHub token / CRASH_REPO は付けていない。
- `_Default` のサービス名によるリクエストログ除外を前後で確認。
  シンクは `_Default` と `_Required` のみ。反映後の `httpRequest.remoteIp:*` 照会は0件。

## 到着の確認

同意版2で協力済みの **配布アプリ0.2.1 / macOS arm64 と同梱CLI** を使用。
合成イベントは本番へ送っていない。アプリの会話で短い確認を送り、ブラウザの新規タブ・
アドレス欄からの移動・テスト先の切り替えを行った。同梱CLIでもコマンドを実行した。
下表は本番BigQueryを received_at の範囲と当該 install_id で照会し、event_id を重複除去した初回確認。

| イベント | surface | 保存件数 | 最初の受信（UTC、2026-11-15） |
| --- | --- | ---: | --- |
| browser_opened | desktop | 1 | 08:26:50 |
| browser_tab_opened | desktop | 1 | 08:26:50 |
| browser_navigated | desktop | 1 | 08:26:50 |
| chat_created | desktop | 1 | 08:25:50 |
| chat_message_sent | desktop | 1 | 08:25:50 |
| cli_command | cli | 1 | 08:25:14 |

確認用のID・event_id・受信行は担当Macの非公開台帳
`~/.gnosis-echo/telemetry-944/verification.json`（権限600）に記録。
このMac全体を除外するので、確認操作以外の作業中の追加イベントも試用集計へ入らない。
台帳の生のIDはPR・Issueへ貼らない。

## 欠測と観察

復旧前の6イベントの0件は **欠測**。利用なしではなく、過去の破棄分は復元できない。
復旧前30日の調査値（#944）は重複除去502件、このMac458件、ほかのアプリ匿名ID4つで43件、
別のCLI由来IDで1件。匿名ID数は人数ではなく、利用者との対応も未確認。

復旧当日の初回再集計（08:23:21〜08:28 UTC）は、復旧時刻からの received_at・event_id 重複除去・このMacの除外を使用。
初回はこのMacを除く到着が0件だった。直後の短い観察なので利用なしとは判定せず、数日分の観察の代わりにはしない。継続観察は [#946](https://github.com/gnosis-inc/gnosis-echo/issues/946)、
担当 **@lydiassssz**、**2026-11-18（3日）・2026-11-22（1週間）**。
`bigquery/recovery.sql` に期間と非公開台帳の除外IDを渡し、試用環境・確認用送信・このMacを区別する。

## 公開前の検査

- 本番用バンドルのHTTP入口 → insertAllの保存行まで6種類を検査し、列もBigQuery定義と比較する。
  204だけでは通らない。未知の外向き通信はモックが拒否する。
- URL・本文・任意の引数を追加したイベントを保存しない。
- 未回答・不同意・停止時のキュー破棄・停止後の6イベントの送信抑止をローカルで確認。
- core の既存CLI同意・DO_NOT_TRACK・CI・アプリ起動由来の除外テストも確認。
- イベント追加と受け口反映を配布前のゲートにした（README）。

旧入口の `/crash` が400で報告を破棄する点は既存の別課題であり、今回の限定更新では変更しない。
