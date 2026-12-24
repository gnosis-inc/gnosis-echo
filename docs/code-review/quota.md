# コードレビューの枠の測定と契約条件（段 0）

関連: #795（親 #794）。調査日: **2026-11-09 JST**。
これは後続の受け手・配り方のための調査記録で、今の `npm run review` の動作は変えない。
「公式資料」「実測」「echo の暫定方針」を区別する。契約上の許可を得たという文書ではない。

## 結論と測定の入口

| AI | 測れる値・測り方 | 更新の間隔（echo の案） | 測れないとき |
| --- | --- | --- | --- |
| Codex | 本人の ChatGPT ログインで `codex app-server` の `account/rateLimits/read`。窓ごとの使用率・期間・リセット時刻・拒否状態 | 起動時、処理の前後、稼働中は最大 60 秒に 1 回。通知も受ける | `unknown`。呼び出しのトークンは別に記録するが、空き枠に換算しない |
| Claude Code | `stream-json` の `rate_limit_event`。`-p` に `/usage` を送ると、assistant メッセージに構造化の `usage_report.rate_limits.limits`（試験的な型）が付く。対話用 `statusLine` にも公式の使用率フィールドがある | 実行のイベントを優先。`/usage` の補助確認は起動時・処理後、最大 60 秒に 1 回 | `unknown`。週のトークン積算は参考値だけ。文字列の解析失敗を 0% 使用にしない |

60 秒はサービスが保証する更新周期ではなく、ポーリングを抑えるこちらの案。反映の遅延の上限は未確認。
失敗時は 60 → 120 → 300 秒（上限、揺らぎを付ける）で再確認し、同じ受け手で並行して取得しない。
観測から 180 秒を超えた値、認証変更後の値、リセット時刻を過ぎた値は古い値として扱う。
リセット時刻を過ぎただけで使用率を 0 にしない。再取得してから候補に戻す。

## Codex

### 公式の入口と読み方

[App Server の仕様](https://developers.openai.com/codex/app-server)に従い、本人がログイン済みの CLI を `codex app-server --listen stdio://` で起動する。
JSON を 1 行ずつ stdin/stdout で交換する。`initialize` の応答を待ち、`initialized` を通知してから読む。
応答は `id` で対応させ、通知と混同しない。調査では各要求に 20 秒の待ち時間を設け、終了時に子プロセスを止めた。

```json
{"id":0,"method":"initialize","params":{"clientInfo":{"name":"echo_quota_research","version":"0.1.0"}}}
{"method":"initialized"}
{"id":1,"method":"account/read","params":{"refreshToken":false}}
{"id":2,"method":"account/rateLimits/read"}
```

- `account/read` は認証種別・プランの確認だけに使う。アカウント全文をログに残さない。
- `rateLimitsByLimitId` があれば対象モデルの枠を選ぶ。無ければ旧形式の `rateLimits` を使う。枠を足し合わせない。
- `usedPercent` は使用率、`windowDurationMins` は分、`resetsAt` は Unix 秒。
  **primary = 5 時間、secondary = 1 週間とは決めつけない**。期間を読んで識別する。
- 欠落や `null` は「無制限」「未使用」の意味ではない。クレジットと使用率も別物。
- `account/rateLimits/updated` は更新通知。app-server の中で回したターンでは、`thread/tokenUsage/updated` と同時に届くのを実測した（下記）。
  別プロセス（`codex exec` や対話の Codex）の利用を通知するかは未検証なので、読み取りも行う。
- API 鍵だけのログインではこの ChatGPT の残量を読めない。認証エラーは `unknown` とし、非公開 API を直接呼ばない。

### 実測（macOS、codex-cli 0.163.0）

既存のログイン 1 件の `account.type=chatgpt`、`planType=promax` を観測した。
`promax` を Plus / Pro / Business のどれかへ勝手に読み替えない。本人の契約画面との照合は未実施。
以下はアカウント ID、残高、ローカルパス等を除いた必要項目のみ。

| UTC（JST は +9 時間） | 条件 | limitId | primary の使用率 / 期間（分） / resetsAt | secondary |
| --- | --- | --- | --- | --- |
| 2026-11-08 16:02:33 | `exec` の前 | codex | 68 / 10080 / 1794706090 | null |
| 2026-11-08 16:02:35 | 別の `exec` が実行中（終了していないことも確認） | codex | 68 / 10080 / 1794706090 | null |
| 2026-11-08 16:02:38 | `exec` 正常終了直後 | codex | 68 / 10080 / 1794706090 | null |
| 2026-11-08 16:03:55 | 後から新しい app-server で再取得 | codex | 69 / 10080 / 1794706091 | null |

測定用の呼び出しは次のとおり（既存のモデル設定を使用）。

```sh
codex exec --json --ephemeral --sandbox read-only --ignore-rules \
  --skip-git-repo-check -C /tmp 'Reply only OK. Do not call tools.'
```

`turn.completed.usage` は入力 18392、キャッシュ入力 13184、出力 5。
その呼び出しの前・最中・直後では使用率は同じだった。後の 1 ポイント増には並行利用も含まれうるので、
この呼び出しの消費量や反映遅延と断定できない。`exec --json` の当該出力には枠の情報は無かった。
キャッシュ入力は入力の内数なので、この例の合計に二重加算しない。

同じアカウントで、別の作業セッションが少し後に測り直した結果（2026-11-08 UTC）:

| UTC | 条件 | primary の使用率 | 読み取りにかかった時間 |
| --- | --- | --- | --- |
| 16:04:07 | `exec` の前 | 69 | 566 ms |
| 16:04:13〜16:04:28 | `exec` の最中に、別の app-server を毎回起動して 3 回読む | 69 | 406〜3775 ms |
| 16:04:29 | `exec` 終了（入力 18617、キャッシュ入力 13184、出力 404） | — | — |
| 16:04:34〜16:04:45 | 終了後に 3 回読む | 69 → 70（終了から約 16 秒後） | 325〜578 ms |

- app-server の起動から `initialized` まで約 1 秒。読み取りは毎回サーバーに問い合わせているらしく、数百 ms〜数秒かかる。
- 使用率は整数で返った（1 ポイント = 週の窓の 1%）。小さな呼び出し 1 回では動かないことが多い。
- 70 への増加は、同じアカウントを並行で使う他のセッションの分も含みうるので、この `exec` の分とは断定しない。
- app-server の中で `thread/start` → `turn/start` で 1 ターン回すと、`turn/completed` と同時に
  `account/rateLimits/updated`（`primary` 70 / 10080 分、`planType` 付き）が届いた。受け手が app-server 経由でレビューを回すなら、
  呼び出しのたびに読み直さなくても、ターンの終わりの通知で枠を更新できる。

| 契約別の確認 | 状態 |
| --- | --- |
| 手元の `promax` | 前後・並行読み取りを実測済み |
| Plus | 該当するログイン環境が未提供、未実測 |
| Pro | 契約名との照合が未実施、未実測扱い |
| Business | 該当するログイン環境が未提供、未実測 |

各プランで本人がログインした環境を用意したら、上の手順で版・認証種別・契約名・窓・前後の時刻を追記する。
ログインの切替、資格情報のコピー、追加枠の購入を調査のために自動では行わない。

## Claude Code

### 公式資料と現行版の差

- [SDK のイベント定義](https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent)には
  `rate_limit_event`、`rate_limit_info.status`（allowed / allowed_warning / rejected）、任意の `resetsAt` / `utilization` がある。
  Issue にある `rate_limit` という名前で待たない。SDK の型を、全 CLI 版の出力保証とはしない。
- 同資料の `SDKLocalCommandOutputMessage` の説明では、`/usage` の返答は assistant メッセージになる。
  **「/usage は対話専用」という Issue の前提は、下記の現行版には当てはまらなかった。**
- [statusLine](https://code.claude.com/docs/en/statusline#rate-limit-usage) は
  `rate_limits.five_hour` / `seven_day` の `used_percentage` / `resets_at` を提供する。
  公式説明の対象は Pro / Max / Ultra 等で、最初の API 応答後に入る。Team での提供はこの記述から保証できない。
  対話中の更新を受け取る方法であり、常駐して単独で残量を読む API ではない。今回この設定の実機検証はしていない。

### 実測（2026-11-09 JST、macOS、Claude Code 2.1.318、Team）

`claude auth status` の `loggedIn=true`、`authMethod=claude.ai`、`subscriptionType=team` を確認。
メール・組織情報は記録に含めない。空の作業場所で、ツールと拡張を使わず、通常のモデル設定のまま 1 回呼んだ。

```sh
claude -p --restricted --safe-mode --strict-mcp-config --tools '' \
  --no-session-persistence --verbose --output-format stream-json \
  'Reply only OK. Do not call tools.'
```

観測された必要項目（session ID / UUID 等を省略）:

```json
{
  "type": "rate_limit_event",
  "rate_limit_info": {
    "status": "rejected",
    "resetsAt": 1794416400,
    "rateLimitType": "seven_day_overage_included",
    "overageStatus": "rejected",
    "overageDisabledReason": "out_of_credits",
    "isUsingOverage": false,
    "unifiedWindows": {
      "five_hour": {"utilization": 0.01, "resetsAt": 1794171000, "status": "allowed"},
      "seven_day": {"utilization": 0.66, "resetsAt": 1794416400, "status": "allowed"},
      "seven_day_overage_included": {"utilization": 1, "resetsAt": 1794416400, "status": "rejected", "surpassedThreshold": 1}
    }
  }
}
```

終了コードは 1。結果の `subtype=success` でも **`is_error=true`** だった。
使用量・`total_cost_usd` は 0。`subtype` だけでレビュー成功にしない。
`unifiedWindows` 等の追加フィールドは今回の観測で、上記公式型には記載がない。必須にせず、版を記録する。
`utilization` の 0–1 と `used_percentage` の 0–100 を混ぜない。
通常の 5 時間・週の枠が残っていても実際の呼び出しは拒否された。拒否理由の観測を超えて契約の内部仕様を推測しない。
上限を使い切る負荷試験は行っていない。最初から拒否されたため成功時の前後比較は未実施。

同じオプションで最後の引数を `'/usage'` に替えた呼び出しは、終了コード 0、`is_error=false`、トークン・費用 0 で成功した。
assistant と result に人向けの文章が入り、次の部分が得られた。

| 表示された枠 | 使用率 | 表示のリセット時刻（Asia/Tokyo） |
| --- | --- | --- |
| Current session | 1% | Nov 9 5:49am |
| Current week (all models) | 66% | Nov 12 1:59am |
| Current week (Fable) | 100% | Nov 12 1:59am |

`/usage` にはこの端末のセッション・作業の分析も含まれるので、全文を保存・送信しない。
上の百分率はイベントと整合したが、表示時刻とイベントの秒値が完全一致するとは限らない。
文字列のラベルや時刻表記は機械用の安定した約束ではない。文字列は解析せず、次の構造化の値を使う。

### `/usage` の構造化の値（`usage_report`）

[SDK の型 `SDKUsageReport`](https://code.claude.com/docs/en/agent-sdk/typescript#sdkusagereport) によると、
`-p` に `/usage` を送ると、返る assistant メッセージに `usage_report` が付く（試験的な型で、形は変わりうる）。
付く条件は claude.ai のログインで、既知のプランか `user:profile` の範囲を持ち、従量課金でないこと。
`claude setup-token` のトークン（`user:inference` だけ）では付かない。

上の実測とは別のログイン（claude.ai のサブスク、プラン名は未確認）の Claude Code 2.1.318 で実測した `rate_limits`（値以外は省略）:

```json
{"limits": [
  {"kind": "weekly_all", "group": "weekly", "percent": 72, "resets_at": "<ISO 8601>", "scope": null, "severity": "normal", "is_active": false},
  {"kind": "weekly_scoped", "group": "weekly", "percent": 100, "resets_at": "<ISO 8601>", "scope": {"model": {"display_name": "Fable"}, "surface": null}, "severity": "critical", "is_active": true}
]}
```

- モデルは呼ばれず、費用・トークンは 0。ただし CLI の起動を含めて約 20 秒かかった（この Mac は hook と MCP を多く載せている）。
- 行の見分けは `kind`（`session` / `weekly_all` / `weekly_scoped` など）で行い、表示のラベルでは見分けない（型の説明どおり）。
  このアカウントには `session`（5 時間）の行が無かった。5 時間の窓が無いプランか、出ない条件があるのかは未確認。
- `extra_usage`（追加の使用量の上限・使った額）も返るが、残高にあたるので記録・送信しない。

同じアカウントの `stream-json` では、通常の応答でも毎回最初に `rate_limit_event`（`status=allowed_warning`、`utilization=0.72`、
`unifiedWindows.seven_day` だけ）が出た。上の Team の実測のように、拒否されたときだけ出るわけではない。
週の枠を使い切った Fable を指定して 1 回呼ぶと、応答は成功し（`is_error=false`）、応答の後に 2 つ目の `rate_limit_event` が出た:
`rateLimitType=seven_day_overage_included`、`utilization=0.99`、`surpassedThreshold=0.75`、`status=allowed_warning`。
つまり、モデルごとの枠は呼んだモデルの分だけが、閾値を越えたときに別の窓の名前で出る。
`weekly_scoped` が 100% でも呼び出しが通った理由（含まれる超過分で通ったのか）は未確認。
イベントの `utilization` は 0–1、`usage_report` の `percent` は 0–100 で、どちらも 1% 刻みだった。
`/usage` を呼べる事実は、任意のチーム用途での許諾を意味しない。独自に OAuth トークンを読み出して非公開の usage API を叩かない。

### トークン積算で代えられる範囲

`result.usage` の入力・キャッシュ作成・キャッシュ読み取り・出力を別々に保存し、
モデルと UTC の時刻を添えて直近 7 日分を集計する。複数の assistant / result や再接続で同じ呼び出しを二重に数えない。
失敗時に使用量が返らなければ 0 とはせず「欠測」を残す。`total_cost_usd` はサブスク残高や実請求額に換算しない。

**枠の残りを推定する精度は保証できず、人同士の残量ランキングには使えない。**
モデルの重み・契約の上限・他端末・Web の利用・キャッシュの扱いが揃わず、直近 7 日と契約のリセット窓も一致しないため。
今回の「計測した呼び出しは 0 トークンなのに拒否」は、受け手のローカル積算だけでは空きが分からない実例。
同じ本人・同じモデルでのレビュー負荷の変化を見る参考値にとどめる。実測の誤差率を算出するデータはない。

## 後続実装の判断と記録

1. まず契約上の対象、本人の同意、repo の権限を確認する。数字が取れても規約の条件は飛ばさない。
2. **拒否を最優先**。`rejected`、到達した制限、実行エラーを受けた処理を、数字の小さい別窓で通さない。
   別アカウントへの迂回、追加課金、自動の API 鍵への切替はしない。
3. 欠測・古い値・未対応の形式は `unknown`。本人の手動確認か再取得まで自動配布の候補から外す。
4. 有効な同種・同期間の枠だけを比較する。残率は `100 - usedPercent` だが、同じ百分率でも契約ごとの仕事量は等しくない。
   関係する窓が複数あれば最も余裕の少ない窓も考慮し、モデル固有の拒否を優先する。
5. 観測元・CLI 版・観測時刻・期間・使用率・リセット時刻・状態を残す。掲載・送信前に許可したフィールドだけ抽出する。
   生の CLI 出力、認証情報、ID、メール、ローカルパス、会話、セッション分析、クレジット残高は中継所や公開 repo に送らない。
   これらの運用案は後続段で実装・検証するもので、この文書では既存の配布処理を変更しない。

## サブスクの規約と問い合わせ

### 公式資料から言えること

- [Anthropic の Claude Code の条件](https://code.claude.com/docs/en/legal-and-compliance)は、無改変 CLI と利用者本人の認証を要求し、
  利用の仲介・再販や個人プランの資格情報による他人向けの要求転送を制限する。個人枠には通常の個人利用という前提がある。
  この条件だけで「本人の端末にチームの札を配るなら許可される」とは結論しない。
- [OpenAI の認証資料](https://developers.openai.com/codex/auth)は、自動化には API 鍵を推奨し、信頼する環境でのアカウント認証も説明する。
  [利用規約](https://openai.com/policies/terms-of-use/)は資格情報の共有や他人へのアカウント提供を禁止する。
  信頼する非公開の自動化という技術的説明は、個人枠をチームで融通する契約上の許可とは別。

### 問い合わせの記録

**2026-11-09 JST に両社へメール送信済み。双方の AI サポートの初回回答を受信し、人の担当への確認を同じスレッドで依頼済み。**
同日 01:06 JST に両社から人のサポート担当へ引き継ぐ旨の返信を受信した。人の担当の回答は待ちの状態。
送信済みラベルも確認した。送信者のアカウント情報・受付番号・メールの内部 ID・全文は公開しない。
所有者の送信済みメールから次の件名で追跡できる。

| 相手 | 宛先・経路 | 件名 |
| --- | --- | --- |
| Anthropic | `support@anthropic.com`（[公式規約に記載の連絡先](https://www.anthropic.com/legal/consumer-terms)） | Subscription terms clarification: local Claude Code reviews of teammates' merge requests |
| OpenAI | `support@openai.com`（[公式のサポート案内で示されたメール窓口](https://status.openai.com/incidents/01KSJZHDY7E780KF9J2ZZ8M0GE)） | Subscription terms clarification: local Codex reviews of teammates' merge requests |

通常の入口は [Anthropic](https://support.claude.com/en/articles/9015913-how-to-get-support) / [OpenAI](https://help.openai.com/en/articles/6614161-how-can-i-contact-support) のサポートメッセンジャー。
この作業環境ではブラウザ接続が使えなかったためメールで問い合わせ、適切な窓口への案内も依頼した。
送信成功や AI の返信は、人による審査・許諾の取得を意味しない。別窓口への案内が来たら、所有者が公式窓口から引き継ぐ。

| 受信（JST） | 初回回答の要旨（許諾確定ではない） | 反映 |
| --- | --- | --- |
| 2026-11-09 01:05 | Anthropic の Fin: Team の席は本人だけが使い、他人の未使用枠へ仕事を回せない。今回の配布・無人実行等は公開資料では判断できず、ポリシー担当の確認が必要 | Team なら許可という推論をしない。本人のレビュー責任と他人の利用の代理との境界を、人の担当へ確認するよう返信 |
| 2026-11-09 01:04 | OpenAI の AI-assisted support: 本人のアカウント・権限でのローカルレビューと個別の Business/Enterprise 席を肯定する案内。ただし契約としての確認は営業窓口を案内し、App Server の公開仕様を把握していない箇所もあった | 一次回答として記録するが許諾確定にしない。公式の `account/rateLimits/read` の資料を示し、人の確認と窓口を再照会 |

両社に伝えた構成と質問:

- 本人が自分の端末で公式 CLI にログインし、同意して受けた repo のレビューを実行する。中継所は札の参照情報だけを持つ。
- 資格情報を抽出・共有・代理保管せず、使用枠を再販せず、上限の回避を目的としたアカウント切替もしない。
- 個人プラン（Claude Pro / Max、ChatGPT Plus / Pro）で、本人が開発・保守に参加する repo の**チームの他人の MR/PR**を無人レビューしてよいか。
- 空き容量で担当を選ぶことが仲介・アカウントの他人への提供に当たるか。本人が関わる repo への限定で扱いが変わるか。
- Team / Business / Enterprise の個別の席なら許されるか、API 契約や別契約が必要か。
- 無人実行・並列数・量の制限、公式 CLI の使用量出力を定期的に読むことの扱い。

### 条件が確定するまでの既定

**Team / Business を推奨。個人プランは本人が開発・保守に関わる repo の札だけを対象とする。**
これは調査段階の暫定条件で、どちらのプランもこの設計で許諾確認済みとはしない。
全員の枠をまとめたサービスとしての提供や、残量によるチームへの自動配布の有効化は、回答で条件を確認するまで保留する。
コードを AI に送れる権限や社内ルールの確認は契約プランとは別に必要。課金への自動切替は行わない。
ローカルだけのコードレビューに echo の有料契約確認を足さない（有料は運営のサーバー費用がかかる範囲のみ）。

## 残る確認

- Plus / Pro / Business の契約名を照合した実測と前後比較（上の表）。現在の 1 件を全プランの証拠にしない。
- Claude の成功時の前後比較、Pro / Max の statusLine、複数端末・モデルごとの枠と更新遅延。
- `usage_report` の `session`（5 時間）の行が出るプランでの実測と、`rejected` のときの `usage_report` の形。
- `codex exec` など app-server の外の利用で `account/rateLimits/updated` が届くか。
- 両社の人の担当による条件確認。所有者が受信メールを確認してこの文書を更新し、回答の適用範囲が確定するまで自動配布は保留する。
