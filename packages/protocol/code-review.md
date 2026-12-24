# code-review（札・受け手・心拍・貸し出し）

`GET /.well-known/gnosis-echo` の `features` に `code-review` を申告するサーバーの約束。
型・定数・入力検査は `src/code-review.ts`。この版は通信の定義だけで、サーバーや常駐処理は含まない。
以下のパスの前に `/v1/workspaces/:id/code-review` を付ける。id は URL の 1 段として符号化する。

## 認証と持たないもの

全操作で OIDC JWT と**現在の**ワークスペース所属を確認する。JWT が無効なら `401 unauthorized`、非所属・別 workspace の id・他人の受け手を操作するなら `404 not_found`。
札の登録・閲覧・取消はメンバーができる。受け手の登録は `owner` を JWT の sub から付け、心拍・削除・貸し出し・開始・延長・返却・結果はその受け手の持ち主だけができる。札の `submittedBy` も JWT から付ける。hostId は本人の端末を区別する不透明な id で、機械名や認証情報ではない。
退会した人は既存の貸し出しも操作できない。所属していない受け手は選ばない。

入力は `codeReviewRequestProblem` で検査し、未知の項目は**入れ子も含め** `400 bad_request`。forge のトークン、コード・差分・プロンプト・AI の答えの全文・コメント本文を受ける欄はない。エラーにも受信値を写さない。サーバーは forge に接続しない。
受け手は自分の forge / AI ログインを使い、コードを実行しない隔離・秘密の検査・forge 側の権限確認を行う。札はレビューやマージの許可の代わりにはならない。接続先は受け手が事前に承認した HTTPS origin に限り、資格情報をその origin に固定し、リダイレクト先に流用しない。

## HTTP と型

日時は UTC の ISO 8601 (`2026-11-09T00:00:00.000Z`)。すべて JSON（204 を除く）。一覧は `{ items: [...] }`。

| 操作 | 本文の型 | 成功 |
| --- | --- | --- |
| `POST /jobs` | `CodeReviewJobInput` | 201 `CodeReviewJob`（queued）。同一 head・同一 requiredAI の再送は 200 で既存の札 |
| `GET /jobs` / `GET /jobs/:jid` | — | 200 一覧 / `CodeReviewJob` |
| `DELETE /jobs/:jid` | — | 204。未完の札を canceled にし貸し出しを失効。終了済みは変えない |
| `POST /runners` | `CodeReviewRunnerInput` | 201 `CodeReviewRunner`。同じ owner + hostId は 200 で同じ id |
| `GET /runners` | — | 200 一覧（owner・最後の心拍と割当時刻を含む） |
| `DELETE /runners/:rid` | — | 204。持っている札を released として返却し登録を消す |
| `POST /runners/:rid/heartbeat` | `CodeReviewHeartbeat` | 200 `CodeReviewRunner`（receivedAt はサーバー時刻） |
| `POST /jobs/:jid/lease` | `CodeReviewLeaseInput` | 200 `CodeReviewLease`（札は leased） |
| `POST /jobs/:jid/start` | `CodeReviewLeaseAction` | 200 `CodeReviewJob`（running） |
| `POST /jobs/:jid/lease/renew` | `CodeReviewLeaseAction` | 200 `CodeReviewLease`（同じ id、期限だけ更新） |
| `POST /jobs/:jid/lease/return` | `CodeReviewReturn` | 200 `CodeReviewJob`（queued / failed） |
| `POST /jobs/:jid/result` | `CodeReviewResultInput` | 200 `CodeReviewJob`（done、result を保存） |

forge は github / gitlab。host は小文字ホスト名（必要ならポート、スキーム・パス・資格情報なし）。project は forge の namespace/path または GitLab の数値 id。番号は正の整数、head は省略しない 40 / 64 桁の小文字 SHA。requiredAI は claude / codex の空でない重複なし配列（順序に意味はない）。**両方必要なら両方を持つ 1 人に渡し、答えを中継して分担しない**。

札の識別は workspace + forge + host + project + number。同じ識別に未完の札は同時に 1 枚だけ（並行 POST でも）。新 head の登録は古い札の取消・貸し出し失効と新しい札の作成を原子的に行う。同じ head で requiredAI を変える要求は `412 conflict`。終了済みの同一 head の再送も既存の札を返す。この版で同一 head を明示的に回し直す口はない。
サーバーは SHA の新旧を判定できないので、入口は forge の最新 head を取り直し、同じ MR の更新を直列化する。遅れて届いた古いイベントをそのまま札にしない。

## 心拍と選び方

1 分ごとに心拍。受信から 3 分以上止まった受け手は候補から外す。登録直後（心拍なし）・参加 OFF・非所属・対象 forge/project に完全一致で届かない・requiredAI が揃わない受け手も除く。
時間帯は UTC の曜日 (日曜=0) と分 [startMinute, endMinute)。null は常時、空配列は受けない。日を跨ぐ枠は 2 つに分ける。
同時の本数はサーバーが leased / running の期限内の札を数え、concurrency 未満の人だけ。割当と本数の検査を原子的に行い、別々の札の同時要求でも超えない。

各 AI の短い窓・長い窓は `measured`（usedPercent: 0〜100、windowDurationMins、resetsAt）または `unmeasurable`。
段 0 (#795、実機の最終報告はまだ未完) で挙がった Codex の値をこの形で表せる。窓の長さを 5 時間・週に固定しない。Claude など測れない窓は明示して、呼び出しの累積トークンを残率に換算しない。
measuredAt は取得時刻。未来・3 分以上古い測定、resetsAt を過ぎた窓は測れない扱い（リセット後を勝手に 0% にしない）。値が取れた時刻とサーバーの心拍受信時刻を区別する。

候補のうち、要る AI のいずれかの短い窓が測定できて使用率 100% なら除く。長い窓の残率 (100-usedPercent) が minRemainingPercent **未満**なら除く。
要る AI の**長い窓**がすべて測れる候補（測れる候補）を優先し、要る AI の**長い窓の残率の最小値**が最大の人を選ぶ。短い窓は「測れて 100%」のときに除くだけで、測れないことは順位を下げない（Codex は週の窓だけ、Claude は短い窓の行が無いことが多い）。同値なら lastAssignedAt が最古（未割当を先）、それも同じなら runner id の辞書順。
要る AI の長い窓に測れないものがある候補に渡すのは、測れる候補が 0 人、または測れる候補が**全員長い窓の下限未満**のときだけ。単に短い窓が尽きた人ばかりの場合は代わりにしない。ここでの候補は所属・心拍・参加・AI・到達先・時間帯・空きを満たす集合。測れない人でも、測れる窓が示す短い窓の枯渇・長い窓の下限は守る。測れない人同士は最古の割当順。
誰もいなければ queued のまま。lease 要求者が選ばれた人でなければ `412 conflict`。心拍や空きの変化で選び直す。

## 貸し出しと結果

貸し出しはサーバー時刻から 20 分。延長は有効期限内だけ、延長した時刻から 20 分。開始は leased → running、結果は running → done だけ。
期限切れ、reason=failed の返却は failures を 1 増やし、1 回なら queued、2 回なら failed（それ以上貸さない）。期限切れの失効・失敗加算・遷移は貸し出し id ごとに原子的に一度だけ行う（並行要求でも二重加算しない）。released は失敗に数えず queued。OFF の心拍も手持ちの札を released として返す。
lease id は毎回新しく発行する。開始・延長・返却・結果で id・runner 所有者・所属・状態・有効期限を原子的に検査し、古い id・期限切れ・取消済み・終了済みは `412 conflict`。二重の lease 要求は一方だけ成功する。
受け手は延長失敗・取消を知ったら止める。forge へのコメント・マージの直前にも貸し出しを延長して head を forge で再確認する。通信が切れたら書き込まない（サーバーは forge の書き込みを原子的には止められない）。

結果はリスク (0/1/2/3)、mustFix の件数、merged、呼んだ/呼ばなかった担当の id（各配列で重複なし、両方に同じ id は不可）、呼び出しごとの AI・ターン・入力/出力トークン・所要ミリ秒・USD 費用だけ。リスク 2 は #797 の「利用者に見える変更」の記録用で、既存の 0/1/3 の運用は変えない。2 を理解しない側は承認待ちとして扱う。risk・merged は実行済みの結果であり、マージ許可の指示ではない。inputTokens はキャッシュ読み書きを含めた入力総数。測れないターン・トークン・費用は null。失敗理由や担当の説明文を自由記述では送らない。

## 適合テスト

`checkServer` の `codeReview` に `{ workspace, target, outsiderToken?, memberToken?, advanceTime? }` を渡す。
workspace は**他の受け手がいない検査専用**、target は検査専用 MR の `CodeReviewJobInput`（requiredAI は ['claude','codex']）を渡す。target.number + 1 も検査用に予約する。実際の AI/forge は呼ばず、札と模擬受け手だけを作る。
outsiderToken は非所属の人、memberToken は所属する別人。なければそれぞれの権限検査は skipped。advanceTime(ms) は検査サーバーの時計だけを進める任意のフック（本番用 API ではない）。なければ 20 分経過の検査は skipped。
札は取消済み/終了済みの履歴として残り、受け手は finally で削除する。毎回別の検査 head を用意する。
