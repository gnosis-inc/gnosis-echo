---
title: CLI・LLM から使う
navTitle: CLI・LLM から使う
section: guide
order: 15
description: 端末から作成・実行・確認する。LLM にテストを書かせる入口
keywords: CLI, コマンド, ターミナル, 端末, LLM, エージェント, Claude, agent-context, JSON, CI, Linux, GitHub Actions, Clerk, ログイン, 環境変数
related: share, references, shortcuts
---

アプリと同じテストを、端末から作成・実行・確認できます。LLM（AI エージェント）にテストを書かせて走らせる入口でもあります。

## 入れる

CLI はアプリに同梱されています。**「設定 → コマンドライン」→「コマンドラインツールをインストール」** を押し、新しく開いた端末で次を実行します。

```bash
gnosis-echo --help
```

::: os mac
`/usr/local/bin/gnosis-echo` にリンクが作られます（管理者のパスワードを聞かれることがあります）。
:::

::: os win
ユーザーの PATH に追加されます。新しく開いた端末から使えます。ポータブル版では使えません。
:::

## CI（Linux）で使う

GitHub Actions の `ubuntu-latest` のような Linux（x64）の CI では、アプリを入れずに CLI だけを落として使えます。echo のソースのビルドは要りません。要るのは Node.js 22.13 以降だけです。

```yaml
jobs:
  e2e:
    runs-on: ubuntu-latest
    env:
      # 使う版。今の版は curl -sI https://gnosis-echo.com/dl/latest/cli-linux-x64 の転送先で分かる
      GNOSIS_ECHO_VERSION: <版>
    steps:
      - uses: actions/checkout@v4
      - name: 使い捨ての置き場を決める
        run: |
          # 同意・記録・ログイン状態の置き場と、ブラウザの置き場（使い捨て）。ジョブの env では runner.temp を使えないのでここで決める
          echo "GNOSIS_ECHO_USER_DATA=$RUNNER_TEMP/echo-user-data" >> "$GITHUB_ENV"
          echo "GNOSIS_ECHO_SESSIONS_DIR=$RUNNER_TEMP/echo-user-data/sessions" >> "$GITHUB_ENV"
          echo "PLAYWRIGHT_BROWSERS_PATH=$RUNNER_TEMP/ms-playwright" >> "$GITHUB_ENV"
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: gnosis-echo を入れる
        run: |
          name="gnosis-echo-cli-${GNOSIS_ECHO_VERSION}-linux-x64.tar.gz"
          curl -fsSLO "https://gnosis-echo.com/dl/${name}"
          curl -fsSLO "https://gnosis-echo.com/dl/${name}.sha256"
          sha256sum -c "${name}.sha256"
          mkdir -p "$RUNNER_TEMP/gnosis-echo"
          tar -xzf "$name" -C "$RUNNER_TEMP/gnosis-echo" --strip-components=1
          echo "$RUNNER_TEMP/gnosis-echo/bin" >> "$GITHUB_PATH"
      - run: install-browsers --with-deps chromium
      - run: gnosis-echo accept-terms --yes
      - run: gnosis-echo run --all --json > echo-result.json
        env:
          # テストの valueFrom: password の値と、それを打ってよいページ
          GNOSIS_ECHO_SECRET_password: ${{ secrets.E2E_PASSWORD }}
          GNOSIS_ECHO_ORIGINS_password: https://staging.example.com
      - if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: echo-evidence
          path: |
            echo-result.json
            ${{ env.GNOSIS_ECHO_USER_DATA }}/evidence
          retention-days: 7
```

- **規約への同意**: `accept-terms --yes` は、[利用規約](/terms/)・[プライバシーポリシー](/privacy/)への同意と「検証するのは自分が管理しているか、検証する権限を持っているサービスだけ」という宣誓を、その CI の持ち主として行うものです。読んでから書いてください。同意が無いと `run` は動きません。
- **版を固定する**: 上の例のように版を決め、`.sha256` で確かめてください。`/dl/latest/cli-linux-x64` は今の版に転送するので、毎回の取り込みに使うと、規約が改められた版にも読まないまま同意することになります。版を上げるときに規約も読み直してください。
- **使い捨ての置き場**: `GNOSIS_ECHO_USER_DATA` に同意と記録、`GNOSIS_ECHO_SESSIONS_DIR` にログイン状態が入ります。GitHub が用意する runner は毎回まっさらなので、`runner.temp` の下を指せば十分です（前の回のログイン状態は引き継がれません）。自前の runner では、`HOME` も毎回新しいフォルダにしてください。
- **ブラウザ**: `install-browsers` は CLI と同じ版の Playwright でブラウザを入れます。`--with-deps` を付けると、動かすのに要る OS の部品も apt で入れます（sudo が要ります）。`install-browsers` と `run` で `PLAYWRIGHT_BROWSERS_PATH` を同じにしてください。
- **秘密**: CI には OS のキーチェーンが無いので、テストの秘密（`valueFrom: <名前>`）は `GNOSIS_ECHO_SECRET_<名前>` で、打ってよいページは `GNOSIS_ECHO_ORIGINS_<名前>`（カンマ区切り）で渡します。ページの指定が無い秘密は打ちません。 ログインの ID・パスワードは下の「CI でログインする」の環境変数で渡します。
- **アプリが要るもの**: `expectAi` の確認とタスクの節は、動いているアプリの AI に頼むので CI では動きません。`expectAi` を含むテストは失敗になります。タスクの節は `run --skip-tasks` で飛ばせます。
- **結果**: 終了コードは `0` = 全部成功 / `1` = 失敗あり です。録画・スクショ・trace は `GNOSIS_ECHO_USER_DATA` の下の `evidence/` に残ります。画面に出た個人情報や打った値が映ることがあるので、残すのは落ちたときだけにし、見られる人と保存期間を確かめてください。`GNOSIS_ECHO_USER_DATA` 全体（ログイン状態を含む）は残さないでください。

## よく使うコマンド

```bash
gnosis-echo agent-context          # LLM 向けの要約（JSON）
gnosis-echo schema                 # 書ける手順（action）の一覧
gnosis-echo run --all --json       # 全部実行して、結果を JSON で
gnosis-echo run --tag smoke --json # タグ smoke のテストだけ
```

終了コードは `0` = 全部成功 / `1` = 失敗あり / `2` = 使い方の誤り です。CLI で走らせた結果も録画・スクショ・trace が残り、あとからアプリで開けます。

## CI でログインする

CI（GitHub Actions など）にはアプリで保存したログインがありません。アカウントごとに、環境変数でログインの値を渡します。`<アカウント>` は `project.yaml` の `accounts` の id を大文字にし、英数字以外を `_` にしたものです（`as` を書いていない節は `DEFAULT`）。

| 環境変数 | 中身 |
| --- | --- |
| `GNOSIS_ECHO_ACCOUNT_<アカウント>_USERNAME` | ログイン ID（Clerk ではメールアドレス） |
| `GNOSIS_ECHO_ACCOUNT_<アカウント>_PASSWORD` | パスワード（`--clerk` では要りません） |
| `GNOSIS_ECHO_ACCOUNT_<アカウント>_TOTP` | 認証アプリの鍵（base32 か `otpauth://` の URL。2 段階認証があるときだけ） |
| `GNOSIS_ECHO_ACCOUNT_<アカウント>_ORIGIN` | 値を入れてよいページ（`https://…` をカンマ区切り）。**無ければどこにも入れません** |
| `GNOSIS_ECHO_ACCOUNT_<アカウント>_LOGIN_URL` | ログイン画面の場所（`/sign-in` か `https://…`）。トップが公開のページで、奥で初めてログインを求めるときに指す。環境変数のログインは保存したログインを読まず、毎回その場で入ります |
| `GNOSIS_ECHO_ACCOUNT_<アカウント>_COOKIES` | ログインの前に入れる Cookie（`名前=値; 名前=値`）。端末やテナントを Cookie で覚えるサービス用。`_ORIGIN` のページにだけ入れます |

ID とパスワードを渡すと、テストを走らせる前に echo がログイン画面に入れてログインします。

Clerk でログインするアプリは `--clerk` を付けます。`CLERK_SECRET_KEY` と `CLERK_PUBLISHABLE_KEY`（`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` でも可）から Testing Token をもらって Bot 対策を通し、アカウントのブラウザを開くたびにメールアドレスで sign-in ticket を作ってその場でサインインします。パスワードは要りません。Clerk の管理画面で Testing Tokens が有効になっている必要があります。

```yaml
# GitHub Actions の例（管理者 admin と閲覧者 viewer）
- run: gnosis-echo run --all --clerk --json
  env:
    CLERK_SECRET_KEY: ${{ secrets.CLERK_SECRET_KEY }}
    CLERK_PUBLISHABLE_KEY: ${{ secrets.CLERK_PUBLISHABLE_KEY }}
    GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: ${{ secrets.ADMIN_EMAIL }}
    GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: https://staging.example.com
    GNOSIS_ECHO_ACCOUNT_VIEWER_USERNAME: ${{ secrets.VIEWER_EMAIL }}
    GNOSIS_ECHO_ACCOUNT_VIEWER_ORIGIN: https://staging.example.com
```

ほかの道具で作ったログイン状態（Playwright の storageState の JSON）を使うときは、`--storage admin=admin.json --storage viewer=viewer.json` のようにアカウントごとに渡します。

## もっと詳しく

- [CLI リファレンス](https://github.com/gnosis-inc/gnosis-echo/blob/main/docs/cli.md)
- [LLM 向けの手順書](https://github.com/gnosis-inc/gnosis-echo/blob/main/docs/llm-guide.md) — LLM にこのまま渡して使えます
