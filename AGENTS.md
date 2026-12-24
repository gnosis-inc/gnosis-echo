# AI エージェント向けの決まり / Notes for AI agents

人の貢献者と同じ決まり（[CONTRIBUTING.md](CONTRIBUTING.md)）に従ってください。特に PR を作るときは次のとおりです。
Follow [CONTRIBUTING.md](CONTRIBUTING.md) like any contributor. When opening a pull request:

- **本文は [.github/pull_request_template.md](.github/pull_request_template.md) の見出しで書く**。`gh pr create --body` で本文を渡すと雛形は差し込まれないので、自分で見出しをそろえる
  （概要 / 変えた仕組み / なぜこの方法か / 確かめたこと / 画面 / AI の使用）。確かめていない項目のチェックは空けたまま
  Write the body with the template's headings — `gh pr create --body` skips the template, so copy the headings yourself. Leave unverified items unchecked.
- **概要は一番上に、専門用語なしで 2〜3 文**。コードを読まない人が読んで分かる言葉で、使う人から見て何が変わるか・なぜ要るか。ファイル名・関数名・ライブラリ名は「変えた仕組み」の方に書く
  Start with a 2–3 sentence summary in plain words, no jargon — what changes for the people using it and why. File, function and library names go under "What changed".
- **AI の使用** にはモデル名を書く / Name the model under "AI usage".
- 出す前に `npm run ci` を回す / Run `npm run ci` before opening the PR.
- **アプリ・LP・CLI・ランナーを変えたら、echo で echo を確かめる**: `npm run echo-test -- desktop --test <id>`（アプリ）、`npm run echo-test -- site --test <id>`（LP）。
  ふだんは変えた振る舞いの 1 本だけ回し、`--test` を省いた全部は出す前に 1 回。id は `node packages/cli/dist/bin.js list --project echo-test/desktop --json` で調べる。
  直して回し直すときは、ビルドを自分で済ませて `--no-build` を付けると待ちが短い（デスクトップはビルド込みで 1 本 4〜5 分）。
  変えた振る舞いを確かめるテストが無ければ、`node packages/cli/dist/bin.js agent-context` でテストの形を読んでから
  `node packages/cli/dist/bin.js test add --file <yaml> --project echo-test/desktop` で足す（手で書かない）。
  落ちたら最後の行の `EVIDENCE_HOME=` に証拠が残る（`steps/` のスクショ・trace を見て直し、見終えたら消す）。回した結果は PR の「確かめたこと」に書く
  When you change the app, site, CLI or runner, check it with echo itself: `npm run echo-test -- desktop --test <id>` (or `site`). Run the one test you touched while building, everything once before the PR.
  Find ids with `list --project echo-test/desktop --json`; add `--no-build` when re-running after building yourself. Add a missing test with `test add` after reading `agent-context`.
  On failure the evidence is kept at `EVIDENCE_HOME=`. Report the result under "Verification".
- **作っている途中で担当に相談してよい**: `npm run review -- ask <担当|all> "質問"`（担当は docs/review/reviewers/）。迷ったとき・危険な変更かもしれないと思ったときに聞く。PR の本文には、自分のリスクの判断（リスクの節）と、`npm run review -- log` の出力（相談したことの節）を書く
  Consult the reviewers while you build (`npm run review -- ask`). Put your own risk judgement and the consultation log in the PR body.
- **画面での確かめ**: アプリ・LP・ランナー・core を変えた PR（リスク 1 以上・変わることあり）は、レビューの「この PR で変わること」を AI が echo のテスト（echo-test/desktop・echo-test/site）で実際に確かめ、全部できるまでマージしない。
  `npm run review -- <PR 番号> --merge` を **PR のブランチの手元（変更なし）で**回すと（画面で使う確かめの AI は手元の claude / codex の CLI。echo のアプリは要らない）、その場で確かめてから決める（ビルドに数分）。先に試すだけなら `npm run review -- screen <PR 番号>`
  After review, run `npm run review -- screen <PR>` for app/site/runner/core PRs (risk ≥ 1 with user-facing changes): the AI (your local claude / codex CLI; the echo app is not needed) tries each change in echo's own test project and the PR is not merged until all are done.
- **AI のレビューはリスクを決めるだけ**: 動作が正しいか・前と同じかは CI と echo のテストの仕事で、レビューの指摘を直す往復はしない。リスク 0・1・2 はそのままマージされ、サービスにとって危険な変更（セキュリティ・課金・秘密・認証・保存するデータ）は 3 になり、人が見る。
  AI is only the risk gate; correctness is for CI and echo tests. No fix/reply loop.
- マージは `npm run review -- <PR 番号> --merge` で（リスクは「サービスにとって危険な変更か」を AI が決める。0・1・2 はそのままマージ（2 は変わることを記録）、3 は承認する人が GitHub でマージする。[docs/review/](docs/review/README.md)）。`gh pr merge` で直接入れない。リスク 3 の PR はエージェントがマージせず承認する人に渡す（コミットを足したら回し直して「見た版」を最新にする）
  Merge with `npm run review -- <PR> --merge` (risk 0–2 merge; 3 is merged by the owner on GitHub), not `gh pr merge` directly.
  結果を見るだけなら `npm run review -- results <PR 番号> [--report]` を使う（PR にコメントは付かない。記録は refs/echo/reviews、PR には echo/review の status だけ）。何も変えずに確かめのつもりで回し直さない（書き込まずに試すなら `--dry-run`。これも AI を呼ぶ）
  To just see the result, run `npm run review -- results <PR> [--report]` (no PR comment is written; records live in refs/echo/reviews) instead of re-running the review; use `--dry-run` to try without writing (it still calls the AI).
- 落ちたり通ったりするテストは、リトライで隠さない。`node scripts/flaky.mjs hunt <ファイル>` で確かめ、`scripts/flaky.json` に期限つきで足して、直す Issue を書く（docs/development.md）。
  **自分の変更で落ち始めたテストは隔離しない**（不安定ではなく壊している。直す）。隔離の追加・延長は、対象を変える PR に混ぜず単独の PR で
  Never hide a flaky test behind retries: confirm it with `node scripts/flaky.mjs hunt`, quarantine it in `scripts/flaky.json` with a deadline, and open an issue.
- 1 つの PR で 1 つのこと。目安 400 行まで / One thing per PR, ~400 lines.
- 本文の `<!-- echo:size -->` 〜 `<!-- /echo:size -->` は自動で書き換わるので触らない / Do not edit the generated size block.

**作業場所（git worktree）を自分で作らない**: `git worktree add` を自分で実行しない（一時フォルダーや `~/orca/workspaces/` にも作らない）。Orca は同じリポジトリの worktree をすべてワークスペースとして並べるので、オーナーの知らない作業場所が増え続ける。作業は起動されたワークスペースの中だけで行う。1 つの Issue を何本もの PR に分けたくなったら、Issue のコメントでオーナーに提案する。別のブランチや main の中身を見たいだけなら `git show <ref>:<path>`・`git diff`・`git log` を使う。
**Do not create git worktrees yourself**: never run `git worktree add` (not in a temp folder, not under `~/orca/workspaces/`). Orca lists every worktree of the repository as a workspace, so the owner ends up with workspaces they do not know about. Work only inside the workspace you were started in. If you want to split one issue into several PRs, propose it to the owner in an issue comment. To read another branch or main, use `git show <ref>:<path>`, `git diff` or `git log`.

**設計書は Notion に書く**: 設計・調査・判断の記録を `docs/` に md で新しく作らない（git で管理する意味が薄く、スマホで読みにくい）。タスクの Notion ページの下に書き、PR の本文にそのリンクと要点を載せる。`docs/` に置くのは、コード・CI・レビュー役が読む運用文書（CLI リファレンス・開発ガイド・リリース手順・`docs/review/`・`docs/architecture/` など）だけ。
Notion は社内だけで見られるので、**リポジトリのファイル（README・`docs/`・コードのコメント）に Notion のページへのリンクを貼らない**。読む人に要ることは、その場に書く。
**Design docs live in Notion**: Do not add new design / investigation / decision-record markdown under `docs/`. Write it in Notion under the task's page and link it from the PR body. `docs/` is only for operational docs that code, CI or reviewers read (CLI reference, development guide, release, `docs/review/`, `docs/architecture/`).
The Notion workspace is private: never link to its pages from files in this repository (README, `docs/`, code comments). Write what the reader needs in place.

**有料プランの考え方**: 有料にするのは「開発以外でサーバー費用がかかる機能」だけ。アプリの中で完結する機能は無料にし、契約の確認も作らない（例: ログイン手順の記憶・認証コードの自動入力）。
**What is paid**: Only features that cost server money beyond development are paid. Anything that runs entirely inside the app stays free, with no plan check (e.g. remembering login steps, filling in authenticator codes).

テストのプロジェクト（`echo-test/` の下）は、そのフォルダの AGENTS.md に従う（ファイルを手で書かず `gnosis-echo test add`）。
Inside `echo-test/`, follow that folder's AGENTS.md (write tests with `gnosis-echo test add`, not by hand).
