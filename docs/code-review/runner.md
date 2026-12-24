# コードレビューの受け手（runner）

チームの中で、いま AI の枠が一番余っている人の Mac でコードレビューを回すための常駐コマンドです（#824）。
中継所（`code-review` を申告するサーバー。約束は [packages/protocol/code-review.md](../../packages/protocol/code-review.md)）が札を配り、
受け手は自分のログイン（forge は `gh` / `glab`、AI は `claude` / `codex`）で手元に取り出して回します。
アプリは常駐しません（#554）。受け手は CLI のコマンドで、launchd への登録は持ち主がします。

## 中継所に送るもの・送らないもの

| 送る | 送らない |
| --- | --- |
| 札: forge・host・project・番号・head・要る AI | コード・差分・プロンプト・AI の答え・コメントの本文 |
| 心拍: AI ごとの窓の使用率・期間・リセット時刻、受ける repo、参加の on/off、下限、本数、時間帯 | forge や AI のトークン、アカウント・メール・残高、CLI の生の出力 |
| 結果: リスク・必ず直すものの件数・マージしたか・呼んだ / 呼ばなかった担当の id・呼び出しごとのターン・トークン・秒・費用 | 失敗の理由や担当の説明の文 |

コメント・ラベル・status・マージは、回した受け手が自分のログインで forge に書きます。書く直前に貸し出しを延ばし、取り消されていれば書きません。
札の版（head）から MR が進んでいれば、AI を呼ばずに止めます（新しい版の札が別に出ています）。

## 設定

`~/.gnosis-echo/code-review/runner.json`（持ち主だけが読める場所。レビューされる枝や札からは読みません）

```json
{
  "server": "https://<中継所>",
  "workspace": "<ワークスペースの id>",
  "repos": [{ "forge": "github", "host": "github.com", "project": "example/widget", "path": "/Users/me/src/widget" }],
  "ai": ["claude"],
  "minRemainingPercent": 30,
  "concurrency": 1,
  "schedule": null,
  "enabled": true,
  "merge": false
}
```

- `repos`: 受ける repo と、その手元の clone の場所。ここに無い repo の札は受けません
- `ai`: 心拍に載せる AI。**codex を入れるには `"allowCodexForOthers": true` が要ります**。codex の読むだけの sandbox は作業フォルダの外も読めるので、他人の MR を回す前に隔離してください
- `minRemainingPercent`: 長い窓（週など）の残りがこれ未満になったら、札を受けません
- `schedule`: UTC の曜日（日曜 = 0）と分の範囲の配列。null は常時、`[]` は受けない
- `merge`: 回した結果がマージの条件を満たしたらマージまでするか。既定はコメント・ラベル・status まで
- `concurrency`: 今は 1 だけ（使用量を 1 本ずつ数えるため）

枠の残りは 1 分ごとに測ります（[quota.md](quota.md) の方式）。Codex は `codex app-server` の `account/rateLimits/read`、
Claude は `-p` に `/usage` を送ったときの `usage_report`（モデルは呼ばれません）。
測れない窓は「測れない」と送り、0% 使用にはしません。呼び出しを拒否されている AI は心拍に載せません。

## 動かす

```sh
GNOSIS_ECHO_SERVER_TOKEN=… gnosis-echo code-review runner start   # 前に出したまま動く。Ctrl+C で止まる
gnosis-echo code-review runner status
gnosis-echo code-review runner stop                                # 回している札は中継所へ返す
gnosis-echo code-review <PR の URL> --wait                          # 札を出して、誰かの受け手が回し終えるまで待つ
```

**中継所への資格情報は、今は環境変数 `GNOSIS_ECHO_SERVER_TOKEN` だけです**（セルフホストの中継所と確かめ用）。
持ち主の echo のログイン（デスクトップのアプリにあるもの）から取り出す方法は決めている途中です。

### launchd（持ち主が登録する）

`~/Library/LaunchAgents/com.gnosis-echo.code-review-runner.plist` の見本:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.gnosis-echo.code-review-runner</string>
  <key>ProgramArguments</key>
  <array><string>/usr/local/bin/gnosis-echo</string><string>code-review</string><string>runner</string><string>start</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardErrorPath</key><string>/Users/me/.gnosis-echo/code-review/runner.log</string>
</dict>
</plist>
```

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.gnosis-echo.code-review-runner.plist
launchctl bootout gui/$(id -u)/com.gnosis-echo.code-review-runner
```

## 契約の条件

[quota.md](quota.md) の「サブスクの規約と問い合わせ」のとおり、両社の人の担当の回答を待っています。
それまでは **Team / Business を推奨し、個人プランは本人が開発・保守に関わる repo の札だけ** を受けてください（`repos` をそう絞る）。
全員の枠をまとめたサービスとしての提供や、残量によるチームへの自動配布を既定で有効にすることは、回答で条件を確かめるまでしません。
他人の AI の資格情報を集める・束ねる・仲介することは、この仕組みのどこでもしません（各自が自分のログインで回すだけ）。

## 確かめ方

`node packages/code-review/e2e/two-runners.mjs <中継所の URL> <検査専用のワークスペース> <A のトークン> <B のトークン>`
は、受け手 2 人を本物の中継所に当て、長い窓の残りが多い方に札が行くこと、その人の残りが下限を割ったら次の札がもう片方へ行くことを確かめます（AI と forge は呼びません）。
