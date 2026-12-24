# echo のシステム構成

デスクトップ・CLI・外部接続・保存先の全体像を、実装を調べてまとめた図。
調査対象は `main` のコミット `ed79d490653a07914021cc12fc27184a22772257`（2026-11-05）。
コードと設定で確認した構成であり、クラウドのデプロイ状態や疎通を確認した図ではない。

![echo のシステム構成](system.svg)

[編集用 Excalidraw](system.excalidraw) / [拡大して見る SVG](system.svg)

## 読み方

上半分が PC 内の処理と保存先、下半分が外部接続。矢印は要求・起動・読み書きの向きを表す。
戻り値とイベント通知は線を増やさず省略した。main 内の機能は同じプロセスの部品であり、別サーバーではない。
core / protocol は組み込んで使うライブラリ。下半分の「desktop / CLI」は上半分と同じクライアントを再掲している。

## PC 内の処理

| 要素 / 経路 | 実装で確かめたこと | 根拠 |
|---|---|---|
| React → preload → main | 描画側に公開する API が Electron IPC を呼ぶ | [preload/index.ts](../../apps/desktop/src/preload/index.ts)、[main/index.ts](../../apps/desktop/src/main/index.ts) |
| main の各機能 | chat / jobs / map / run / browser / ai / app の部品を main が組み立てる | [main の案内](../../apps/desktop/src/main/README.md) |
| CLI → 起動中アプリ | Unix socket / Windows named pipe に JSON を一行ずつ送る。要求にはローカルの token が必要 | [app-control.ts](../../packages/core/src/app-control.ts)、[CLI app-runtime.ts](../../packages/cli/src/app-runtime.ts) |
| main / CLI → runner | 子プロセスを起動し、標準出力の JSONL イベントを読む。配布版では Electron 同梱 Node を使う | [run-controller.ts](../../apps/desktop/src/main/run/run-controller.ts)、[CLI run.ts](../../packages/cli/src/run.ts) |
| runner → テスト用ブラウザ | Playwright のドライバーがテストグラフを実行する | [runner/index.ts](../../packages/runner/src/index.ts)、[drivers/web.ts](../../packages/runner/src/drivers/web.ts) |
| main → アプリ内ブラウザ | WebContentsView を管理する。通常の別プロセス runner のブラウザとは区別する | [browser-host.ts](../../apps/desktop/src/main/browser/browser-host.ts) |
| 共通の型と保存処理 | core がプロジェクト、スキーマ、実行記録等を扱う | [workspace.ts](../../packages/core/src/workspace.ts)、[schema.ts](../../packages/core/src/schema.ts) |

画面と main の間にローカル HTTP API は置かない。ただし CLI 用のローカルソケット / 名前付きパイプは存在する。
テスト対象の Web アプリへの通信や開発用サーバーまで「通信しない」という意味ではない。

## 保存するもの

| 保存先 | 内容と扱い | 根拠 |
|---|---|---|
| テストプロジェクト | `project.yaml`、`tests/`、`model/`、`files/` など。Git で共有するテスト資産 | [workspace.ts](../../packages/core/src/workspace.ts)、[開発ガイド](../development.md) |
| アプリの `userData` | 設定、会話、仕事、実行記録、`evidence/`、`sessions/` 等。PC 内のデータ | [main/index.ts](../../apps/desktop/src/main/index.ts)、[chat-store.ts](../../apps/desktop/src/main/chat/chat-store.ts)、[job-store.ts](../../apps/desktop/src/main/jobs/job-store.ts) |
| OS の秘密保管 | テスト用の秘密は keyring。AI の接続キーは safeStorage で封をした値を設定内に保存するが、暗号化不可時は平文が残る。echo サインインの token は safeStorage で暗号化した `auth.json`（暗号化不可時は保存しない） | [secrets.ts](../../packages/core/src/secrets.ts)、[auth.ts](../../apps/desktop/src/main/app/auth.ts)、[ai-key-seal.ts](../../packages/ai/src/ai-key-seal.ts) |
| 対象サイトのログイン状態 | `session-crypt.ts` は鍵が使えると AES-256-GCM、鍵が無い / 読めない場合は権限 0600 の平文保存。保存物すべてが常に暗号化されるわけではない | [session-crypt.ts](../../packages/core/src/session-crypt.ts) |

## 外部との接続

| 接続先 | 条件・送るもの・確認範囲 | 根拠 |
|---|---|---|
| テスト対象の Web アプリ | アプリ内ブラウザ / runner のブラウザから接続する | [browser-host.ts](../../apps/desktop/src/main/browser/browser-host.ts)、[drivers/web.ts](../../packages/runner/src/drivers/web.ts) |
| AI プロバイダー | 設定した接続へ生成・修正・操作等を依頼。Claude、OpenAI / Azure、Bedrock / Vertex AI、Chat Completions 互換の実装がある。接続ごとの送信可否の判定を通す | [ai-connections.ts](../../packages/ai/src/ai-connections.ts)、[ai-send-guard.ts](../../apps/desktop/src/main/ai/ai-send-guard.ts)、[ai-provider.ts](../../packages/ai/src/ai-provider.ts) |
| OIDC 発行元 | echo 自身のサインイン。既定ブラウザで PKCE を開始し、`gnosis-echo://auth/callback` で戻る。既定は Clerk、環境変数で差し替え可能 | [auth.ts](../../apps/desktop/src/main/app/auth.ts)、[main/index.ts](../../apps/desktop/src/main/index.ts) |
| 設定共有サーバー | サインイン中・同期有効・`blobs` 対応時に、同じアカウントの端末間で設定とお気に入りを同期。プロトコルは discovery、Bearer、世代つきの blob API | [account-sync.ts](../../apps/desktop/src/main/app/account-sync.ts)、[protocol](../../packages/protocol/README.md) |
| Cloudflare Workers | 製品サイト / ヘルプは Static Assets。`/api/survey` は D1、`/dl/*`・`/update/*` は R2 の配布物を返し D1 に回数を集計 | [wrangler.jsonc](../../apps/site/wrangler.jsonc)、[worker/index.mjs](../../apps/site/worker/index.mjs) |
| 自動更新 | ビルドで設定された配信先を electron-updater が読む。配布物の内部設定が無いビルドは更新確認しない | [updater.ts](../../apps/desktop/src/main/app/updater.ts) |
| 利用状況収集 | desktop / CLI は同意と実行条件が揃う場合のみ許可リストのイベントを送信。受け口は Cloud Run 用サービス、保存先は BigQuery の `insertAll` | [core/telemetry.ts](../../packages/core/src/telemetry.ts)、[CLI telemetry.ts](../../packages/cli/src/telemetry.ts)、[telemetry/index.mjs](../../apps/telemetry/src/index.mjs) |

**同期データの暗号化:** 設定・お気に入りは JSON を HTTPS で送る。現状はクライアント側でエンドツーエンド暗号化していないため、サーバーから内容を読めない方式ではない。端末内の秘密保管とは別の境界である。

**同期の境界:** 現在共有する設定は language / name / trackers / notifications / autoUpdateCheck とお気に入り。
AI の接続・キー・共通セッション・保存したログインは同期しない。テスト結果全体の共有やサーバーでのテスト実行も、この図では実装済みとして扱わない。
`main/index.ts` の既定共有先には開発用と記載がある。共有サーバー本体はこのリポジトリに含まれないため、内部の DB / ストレージ / デプロイ方式を推測して描いていない。

## 図を更新する

Excalidraw の「開く」で `system.excalidraw` を読み込む。箱・文字・矢印は個別に編集できる。
変更時は SVG も再出力し、上の根拠リンクと調査コミットを更新する。
詳細な動作の説明は [開発ガイド](../development.md)、[配布・更新](../release.md) を参照。
