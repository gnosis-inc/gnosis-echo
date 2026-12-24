# ai（サーバーが用意する AI）

`GET /.well-known/gnosis-echo` の `features` に `ai` を申告するサーバーの約束。型・定数・検査は `src/ai.ts`、適合テストは `checkServer` の `ai` オプション。

利用者は Anthropic・OpenAI などの API キーを自分で用意せず、echo のサインインのトークンだけで、ワークスペースの契約に含まれる AI を使う。
サーバーは自分の資格情報（gnosis のサーバーは Google Cloud の Vertex AI をサービスアカウントで呼ぶ。鍵は置かない）でモデルを呼び、返事をそのまま返す。

## 口

`:id` はワークスペースの id（URL の 1 段として符号化する）。

| 操作 | 本文 | 成功 |
| --- | --- | --- |
| `GET /v1/workspaces/:id/ai` | — | 200 `AiInfo`（`{ models, usage }`。`Cache-Control: no-store`） |
| `POST /v1/workspaces/:id/ai/anthropic/v1/messages` | Anthropic の Messages API の本文 | 提供元の返事をそのまま（`stream: true` なら `text/event-stream`） |
| `POST /v1/workspaces/:id/ai/openai/chat/completions` | OpenAI の Chat Completions の本文 | 同じ |

SDK の base URL を `<サーバー>/v1/workspaces/:id/ai/anthropic`（Anthropic SDK）・`<サーバー>/v1/workspaces/:id/ai/openai`（OpenAI SDK）にし、
トークンを `Authorization: Bearer` で送る（Anthropic SDK は `authToken`、OpenAI SDK は `apiKey` に入れる）。`x-api-key` は見ない。

- `models` の 1 件は `{ id, api, label }`。`api` は話し方（`anthropic` / `openai`）、`id` はサーバーが決める名前で、要求の `model` にそのまま入れる。どのモデルを出すかはサーバーが決める（同じ提供元のモデルを別の話し方で出してもよい）
- `usage` は今月の使用量 `{ used, limit, resetsAt }`。`used` と `limit` の単位はサーバーが決め、デスクトップは割合と `resetsAt` だけを出す。`limit: null` は上限なし

## 断り方

サーバー自身の断りは、ほかの機能と同じ `{ error, detail? }`。

| 状態 | いつ |
| --- | --- |
| 401 `unauthorized` | トークンが無い・確かめられない |
| 404 `not_found` | ワークスペースに所属していない |
| 403 `not_available` / `no_contract` | ワークスペースに AI の契約が無い・切れた（GET も POST も） |
| 403 `not_available` / `limit_reached` | 今月の上限に達した（`resetsAt` まで。勝手に追加の請求をしない） |
| 403 `not_available` / `no_credits` | クレジット（使った分の機能をまかなう残り）でまかなうサーバーで、残りが無い（GET も POST も。足されるまで） |
| 400 `bad_request` / `unknown_model` | `model` が提供中のモデルでない、または口の話し方と違う（`aiRequestProblem`）。上流には送らない |
| 400 `bad_request` | 本文が JSON の object でない・`stream` が真偽値でない・サーバーが扱えない項目（detail に何か） |
| 413 `too_large` | 本文が `MAX_AI_REQUEST_BYTES`（32MB）を超える |
| 429 `rate_limited` | ワークスペースの同時の数・短い時間の回数を超えた（`Retry-After` に秒） |

所属・契約・上限は**要求のたびに**サーバーが確かめる（トークンの中の値や端末の記録では開けない）。所属は今の所属で、抜けた人はその場で使えない。
上流（モデル）が返した誤り（4xx・5xx・`overloaded` など）は、状態コードと本文をそのまま返す。SDK はその形で読み、再送を決める。

## 数え方

- 使用量はワークスペースごとに、上流の返事の `usage`（入力・出力・キャッシュのトークン数）をモデルごとの重みで足す。ストリームは最後のイベントの値で数える
- クレジットでまかなうサーバーでは、`usage.used` は今月の AI の使用、`usage.limit` は「今月使った分 + 残り」（ほかの機能と共通の残りなので、AI 以外を使っても減る）
- 上限は**送る前に**確かめる。送り始めた要求は最後まで返し、その分で上限を少し超えることがある（次の要求から `limit_reached`）
- 途中で切れた要求も、上流が数えた分は数える

## 中身の扱い

この機能だけは、プロンプトと返事が平文でサーバーを通る（ほかの機能のように端末で暗号化できない）。そのためサーバーは次を守る。

- 本文・返事・添付・ツールの入出力を**保存しない・ログやメトリクスに出さない**。エラー文にも写さない
- 記録してよいのは、ワークスペース・利用者の sub・モデル・トークン数・所要時間・状態コード・時刻だけ
- 上流の提供元（gnosis のサーバーは Google Cloud）が、その規約に従って処理する。デスクトップは、この接続を選ぶ画面で「送った内容は echo のサーバーと提供元を通る」と知らせる

## 適合テスト

```js
await checkServer({ url, token, otherToken, ai: { workspace: 'org_…', unavailableWorkspace: 'org_…', call: false } });
```

`call` を省けばモデルを呼ばない（認証・所属・形・知らないモデルの断り・契約の無いワークスペースだけ）。
`call: true` なら話し方ごとに最初のモデルへ短い要求（`max_tokens: 16`）を、ふつうとストリームで 1 回ずつ送る。費用がかかり、使用量に数えられる。
