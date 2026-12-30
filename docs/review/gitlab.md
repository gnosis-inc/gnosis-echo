# GitLab とリポジトリごとの設定

`gnosis-echo code-review <番号またはURL>` は、そのディレクトリのリポジトリをレビューします。
`gitlab` remote があればそれを、無ければ `origin` を使います。
URL のホストと project は remote と一致している必要があります。

```sh
glab auth login --hostname gitlab.example.com
gnosis-echo code-review docs check
gnosis-echo code-review https://gitlab.example.com/example/widget/-/merge_requests/7 --dry-run
gnosis-echo code-review 7 --merge
gnosis-echo code-review reply 7 --file reply.md
```

GitLab は `glab` に保存した、そのホストの HTTPS ログインと `glab config get proxy --host <host>` の設定を使います。
環境変数の GitLab / CI トークンは使いません。読み書きには API の権限が必要です。
リダイレクト先へ認証を転送せず、失敗時は認証情報を含む応答を表示しません。

## 設定

チームの `docs/review/config.yaml` に設定します。以下は作り物のリポジトリの例です。
取り込み先を決めるため、最初に remote の既定ブランチの設定を読み、次にその取り込み先の設定・担当・信頼する人を同じコミットから読みます。
既定ブランチと取り込み先で `targetBranch` をそろえてください。レビューするブランチや未コミットの変更は正式な判定に使いません。

```yaml
targetBranch: develop
trustedSource: trusted.txt
labelPrefix: risk/
statusName: echo/review
maxDiff: 60000
blockingJobPrefixes: ['test:', 'check:', 'lint:']
pipelineWaitMs: 3600000
pipelinePollMs: 15000
migrationDirs: ['db/migrations/']
sizeCommand: []
alwaysReviewers: [security]
allowedAI: [claude, codex]
requiredChecks: []
shareResults: false
forgeOutput: comment
screenChecks: []
testFiles: []
agentApps: []
```

省略した項目は main、`.github/CODEOWNERS`、risk/、echo/review、差分6万文字、待ち時間60分、確認間隔15秒、常に呼ぶ担当 security、AI claude と codex が既定です。
止めるジョブの接頭辞・migration のフォルダ・変更量のコマンド・`requiredChecks` は既定で空です。
`requiredChecks` は GitHub でマージの前に成功を待つチェックの名前です（gnosis-echo は `result`）。見た版に無い・成功していないチェックがあればマージしません。
`shareResults: true` にすると、レビューの結果を git の ref `refs/echo/reviews` にも push します（既定は手元だけ）。別の PC やチームの echo は、変更を開くときにこの ref を取ってきて同じ結果を出します。push できる人なら誰でも書けるので、画面は形を確かめた文字として出すだけです。
`forgeOutput: status`（GitHub だけ。`shareResults: true` が要る）にすると、PR にコメントとラベルを書かず、見た版に `statusName` の status だけを付けます。status の説明には記録の指紋（`記録 #…`）が入り、次の回は信頼する人が付けた status の指紋に合う記録だけを前回の判断として読みます（記録が書き換えられていたら止めます）。作り手の返事も共有の場所に置きます。既定の `comment` は今までどおりです。
`screenChecks`（`forgeOutput: status` のときだけ効く）は `[{ paths: [apps/web/], project: echo-test/web }]` のような組で、当たるファイルを変えた PR は `screen` で AI が画面を確かめるまでマージしません（[README](README.md) の「画面での確かめ」）。
`testFiles` は CI が回すテストのファイルの型（リポジトリからの相対。`*` は 1 段、`**` は何段でも）です。画面では起こせない変わること（`testedChanges`）は、PR の差分にあって、これに合うテストを根拠にしたときだけ「できた」になります。空なら根拠を認めず、画面での確かめで止まります。
`agentApps`（GitHub だけ）は、エージェントが PR を出す GitHub App の名前（slug）です。書いた App が同じリポジトリのブランチから出した PR は外の人扱い（承認する人の Approve が先に要る）にせず、リスク 0〜2 なら承認する人のアカウントで回したときに承認なしで入ります（bypass と `requiredChecks` が要る）。App の返事や記録は信頼しません。

`trustedSource: trusted.txt` は `docs/review/trusted.txt` を読みます。一行に一人の GitLab ユーザー名を書きます。
空行と `#` 以降は無視します。CODEOWNERS は `.github/CODEOWNERS`、`.gitlab/CODEOWNERS`、`CODEOWNERS` を選べます。
`*` の最後の行のユーザー名を使います。チーム名やグループ名はメンバーを解決できないので受け付けません。
GitHub と GitLab で同じ名前の人が同一とは限らないので、それぞれのリポジトリで信頼する人を設定してください。

`sizeCommand` はコマンドと引数の配列です。指定したコマンドには比較元と比較先の SHA が最後の2引数として渡されます。
コマンドは信頼した設定の版を取り出したフォルダで実行します。レビュー対象のブランチのスクリプトは実行しません。
設定だけでは実行を許可しません。その版の設定とスクリプトを読んで実行を許可する場合だけ、
`git config --local echoReview.sizeCommandCommit <取り込み先の40桁SHA>` を設定してください。
許可は git で共有されません。取り込み先の版が進んだら再確認が必要です。
集計コマンドには PATH・OS・言語などの環境変数だけを渡し、HOME と設定・一時ファイルの置き場は使い捨てにします。
親プロセスの認証トークンや SSH agent は引き継ぎません。

`docs check` は手元の設定、信頼する人、担当の3節（誰が・どんな場面で / うまくいった状態 / ウチの決まり）を検証します。
必ず呼ぶ担当が存在することも検証します。変更した文書を先に確認するためのコマンドで、レビューや書き込みは行いません。

## マージ前の確認

GitLab では、見た SHA のパイプラインの成功を待ちます。止めるジョブは `allow_failure` でも成功が必要です。
接頭辞を指定しているのに該当する検査が一件も無い場合は停止します。
レビューの成功印は既存の CI パイプラインに付け、レビューだけの成功したパイプラインを作りません。
待機前とマージ直前に信頼する人の返事を全ページ読み、待機中の返事や編集があれば止めます。
MR の版・取り込み先・状態やパイプラインが変わった場合も止めます。
migration のフォルダを変更する MR は、取り込み先が比較元より進んでいれば取り込み直しを求めます。
マージは SHA を指定して行い、リスク3は人に渡します。

前回レビューは `<!-- echo:review -->` を使います。Python 版の `<!-- mr-review -->` と返事の `<!-- mr-review:reply -->` も読みます。
次に更新するときは新しい印に統一します。system note と信頼していない人の同じ印のコメントは使いません。

API の契約: [Merge requests](https://docs.gitlab.com/api/merge_requests/)、[Jobs](https://docs.gitlab.com/api/jobs/)。
