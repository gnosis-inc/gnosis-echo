# gnosis-echo への貢献 / Contributing

不具合の報告・提案・プルリクエストを歓迎します。日本語・英語どちらで書いても構いません。
Issues and pull requests are welcome in either Japanese or English.

## はじめる / Getting started

準備と開発起動は [README](README.md#開発を始める) と[開発ガイド](docs/development.md)にあります。
コミット前の秘密情報の検査（gitleaks）が必要です。

See the [README](README.md#開発を始める) and the [development guide](docs/development.md). Committing requires gitleaks.

## プルリクエスト / Pull requests

- **小さく出す**: 1 つの PR で 1 つのこと。目安として 400 行を超えるなら分けられないか考えてください。大きな変更は先に Issue で相談してください。PR の本文の末尾にはテストと本番の行数の表と大きさのラベル（size/XS〜XL）が自動で付きます（止めはしません）
- **テストを足す**: 振る舞いを変えたら、それを確かめるテストも一緒に
- **出す前に `npm run ci`**: CI と同じビルド・型・テストを手元で回せます（変わった場所から範囲を決めます）
- **Windows の CI は PR では回りません**: Windows でだけ壊れうる変更なら、PR にラベル `ci:windows` を付けてから push してください（main へのマージ後も、Windows 用の分岐を触った変更でなければ回りません。`gh workflow run CI --ref <ブランチ>` なら必ず回ります）
- **本文の一番上に、専門用語なしの概要を 2〜3 文**: コードを読まない人にも、使う人から見て何が変わるか・なぜ要るかが分かるように
- **本文には、症状ではなく変えた仕組みを**: 何をどう変えたか、なぜその方法か、どこで確かめたか・確かめていないか（macOS / Windows / パッケージ版）。テンプレートに沿って書いてください
- 画面の変更は、前後のスクリーンショットを付けてください（CI が main と見比べた画像も Artifacts の screens に置きます）
- AI を使って書いた場合は、そう書いてください（使ったこと自体は問題ありません。中身の責任は出した人にあります）

- **Keep it small**: one thing per PR. If it grows past ~400 lines, consider splitting. Discuss large changes in an issue first. A size table and a size/XS–XL label are added automatically (informational only).
- **Add tests** for behavior changes, and run `npm run ci` before opening the PR.
- **Windows CI does not run on PRs by default**: if a change could break only on Windows, add the `ci:windows` label before pushing (after merging to main it also runs only for changes near Windows-specific code; `gh workflow run CI --ref <branch>` always runs it).
- **Start with a plain summary**: 2–3 sentences, no jargon, readable by someone who doesn't read code.
- **Describe the mechanism, not just the symptom**: what changed, why this approach, and where you did (and did not) verify it.
- Include before/after screenshots for UI changes. Say so if you used AI to write the change.

### 出した後の流れ / After you open a PR

1. メンテナーが差分を見て、CI の実行を許可し、GitHub で Approve します
2. AI がレビューして、変更のリスクを 0〜3 で付けます
3. CI が通っていれば、リスク 0〜2 はそのままマージし、3 はメンテナーが確かめてマージします

Approve の後にコミットを足すと、もう一度 Approve が要ります。CI やレビューの仕組み（`.github/`・`scripts/` など）に触る変更と、画面での確かめが要る変更は、いつもメンテナーがマージします。詳しくは [PR のレビュー](docs/review/README.md#外の人の-pr)へ。

1. A maintainer reads the diff, allows CI to run, and approves the PR on GitHub.
2. AI reviews the change and gives it a risk level from 0 to 3.
3. Once CI passes, risk 0–2 is merged as is; a maintainer checks and merges risk 3.

If you push more commits after the approval, the PR needs a new approval. Changes to CI or the review tooling (`.github/`, `scripts/`, and so on), and changes that need an on-screen check, are always merged by a maintainer.

## DCO（Developer Certificate of Origin）

外部からの PR では、すべてのコミットに [DCO](https://developercertificate.org/) の署名が必要です。
「自分が書いた、または出してよい権利がある」という宣言で、`git commit -s` を付けると最後に次の行が入ります。

All commits in pull requests from outside contributors must be signed off under the [DCO](https://developercertificate.org/):

```text
Signed-off-by: Your Name <you@example.com>
```

付け忘れたら `git rebase --signoff origin/main` のあと `git push --force-with-lease` で直せます。
Forgot? Run `git rebase --signoff origin/main` and force-push.

貢献したコードは、このリポジトリと同じ [Apache License 2.0](LICENSE) で提供されたものとして扱います。
Contributions are licensed under the [Apache License 2.0](LICENSE), the same as this repository.

## 報告 / Reporting

- 不具合・要望: [Issues](https://github.com/gnosis-inc/gnosis-echo/issues) のテンプレートから / Bugs and requests: use the issue templates
- 使い方の質問・相談: [Discussions](https://github.com/gnosis-inc/gnosis-echo/discussions) / Questions: Discussions
- 社外に出せない内容を含む相談: echo-support@gnosis-tech.net（アプリのメニュー「ヘルプ → 問い合わせる…」も同じ）/ Anything you can't post publicly: email echo-support@gnosis-tech.net
- **脆弱性は Issue に書かないでください**。[SECURITY.md](SECURITY.md) の窓口へ / **Do not report vulnerabilities in public issues** — see [SECURITY.md](SECURITY.md)

## 行動規範 / Code of conduct

[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) に従ってください。

## サーバーについて / About the server

gnosis が運営するサーバーは非公開ですが、デスクトップとサーバーの約束ごとは [`packages/protocol`](packages/protocol/README.md) に公開しています。それに沿えば自前のサーバーを作れます。

The hosted server is closed source, but the desktop–server protocol is public in [`packages/protocol`](packages/protocol/README.md), so you can build your own server.
