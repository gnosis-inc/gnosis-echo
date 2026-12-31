<div align="center">

<img src="apps/desktop/build/icon.png" width="96" height="96" alt="echo のアプリアイコン">

# echo

### 変更を、AI と理解する。

変更点を AI が整理し、関係する画面をその場で開いて動きを確かめられます。<br>
確かめた操作はテストとして残り、次からは自動で実行できます。

**[ダウンロード](https://gnosis-echo.com/)** &nbsp; · &nbsp; **[使い方](https://gnosis-echo.com/help/first-test/)** &nbsp; · &nbsp; **[開発を始める](#開発を始める)** &nbsp; · &nbsp; **[English](https://gnosis-echo.com/en/)**

</div>

<br>

![変更を開いた echo の画面。AI の確認結果と変わった画面が並び、右下の echo と変更について会話している](apps/site/src/assets/lp-hero.ja.webp)

<br>

echo は、開発中の Web アプリの変更を確かめるための、macOS / Windows 向けデスクトップアプリです。ブラウザ・AI・テストの実行が 1 つに入っています。

## できること

| | |
| :--- | :--- |
| **1. 変更を拾う** | コミット、PR / MR、ブランチ間の差分から、確かめたい変更を選びます。GitHub と GitLab に対応しています。 |
| **2. AI が読む** | AI が差分を読み、何が変わったのか、どの画面に関係するのかをまとめます。 |
| **3. 画面で確かめる** | 保存したログイン状態のまま、echo の中のブラウザで対象の画面を開きます。操作を AI に任せることもできます。 |
| **4. テストに残す** | 確かめた操作をテストにして、同じ手順を繰り返し実行します。録画・スクリーンショット・trace で結果を見返せます。 |

ほかにできること:

- **会話から頼む** — 画面右下の echo を押すと AI との会話が開きます。テストの作成や、失敗の原因調べを頼めます。
- **ログインが要るサービス** — [複数のアカウント](https://gnosis-echo.com/help/accounts/)を使い分け、[2 段階認証のコードの自動入力やパスキー](https://gnosis-echo.com/help/login/)にも対応しています。
- **仕様書とソースを手がかりに** — [設計書や対象のリポジトリ](https://gnosis-echo.com/help/references/)を AI に参照させて、確認項目を決められます。
- **届きにくいテスト先** — [IP 制限のあるテスト先](https://gnosis-echo.com/help/ip-restricted/)も、PC の VPN・プロキシや echo の中の VPN 接続を通して開けます。
- **テストはファイル** — リポジトリの `echo-test/` に置けば、コードと一緒に [Git で共有](https://gnosis-echo.com/help/share/)できます。
- **CLI・CI・AI エージェントから** — 同じテストを[端末や Linux の CI から実行](#cliciai-エージェントから使う)できます。

## はじめる

1. **[最新版をダウンロード](https://gnosis-echo.com/)**して起動します。テスト用のブラウザを同梱しているため、Node.js や Playwright の追加インストールは不要です。初回は利用規約を確認すると、試すページとチュートリアルが開きます（スキップできます）。
2. 左の欄の **「＋ タブ」→「新しいテスト先…」** で、テストするサービスの URL を入れて「始める」を押します。変更を確かめるなら、同じ画面の **「リポジトリから取り込む」** で対象のリポジトリを選びます。
3. **「設定 → AI の接続」** で使う AI を登録します。
4. 左の欄のテスト先の下に並ぶアイコンから画面を選びます。
   - **変更** — 一覧から変更を選んで「AI で確かめる」。手元の変更は「いまのコミットを確かめる」
   - **テスト** — 「＋ テストを作成」から「⏺ 記録で作成」か「✨ AI と話して作る」。実行は行の「実行」か、ぜんぶ実行（⇧⌘⏎ / Shift+Ctrl+Enter）

詳しくは [最初のテストを作る](https://gnosis-echo.com/help/first-test/) &nbsp; / &nbsp; [記録して作る](https://gnosis-echo.com/help/record/) &nbsp; / &nbsp; [AI で作る・直す](https://gnosis-echo.com/help/ai-fix/) &nbsp; / &nbsp; [結果を見る](https://gnosis-echo.com/help/results/)。

### 対応範囲

| 項目 | 範囲 |
| :--- | :--- |
| OS | macOS 13 以降（Apple Silicon）/ Windows 10・11（x64）。Intel Mac と Linux のアプリは未対応（CLI は Linux x64 の CI で動きます） |
| スペック | 最低 メモリ 8GB・CPU 2 コア、推奨 メモリ 16GB・CPU 4 コア以上（[詳細](https://gnosis-echo.com/help/install/)） |
| テストの対象 | 同梱の Chromium で開ける Web アプリ。スマホの画面は端末エミュレーションで試せます |
| 使える AI | Anthropic（Claude）、OpenAI、Azure OpenAI、OpenAI 互換の API、ChatGPT プラン（Plus / Pro） |
| 画面と CLI の言語 | 日本語 / 英語（OS の言語に合わせ、「設定 → 一般 → 画面の言語」で変更） |
| データの置き場所 | 録画とログイン情報は PC に保存。echo アカウントにサインインすると、ログイン情報は承認した自分の端末どうしで暗号化して共有します（「設定 → アカウント」で外せます）。AI を使うと、依頼文・添付・必要な画面の情報が選んだ提供元に送られます（[詳細](https://gnosis-echo.com/help/data-location/)） |

アプリ名・コマンド名・配布物は **gnosis-echo**、文中では **echo** と呼びます。

## CLI・CI・AI エージェントから使う

CLI はアプリに同梱されています。「設定 → コマンドライン」からインストールします。

```bash
gnosis-echo agent-context           # AI エージェント向けの要約（JSON）
gnosis-echo run --all --json        # 全部実行して、結果を JSON で
gnosis-echo run --tag smoke --json  # タグ smoke のテストだけ
```

終了コードは 0 が全部成功、1 が失敗ありです。動いているアプリのブラウザを AI エージェントに操作させるには、MCP サーバーとして登録します。

```bash
claude mcp add gnosis-echo -- gnosis-echo mcp   # Claude Code
codex mcp add gnosis-echo -- gnosis-echo mcp    # Codex
```

- [CLI・LLM から使う](https://gnosis-echo.com/help/cli/) — GitHub Actions など Linux の CI での使い方
- [CLI リファレンス](docs/cli.md) — 全コマンド
- [LLM 向けガイド](docs/llm-guide.md) — エージェントにテストを書かせるときの手順書

## 開発を始める

Node.js **22.13 以降**（と、同梱の echo-net を作るなら Go。1.21 以降なら packages/net/go.mod の版を自動で取ってくる）を用意し、リポジトリのルートで実行します。

```bash
npm run setup                       # 依存パッケージ・ビルド・Chromium の準備
npm run dev -w @gnosis-echo/desktop

npm run typecheck                   # packages/ の型チェック
npm test                            # 各ワークスペースのテスト
npm run ci                          # CI と同じ検査（PR を出す前に）
npm run echo-test -- desktop --test <id>   # echo で echo を確かめる
```

コミットには [gitleaks](https://github.com/gitleaks/gitleaks) が必要です（秘密情報の検査）。導入方法や依存パッケージの方針は[開発ガイド](docs/development.md#開発時)、貢献の仕方は [CONTRIBUTING.md](CONTRIBUTING.md)、AI エージェントで開発するときの決まりは [AGENTS.md](AGENTS.md) にあります。

### リポジトリ構成

```text
apps/desktop          Electron + React のデスクトップアプリ
apps/mobile           スマホの認証アプリ（ベータ版。機能はまだ少ない。PC の echo とつなぐ）
apps/site             製品サイト・使い方の記事（gnosis-echo.com）
apps/telemetry        匿名の利用状況の受け口（同意した人の分だけ）
packages/core         テスト定義・プロジェクト・実行イベント
packages/runner       Playwright によるブラウザ操作と記録
packages/ai           AI の呼び出し・指示文・実行中の判断（アプリと CLI で共有）
packages/cli          人と AI エージェント向けの CLI
packages/net          echo の中だけで張る VPN の中継（Go）
packages/protocol     サーバーとの約束ごとと適合テスト（自前のサーバーを作るとき）
packages/ci-host      手元の PC で CI のジョブを回す仕組み
packages/code-review  このリポジトリの PR レビューと相談（npm run review）
echo-test/            echo 自身を対象にした echo のテスト（desktop・site・mobile）
```

## 自動デプロイの流れ

`main` に入った変更は、サイトなら数分で、アプリなら開発版 → 先行版 → 正式版の順に利用者へ届きます。

```mermaid
flowchart TD
    pr["変更を PR で出す"] --> check["CI と AI の確認"]
    outside["外の人が PR を出す"] -->|"承認する人が差分を見て<br>Approve"| check
    check -->|"リスク 0〜2 はそのまま<br>リスク 3 は承認する人がマージ"| main(["main に入る"])

    main -->|"サイトの変更なら、すぐ"| site["テストして公開"]
    main -->|"アプリの変更なら、毎晩 3:07"| dev["開発版を作る<br>テスト・署名"]
    main -->|"アプリの変更なら、毎日 13:07<br>（main の CI が成功なら）"| rc["先行版を作る<br>テスト・署名"]
    rc -->|"20 時間以上たった次の回に<br>作り直さず、同じものを"| stable["正式版に上げる"]

    site --> web["gnosis-echo.com"]
    dev --> devUser["開発版の利用者に<br>自動更新で届く"]
    rc --> rcUser["先行版の利用者に<br>自動更新で届く"]
    stable --> user["正式版の利用者に<br>自動更新で届く<br>配布サイトも更新"]

    classDef hub fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef goal fill:#dcfce7,stroke:#16a34a,color:#14532d
    class main hub
    class web,devUser,rcUser,user goal
```

開発版と先行版は、アプリのメニュー「受け取る版」で選べます。時刻は日本時間の予定で、遅れて動くことがあります。前の版からアプリの中身が変わっていなければ、新しい版は作りません。

| 動くもの | 止める・手で動かす |
| :--- | :--- |
| サイトの公開（[site.yml](.github/workflows/site.yml)） | Actions の「Site」を手で実行すると、公開し直せます |
| 開発版（[dev-build.yml](.github/workflows/dev-build.yml)） | Actions の「Dev Build」を `force` 付きで手で実行すると、すぐ作れます |
| 先行版と正式版（[release-cut.yml](.github/workflows/release-cut.yml)） | リポジトリ変数 `ECHO_AUTO_RELEASE` が `on` の間だけ両方動きます。`rc` は先行版だけ、`off` と未設定は停止です |

不具合が出たときに前の版へ戻す方法、署名、手で出す方法は[配布・更新](docs/release.md)にあります。

## 開発資料

| 資料 | 内容 |
| :--- | :--- |
| [システム構成図](docs/architecture/) | デスクトップ・CLI・外部接続・保存先（編集用 Excalidraw 付き） |
| [開発ガイド](docs/development.md) | 環境構築、実装の詳細、設計上の決定 |
| [テスト先と遷移図の言葉](docs/cli.md#概念) | テスト先のフォルダに置くもの・遷移図・操作・テストの意味 |
| [テストの書き方](docs/development.md#テスト操作と確認の-dag) | 操作と確認をつなぐテスト定義と、使えるステップ |
| [配布・更新](docs/release.md) | パッケージの作り方と、毎日の自動の版出し |
| [PR のレビュー](docs/review/) | AI によるリスクの判定・画面での確かめ・マージの決まり |
| [サイトの開発](apps/site/README.md) | サイトと使い方の記事の編集・公開 |

## ライセンス

[Apache License 2.0](LICENSE)。「gnosis-echo」の名前とロゴの扱いは [TRADEMARKS.md](TRADEMARKS.md) にあります。

---

[不具合・機能要望](https://github.com/gnosis-inc/gnosis-echo/issues) &nbsp; · &nbsp; [貢献の仕方](CONTRIBUTING.md) &nbsp; · &nbsp; [脆弱性の報告](SECURITY.md) &nbsp; · &nbsp; [ディスカッション](https://github.com/gnosis-inc/gnosis-echo/discussions) &nbsp; · &nbsp; [問い合わせ](mailto:echo-support@gnosis-tech.net) &nbsp; · &nbsp; [リリースノート](https://github.com/gnosis-inc/gnosis-echo/releases)

運用会社：[合同会社gnosis](https://www.gnosis-tech.net/)
