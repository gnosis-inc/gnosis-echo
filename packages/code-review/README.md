# 開発時のコードレビュー

`npm run review -- <PR> ...` と `ask / log / reply` の実装。
アプリ内の PR 確認画面（`apps/desktop/src/main/review/`）とは別で、Electron に依存しない。
使い方と判断の決まりは [docs/review](../../docs/review/README.md)。

- `workflow.mjs`: リスク判定 → 担当 → 最終判断の流れ。段ごとに逆の AI を先に、答えなければ使ってよい別の AI へ切り替える（#1396）
- `policy-parity.mjs`: 4 段階・確かめだけの回・担当回答の検査・使用量の整形
- `core.mjs`: 4 種の JSON Schema、純関数、state の encode/decode、コメント本文
- `ports.mjs`: forge の 6 操作と AI 呼び出しのインターフェース（JSDoc）
- `github.mjs`: PR の読み込み、過去の判断、書き戻し、commit status、マージ、承認への引き継ぎ
- `src/forge/gitlab.mjs` / `gitlab-connection.mjs`: GitLab の取得・書き込み・待機・マージとホスト固定の接続
- `src/config.mjs` / `context.mjs`: リポジトリごとの設定と固定した取り込み先の知識
- `src/entry.mjs`: `gnosis-echo code-review` と `npm run review` の共通の入口
- `ai.mjs`: 既存の Claude / Codex CLI 呼び出し（今の流れが使う）
- `engine/`: AI の口を 1 つの形にしたもの。`createProviders(config)` が claude / codex / mock を返し、
  `generate({ system, prompt, schema, cwd, timeoutMs })` は `{ output, usage, turns, durationMs, stopReason, attempts }` を返す。
  答えが Schema に合わなければ失敗（補わない）。使用量は全部の AI で記録し、測れないものは null。
  AI ごとに並列数・timeout・呼び出しの間隔・再試行・`trainsOnInput` を持つ。
  `callRecord` は protocol の `CodeReviewResult.calls` の 1 件、`asEngine` は今の流れの `(prompt, tree, schema)` の形にする。
  OpenAI 互換の HTTP（`engine/openai.mjs`）は `createProviders` に接続先を渡したときだけ使う。作業フォルダを渡せないので、
  モデルが `{"read":[…]}` で頼んだファイルを読んで次の入力に足す（`git ls-files` に出るものだけ、送るたびに gitleaks）。
  `trainsOnInput` を明示しない口からは送らない。`true` なら repo と受け手本人の両方の同意（`engine/consent.mjs`）を、送るたびに読み直す
- `knowledge.mjs` / `prompts.mjs`: origin/main 優先の知識読み込みと指示文
- `safety.mjs`: パスの伏せ字と gitleaks
- `runtime.mjs`: リポジトリの基準パス、コマンド、手元の変更の取り出し
- `src/previous-round.mjs`: 回し直しで前の回の判断と、PR 自体の差分が変わったファイルを各段へ渡す
- `consult.mjs`: 相談・記録・返事（同じ部品を使う）

`scripts/review.mjs` と `scripts/consult.mjs` は互換の入口を残す。
大きさの計算は既存の `scripts/pr-size.mjs` を共有する。
GitLab と設定の使い方は [gitlab.md](../../docs/review/gitlab.md)。

`npm test -w @gnosis-echo/code-review` でテストする。
`npm run ci` でも変更範囲に関わらず実行する。

PR / MR のレビューの結果（リスク・変わること・直すもの・指摘・説明に無い変化・呼んだ担当・使用量）は、変更ごとに
`<git の共有フォルダ>/gnosis-echo/code-reviews/` に残す（`src/results.mjs`。worktree をまたいで同じ、コミットされない、手元のパスは伏せて gitleaks を通す）。
echo の「変更を開く」画面と `gnosis-echo code-review results <ref>` が読む。試し（`--only`・`--with`）と `--local` は残さない。
