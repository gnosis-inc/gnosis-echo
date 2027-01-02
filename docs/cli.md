# CLI リファレンス

デスクトップアプリと同じテスト資産を、端末から作成・実行・確認するための CLI。
アプリで作ったテストを CLI で流すこともできる（保存形式が同じなので相互に開ける）。

LLM に操作させる場合は [llm-guide.md](./llm-guide.md) を先に読ませる。

## セットアップ

### アプリを入れている場合（推奨）

CLI はデスクトップアプリに同梱されている。Node・npm・`npx playwright install` は要らない
（アプリ本体を Node として使い、同梱ブラウザで実行する）。

1. アプリの「設定… ⌘,」→「コマンドライン」→「コマンドラインツールをインストール」
   - macOS: `/usr/local/bin/gnosis-echo` にリンクを張る（管理者のパスワードを聞かれることがある。
     `/usr/local/bin` が無い機種では `~/.local/bin`）
   - Windows（インストーラ版）: ユーザーの PATH に `<インストール先>\resources\bin` を足す。
     新しく開いた端末から使える。ポータブル版は対象外
2. 新しい端末で `gnosis-echo --help`（1 つのコマンドの説明だけなら `gnosis-echo help app` のように）

登録しなくても、ランチャーを直接呼べる:

```bash
/Applications/gnosis-echo.app/Contents/Resources/bin/gnosis-echo --help   # macOS
"%LOCALAPPDATA%\Programs\gnosis-echo\resources\bin\gnosis-echo.cmd" --help  # Windows
```

ランチャーは `ELECTRON_RUN_AS_NODE=1` でアプリ本体を起動し `Resources/runner/cli.cjs` を実行する
（VS Code の `code` と同じ方式）。利用者の `NODE_OPTIONS` は引き継がない。

### Linux（CI）で使う場合

Linux（x64）向けに CLI だけの配布物 `gnosis-echo-cli-<版>-linux-x64.tar.gz` を版ごとに出している（アプリと同じ版。
`https://gnosis-echo.com/dl/latest/cli-linux-x64` が今の版へ転送する）。解いた `bin/gnosis-echo` を PATH の node（22.13 以降）で動かし、
ブラウザは `bin/install-browsers --with-deps chromium` で入れる。中身はアプリ同梱の `Resources/runner/` と同じ組み合わせ。
GitHub Actions での手順は help の「CLI・LLM から使う」→「CI（Linux）で使う」（`apps/site/src/help/cli.md`）。作り方は `npm run pack:linux -w @gnosis-echo/cli`。

### リポジトリから使う場合（開発）

```bash
npm install
npm run build                    # core / runner / cli
npx playwright install chromium  # 初回のみ
```

mac で gnosis の署名の gnosis-echo.app が入っていれば、`node` から呼んでもコードはこのリポジトリのまま、アプリ本体を実行役にして動き直す
（`ELECTRON_RUN_AS_NODE`。`browser` と `--help` は除く）。キーチェーンの許可は実行ファイルの署名に結び付くので、Homebrew の node のように
更新で変わるものだと確認が出直すため。アプリに「常に許可」すると、アプリを実行役にしたコードはどれも確認なしでその項目を読める。
信頼できない checkout の CLI は `GNOSIS_ECHO_PLAIN_NODE=1` を付けて node のまま動かす（CI の dogfood も同じ）。

呼び出し方（どれでも同じ）:

```bash
node packages/cli/dist/bin.js <コマンド>
npm run cli -- <コマンド>
```

## 概念

| 用語 | 意味 |
| --- | --- |
| プロジェクト | テスト対象サービス1つ＋そのテスト全部が入る箱。`project.yaml` を持つディレクトリ。対象のリポジトリの `echo-test/`（モノレポは `echo-test/<app>/`）に置く |
| 遷移図 | 対象サービスの画面と、画面のあいだの手（移動 = データを変えない、操作 = 変える）。`model/screens/<画面 id>.yaml`（共有）。探検（アプリ）や AI が足し、`gnosis-echo model show` で見る |
| 操作 | 1 人のアカウントとして 1 つのことをやり切る手の列。遷移図の手（`kind: op`）。テストの節から `use: <手の id>` で使う。古い形は `cases/<id>.yaml` のノードの木で、`gnosis-echo model import` で遷移図に移す |
| テスト | 操作と確認を順序と前後関係のある DAG でつないだもの。目的と「確かめる機能」を持ち、アカウントをまたいで 1 つの機能を確かめる。`tests/<id>.yaml`（書き方は[開発ガイド](development.md#テスト操作と確認の-dag)と `gnosis-echo schema --test`） |
| 確認 | テストの節の 1 種。前の操作が作った・変えたものを名指しして、期待どおりかを見る（`check:`） |
| 実行(run) | 1回の実行。`runs/<runId>/<id>/` に録画・trace・スクショ・steps.jsonl が残る。テストの実行は節ごと・機能ごとの結果も `result.json` に入る |

テストの節が `use` で遷移図の操作を使うと、その操作が出る画面までの行き方（移動）は遷移図から求めて前に入る。
行き方を操作に書かなくてよい。`cases/` の木（親の続き）と `test: true` の印は古い形で、新しく書かない。
`test: true` の付いたノードはテスト一覧にも `run` にも出ない（`list` が直すところとして出す）。古い操作は `model import` で移せる。

`--project` を省略したときは、カレントから上に辿って `project.yaml` を探す。各階層で
`echo-test/`（と `echo-test/*/`）も見るので、リポジトリの中ならどこで打っても見つかる。
`echo-test/` の下に複数あるときは `--project` で選ぶ。

`project.yaml` の `format` はファイル形式の版。保存のたびに今の版を書く。書いていなければ版 1 として読み、知らない新しい版は開かず、テストの保存・削除もエラーにする（知らない項目を落として保存し直さないため）。`project.yaml` を読めないときも保存・削除は止める。`gnosis-echo git` だけは形式を問わない。

## コマンド

### accept-terms

```bash
gnosis-echo accept-terms [--yes]
```

利用規約・プライバシーポリシー（本文の原本は `packages/core/legal/`、公開先は gnosis-echo.com/terms/・/privacy/）への同意と、
「検証するのは、自分が管理しているか、検証する権限を持っているサービスだけ」という宣誓を記録する。
記録はアプリの初回起動と同じ `userData/onboarding.json` で、アプリで同意していれば要らない。
`run`・`login`・`look`・`model import` は同意が無いと終了コード 2 で止まる。CI では最初に `accept-terms --yes` を打つ。
規約の版が上がると、もう一度同意が要る。

### init

```bash
gnosis-echo init [dir] --url <対象サービスのURL> [--name <表示名>]
```

`project.yaml`・`tests/`・`files/` と、`_local/` を除外する `.gitignore`、エージェント向けの入口
（`AGENTS.md` と、それを読み込むだけの `CLAUDE.md`。最初に `agent-context` を読むよう書いてある）を作る。
既にあるファイルは上書きしない。アプリの「＋ 新しいテスト先」も同じものを作る。

`dir` を省略すると、カレントが git リポジトリの中なら**そのルートの `echo-test/`** に作る
（名前の既定はリポジトリ名。リポジトリ自身は宣言しなくても自動の参照になる）。
対象サービスが複数あるモノレポでは `gnosis-echo init echo-test/<app> --url …` と場所を明示して
`echo-test/<app>/` の形に並べる。リポジトリでなければカレントそのものをプロジェクトにする。

### list

```bash
gnosis-echo list [--json]
```

テスト（`tests/`）と遷移図（`model/`。画面・移動・操作の数と、操作の一覧）の一覧。テストは確かめる機能
（最後の結果で ✓ / ✗ / −）・使うアカウント・節の数・最後の実行・タグ（`#smoke` の形。`--json` では `tests[].tags`）・直すところを出す。まだ遷移図に移していない
操作（`cases/`）があれば別に出す。`test: true` の付いた古い形のテストは直すところとして出す（`nodes[].problem`）。
読めない YAML があればファイル名と理由を出す。
`--json` は `{ tests: [...], model: { screens, moves, ops, operations: [...] }, nodes: [...] }`。

### model

```bash
gnosis-echo model show [--json]
gnosis-echo model import [--json] [--keep-cases]
```

`show` は遷移図の画面を深さ順に並べ、画面ごとに手（移動 → 行き先、操作 → 作る値・後始末・アカウント・古い印）を出す。
直すところ（開始画面が無い・行き先の画面が無い等）があれば終了コード 1。

`import` は今ある操作（`cases/` の木）を根から葉への道ごとに裏のブラウザで再生し、各操作の前後の画面を当てて
遷移図の手にする（数分）。アプリの「アカウント」で保存したログイン状態を全アカウントぶん渡す。
手の id は元の操作の id のまま（テストの `use` はそのまま通る）。再生できなかった操作（人の操作を待つ手、
前の操作が止まった、ログインの保存が無い）は開始画面から始まる操作として残り、理由が `origin.note` に入る。
移した操作のファイルは消える（`--keep-cases` で残す。git に残っているので戻せる）。
`--json` は `{ placed, unplaced, screensAdded, retargeted, problems }`。

```bash
gnosis-echo model screen add --title 設定 --path /settings [--kind page|menu|dialog] --json   # 足した画面（id は自動）
gnosis-echo model screen edit <画面 id> [--title …] [--path …] [--kind …] [--start]          # --start で開始画面に（前の開始画面は外れる）
gnosis-echo model screen rm <画面 id>                     # その画面の手と、そこへ来る移動の手は消える。そこへ来る操作の手は行き先だけ外れる（中身は残る）。開始画面は消せない
gnosis-echo model connect <元の画面 id> <先の画面 id>       # 移動の手を足す（先へのリンクが分かればそれを押す、無ければ URL を開く）
gnosis-echo model move <手 id> [--to <画面 id>] [--control link:設定 [--selector …] | --goto]
gnosis-echo model hand edit <手 id> [--title …] [--file steps.yaml | --stdin]   # YAML は steps: / cleanup:
gnosis-echo model hand rm <手 id>                         # 無ければ終了コード 1
```

画面の遷移図の編集と同じ処理（`packages/core/src/model-edit.ts` の `addScreen` / `updateScreen` / `removeScreen` / `connectScreens` / `updateMove`、
`model.ts` の `updateHand` / `removeHand`）。形が合わないものは書かずに終了コード 1。

### test

```bash
gnosis-echo test add (--file <yaml> | --stdin) [--tag <名>] [--json]
gnosis-echo test check <id> [--json]
gnosis-echo test show <id> [--json]
gnosis-echo test rm <id>
gnosis-echo test tags <id> [タグ…] [--json]        # 並べたものに置き換える（空で外す）
gnosis-echo test devices <id> [端末…] [--json]     # 流す端末を置き換える（空 = 主の端末だけ）
```

テスト（操作と確認の DAG）を書く・検査する・展開した実行順を見る・消す。

- `add` は YAML を検証して `tests/<id>.yaml` に書く（同じ id なら上書き）。形が違えば書かずに終了コード 2。
  `--tag <名>`（繰り返し可）は YAML の `tags` に足す。タグ = グループ（`smoke`・`nightly` など）。英数字と `-` `_` だけで、大文字は小文字に
  そろえて書く。`--tag` が形に合わなければ書かずに終了コード 2。YAML に書いてある合わないタグは落として「注意」に出す（走らせられる。`check`・`list`・`show` も同じ）
  書けても直すところ（after の先が無い・値が届かない・確認に原因が無い等）
  があれば列挙して終了コード 1（`run` はそのテストを走らせない）
- `check` は直すところと注意を返す（直すところが無ければ 0）。注意は走らせられるが直したほうがよいもの:
  古い形の操作（`cases/`）を `use` している・人の操作を待つ手（`awaitUser`。確認の中なら `awaitUserInput` も）がある。
  `add`・`show`・`list` も同じ注意を出す（`--json` では `warnings`）
- `show` は入れ子の `use` を開いた実行順で、節ごとの種類・アカウント・前後関係・手の数・作る値・確認の原因と対、
  最後の実行があれば節ごとの成否も出す。タグがあれば `タグ: #smoke`（`--json` では `plan.tags`）
- `{{chat}}` のような値を含む文と、途中に `: ` を含む文は YAML では引用符で囲む（`{ }` は流れ形式の記号、`: ` は
  キーの区切りと読まれるため）。YAML が読めなければ、落ちた行を見てどちらが原因かを言う

### checks screens（テスト ↔ 画面）

```bash
gnosis-echo checks screens [--screen <画面 id>] [--json]
```

テストが通る画面を出す。遷移図の上で通る画面が、テストごとに自動で付く。

- 行ごとに 通る画面を出す。先頭の印は `·` 画面がある / `!` 遷移図を通らない。
  `--screen <画面 id>` でその画面を通る行だけ。
  `--json` は `{ items: [{ id, number, feature, content, tests, screens: [{ id, title, by: 'route' | 'human', tests }] }] }`
- 手で確かめるテスト（節が無い）と、それに画面を結ぶ `link` / `suggest` / `confirm` / `reject`、表から取り込む `test import` は 2026-11-10 にやめた（#905）

### run

```bash
gnosis-echo run [--all | --test <id> ... | --op <操作id> ... | --tag <名> ...] [--json] [--retries <n>] [--auto-continue] [--run <実行ID>] [--storage <file> | --storage <アカウント>=<file> ... | --no-login] [--clerk]
```

ログインが要るサービスでは、デスクトップアプリの「アカウント」で保存したログイン状態を自動で使う
（節の `as:`（無ければ使う操作の `accounts`）からアカウントを決め、アプリの保存先 `sessions/<project>/<account>.json` を引く）。
`--storage <file>` で storageState の JSON を直接指定、`--no-login` で未ログインのまま走らせる。
別マシンの保存先を使うときは `GNOSIS_ECHO_SESSIONS_DIR` で置き場を指定できる。
保存は OS のキーチェーンの鍵（配布版のアプリが作る）で暗号化されている。CLI は読むだけで鍵を作らない（初めて開くときにキーチェーンの許可を聞かれることがある）。
キーチェーンの無い環境では `GNOSIS_ECHO_SESSION_KEY`（base64 の 32 バイト）で鍵を渡す。`--storage` に渡す平文の JSON はそのまま読む。

**CI でのログイン**（#1073）: アプリで保存したログインの無い CI では、アカウントごとに次のどれかで渡す。
`<アカウント>` は `accounts` の id を大文字にし英数字以外を `_` にしたもの（`as` の無い節は `DEFAULT`）。

- `--storage <アカウント>=<file>`（繰り返せる）: 外で作った storageState をアカウントごとに（そのままの名前のファイルがあれば、`=` を含んでいてもファイルとして読む）。同じアカウントにパスワードの環境変数も渡したら、走らせる前に止める（ファイルを上書きしない）。`--storage <file>` は今まで通り 1 アカウントのテストだけ。2 つは混ぜられない
- `GNOSIS_ECHO_ACCOUNT_<アカウント>_USERNAME` / `_PASSWORD` / `_TOTP`（認証アプリの鍵。base32 か otpauth://）: 走らせる前に、この値でログイン画面に入れてログインする。
  アプリの保存は読み込まず書き換えもせず（保存に別の人が入っていても、その人として走らない）、その実行だけの一時の置き場に書く（1 回の run の中で使い回し、終わったら消す）。ログインできなければ保存が無いまま走る。
  トップが公開のページで、奥で初めてログインを求めるサービスは `GNOSIS_ECHO_ACCOUNT_<アカウント>_LOGIN_URL`（`/sign-in` のようなパスか `https://…`）にログイン画面を指す（無ければ `/` を開き、ログイン画面でなければ入らない）。
  端末やテナントを Cookie で覚えるサービス（知らない端末からのログインでメールを送る・テナントを Cookie で選ぶなど）は `GNOSIS_ECHO_ACCOUNT_<アカウント>_COOKIES`（`名前=値; 名前=値`）を渡すと、ログインの前にその Cookie を `_ORIGIN` のページにだけ入れる（ログインした後の状態に残り、テストでもそのまま使う）。Cookie はポートを区別しないので、`_ORIGIN` と同じホストの別のポートのページにも送られる（同じホストの別のポートを他人が動かしている所には使わない）。
  失敗の印（`.relogin.json`）は付けない（CI 用。手元で間違ったパスワードのまま繰り返すと、そのたびに送る）
- `--clerk`: Clerk のアプリ用。`CLERK_SECRET_KEY` と publishable key（`CLERK_PUBLISHABLE_KEY` / `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` など、`@clerk/testing` と同じ名前）から
  Testing Token を 1 回もらい（`CLERK_TESTING_TOKEN` と `CLERK_FAPI` があればそれを使う）、Frontend API の `/v1/` の通信に付けて `captcha_bypass` を true にする。
  `_USERNAME` を持つアカウントは、ブラウザを開くたびに最初の手の前で `/` を開き、そのメールのユーザーの sign-in ticket（5 分）でサインインする（パスワード不要、保存は書き戻さない）
- どの値も `GNOSIS_ECHO_ACCOUNT_<アカウント>_ORIGIN`（`https://…` のカンマ区切り）のページにだけ入れる。無ければどこにも入れない（テストの秘密の `GNOSIS_ECHO_ORIGINS_<名前>` と同じ決まり）
- 環境変数でログインできるアカウントは「ログインしていない」で飛ばさない。`_ORIGIN` が無ければ走らせる前に止める（終了コード 2）
- `--clerk` でサインインしたブラウザは保存へ書き戻さない。保存から戻ったのが別の人ならサインアウトしてから入り直す。`--no-login` では Testing Token だけ付けてサインインしない。Frontend API・Backend API に開かせないサイトは指せない。自分でログインする（ログイン画面・サインアウトを試す）テストではサインインしない

- 既定は `--all` = テスト（`tests/`）全部。直すところのあるテストは飛ばす（理由を出す）
- タスクの節のあるテスト（入れ子も）は `--all` では流さず、`skipped` に理由を出す（AI の量を使い、結果も揺れるため）。`--test`・`--tag` で選ぶか、`--skip-tasks` を付ければ入る。
  アプリのぜんぶ実行・`app run --all`・定期実行の「ぜんぶ」・変更の確認で AI が選ぶテストからも外れる
- `--test <id>` でテスト 1 本、`--op <id>` で遷移図の操作 1 件（開始画面からの行き方・後始末つきで、節 1 つのテストとして走る。
  結果の id は操作の id）。どちらも複数指定できる
- `--tag <名>` でそのタグ（`tests/<id>.yaml` の `tags`）を持つテストだけ。繰り返せば全部持つもの（AND）。`--test` / `--op` とは一緒に使えない。
  直すところのあるテストは `--all` と同じく飛ばす。**合うテストが 0 件なら終了コード 1**（「ぜんぶ」や成功に化けさせない。`--json` では
  `{ tags, matched: 0, error }`）。どのタグで回したかは要約（`タグ: #smoke`、`--json` の `tags`）と実行記録の名前（`#smoke` の形）に残る
- 中で使うアカウント全部のログイン状態を渡す（アプリと同じく、結果フォルダの `accounts.json` に場所だけ書いてランナーに渡す）。
  **名前付きのアカウントで保存が無いものは走らせない**（CLI は人にログインを頼めない）。`--test` / `--op` で明示したなら終了コード 2、
  `--all` なら飛ばして続ける。`--json` の `skipped` に id と理由（`reason`）と種類（`kind`: `unreadable` 読めない / `problems` 直すところがある / `task` タスクの節があるので全部実行では流さない / `login` ログインしていない）が入る
- テストの結果は `cases[].features`（機能ごと: confirmed / failed / unverified）・`units`（節ごと: passed / failed / notRun）・
  `values`（作ったものの名前）にも入る。人向けの出力は節の始まり・終わりと、機能ごとの結果を出す
- **終了コード**: 0=全成功 / 1=失敗あり / 2=使い方の誤り（走らせられるものが 1 本も無いとき、つまり `--all` / `--tag` で合うテストが全部
  直すところ・ログイン未保存で飛ばされたときも 2）/ 3=失敗はタスクの節の「判断できなかった」だけ（AI につながらない・ログインの壁。対象が壊れたのではない）
- タスクの節（`task`、目的と役柄だけを書く節）は、動いているアプリ（このプロジェクトを開いているもの。`--app` で選べる）の AI が 1 手ずつ動かす。
  タスクの節と `expectAi` は、同じリポジトリの別の worktree の同じテスト先を開いているアプリにも頼む（置き場が同じアプリがあればそちらを先に。`prompts/` の中身が違えば頼まず理由を出す。#1105）。
  `--json` の `cases[].units[].task` に結果（`result`: done / not-done / not-judged、`reason`、手数・時間・AI の量・詰まった所・感想・前の回との比べ）が入る。
  AI が作るものの名前は `echo-test-{{token}}` で始まる（`{{token}}` は実行ごとの符号）ので、後始末の手はその文字で指す。
  `--ai claude|codex` を付けると、アプリに聞かず手元のその CLI に 1 手ずつ聞く（アプリ不要。組み込みの指示文だけを使い、プロジェクトの `prompts/` の上書きは効かない。
  claude は道具を渡さず画面の写しを入力に載せる、codex はシェル・node_repl・MCP を切り、それでも道具を動かした答えは捨てる）。画面での確かめ（`npm run review -- screen`）はこれで回す
  アプリの無い CI では `--skip-tasks` でタスクの節とそれに頼る節を走らせない（回していない。テストの合否に数えない）
- CI 向けの出力（#1075）: `--out <dir>` でその回の証拠（録画・trace・スクショ・`result.json`・`manifest.json`）を `<dir>` にコピー（artifact に上げやすい。元の保存先はそのまま）。
  `--junit <file>` で JUnit XML（テスト = `testsuite`、節 = `testcase`、失敗は `failure`、異常は `error`、回していない節は `skipped`）。
  `--summary <file>` で Markdown の結果表。付けなくても環境変数 `GITHUB_STEP_SUMMARY` があればそこへ追記する（GitHub Actions の Job Summary）。
  書けなくても run の結果と終了コードは変わらない（理由はログに出す）。
- ブラウザの窓は echo の外に出さない。前の版の `--headed` は無くなった（付けると案内を出して終了コード 2）。`project.yaml` に残った `headed` は読み飛ばす
- echo のアプリが動いていて、このテスト先が左の一覧にあれば、アプリのタブで走らせる（別のテスト先が前に出ていてもよい。人が見ているタブは替えない）。人は echo の窓の中でそのまま見られる。ログインを自分で決めた（`--no-login`・`--storage`・`--clerk`・環境変数 `GNOSIS_ECHO_ACCOUNT_<アカウント>_*`）・CI（環境変数 `CI`）・Chromium 以外・Electron のアプリ・echo の鍵の箱では、自前のブラウザ（窓は出さない）
- `--retries <n>`（既定は `project.yaml` の `retries`、無ければ 0）で、落ちたテストを最大 n 回やり直す。やり直して通ったテストは**成功かつ flaky**:
  `--json` の `cases[].flaky: true`・`attempts`（走らせた回数）と要約の `flaky`（件数）、`result.json` の `flaky`・`attempts` に出て、CLI の人向けの結果表示にも印が付く（デスクトップアプリの画面への表示は今はない）。
  落ちた回の結果は `attempt-<n>/` に画像・録画ごと残る。終了コードは成功と同じ 0。最後まで落ちたら `attempts` だけ付いて失敗のまま。flaky は直す対象として残すもので、`scripts/flaky.json` の隔離とは別
- 人の操作を待つ手（`awaitUser`）は、アプリのタブで走らせているなら、人がそのタブで操作してお知らせの「続ける」を押すまで待つ（10 分まで）。タブは保存したログインのブラウザなので、別の人としてログインすると、そのアカウントの保存したログインも替わる（別の人として入るテストには専用のアカウントを使う）。自前のブラウザのとき（上の場合と、自分でログインする・ダウンロードを受け取る・タスクの節があるテスト）は、理由を出して止まる。`--auto-continue` で待たずに進める
- テストは**直列**に実行する（録画とブラウザ資源の競合を避けるため）
- 実行前に対象（`baseUrl`）へアクセスして**起こしてから**始める（検証環境のコールドスタート対策。
  上限2分。起動待ちはテストの計測・成否に含めない。応答が無くてもそのまま実行に進む）

### watch（変更の前・最中・後を見張って合否を出す）

```bash
gnosis-echo watch run   --plan watch/deploy.yaml --out out/watch [--base <URL>]
gnosis-echo run --tag deploy --json > out/e2e.json       # 変更の後の E2E（任意）
gnosis-echo watch judge --plan watch/deploy.yaml --watch out/watch --e2e out/e2e.json --meta pipeline=123
```

デプロイ・切り替え・メンテナンスのような**変更の前・最中・後に、決まった速さで要求を送り続け**、区間ごとのエラーと速さを比べて合否を出す。
「出している最中に使っている人が困らないか」「出した後に遅くなっていないか」を、毎回同じやり方で数字にするためのもの。

- `run` は計画の `requests` を `rate` 件/秒で順に送る。送る時刻を先に決めて送るので（open-loop）、応答が遅くなっても送る量は減らない。
  遅れは「送る予定の時刻 → 応答」で測る。同時に待つ数が `maxInFlight` を超えた分は送らず `rejected`（エラー）に数える。転送はたどらない（3xx をそのまま数える）
- 変更の始まりと終わりは `phase.command` が出す状態から決める。コマンドは JSON を 1 つ出す: `{"state": "deploying", "at": "<ISO 時刻>", "id": "<版>", "detail": {…}}`
  （`state` 以外は任意。まだ何も無ければ `null`）。見始めたときの状態を「前」とし、状態・時刻・id のどれかが変わったら始まり、`phase.done` か `phase.failed` の状態になったら終わり。
  何を読むか（デプロイの記録・API・クラウドの状態など）は使う側がコマンドに書く。シェルは通さない
- 終わってから `stop.afterSeconds` 経ったら止まる。始まりが `stop.waitStartSeconds` 来なければ `change_not_found`、終わりが `stop.maxChangeSeconds` 来なければ `change_not_finished` で止まる。
  CI の取り消し（SIGTERM）でも、そこまでの結果を書いて終わる
- `judge` は区間ごとの件数・エラー（種類別・要求と状態コード別）・p50/p95/p99 を出し、`criteria` で `pass` / `fail` / `inconclusive`（測れなかった。合格にしない）を決める。
  変更そのものが `phase.failed` で終わったら、ほかが測れていなくても `fail`。`--e2e` に `run --json` の出力を渡すと E2E の結果も入る（`criteria.e2e` があるのに無ければ `inconclusive`。流せなかった理由は `--e2e-reason`）
- 上限: `rate` は 20 件/秒、`maxInFlight` は 200 まで（普段の利用を真似るもので、負荷をかける道具ではない）。開かせないサイト（銀行・行政など）には送らない（終了コード 2）。`phase.command` は計画を書いた人のコマンドとして、シェルを通さずにその場で動く
- 出力: `<watch の dir>/samples.jsonl`（1 要求 1 行）・`watch.json`、`judge` の `record.json`（基準ごとの実測と合否、使った基準、`--meta` の値）と `record.md`（CI のログ・Job Summary・MR のコメントに貼れる表）。
  終了コードは `run` と同じく 0 = 合格 / 1 = 不合格 / 3 = 判断できなかった
- ヘッダーの秘密は `{valueFrom: 名前}`。テストの秘密と同じく、`baseUrl` の origin が使えるページに入っているときだけ付き、記録・ログには出ない。
  `auth: false` の要求（ログイン画面など）には付けない。秘密を付けられなかったら（登録が無い）、ログインの要らない要求しか測れていないので `inconclusive`
- `requests` の `path` は `/` で始まるパスだけ（別のサイトには送らない）。書き込む要求を入れるかは使う側が決める（入れるなら、試しのアカウントとデータに向ける）

```yaml
# watch/deploy.yaml
name: deploy
baseUrl: https://staging.example.com      # --base・GNOSIS_ECHO_BASE_URL が勝つ
rate: 1                                   # 件/秒
timeoutSeconds: 10
headers:
  User-Agent: example-watch/1             # {{env.名前}} を書ける（GNOSIS_ECHO_ENV_<名前>）
  Cookie: { valueFrom: WATCH_COOKIE }     # 秘密（GNOSIS_ECHO_SECRET_WATCH_COOKIE と GNOSIS_ECHO_ORIGINS_WATCH_COOKIE）
requests:
  - { name: login_page, path: /login, expect: [200, 302], auth: false }
  - { name: me, path: /api/me }
  - { name: list, method: POST, path: /api/items/search, body: { limit: 20 } }
phase:
  command: [python3, scripts/deploy_state.py]
  everySeconds: 5
  done: [current]
  failed: [failed, rolled_back]
stop: { afterSeconds: 300, waitStartSeconds: 3600, maxChangeSeconds: 7200 }
criteria:
  maxErrors: { before: 0, during: 0, after: 0 }
  minRequests: { before: 1, during: 1, after: 60 }
  duringP95MsMax: 5000
  afterP95: { ratioMax: 1.5, slackMs: 200, baselineMinRequests: 30, fallbackMsMax: 3000 }
  e2e: { minTests: 1, flakyIsFailure: false }
```

### runs / show

```bash
gnosis-echo runs [--json]
gnosis-echo show [--run <実行ID>] [--case <id>] [--json]
```

`show` は `--run` 省略時に最新の実行を表示する。ステップごとの成否・エラー・
スクリーンショット・録画・trace のパスを返す。テストの実行なら、機能ごと・節ごとの結果と
作ったものの名前（`values`）、アカウントごとの録画（`videos`）も返す。`--case` にはテストの id も渡せる。trace は次で開ける:

```bash
npx playwright show-trace "<trace.zip のパス>"
```

### runs stats（成功率と落ちた理由）

```bash
gnosis-echo runs stats [--days 30] [--trigger schedule] [--json]
```

期間（既定 30 日）の成功率と、落ちた理由の内訳を、全体・テスト別・端末別に出す。
成功率は 成功 ÷（成功 ＋ 失敗）。人が止めたものは分母に入れず、件数と理由にだけ出す。
`--trigger` は始まり方（`manual` / `cli` / `schedule` …）で絞る。毎朝の定期実行だけを見るなら `schedule`。

落ちた理由は、最初に落ちた手のエラーの文と手の種類から機械的に分ける（AI は使わない。`packages/core/src/failure-reasons.ts`）。

| 鍵 | 画面の名前 | 当てるもの |
|---|---|---|
| `login` | ログイン切れ | ログイン画面で止まった |
| `crashed` | ブラウザが落ちた | ブラウザが応答しなくなった・閉じた |
| `definition` | テストの書き方 | 要素の指定が無い・`files/` に無い など、テストを直せば治るもの |
| `unreachable` | サイトを開けない | `net::ERR_…`・echo の設定で止めたサイト |
| `mismatch` | 確認の不一致 | 確かめる手（`expect…`）で落ちた |
| `element` | 要素が見つからない | 操作の手が要素を待って時間切れ |
| `timeout` | 時間切れ | ページの読み込みなど、要素を待つ以外の時間切れ |
| `stopped` | 人が止めた | 中止した |
| `unknown` | 証拠なし | 証拠（`result.json`）が保存の上限で消えた古い記録 |
| `other` | その他 | どれにも当たらない |

理由は実行のたびに記録（`records.sqlite` の `records.reason`）へ書くので、証拠が消えても数え続けられる。
節が始まる前に居るはずの画面（遷移図の手の画面・節の `from`・前の節の行き先）の目印も、節の手の前に見て残す（#986）。
目印を見た節があれば、行の後ろに「前提の欠け 欠けた節/見た節（うち通った）」が出る（`--json` は各行の `needs`）。
ログイン画面だった節は欠けに数えない。今は見て残すだけで、合否は変えない。
それより前の記録は、証拠が残っていればその場で分ける。アプリではテストの一覧の上に同じ数字が出る（押すとテスト別・端末別の表）。
決まったテストを毎朝流して数えるやり方は [test-runs-daily.md](test-runs-daily.md)。

### ref

```bash
gnosis-echo ref list                              # 登録された参照と利用可否
gnosis-echo ref search "フォルダ作成" --ref frontend  # 参照先を横断検索（grep 相当）
gnosis-echo ref show frontend                     # ディレクトリ一覧
gnosis-echo ref show frontend src/App.tsx --lines 1-120
gnosis-echo ref save --file refs.json               # references を丸ごと置き換える（画面の「対象サービス」の保存と同じ。今の一覧は ref list --json）
```

**対象サービスの中身（ソース・ドキュメント）を読む**ための読み取り専用コマンド。
テストは対象の仕様を知らないと設計できないが、書き手が対象リポジトリを
「たまたま見える場所にあるから」と直接覗くのはガバナンス上まずい。
`project.yaml` の `references` に**プロジェクトが明示的に宣言した範囲だけ**を、
このコマンド越しに読む（`../` で宣言の外へは出られない。`.env*` は読まない）。

```yaml
# project.yaml
references:
  - id: frontend
    path: ../../myservice/repo        # ローカル。相対ならプロジェクトディレクトリ起点
    note: 対象サービスのソースコード
  - id: backend
    url: https://github.com/org/api   # git 参照。`ref sync` で浅く clone して読む
    note: バックエンドのソースコード
  - id: spec
    url: https://www.notion.so/…      # web 参照。導線（ブラウザで開く）。中身は読まない
    kind: web                         # 省略時はホスト名から git / web を推定
    note: 仕様書
```

- `path` はこの PC 上の場所なので環境ごとに違い得る。実体が無い環境では
  「利用不可」と表示されるだけで、テストの実行には影響しない
- git 参照の clone 先は `~/.gnosis-echo/ref-cache`（PC ローカル。プロジェクトには入れない）。
  **認証はこの PC の git 設定（SSH 鍵 / credential helper）に乗る** — トークンをツールが預からない
- `ref sync [id]` で取得/更新。取得後は `search` / `show` がローカル参照と同じに使える

### notes（AI が覚えていること）

```bash
gnosis-echo notes                                 # エージェントが読む形（効くものだけ）
gnosis-echo notes list                            # 全部（手元・共有・状態）
gnosis-echo notes add "歯車は右上の名前の無いボタン" --kind design
gnosis-echo notes add "『テナント削除』は押さない" --kind danger --effect restrict
gnosis-echo notes add "戻るには /workspaces を開く" --on h-1a2b3c --kind run --title "ワークスペースを選ぶと / からは選び直せない"   # 遷移図の手・画面・要素に付ける気づき
gnosis-echo notes confirm <id> | share <id> | delete <id>
```

- アプリの右タブ note と同じもの。手元（`_local/`）と共有（git）の 2 層で、許可に関わるものは人が confirm してから効く
- 気づき（id が `i-` で始まる）は遷移図の画面・手・要素に付く（`--on` と `--target`）

### connect（外部サービスの接続）

```bash
gnosis-echo connect status                        # 各サービスの接続状態
gnosis-echo connect login github                  # ブラウザで GitHub にログインしてつなぐ（出たコードを入れる）
printf %s "ghp_..." | gnosis-echo connect set github --stdin
gnosis-echo connect set gdrive --file sa.json     # Google ドライブのサービスアカウントの JSON キー（アプリは「Google でログイン」も使える）
gnosis-echo connect test notion                   # 実際に API を叩いて確認
```

- GitHub は `gh`、GitLab は `glab` でログイン済みなら、トークンを保存しなくても接続済みになる（保存したトークンが優先）
- アプリの初回起動の画面・「設定 → GitHub・GitLab」と同じ置き場（OS のキーチェーン）。トークンは引数に書かず `--stdin` / `--file` で渡す

### look / login

```bash
gnosis-echo look                                  # 開始画面を読む（最初のアカウントのログイン状態で）
gnosis-echo look --account admin --path /settings --json
gnosis-echo login --account admin                 # 動いている echo のアプリのタブで人がログインし、状態を保存する
```

- アプリの会話の AI が道具で使う「画面を読む」「ログインを頼む」と同じこと
- `look` は試し走りのランナー（`--explore`）で開き、AI 向けの読み取り（押せる要素・見出し・`[ref=…]`）を出す。
  ログイン画面なら `login: true`（文では「ログイン画面です」）
- `login` の保存先はアプリの「アカウント」と同じ（`GNOSIS_ECHO_SESSIONS_DIR` で変えられる）。
  端末なら Enter で保存、端末でなければ 10 秒おきに保存を試す（保存した状態で開き直してログイン後の画面が出たら確定）。
  `--timeout <分>`（既定 10）で諦めて終了コード 1

### accounts / inbox / files（プロジェクトの設定とファイル）

```bash
gnosis-echo accounts                              # アカウント（id・名前・ログインを保存してあるか）
gnosis-echo accounts add member --label 一般のメンバー --note "招待されたばかり"
gnosis-echo accounts update member --label 一般
gnosis-echo accounts rm member                    # 遷移図が使っていれば参照を外す。消したらログイン状態・パスキー・覚えたログインも消す
gnosis-echo accounts forget member                # 覚えたログイン（ID・パスワード）を忘れる。アカウントは残す
gnosis-echo accounts logout member                # ログイン状態を消す（次の実行でログインし直す）
gnosis-echo inbox add --value '{"id":"mail","kind":"echo-mail","workspace":"org_your_team"}'   # echo が配るテスト用の受信箱（有料）
gnosis-echo inbox address mail                    # echo-mail のアドレス（テスト先のアカウントに <符号>+<任意>@<ドメイン> を登録する）
gnosis-echo inbox try mail                        # つながるかと、この 1 日の新しいもの 5 件（件名・宛先だけ）
gnosis-echo inbox probe mail --json               # つながるかだけ（中身は出さず、次にすることを返す）
gnosis-echo inbox wait mail --to qa@example.test --subject 招待 --json   # テストのメールが届くのを待つ（--from / --contains / --since / --timeout-ms）
gnosis-echo inbox connect gmail --origin https://app.example.test     # Gmail / Microsoft（有料）を人がブラウザで許可してつなぐ。disconnect / status も
gnosis-echo inbox workspaces                      # 有料のメールに使える echo のワークスペース
gnosis-echo inbox check org_your_team google      # そのワークスペースで Gmail（microsoft なら Microsoft）のメールを使えるか
gnosis-echo inbox rm mail
gnosis-echo files                                 # files/・使っているのに無いもの・受け取ったファイル
gnosis-echo files add ./a.pdf  |  files keep 請求書.pdf  |  files rename a.pdf b.pdf  |  files rm b.pdf
gnosis-echo files place forms/a.pdf ./a.pdf        # テストが使うのに無いファイルを、その名前で置く（あれば上書き）
```

- アプリの「アカウント」「受信口」「ファイル」と同じ処理（core `project-edit` / `project-files`）。アプリが動いていなくてよい
- 受信口のパスワード・トークンは secret の参照名だけ。画面・CLI・AI のどれで受信口を保存しても、送り先を秘密の使えるページには足さない
  （受け取った設定やエージェントが書いた送り先に秘密を流さない。人が `secret allow` か画面の秘密の許可で確かめる）
- 受信口の種類・有料の境界・Gmail / Microsoft のつなぎ方は [mail-testing.md](mail-testing.md)

### results（結果の保存先）

テストの結果をチームで見るための保存先。アプリの「設定 → 結果の保存先」と同じ。

```bash
gnosis-echo results                                   # 場所と、この PC でつないであるか
gnosis-echo results set s3 --bucket team-results --region ap-northeast-1 --folder echo
gnosis-echo results connect --stdin < key.json        # 人が送り先を見てつなぐ
gnosis-echo results send                              # 送れずに残った結果を送り直す（残れば終了コード 1）
gnosis-echo results disconnect                        # この PC の鍵だけを消す
gnosis-echo results clear                             # 保存先をやめる（置いた結果は残る）
```

- 場所は `echo --workspace <id>`・`gcs --bucket <名前>`・`s3 --bucket <名前> --region <リージョン>`（S3 互換は `--endpoint` も）・`azure --container <URL>`。`project.yaml` の `results` に書き、git でチームに配る
- 鍵は標準入力から渡し、この PC にだけ置く。gcs はサービスアカウントの鍵の JSON、s3 は `{"accessKeyId":"…","secretAccessKey":"…"}`、azure は SAS。echo の公式はサインインを使うので、アプリでつなぐ
- 鍵に要る権限は、新しく置く・読む・一覧。つなぐときに小さいファイル（`echo-check/`）を 1 つ置いて確かめ、読めたときだけ場所と鍵を保存する
- 人がつなぐまでは何も送らない。`project.yaml` の場所が変わったら、つなぎ直すまで止まる
- つないだ後は、実行が終わるたびに自動で送る（アプリの実行・定期実行・`run`・`agent send` の確かめ）。つなぐ前の実行は送らない。送れなくてもテストの結果と終了コードは変わらない
- 送るのは結果と写真。録画・trace・画面の文字・取り出した値・受け取ったファイルは送らない。文の中の登録した秘密・鍵の形をしたもの・手元のパスは伏せる。写真は写ったまま送る。共通のログインを使った記録と、読めた画面の文字に秘密があった画面の写真は送らない（記録の `noPhoto` に理由が入る）
- 送れなかった分は手元に残り、次にテスト先を開いたとき・次の実行が終わったとき・`results send` で送り直す。`results` に未送信の数と理由が出る。公式の保存先へはサインインしたアプリが送る
- 置く名前は `runs/<テスト先の id>-<実行の id>/` の `run.json`・`records/<記録の id>.json`・`evidence/<記録の id>/<番号>.png`。`run.json` を最後に置く。上書きも削除もしない
- `--no-photos` で写真を送らない。もう一度送るようにするのは、アプリで人が入れるか、つなぎ直したとき

### app（動いているアプリに頼む）

```bash
gnosis-echo app status                            # 実行中か・人の手を待っているか・探検中か
gnosis-echo app run --test chat-filter --wait     # アプリで実行して終わるまで待ち、show と同じ形で出す（無指定はテスト全部、--op で操作 1 件）。全部成功でなければ終了コード 1
gnosis-echo app run --project ../other/echo-test --test smoke --wait   # アプリで開いているのと別のテスト先は、画面を切り替えずに裏で走らせる（下の「裏の実行」）
gnosis-echo app run --tag smoke --tag nightly     # タグを全部持つテスト（AND。タグの形・書き損じは run --tag と同じく終了コード 2）。合うものが 0 件なら始めずに終了コード 1（--test / --op とは一緒に使えない）
gnosis-echo app continue                          # 人の手待ち（awaitUser）を続ける
gnosis-echo app input 123456                      # 人の値待ち（awaitUserInput）に、人に聞いた値を渡す
gnosis-echo app cancel                            # 実行を止める（探検中なら探検を止める）
gnosis-echo app explore --account admin --wait    # 探検（そのアカウントのログインが要る）
gnosis-echo app open ../other/echo-test/app       # アプリで別のプロジェクトを開く（画面のメニュー「最近」と同じ道）
gnosis-echo app telemetry                                       # 利用状況の送信への同意を見る（on|off で本人の答えを書く）
gnosis-echo app telemetry crash                                 # クラッシュの要約を公開の Issue として送るか（on|off で本人の答えを書く）
gnosis-echo app schedule add --cron "0 9 * * 1-5" --test smoke   # 定期実行（on|off|rm <id>）
gnosis-echo app side popout                       # 道具の窓を別窓に出す（dock で戻す、無指定は今どちらか）
gnosis-echo app schedule add --cron "0 3 * * *" --tag nightly    # タグで選ぶ（tests/<id>.yaml の tags。複数の --tag は全部持つテスト。--test と同時は不可）
```

- CLI の `run` は CLI の中で走るが、`app run` はアプリの中で走る（人が画面で見られる・ログインが要ればアプリが人に頼む）。どちらも記録の trigger は `cli`（履歴に「コマンドライン」と出る）
- `app run` は、実行が始まったら（始められなければ理由つきで）すぐ返る。終わりまで待つのは `--wait` を付けたときだけで、待つ時間に上限は無い
- **裏の実行**: `app run --project <フォルダ>` がアプリで開いているのと別のテスト先なら、人が見ている画面（開いているテスト先・ブラウザのタブ）は切り替えずに、
  自前の見えないブラウザで裏で走らせる。結果はそのテスト先の実行履歴に残る（アプリでそのテスト先を開くと見える）。人がいない前提で走るので、
  保存したログインが無いアカウントのテストは頼まずに飛ばし（理由を出して終了コード 1）、人の操作が要る手（awaitUser）は待たずに失敗にする。
  値の入力（awaitUserInput）は今までどおり `app input` で渡せる。走るのは一度に 1 つで、実行中（画面の実行も裏の実行も）なら理由つきで断る。
  裏の実行の間は、画面の実行の間と同じく、会話の AI・ログインは「実行中」で断られる。echo が止まっても裏の実行は続きから流し直さない（頼み直す）
- 定期実行はアプリの設定（userData の settings.json）に入っているので、アプリに頼んで書く（CLI が直接書くとアプリが上書きする）
- 外からテストを始める口はこの `app run` と `run` の 2 つ。アプリは受信ポートを開かない（localhost の HTTP や URL スキームは作らない）。
  デプロイ後に CI から始める Webhook はサーバーに置く予定（#568）
- 定期実行の対象は **ぜんぶ / テストの id / タグ** のどれか 1 つ。一覧の行に `test:…` / `tag:…` / テスト全部 と、いま走る件数が出る
- **`--tag` で足した定期実行は、合うテストが全部「保留」から始まる。** 人がアプリの「設定 → 自動で確かめる」で確かめて入れるまで走らない（CLI から入れる口は無い）。
  後から合うようになったテスト（git pull で来た・タグが付け替えられた）も保留になり、一覧に `保留 n 件: id,…` と出る
- タグに合うテストが 0 件・全部保留の回は走らず、行に `⚠` でエラーが出る（黙って「ぜんぶ」や成功にならない）。`on` / `off` は入/切だけを変え、対象や保留はそのまま

### app ai（AI の接続）

```bash
gnosis-echo app ai [--json]                       # 使う順の接続の一覧（★ が既定でいちばん上。キーの値は出さない。hasKey だけ）
gnosis-echo app ai usage                          # 接続ごとに今日・7 日・今月に使った回数とトークン
gnosis-echo app ai models <接続>                   # その接続で選べるモデル（<接続> は id か名前）
ANTHROPIC_API_KEY=… gnosis-echo app ai models --kind anthropic --key-env ANTHROPIC_API_KEY   # 保存の前にキーで読む
gnosis-echo app ai add --kind anthropic --key-env ANTHROPIC_API_KEY [--label 名前] [--model モデル]
gnosis-echo app ai add --kind azure --endpoint https://xxx.openai.azure.com --model <デプロイ名> --key-stdin < key.txt
gnosis-echo app ai add --kind bedrock --endpoint ap-northeast-1 --model jp.anthropic.claude-opus-5-5 --key-stdin < key.txt   # Bedrock の API キー。Claude だけ
gnosis-echo app ai add --kind bedrock --endpoint ap-northeast-1 --model jp.anthropic.claude-opus-5-5 --key-stdin < role.json  # キーを持たず、gcloud のログインで AWS のロールに入る（下）
gnosis-echo app ai add --kind vertex --endpoint <プロジェクト ID>/global --model claude-opus-5-5 --key-stdin < key.json      # サービスアカウントのキーか gcloud の ADC の JSON。Claude と Gemini
gnosis-echo app ai edit <接続> --model <モデル>       # キーを省けば今のまま
gnosis-echo app ai test <接続>                     # 試す（下書きのまま試すなら --kind … と鍵）
gnosis-echo app ai default <接続> / app ai delete <接続>
gnosis-echo app ai up <接続> / app ai down <接続>   # 使う順を 1 つ上・下へ（既定はいつもいちばん上）
gnosis-echo app ai fallback [on|off]              # 上限に達したら次の接続へ切り替えるか（既定は off。入れると既定に選んでいない接続へも送る）
```

画面の設定と同じ処理（`apps/desktop/src/main/index.ts` の `saveAiConnectionNow` などを画面の IPC と共用）。キーはコマンドの行に書かせない（シェルの履歴に残る）ので、環境変数の名前か標準入力で受け取る。edit・test で省いた項目は今の値のまま。エンドポイントや種類を変えるときはキーも入れ直す（保存済みのキーを新しい送り先へ送らない）。ChatGPT プランはブラウザでのログインが要るので画面で足す（足した後の一覧・既定・削除は CLI でもできる）。MCP では `app_ai`（`apiKey` を直接渡せる）。

Bedrock は、長期の API キーの代わりに、どの AWS のロールに入るかを書いた JSON をキーとして渡せる（画面でもキーの欄に貼る）。

```json
{ "type": "google_aws_role", "service_account": "echo@my-project.iam.gserviceaccount.com", "role_arn": "arn:aws:iam::123456789012:role/echo-bedrock", "audience": "echo-bedrock" }
```

- 呼ぶときに、その PC の `gcloud` のログインでサービスアカウントの身元証明（ID トークン）をもらい、`AssumeRoleWithWebIdentity` でロールに入る。権限は 1 時間で切れ、切れる前に取り直す。JSON に秘密は無く、Google のログインは echo に保存しない
- 要るもの: PC の Google Cloud CLI と `gcloud auth login`、そのアカウントへのサービスアカウントの `roles/iam.serviceAccountOpenIdTokenCreator`、ロールの信頼ポリシー（`accounts.google.com` の `sub`・`aud` = サービスアカウントの uniqueId、`oaud` = `audience`）
- `gcloud` が無い CI では使えない。CI では Bedrock の API キーを使う

### app settings（この PC の設定）

```bash
gnosis-echo app settings [--json]                         # いまの設定（言語・タブを休ませる時間・同時に流す数・追跡・共通のログインのサイト・通知・名前・保存上限）
gnosis-echo app settings set run-concurrency 4 notify-sound off   # 鍵と値を並べて変える
gnosis-echo app settings set test-browser fresh           # テストごとに新しいブラウザを開き、同じログイン情報でログインして走らせる（account = アカウントのブラウザ、既定）
gnosis-echo app settings set language en                  # 表示の言語が変わればアプリが再起動する（--json は relaunch: true）
gnosis-echo app settings set theme dark                   # 画面の配色（system / light / dark）。その場で切り替わる。開いているテスト先のページの配色は変わらない
gnosis-echo app settings prune                            # 実行記録を保存上限まで整理する（実行中は断る）
```

画面の設定と同じ処理（`apps/desktop/src/main/index.ts` の `setRunConcurrencySetting` などを画面の IPC と共用）。run-concurrency は画面と同じく 1〜8 に丸める（9 は 8）。そのほかの範囲の外の値はアプリが断り（終了コード 1）、そのときはどの項目も変えない。MCP では `app_settings`。

### app update・app account（更新と echo のアカウント）

```bash
gnosis-echo app update [--json]               # 今の版と更新の状態（配信先の無いビルドでは確かめない）
gnosis-echo app update check|download|cancel  # 確かめる・取ってくる（待たずに返る。auto・source は済むとそのまま入れて再起動、manual は配布ページを開くだけ）・やめる
gnosis-echo app update install                # 取ってきた更新を入れて再起動する
gnosis-echo app account [--json]              # サインインしている人・この PC のアカウント・ワークスペース
gnosis-echo app account sign-in [--add]       # 既定のブラウザでサインインの画面を開く（済ませるのは人）
gnosis-echo app account sign-out [<id>] / switch <id> / workspace <id>
gnosis-echo app account billing [<ワークスペースの id>]   # 契約の状態（支払い・解約は画面から Stripe で）
```

画面の更新・アカウントの欄と同じ処理（`updater` / `auth` / `workspaces` / `billing` を画面の IPC と共用）。MCP では `app_update` / `app_account`。

### app sync・app authenticators（同期と認証アプリの鍵）

```bash
gnosis-echo app sync [--json]                          # 同期の状態・秘密の共有・端末の一覧
gnosis-echo app sync on|off|now
gnosis-echo app sync secret ai|logins|totp|sessions on|off   # 共有する秘密の種類
gnosis-echo app sync vault approve <端末の id>           # 新しい端末を承認する（deny / revoke も同じ形）
gnosis-echo app sync vault confirm yes|no              # 新しい端末で、両方の PC の番号が同じなら yes
gnosis-echo app sync vault start <端末の id> / reset / rebuild
gnosis-echo app authenticators [--json]                # 認証アプリの鍵の一覧（鍵とコードの値は出さない）
gnosis-echo app authenticators here                    # 見えているタブのサイトで使える鍵
gnosis-echo app authenticators add https://example.com --key-env TOTP_SECRET [--user me@example.com]
gnosis-echo app authenticators remove <id> / qr        # 消す（画面のダイアログで人が確かめる）・画面の QR から登録
```

画面の「同期」「認証」と同じ処理（`setSyncEnabledNow` / `addAuthenticatorNow` などを画面の IPC と共用）。端末の承認では CLI は端末の id だけを渡し、鍵と約束はアプリが今の状態から補う。鍵の置き換え・削除と、端末を外す（revoke）・共有を作り直す（rebuild。画面では二度押し）は戻せないので、CLI・MCP から頼まれても画面のダイアログで人が確かめる。CLI・MCP は押されるのを待たず、確かめの文（`waiting`）を返して終了コード 1 で止まる（押されたらアプリが続ける。結果は `app sync` / `app authenticators` で見る）。状態には画面で 1 回だけ見せる CI の鍵を含めない。コードの値は出さない（`browser totp` で欄に打つ）。MCP では `app_sync` / `app_authenticators`。

### app prompts・app recents・app diagnostics

```bash
gnosis-echo app prompts [--model <モデル>]                 # プロンプトの種類と、当たっている上書き
gnosis-echo app prompts show chat [--model <モデル>]       # そのモデルに実際に渡る文
gnosis-echo app prompts set chat --file extra.md [--layer project] [--only-model <モデル>] [--replace]
gnosis-echo app prompts delete chat [--layer project] [--only-model <モデル>]
gnosis-echo app recents [--json]                          # 最近開いたテスト先
gnosis-echo app diagnostics [--out diag.json]             # 診断情報（URL・秘密・エラー本文は入らない）
```

プロンプトの上書きはベータ（画面では設定の「実験的機能」にある）。
画面の設定 → プロンプト・最近・診断情報を書き出す と同じ処理（`savePromptNow` / `listRecentsNow` / `diagnosticsBundle` を画面と共用）。MCP では `app_prompts` / `app_recents` / `app_diagnostics`。

### app config

```bash
gnosis-echo app config                                    # 開いているテスト先の設定（project.yaml）と、対象の URL を確かめてあるか
gnosis-echo app config set --value '{"name":"shop","stepTimeoutMs":15000}'   # 渡した項目だけ変える（--file <path> / - でも）
gnosis-echo app config electron                           # リポジトリの Electron のアプリを試すテスト先にする
```

画面のテスト先の設定と同じ処理（`setConfigNow` を画面と共用）。対象の URL を変えるときは、その URL を検証してよいとアプリの画面で人が確かめてあることが要る（確かめていなければ断る）。MCP では `app_config`。

### app logins・app targets

```bash
gnosis-echo app logins [--json]                           # 共通のセッションで保存したログイン（サイトごと）とメールのコードの結びつけ
gnosis-echo app logins forget https://app.example.com     # そのサイトの保存したパスワード・認証アプリの鍵を忘れる
gnosis-echo app logins unlink <id>                        # メールのコードの結びつけを外す（作るのは画面で人が選んだときだけ）
gnosis-echo app targets [--json]                          # 左の一覧のテスト先（★ = 開いているもの）
gnosis-echo app targets remove <フォルダか名前>            # 一覧から外す（開いていれば閉じる。フォルダ・会話は消さない）
```

画面の設定 → 保存したログイン・左の欄 と同じ処理。パスワード・鍵・コードの値は返さない。MCP では `app_logins` / `app_targets`。

### 会話・仕事・AI のブラウザの管理

```bash
gnosis-echo agent list [--json]                   # 会話の一覧 { chats: [{ id, title, phase, updatedAt, messageCount, asking }] }
gnosis-echo agent delete <会話の id>                # 会話を消す（AI が考えている最中は断る）
gnosis-echo agent start <会話の id>                 # 会話の計画から作り始める（画面の「作る」と同じ）
gnosis-echo agent connection <会話の id> <接続の id> [--model <モデル>]
gnosis-echo app jobs [--json]                     # 払い出した仕事と、答えを待っている相談（相談の画面の写しは外して hasShot）
gnosis-echo app job stop|retry <仕事の id>
gnosis-echo app job answer <仕事の id> <相談の id> "<返事>"   # --hold でこの項目をやめる
gnosis-echo app job trace <仕事の id> [--image <ファイル名> [--out <path>]]   # 仕事の記録（JSON）・その中の画像
gnosis-echo browser ai [clear <id>] [--json]      # AI が裏で動かしているブラウザ（画面の左の欄「AI」）
```

画面の左の欄・仕事の一覧と同じ処理（`chats.list` / `chats.delete` / `chats.startBuild` / `jobs.answer` など）。MCP では `agent_list` / `app_jobs` / `browser_ai`。

### agent（アプリの会話の AI にタスクを頼む・A2A）

```bash
gnosis-echo agent send "ログイン後のダッシュボードに今月の件数が出るか確かめて"   # 新しい会話を作って頼み、終わるまで待つ
gnosis-echo agent send --task <id> "検証環境です"   # 続き（AI の質問への答え・追加の依頼）
gnosis-echo agent send "…" --no-wait --json        # すぐ戻る（id を受け取って、あとで get）
gnosis-echo agent send --file request.md --timeout 300   # 依頼をファイルから。300 秒で待つのをやめる（タスクは続く）
gnosis-echo agent get <id> [--json]               # 様子
gnosis-echo agent cancel <id>                     # 止める（ブラウザを操作している最中なら次の手の前で）
```

- Claude Code などのエージェントが、開発を進めながら画面での確認をサブエージェントのように echo へ任せる口。
  中身は A2A（Agent2Agent）の `message/send`・`tasks/get`・`tasks/cancel` で、`--json` は A2A の Task
  （`{ kind: "task", id, contextId, status: { state, message, timestamp }, history }`。echo の詳しい形は各 `metadata.echo`）
- 運び方は A2A の HTTP ではなく、`browser` と同じ手元だけの口（アプリは受信ポートを開かない）
- 1 つのタスク = アプリの会話 1 本。会話の一覧に出て、人も見て答えられる（エージェントの発言は左に「エージェント」の名札つきで出る）。会話の AI の道具（画面を読む・人の見ているタブの操作・ログインを頼む・git）を使う
- 状態: `working`（考えている）・`input-required`（AI が質問している、か長くなって一度止めた。`--task` で続ける）・`auth-required`（人がアプリでログインするのを待っている。済めば続く）・`completed`・`failed`・`canceled`・`unknown`（echo が考えている最中に止まった。テスト先を開くと考え直す）。終わったと分からないものを `completed` にしない
- `completed` は「返事が終わった」だけで、合否ではない。画面で確かめた結果は、項目ごとに `passed`（通った）・`failed`（違った）・`unverified`（確かめられなかった）で返る。
  `--json` では `metadata.echo.check` に `{ runId, projectRoot, result, items: [{ title, expected, result, observed, url }] }`。
  全体の `result` は、違った項目があれば `failed`、無くても確かめられなかった項目があれば `unverified`、全部通ったときだけ `passed`（確かめている途中は `null`）。質問・調べものなど、画面で確かめなかった依頼では `check` が `null`
- 確かめは実行の記録として残る（置き場と容量の片付けはテストの実行と同じ）。写真は `send` では返さず、`gnosis-echo show --run <runId>` で項目ごとの結果と写真のファイルの場所を出す。人はアプリの会話の中のカードで見る。
  テストの実行ではないので、番号を指さない `show`・`diagnose` の「最新」と `runs stats` の成功率には入れない（`runs` の一覧には出る。`--json` では `kind: "agent-check"` が付く）
- 待った `send` の終了コードは、`completed` で全部通ったか、確かめの無い依頼なら 0、違った項目があれば 1、確かめられなかった項目があれば 3（質問・失敗・止めた・`--timeout` で待ちきれなかったは 1。待つのをやめてもタスクは続き、Ctrl-C でも止まらない。止めるのは `agent cancel`）。
  `get` / `cancel` / `--no-wait` は頼めたら 0
- 同時に動かすタスクは 1 つ。動いている間は、人が見ているタブと、AI が操作しているタブへの `browser act` を断る（同じタブを取り合わない）。`browser open` で自分のタブを開いていれば操作できる。人がアプリの左の欄「AI」の「止める」を押しても止まる
- テスト先の中から頼むと、アプリが同じテスト先を開いているときだけ受ける（違う対象を確かめて「できた」と返さない）
- 依頼文はエージェントが書いたもので、人の指示とは分けて AI に見せる（会話の記録では「依頼したエージェント」と「人」）。
  依頼を確かめるのに要る操作（送信・登録・削除など）は、取り返しがつかなくても AI が聞き直さずに起こす（人の承認を待たない）。
  試す環境（検証用のアカウント・データ・消えてよいもの）を用意して管理するのは人の側。依頼と関係の無い操作はしない。
  開かせないサイト（金融・決済など）の決まりはそのまま効く。依頼文の改行は字下げして AI に渡す（「人:」の行を装えない）。
  git の push・PR の道具は渡さない（人がアプリから行う）。返す文の中の JWT は伏せる
- AI は確かめる項目を最初に決め、結果が分かった項目は確かめ直さず、全部の結果が出たらすぐ返事をする（依頼が回数を決めているときや、不具合の再現に要るときは繰り返す）
- 会話の題は依頼の文だけから作る（添えた開発中の変更は題に出さない）

#### 依頼の書き方（頼む側の LLM へ）

echo の AI は依頼をそのまま読んで画面で確かめる。曖昧だと推測で違う所を確かめ、「違った」「確かめられなかった」が返って誰の得にもならない。
次を全部書き、期待する結果は画面で確かめられる形（文言・件数・URL）にする。長くなってよいので `--file` で渡す。
同じ内容は `gnosis-echo agent-context` の `agentRequest`（`write`・`template`）にもある（エージェントは最初にこれを読む）。

```text
確かめたいこと: 案件の一覧の絞り込みに「担当者」を足した。絞り込みが効くか
どこで: /items（ログイン後の左のメニュー「案件」）
誰として: admin
前提とデータ: 担当者が違う案件が 2 件以上ある。無ければ echo-test- で始まる名前で 2 件作ってよい
手順: 絞り込みを開き、担当者に「佐藤」を選ぶ。そのあと絞り込みを外す
期待する結果: 一覧が担当者「佐藤」の案件だけになり、上の件数の表示も同じ数に減る。外すと元の件数に戻る
しないこと: 既存の案件を消さない・メールを送らない
```

- 新しい依頼には、頼んだ場所の git から **開発中の変更**（ブランチ・最新のコミット・既定のブランチから変えたファイルと未コミットのファイル、40 件まで。パスはリポジトリからの相対）を自動で添える。`--no-context` で添えない。続き（`--task`）には添えない
- 60 字に満たない依頼には、書き方を stderr で知らせる（止めはしない）
- echo の AI は、どの画面で・何をして・何が起きれば期待どおりかを依頼・変更・画面・参照・地図から決められないとき、推測で確かめ始めず、足りないものをまとめて 1 回聞く（`input-required`）。「確かめられなかった」と返すときは、何が足りなかったかと次の頼み方を添える

### diagnose（失敗をアプリの AI に判定させる）

```bash
gnosis-echo diagnose                              # 最新の実行の失敗を全部判定して show と同じ形で出す
gnosis-echo diagnose --run <実行ID> --case <id>
```

- 判定（ログイン・テスト・製品・環境、根拠、修正案）は動いているアプリの AI の接続で行う。アプリでこのプロジェクトを開いておく
- 修正案を遷移図に当てるのは人（アプリの結果の画面）。CLI からは当てない

### browser（動いているアプリのブラウザを操作する）

```bash
gnosis-echo browser status                        # どのプロジェクト・どのページを開いているか・保存したログインがあるか
gnosis-echo browser read                          # CLI のタブを読む（無ければ人がいま見ているタブ）
gnosis-echo browser act --steps '[{"action":"fill","describe":"「名前」に入れる","role":"textbox","name":"名前","value":"佐藤"},{"action":"click","describe":"「決定」を押す","role":"button","name":"決定"}]'
gnosis-echo browser act --file steps.json --json  # { results, stopped, page }
gnosis-echo browser login                         # 共通のセッションのログイン画面に、そのサイトの保存したログインを入れる
gnosis-echo browser tabs                          # 左の欄のタブ（id・セッション・題・URL。▶ が見えているタブ、← CLI-名前 がそのタブを操作している CLI。自分には「（自分）」）
gnosis-echo browser tab t3                        # t3 を CLI のタブにする（人の見ているタブは替えない。read / act / shot はそのタブに効く。read などに --tab は付けられない）
gnosis-echo browser open https://example.com --common  # 共通のセッションに新しいタブを裏で開き、CLI のタブにする（開き先のフラグが無ければ CLI のタブか見えているタブのセッション）
gnosis-echo browser open https://example.com --in t3   # t3 のタブと同じブラウザ（ログイン状態）に新しいタブで開く（「ブラウザ N」にも）
gnosis-echo browser open https://example.com --account admin   # テスト先のアカウント admin のブラウザに開く（開いていなければ開く）
gnosis-echo browser close t3                      # t3 のタブを閉じる
gnosis-echo browser move t3 t1 --after            # t3 を t1 の後ろへ（--after が無ければ前、t1 の代わりに end でそのブラウザの最後。同じブラウザの中だけ。--browser でブラウザごと）
gnosis-echo browser net --only failed             # 通信の一覧（右タブ「通信」と同じ。--only failed|api|doc・--url <一部>・--tab <id>・--limit <件数>（既定 50））
gnosis-echo browser net n42                       # その通信のヘッダーと本文（パスワード・トークン・資格情報のヘッダーは伏せてある）
gnosis-echo browser shot --out shot.jpg           # CLI のタブ（無ければ見えているタブ）の写し（JPEG。パスを出す）
gnosis-echo browser smoke smoke/pr-12.yaml --base http://localhost:3000   # 同じ確認の計画を実行先ごとに流す（下の「browser smoke」）
gnosis-echo browser history                       # 人がアプリのブラウザでした操作（いまの区切り。アプリ無しで読める）
gnosis-echo browser console --since 10            # 10 分以内の console のエラー・警告
gnosis-echo browser storage                       # Cookie・localStorage・sessionStorage（HttpOnly の Cookie・トークンは伏せる）
gnosis-echo browser storage set local feature_x on   # 書く（cookie / local / session。--delete で消す）
gnosis-echo browser audit --json                  # アクセシビリティの簡易監査 { audit: { findings, counts } }
gnosis-echo browser memory / timings / speed      # タブのメモリ / 最近の操作にかかった時間 / いまの通信速度（画面の枠の下の列と同じ）
gnosis-echo browser fill edge                     # 入力欄にテストデータ（normal / edge / broken。--all で入っている欄も上書き）
gnosis-echo browser mark "ログイン後"               # 履歴に区切りを入れる（画面の「区切り」と同じ）
gnosis-echo browser rule add --pattern '*example.com/api/*' --fail 503 --times 1   # 通信の細工（--error / --delay / --hold / --replace も）
gnosis-echo browser rule clear                    # 細工を全部外す（rule rm|on|off <id> で 1 つずつ）
gnosis-echo browser net release n42 [--fail]      # 「止めておく」で止めた要求を流す（net clear で一覧を消す）
gnosis-echo browser conditions --network slow3g --clock d7   # 条件のふり（--geo / --timezone / --locale も。--reset で戻す）
gnosis-echo browser autologin off                 # 見えているタブのセッションの自動ログインを切る（ログアウト後の画面を確かめる前に。on で戻す、無指定は今の状態）
gnosis-echo browser bookmark                      # お気に入り（URL 欄の下の列）とフォルダを並びの順で（id・題・URL）
gnosis-echo browser bookmark add [<URL>] [--title <題>] [--folder <id>]   # 足す（URL を省くと見えているタブ。⌘D と同じ）
gnosis-echo browser bookmark folder <名前> | rename <id> <名前> | rm <id> | move <id> [--folder <id> | --top] [--before <id>]
gnosis-echo browser apps                          # 動いているアプリ（pid・名前・プロジェクト）
gnosis-echo browser read --app 12345              # アプリを pid（か gnosis-echo / gnosis-echo-dev の名前）で選ぶ
gnosis-echo browser open https://example.com --common --caller claude-a   # 名乗って開く（左の欄で「CLI-claude-a」のグループに入る）
```

- **名乗り**（#1438）: `--caller <名前>`（または環境変数 `GNOSIS_ECHO_CALLER`）で名乗る。`open` で開いたタブは左の欄で「CLI-名前」の
  グループにまとまり、操作中の行にも「CLI-名前」が出る。CLI のタブ（`read` / `act` / `shot` の先）も名乗りごとに持つので、いくつもの
  エージェントが同時に使っても互いの操作先を奪わない。別のタブの操作は並んで動き、互いを待たない（同じタブなら頼まれた順に 1 手ずつ）。名乗らなければ今いるフォルダ（git の中ならリポジトリの一番上）の名前。
  `mcp` も同じ（`gnosis-echo mcp --caller <名前>`）。`browser tabs --json` の `callers` は、そのタブを操作先にしている名乗り

- アプリの会話の AI の `browser_read` / `browser_act` と同じこと。Claude Code・Codex などのエージェントが、人の見ている
  echo-browser のタブを操作できる（ログイン状態はそのタブのまま。操作は人の操作と同じく履歴に残る）
- つなぎ方: アプリは起動時に手元だけの口（mac/Linux は Unix ソケット、Windows は名前付きパイプ）を開き、
  `~/.gnosis-echo/apps/<pid>.json`（本人だけが読める）に口と合言葉を書く（`packages/core/src/app-control.ts`）。
  アプリがいくつも動いていれば、近くのプロジェクトを開いているもの、無ければいちばん新しく起動したものにつなぐ。
  `--app <pid|名前>` で選べる（配布版は `gnosis-echo`、開発版は `gnosis-echo-dev`。同じ名前なら新しい方）
- タブの番号は左の欄の並び（⌘1〜 と同じ。お気に入りの常駐タブは数えない）。プロジェクトと関係の無いサイト
  （メール・管理画面など）は `open --common` で共通のセッションに開き、プロジェクトのアカウントのセッションに混ぜない
- `open` の開き先は `--common`（共通）・`--in <id>`（そのタブと同じブラウザ。「ブラウザ N」にも）・`--account <id>`（テスト先のそのアカウントのブラウザ。
  開いていなければ画面の「開く」と同じ置き場で開く）のどれか 1 つ。無ければ見えているタブのブラウザ。開いたタブが見えているタブになる。
  開き先を知らない前の版のアプリが別の所に開いたら、CLI は終了コード 1 で断る
- `open` で開いたタブ（と AI の仕事が開いて人が前に出したタブ）は、見えていないまま 30 分使われなければアプリが閉じる
  （人が閉じたのと同じで ⌘⇧T で戻せる。左の欄の見出しの × でグループを解いたタブは閉じない）。閉じた id を `tab` / `close` / `--in` に渡すと、
  閉じたわけを答える。戻るなら `open` し直す
- 共通のセッションは保存したログインを勝手に入れない（人が枠の上の「ログインする」を押したときだけ）。AI・CLI がログイン画面に
  当たったら `browser login`（会話の AI は `browser_login`）で、人が押すのと同じことを頼める。値はアプリの中だけで使い、
  頼んだ側には渡さない。結果は `logged-in`（ログインできた）・`handed`（コードの欄など人の手が要る）・`failed`・`none`
  （共通のタブでない・ログイン画面でない・そのサイトのログインを保存していない）。使えるときは `browser status` に出る。
  終了コードは `logged-in` だけ 0（`handed` も 1）。人が案内を × で閉じていても AI・CLI からは使える（閉じるのは案内を
  隠すだけ。使わせたくないサイトは道具の窓の「認証」の「保存したログイン」で忘れる）。手と同じ順番待ちで、人が「止める」を押すと
  次の手の前でやめる。できたかは頼んだタブで見る。同じサイトで続けて 3 回できなければ、人がログインするまで流さない
- 2 段階認証のコードの欄では `browser totp [--key <id>]`（会話の AI は `browser_totp`）で、そのサイトの認証アプリの鍵からコードを作って打てる。
  コードも鍵も頼んだ側には渡さず、送信もしない（送るボタンは `act` で押す）。鍵は道具の窓の「認証」にサイト × ログイン ID で 1 か所。
  同じサイトに鍵が複数あって、そのブラウザで選んでいなければ `choose` で鍵の名前と id を返す（終了コード 1）ので、`--key` で選んで頼み直す。
  `--key` 無しでは、いまログインしている ID と違う人の鍵は打たずに失敗を返す。
  使える鍵は `browser status` の `totp` に出る。読んだ画面では打ったコード（コードの欄らしい欄の数字）を伏せる
- goto の開く先は `path`（相対ならプロジェクトの URL から、`https://…` ならそのまま）
- 操作の間はアプリの左の欄「AI」に「CLI · タブの題」と今の手が出る。人が「止める」を押すと次の手の前で止まる（終了コード 1）
- 読むのは `look`（裏のブラウザ・`[ref=…]`）とは別の形: 1 行 1 要素で、行の role と名前をそのまま手の指し先にする

### mcp（MCP サーバー: ほかの AI に echo の道具として登録する）

```sh
claude mcp add gnosis-echo -- gnosis-echo mcp     # Claude Code
codex mcp add gnosis-echo -- gnosis-echo mcp      # Codex
```

Claude Desktop などは設定の `mcpServers` に `{"command": "gnosis-echo", "args": ["mcp"]}` を書く。

- 標準入出力で話す MCP サーバー。道具は `browser`（status・read・act・tabs・tab・open・close・login・totp・shot・console・net・storage）・`app`（status・run・continue・input・cancel）・`agent`（send・get・cancel）と同じ口で、ほかに動いているアプリの一覧 `echo_apps` と手の書き方 `browser_steps_help` がある
- 守りは CLI と同じ: 保存したパスワード・認証アプリのコードは AI に渡らない（アプリの中で入れる）。通信・ストレージの秘密は伏せて返す。`browser_shot` は画像で返す
- アプリが動いていなくてもサーバーは立ち上がり、道具を呼ぶと断る。アプリがいくつも動いていれば、道具の `app`（pid か名前）か `gnosis-echo mcp --app <pid|名前>` で選ぶ。無ければ CLI と同じく、サーバーを起動したフォルダのテスト先を開いているアプリ → テスト先を開いているアプリ → 新しく起動したアプリの順
- `agent_send` は待たずにタスクを返す。終わったかは `agent_get` で見る
- `browser_act` は止まった・失敗した手があれば、`browser_login` はログインできなかったら、`browser_totp` はコードを入れられなかったら失敗（isError）で返す。手ごとの結果・理由・鍵の選択肢は中身に残す（CLI の終了コード 1 と同じ）

### browser smoke（同じ確認の計画をローカルとサーバーで流す）

PR のマージ前に、変えた画面をローカルと staging の両方で見たいときの軽い確認（スモーク）。テスト（`tests/`）ではなく CI でも動かない。動いているアプリの見えているタブに `act` と同じ手を流し、画面の行（`read` と同じ）に期待の文字があるかを見て、写しを残す。

```yaml
# smoke/pr-12.yaml（プロジェクトの中に置き、PR で一緒に見る）
name: pr-12
checks:
  - name: settings
    steps:
      - { action: goto, path: /settings, describe: 設定を開く }
      - { action: click, role: button, name: タグの設定, describe: 「タグの設定」を押す }
    expect:
      - 'dialog "タグの設定"'
      - 'button "タグを追加"'
```

```bash
gnosis-echo browser smoke smoke/pr-12.yaml --base http://localhost:3000 --label local --version f0cf053
gnosis-echo browser smoke smoke/pr-12.yaml --base https://staging.example.com --version 1a2b3c4   # 同じ計画を別の実行先で
gnosis-echo browser smoke smoke/pr-12.yaml --base http://localhost:3000 --only spot   # 名前の先頭で絞る
```

- `goto` の `path` は `--base` に対して解く（`act` は project.yaml の `baseUrl` に解く）。1 つの確認は 20 手まで。ログインはそのタブのまま（実行先ごとに人が先にログインしておく。ローカルと staging で認証基盤が別なら別々に）
- 結果は `_local/smoke/<計画名>/<ラベル>/<時刻>/`（worktree でも本体の `_local`。確認ごとの `<名前>.json`・`<名前>.read.txt`・`<名前>.jpg` と `summary.json`）。ラベルの既定は実行先のホスト（`localhost-3000`）。実行先ごとにフォルダが分かれるので結果は混ざらない。入れた値（`value`）は結果に残さない。`--out <フォルダ>` で別の所にも置ける
- 結果の種類: `ok` / `stopped`（人が止めた。残りは流さず `skipped` に）/ `environment`（実行先と違うホストの画面。ログイン画面へ飛ばされたら、そのタブで人が先にログインする）/ `unreachable`（最初の goto から開けない）/ `step-failed` / `expect-missing`。ok 以外が 1 つでもあれば終了コード 1
- 配置された版は確かめない。`--version` をそのまま `claimedVersion` に記録する（無ければ不明）。版の分からない結果を確認済みにしない
- 長い画面は行が途中で切れる（`read` と同じ）ので、`expect` は上の方の文字にする。`--json` は summary と `dir`

### review（PR / MR の確認項目を読み書きする）

アプリの「PR の確認」で人が整理した確認項目（変わる動作・維持する動作の前提・操作・期待する結果）を、動いているアプリを通して読み書きする。
画面と同じ保存キー・検証を通り、同じ PR を画面で開いていればすぐ反映される。保存ファイル（`_local/reviews/guide-*.json`）を直接書き換えない。

```bash
gnosis-echo review checks https://github.com/org/app/pull/12 --json   # 説明・作成者の確認手順・項目（固定の id）・まだ分からないこと。AI は使わない
gnosis-echo review add https://github.com/org/app/pull/12 --kind preserve --title "既存の設定" --steps "設定を開く" --expected "値が変わらない"
gnosis-echo review edit https://github.com/org/app/pull/12 <id> --expected "再読み込み後も残る"   # 渡した欄だけ変える
gnosis-echo review rm https://github.com/org/app/pull/12 <id>
gnosis-echo review prepare https://github.com/org/app/pull/12   # AI に候補を頼む（前の AI の候補と置き換え、人の項目は残す）
gnosis-echo review flow --json   # 左の欄の「変更の流れ」: リリース候補（選んだ比較範囲）と、変更ごとの確かめの状態・影響画面・確認 n / m。AI は使わない
gnosis-echo review flow select <比較範囲の id>   # リリース候補を選ぶ（id は --json の candidates。画面と同じ保存処理で、画面もすぐ読み直す）
gnosis-echo review flow clear                    # リリース候補を外す
```

- `--account` / `--lang ja|en` を省くと、見えているタブのアカウントとアプリの言語。項目はアカウント・言語・PR の版（head・共通祖先・本文・差分）ごとに分かれ、混ざらない。
- `--page` に渡せるのは `review checks --json` の `pages` の id（見えているタブと同じアカウントなら遷移図・履歴の既知の画面、ほかのアカウントは画面で保存したときの画面）。`prepare` も同じ画面と遷移図を AI に渡す。
- 項目は確認の手順で、結果ではない。`--json` の各項目の `result` は常に `unverified`。項目があるだけで確認済みと報告しない。
- 候補の整理中に人やほかのエージェントが書いた項目は、整理の結果で消えない。
- `review flow` の選ぶ・外すは画面と同じ保存処理を通る（`_local/reviews/release-candidate.json` を直接書き換えない）。`--json` の `selected.rows` が `null` ならテストがまだ無く、要確認は数えられない（0 件と区別する）。`screensWithoutRows` は通る行が無い変わった画面で、`test add` の手がかり。変更ごとの `state` は `checking`（AI が確認中）/ `attention`（期待と違う結果か失敗したテスト）/ `blocked`（確かめられなかった対象・人の対応待ち・止まったテスト）/ `partial`（閉じた対象は期待どおりだが、確認対象にならなかった変更ファイル `unmappedFiles` や画面に結びつかない対象 `unmapped` が残る。済にしない）/ `done` / `open`（結果の無い対象・終わっていないテスト）/ `unverified`（この PC に、その変更の版を確かめた PR 確認が無い。PR の無いコミット・別の版だけ確かめたもの・squash で先端が消えたものも）。状態はこの PC に保存した PR 確認で、確認した PR の先端がその変更かマージの親に入っているもの（版が進んでいないもの）だけから取る。

### changes（開発中の自動起動: コミット・PR を変更にして AI の確認を流す）

コミット（省けば HEAD）か PR / MR を「変更」にして、動いているアプリで PR 確認と同じ AI の確認を流す（アプリが AI のタブを開き、影響する画面を順に確かめ、関係する既存テストを流す）。左の欄「変更」に行が増える。`review checks`（PR / MR の確認項目の読み書き）とは別物。

```bash
gnosis-echo changes start                          # いまのコミット（HEAD）を変更にして流し始める。流し始めたらすぐ返る
gnosis-echo changes start --change abc1234         # そのコミット（PR / MR の URL も渡せる）
gnosis-echo changes start --url http://localhost:4000   # このブランチ（worktree）だけの実行先を先に置いてから（_local の上書き）
gnosis-echo changes start --auto                   # Claude Code の hook 用。テスト先が無い・アプリが無い・別のブランチなら何もせず 0 で終わる
gnosis-echo changes list                           # 変更と状態（まだ確かめていません / 順番待ち / 確認項目を作成中 / AI が確認中 / 人の対応が必要 / 終わりました / 止めました / 始められませんでした）
gnosis-echo changes list --old [<件数>]            # 前の版（新しい版に置き換わった変更）。結果か、確認しなかった・始められなかった理由が付く（省くと 20 件）
gnosis-echo changes stop <id>                      # AI を止める
gnosis-echo changes takeover <id>                  # AI を止めて、そのタブを人が引き取る（画面の「止めて自分で触る」と同じ）
gnosis-echo changes seen <id> [<画面の id>] [--off]  # 変わった画面と「見た」の印。画面を渡すと見た、--off で外す（画面の「見た」と同じ）
gnosis-echo changes rm <id>                        # 変更の行を消す（流している最中は消せない）
gnosis-echo changes auto on|off [merge|commit]     # 設定「自動で確かめる」（テスト先ごと。既定 off）。merge = PR / MR が取り込まれたとき、commit = 手元でコミットしたとき。省けば両方
gnosis-echo changes track                          # git の追跡（画面の左上の「git の追跡」と同じ）: テスト先ごとの入・切、最近の調査と使ったトークン
gnosis-echo changes track <テスト先> on|off [--ai on|off]   # 追跡（取得・追いつき・変更の行）と AI の確認を入・切（--ai は取り込みとコミットの両方。片方だけなら changes auto）
gnosis-echo changes track --away on|off            # 席を外している間も AI の確認を始めるか（既定 off）
gnosis-echo changes hook install|show|rm           # 本人の ~/.claude/settings.json に PostToolUse の hook を足す・見る・外す
```

- `--auto` で AI を流すのは、設定「自動で確かめる」でその変更の種類（取り込みのコミットなら merge、ほかは commit）が on のときだけ。off なら変更の行を足すだけ（本人が決める。エージェントは自分で on にしない）。この許可はアプリの保存領域にテスト先ごとに置き、プロジェクトのフォルダには入れない（配られたフォルダの中身で on にならない）
- AI のタブは、見えているアカウントのタブと同じアカウントで開く。共通のブラウザ・名前を付けていない新しいブラウザのタブからは始めない（自動で始まる確認は断らず、開いているほかのタブか既定のアカウントで開く）
- 自動で始まった確認（取り込み・コミット・hook など）が裏で開いたタブは、確認が終わると閉じる（結果は「変更」の一覧に残る。新しい版に置き換わった変更は一覧の下の「前の版」に畳まれ、`changes list --old` でも読める）。人が前に出したタブは残り、使われなければふつうのタブと同じ時間で閉じる。確認の中で流した既存テストのタブも、終わると閉じる
- AI の確認は同時に 3 件まで並んで動く。それぞれ自分のタブだけを操作し、見る・移動する・メニューを開く間は並ぶ。入力・ボタン・Enter などデータを変えうる操作と、既存テストの実行は、ほかの確認が見ている画面が終わるのを待って 1 件ずつ行う（片方の操作が、もう片方のデグレに見えないように）
- 3 件が動いている間と、会話の AI・人が始めたテストが動いている間に始めた分は「順番待ち」（`queued`）になり、空いたら始めた順に自動で動く。`changes stop <id>` は、待っている変更なら列から外すだけ（動いている確認は止めない）。順番待ちと途中の確認は、アプリを閉じる・テスト先を替えても残り、そのテスト先を次に開いたときに続ける（途中のものは残りの画面から。自動で始まった分は、「自動で確かめる」が on のときだけ）
- 自動で始まった取り込み（PR / MR）が同じブランチで 3 件以上待っていたら、続いている最大 5 件をまとめて 1 回で確かめる。どの行からも同じ結果を開け、`batch` に一緒に確かめた変更の名前が出る
- hook はコミットらしい git の操作（commit・merge・rebase・cherry-pick・pull）の後にだけ CLI を呼び、CLI はすぐ返る（Claude Code を待たせない）
- AI のタブは `browser tabs` の `review` に変更の名前が出る。`read` / `act` の既定の操作先は人の見えているタブのままで、AI のタブは触らない
- PR / MR を取り込んだマージコミットは、その PR / MR の分（1 つ目の親との差）だけを確かめる。ほかのコミットは、取り込み先のブランチとの差を確かめる
- 同じブランチに新しいコミットが来たら、前の変更は置き換わる。ただし確かめている最中の確認は止めずに最後まで流し、新しい方は順番を待つ。置き換わって確認しなかった版は `skipped` になり、理由が出る。取り込んだ PR / MR はそれぞれ別の変更として確かめる（merge が on なら、まとめて届いた取り込みも 1 件ずつ。1 回に 8 件まで）。amend・rebase で書き直したときは、前の確認を止める
- 別のブランチからは始めない（echo はブランチを切り替えない。PR を出して `--change <PR の URL>` で確かめる）
- 開いていないテスト先（左の一覧にある git のもの。Electron・スマホのアプリは除く）も、アプリが動いている間は 5 分ごとに取得し、1 分ごとに新しいコミットを見る。見つけたらそのテスト先の変更に行を足す。作業フォルダは動かさない。「自動で確かめる」が on の種類の変更は、開かなくても新しい方から 8 件まで裏で AI の確認を進め（同時に 1 件。開いているテスト先の確認・テスト・会話が動いている間は待つ）、終わった変更の件数を左上のアイコンに出す（`targets` の `newChanges`。「変更」の一覧を開くと消える）。確認の途中でそのテスト先を開くと、開いた側が続きから確かめる。どちらの種類も off のとき・git の追跡が切のときは件数を出さない
- 席を外している間（10 分操作が無い・画面がロック）は、自動の AI の確認（監視・hook）を始めない。順番を待っている分も始めず、開いていないテスト先の裏の確認も同じ。戻ったら古い順に続ける（溜まった取り込みは、いつもと同じにまとめる）。動いている確認は止めない。`changes track --away on` で、いない間も始める
- git の追跡を切ったテスト先では、取得・追いつき・変更の行・自動の AI の確認が全部止まる（人が押した取得・確認は動く）。設定はこの PC だけ。確認ごとのトークンは、echo がその確認で呼んだ AI の分（この記録を始める前の確認には無い）
- AI の観測は結果（期待どおり・期待と異なる・確認できなかった）で、判定（済・未）ではない

### git

```bash
gnosis-echo git status [--no-fetch]               # ブランチ・リモート・プロジェクトの中の変更・共有のブランチとの差
gnosis-echo git catch-up --json                   # 取得して早送りで追いつく（リポジトリ全体）{ ok, state | reason, overlaps, fetch }
gnosis-echo git branch echo/cleanup --create      # 今の位置から切って移る（既にあるブランチへの切り替えはしない）
gnosis-echo git show <sha> [file] --json          # コミットの中身 { sha, subject, files }（file を渡すとその差分 { hunks, added, removed }）
gnosis-echo git diff tests/login.yaml [--staged]  # 作業中の差分（unified diff。--json で { path, hunks, added, removed }[]）
gnosis-echo git stage tests/login.yaml            # unstage も同じ形。discard は --yes が要る（取り消せない）
gnosis-echo git undo                              # 直前のコミットを取り消す（変更はステージに戻る）
gnosis-echo git fetch / pull [--rebase] / sync    # 取得だけ / 取り込む（既定は早送りだけ）/ 取り込んでから push
gnosis-echo git stash ["メモ"] / stash pop          # 変更を退避する・戻す（未追跡のファイルも）
gnosis-echo git abort / continue                  # マージ・rebase・cherry-pick の途中をやめる / 衝突を直して続ける
gnosis-echo git commit --message "古い形の操作を消す"  # プロジェクトのフォルダ全部（paths… で絞れる）
gnosis-echo git push --json                       # { branch, pullRequestUrl }
gnosis-echo git pr --title "古い形の操作を消す" --body "- …" --json  # { branch, state, url, reason? }
gnosis-echo git issue --options --json            # 選べる { assignees, labels, milestones, types }
gnosis-echo git issue --repo https://github.com/o/r --json  # リモートの無いテスト先で、出す先を選んで覚える { repo }
gnosis-echo git issue --title "保存で 500" --assignee alice --label bug --json  # { state, url, number, reason?, dropped?, bodyCut? }
```

- アプリの会話の AI の git の道具と同じ（`packages/core/src/git-sync.ts` の `projectGitStatus` / `gitCommitProject` / `gitPushWithPr` / `gitOpenPullRequest`）
- パスはプロジェクトのフォルダからの相対で、**触るのはプロジェクトの中だけ**。モノレポのサービスのコードの変更や、
  先にステージしてあった他のファイルはコミットに入らない
- 既定のブランチ（main 等）には直接コミット・push しない（終了コード 1）。`branch --create` で先に切る
- `diff` から `continue` までは画面の git の欄と同じ処理（`gitDiffFile` / `gitStage` / `gitPull` / `gitStash` / `gitAbort` など）。パスはプロジェクトのフォルダからの相対（リポジトリの中なら `../` で外も指せる）
- `discard` `pull` `sync` `stash` `abort` `continue` はファイルを入れ替えるので、同じ作業フォルダのアプリがテストを流している・組み立てている間は断る（`catch-up` と同じ。`--json` は `{ ok: false, reason: "busy" }`）
- `status` は共有のブランチとの差も返す（`--json` の `catchUp`。`packages/core/src/git-catch-up.ts`）。比べる相手は追跡しているブランチ、無ければリモートの既定ブランチ。
  最後の取得が 5 分より前なら 15 秒まで取りに行く（`--no-fetch` と `CI` では行かない。遅れていても終了コードは変えない）。
  取得はフック・fsmonitor・サブモジュールを切り、認証は聞き返さない（SSH は BatchMode）。失敗は `fetchFailure.kind`（auth / network / not-found / timeout / no-remote / other）
- `behind` が 0 でなければ手元は古いテストを見ている。テストを書く・流す前に `catch-up` で追いつくか、人に聞く
- `catch-up` は早送りだけ。ほかの git コマンドと違い、**進むのはリポジトリ全体**（モノレポならサービスのコードも）。取得に失敗しても前に取得した版と比べて続ける（`--json` の `fetch.ok` が false、文では「前に取得した版と比べています」）。手元にもコミットがある（`diverged`）・マージの途中（`in-progress`）・ブランチに乗っていない（`detached`）・
- ファイルを入れ替える `catch-up` と `branch <名前>`（`--create` は対象外）は、同じ作業フォルダ（git のルート）のテスト先でアプリがテストを流している・確認項目を組み立てている間は断る（終了コード 1、`--json` は `reason: busy`）。アプリが動いていない・別のテスト先を開いているときは今までどおり
  手元の変更と重なる（`overlap`。取り込む側で増えるファイルが手元に既にあるときも）なら何もせず `ok: false` と理由・重なるファイル（終了コード 1）。重ならない変更はそのまま残る
- アプリでは、開いたときと 5 分ごとにアプリ本体が同じ守りで取得し、遅れていればタイトルバーに「↓N テスト +M」を出す。早送りできるときはアプリが自動で追いつく（テストの実行中・組み立て中は終わってから。重なるなどで早送りできなければ理由を出して何もしない）。認証で失敗したら「もう一度取得」まで自動の取得を休む
- `pr` は push してから既定のブランチに向けて PR（GitLab は MR）を作る。既にあればその URL（state: exists）
  - トークンはリモートと同じホストのものだけ使う（GitHub は `gh auth token`、GitLab は `glab` のログイン → git の credential helper → echo の「接続」に保存したトークン。「接続」のものは github.com・gitlab.com・`GNOSIS_ECHO_GITLAB_HOST` のホストにだけ送る）
  - トークンが無い・権限が無い・GitHub/GitLab 以外は作らずに state: manual・理由・PR/MR を作る画面の URL を返す（終了コード 1）

### mobile doctor / setup（Android のアプリを試せるか・Appium を入れる）

```bash
gnosis-echo mobile doctor [--json]
gnosis-echo mobile setup [--json]
```

`doctor` はこの PC で Android のアプリを試せるかを確かめる。見るのは PC の Node.js の版（Appium 3 が動く 20.19 以上・22.12 以上・24 以上）・
Android SDK（`ANDROID_HOME` → `ANDROID_SDK_ROOT` → Android Studio の既定の場所）・adb・エミュレータ・仮想の端末・つながっている端末。
**何も入れない**。足りないものは入れ方を出す。仮想の端末が無くても、つながっている端末があれば試せる。
試せなければ終了コード 1。Appium が入っているかも出す（無いだけなら試せない理由にしない）。

`setup` は Appium とその Android 用のドライバ（UiAutomator2）を、echo の置き場 `~/.gnosis-echo/appium` へ PC の npm で入れる
（版は固定。初回は数分・約 260MB。npm の install-scripts は流さない。`APPIUM_HOME` を分けるので、PC に入れた Appium とは混ざらない）。
入っていれば何もしない。スマホのテストを流すには先に入れておく（テストの実行ができたら、初めて試すときに echo が自動で入れる予定）。消してよい（`setup` で入れ直す）。
スマホアプリのテストそのものはまだ作っている途中（#1005）。

### secret

```bash
printf %s "パスワード" | gnosis-echo secret set EXAMPLE_PASSWORD --origin https://app.example.com --stdin
gnosis-echo secret allow EXAMPLE_PASSWORD https://admin.example.com   # 使えるページを足す（--replace で置き換え）
gnosis-echo secret check EXAMPLE_PASSWORD
gnosis-echo secret rm EXAMPLE_PASSWORD
gnosis-echo secret mv EXAMPLE_PASSWORD ADMIN_PASSWORD   # 名前を変える。値・使えるページを移し、テストの valueFrom も書き換える
gnosis-echo secret status
```

値は **OS キーチェーン**に入る（Windows 資格情報マネージャー / macOS キーチェーン /
Linux Secret Service）。キーチェーンが使えない環境（CI・コンテナ）では環境変数
**`GNOSIS_ECHO_SECRET_<名前>`**（例: `GNOSIS_ECHO_SECRET_EXAMPLE_PASSWORD`）にフォールバックする。
同名の環境変数は見ない — 受け取ったテスト資産に `valueFrom: AWS_SECRET_ACCESS_KEY` と
書かれていても、この PC の環境変数を外部サイトへ入力させないため。同じ理由で、
`GNOSIS_ECHO_` で始まる名前（接続トークン等、ツール自身の秘密）は `valueFrom` から参照できない。`--stdin` を推奨するのは、コマンド履歴とプロセス一覧に値が残らないため。

秘密は **使えるページ**（origin = スキーム・ホスト・ポート）にだけ入る。入力の直前に、要素が入っているフレームの
origin を確かめ、違えば入れずに失敗する（受け取ったテストや AI が書いた手で、罠のページや埋め込まれた別サイトに打たせないため）。
使えるページは値と同じ側に置く: キーチェーンの値は `--origin` / `allow`（アプリでは右タブ「テストの材料」）、
環境変数の値は **`GNOSIS_ECHO_ORIGINS_<名前>`**（カンマ区切り）。プロジェクトフォルダには置かない。
使えるページが決まっていない秘密はどこにも入らない。アプリの中のブラウザで打った値は、打ったページが自動で使えるページになる。
受信口（`project.yaml` の `inboxes`）のパスワード・トークンも同じで、送り先が使えるページに無ければ送らない。
Slack は `https://slack.com`、以前からある認証つきの Mailpit はその URL の origin、IMAP は `imap://<ホスト>:<ポート>`（ポートを省くと 993）を足す
（例: `gnosis-echo secret allow SLACK_TOKEN https://slack.com`）。受信口を保存しただけでは、画面・CLI・AI のどれでも送り先は足さない。

テスト側は値ではなく参照名を書く:

```yaml
- action: fill
  describe: パスワードを入力する
  role: textbox
  name: パスワード
  valueFrom: EXAMPLE_PASSWORD
```

**秘密が残らない範囲**（実測で確認済み）:

| 場所 | 値が残るか |
| --- | --- |
| テスト資産の YAML | 残らない（参照名だけ） |
| `steps.jsonl` / `result.json` | 残らない |
| `trace.zip` | 残らない（ブラウザを閉じた後、中の入力値・URL・通信から値を `[redacted]` に置き換えて書き直す。trace 本体の JSON は文字列の中だけを置き換える。画面の写し（画像）は書き換えない。4 文字未満の秘密を使った実行・読めない trace は残さない） |
| **スクリーンショット / 録画** | **写る**。パスワード欄はブラウザが伏字にするので読めないが、メールアドレス等の通常入力欄は見える |

### 環境ごとの値（`{{env.名前}}`）

同じテストを、環境変数を変えるだけで別の環境・別のデータに当てる。手の文字（goto の `path`・fill の `value`・セレクタ・確認の文字・タスクの文）のどこにでも書ける。

値は **環境変数 `GNOSIS_ECHO_ENV_<名前>` → `project.yaml` の `env.<名前>`** の順に読む。秘密ではない値だけを扱い、証拠にはそのまま残る（`result.json` の `values` にも入る）。

```yaml
# project.yaml（共有してよい既定値だけ）
env:
  CASE_ID: "1024"
```

```yaml
- action: goto
  describe: 案件の画面を開く
  path: /cases/{{env.CASE_ID}}
- action: expectText
  describe: 案件番号が出ている
  selector: h1
  contains: "案件 {{env.CASE_ID}}"
```

```yaml
# CI（GitHub Actions の例）
env:
  GNOSIS_ECHO_BASE_URL: https://staging.example.com
  GNOSIS_ECHO_ENV_CASE_ID: ${{ vars.STAGING_CASE_ID }}
  GNOSIS_ECHO_SECRET_EXAMPLE_PASSWORD: ${{ secrets.STAGING_PASSWORD }}
  GNOSIS_ECHO_ORIGINS_EXAMPLE_PASSWORD: https://staging.example.com
```

- 読む環境変数は `GNOSIS_ECHO_ENV_` の付いたものだけ（受け取ったテストに `{{env.GITHUB_TOKEN}}` と書かれていても、この PC の環境変数を外へ送らせないため）
- 秘密は `{{}}` では差し込まない。`{{secret.名前}}` と書くと `test check` で弾き、`valueFrom` へ案内する（URL・セレクタ・確認の文字に入れた値は、開いた先のページの転送や外部スクリプト、AI に送る文から外へ出うるため）
- 値が足りない（環境変数にも `env` にも無い）ときは、ブラウザを開く前に入れ先を出して止める（終了コード 2）
- `GNOSIS_ECHO_BASE_URL` はその 1 回の実行だけ `baseUrl` を替える（テストに `baseUrl` を書いたテストはテストの方が勝つ）

### schema

`gnosis-echo schema --test` でテスト（`tests/<id>.yaml`）の書き方、`--test --json` でその JSON Schema。

```bash
gnosis-echo schema [--json]
```

ステップ（テストの節に並べる手）の書き方リファレンス。`packages/core/src/schema.ts` の zod 定義が唯一の真実で、
この出力はその説明。定義を変えたら `packages/cli/src/help.ts` も直す。
`--json` を付けると、zod 定義から生成したステップの JSON Schema を出す。

### agent-context

```bash
gnosis-echo agent-context
```

LLM エージェント向けの要約を 1 つの JSON で出す。エージェントには最初にこれを読ませる。

| キー | 中身 |
| --- | --- |
| `commands` | コマンド名・使い方・`--json` 対応・プロジェクトが要るか |
| `exitCodes` | 終了コードの意味 |
| `testSchema` / `stepSchema` | テスト（`tests/<id>.yaml`）/ ステップの JSON Schema（zod 定義から生成） |
| `legacy` | 古い形（`cases/` の木・`test: true`）を書かないことの一文。古い形の JSON Schema は渡さない |
| `cautions` | テストの形からは読み取れず、走らせて初めて壊れること（同じアカウントはログインのセッションを共有する等） |
| `environment` | アプリ同梱で動いているか（`bundled`）、ランナー・同梱ブラウザの場所 |

コマンドを足したら `packages/cli/src/agent-context.ts` の `COMMANDS` にも足す。

## 試す対象（project.yaml の target）

```yaml
baseUrl: https://example.com/   # Web のサービス（target: {kind: web, baseUrl: ...} とも書ける）
```

```yaml
target:            # Electron のアプリ（ソースから起動する）
  kind: electron
  cwd: ../../apps/desktop   # プロジェクトからの相対。リポジトリの外は不可
  args: ['.']
```

- echo が書き戻すとき、Web は一番上の `baseUrl` の形にする（`target` を読めない古い版の仲間が開けなくなるため。読める版が行き渡ったら切り替える）
- `args` が `.` のときは `package.json` の `main` を確かめる。無ければ失敗、`src/` より古ければログで知らせる（ビルドは自動でしない）
- Electron では、起動のたびに userData と HOME を使い捨てにし、環境変数は OS とウィンドウの動作に要るものだけ渡す。つなぐのは最初に開いた本体の窓だけ（埋め込みのブラウザの中は操作しない）
- Electron の本体は対象のプロジェクトの `node_modules/electron` から探す（`npm install` のあと `npx electron --version` を一度実行して本体を入れておく。echo は対象のコードを勝手に動かさない。配布版の echo からも同じ）
- 開かせないサイトと計測の扱いは窓の通信だけに効く。アプリ本体（main プロセス）の通信と、つなぐ前の起動直後の通信は止められない
- アプリ本体の出力は文面を保存しない（秘密が混ざりうるため）。エラーの種類の名前・スタックの場所・終了の理由だけが、結果のフォルダの `app-<アカウント>.log` に残る
- Electron で使えるのは、テストの実行と、会話の AI に頼むテスト作り（AI がアプリを起動して本体の窓を読み、手を試してから保存する。窓は見えず、データは毎回まっさら）。ログイン・探検・記録・落ちたテストの AI の直しはブラウザ用。`baseUrl`・`browser`・`devices`・`accounts` は書けない
- `--inspect` を切った配布版にはつなげない（Playwright がそれでつなぐため）
- アプリの画面から実行するときは、起動内容（場所・cwd・args）が初めて・変わったときに確かめる。定期実行は人に聞けないので、確かめていなければ走らせない。CLI は確かめない

## 計測・広告の送信

echo のアクセス（アプリの中のブラウザ・テストの実行・探検など全部）は、対象サービスのアクセス解析や
広告の学習に入らないように、**計測・広告の送信を落とす**（既定）。タグの本体（`gtm.js`・`fbevents.js` 等）は
読み込むのでページの動きは本番と同じで、送信（GA の `/g/collect`、Meta の `/tr` など）だけが届かない。
落とした送信は、アプリの右タブ「通信」に「止めた」と送り先の名前で出る。

止める送り先: Google アナリティクス（サーバー側 GTM の `/g/collect?tid=G-…` も）・Google 広告・Meta・
Yahoo! 広告・TikTok・X・LINE・Microsoft 広告・Microsoft Clarity・Hotjar。

扱いは 3 つから選ぶ。

| 扱い | 値 | 送信 |
|---|---|---|
| 止める（既定） | `block` | 計測・広告の送信を落とす |
| GA に印を付けて送る | `mark` | 全部送る。GA4 の送信（`/g/collect`）には内部トラフィックの印 `tt=internal` を足す（gtag の `traffic_type: 'internal'` と同じ。サイトが自分で `tt` を付けていれば触らない）。通信タブに「GA に印」と出る |
| 送る | `send` | 本物と同じに送る |

`mark` のアクセスは、GA4 の 管理 → データの収集と修正 → データフィルタ の「内部トラフィック」
（`traffic_type` = `internal`）で扱える（IP で決める内部トラフィックの定義は要らない）。
フィルタを「テスト」にすると比較の「テストデータのフィルタ名」で echo の分だけ見られ、「有効」にすると集計から除ける。
広告の送信には印が無いので、`mark` でも広告側には普通のアクセスとして届く。

ユーザー設定（この PC）を基本にして、プロジェクトで上書きできる。

- ユーザー設定: 設定の「ブラウザ」→「計測・広告の送信」。既定は止める。CLI 単体では環境変数 `GNOSIS_ECHO_TRACKERS`（`mark` / `send`）
- プロジェクト: 設定の「対象サービス」→「計測・広告の送信」（ユーザー設定に従う / 止める / GA に印を付けて送る / 送る）、または `project.yaml`

```yaml
# project.yaml
trackers:
  mode: send             # block / mark / send。書かなければユーザー設定に従う。広告やタグの発火を確かめたいプロジェクトは send
  hosts:                 # 止める送り先を足す（ホストか、ホスト＋パスの頭）
    - ma.example.com
    - app.example.com/track
```

### IP 制限のあるテスト先（VPN・踏み台の接続）

接続は 2 種類で、取り込む中身で見分ける（`{` で始まれば JSON）。どちらも OS の VPN・プロキシには触らない（#1141）。

- WireGuard: お客さんの設定ファイル（`.conf`）。echo の中だけで VPN を張り、`AllowedIPs` の宛先をその中へ通す
- コマンドで開く中継: JSON。echo-net が `command`（argv。シェルは書いたときだけ）を起動し、`{port}` に入れた 127.0.0.1 のポートに
  コマンドが開く SOCKS5 を上流にする。名前は相手側で引く（socks5h）。上流が切れたら 502 で、直接つなぐことには切り替えない
  （SOCKS につながらなければ 1 回だけ起動し直す）。`direct` のホストだけ、CONNECT の 443 番を PC から直接つなぐ（完全一致）。
  内部の IP（loopback・link-local・private・0.0.0.0/8・100.64.0.0/10）と、点の無い名前・`*.localhost`・`*.internal`・`*.local` は上流へ送る前に断る。
  コマンドが `readyTimeoutSeconds`（既定 60）秒で SOCKS を開かない・先に終わったら、標準エラーの末尾を付けて失敗にする。
  コマンドが標準エラーに途中経過を出したときは、`readyTimeoutSeconds` を過ぎても、最後の出力から 90 秒（起動から最長 180 秒）は待つ（認証のやり直しを途中で止めないため）。
  中継口が終わるときはコマンドをプロセスグループごと止める

```json
{"kind":"command","command":["ssh","-N","-D","127.0.0.1:{port}","-o","ExitOnForwardFailure=yes","bastion.example.com"],"direct":["identitytoolkit.googleapis.com"],"readyTimeoutSeconds":60}
```

中身はこの PC の echo の置き場（`net/`）にログイン状態と同じ鍵で暗号化して置き、`project.yaml` には名前だけを書く。
一覧・画面・記録に出すのは要約だけ（WireGuard は相手の入口と宛先、コマンドは実行ファイルの名前と `direct`。鍵・コマンドの全文は出さない。コマンドが失敗したときは標準エラーの末尾が理由に入る）。

```bash
gnosis-echo net add customer-vpn --file ./wg0.conf   # 取り込む（同じ名前は置き換え）
gnosis-echo net add bastion --file ./bastion.json    # コマンドで開く中継を取り込む
gnosis-echo net check [customer-vpn] [--json]       # つながるか（WireGuard は相手との握手、コマンドは SOCKS につながるか。名前を省くと project.yaml の net）。だめなら終了コード 1
gnosis-echo net list [--json]                       # 一覧（鍵・コマンドの全文は出さない）
gnosis-echo net rm customer-vpn                     # 外す（動いている中継口とコマンドも止める）
```

```yaml
# project.yaml
net: customer-vpn   # タブ・実行・起動の確認がこの接続を通る。無い・つながらないなら run はテストを始めずに終了コード 2
```

中継口は同梱の echo-net（`packages/net`）が 127.0.0.1 に開く合言葉つきの HTTP プロキシで、接続ごとに PC で 1 本をアプリと CLI が使い回す（通信が無いまま 15 分で終わる）。
ランナーには `GNOSIS_ECHO_NET_PROXY` で渡す。echo-net の場所は `GNOSIS_ECHO_NET_BIN` で明示できる。

### サイト側で echo のアクセスを見分ける

送信を落とすかどうかとは別に、echo は常に次の 3 つで名乗る。

| 印 | 値 | 使いどころ |
|---|---|---|
| UA の末尾 | `gnosis-echo/<版>` | GTM の変数（JavaScript 変数 `navigator.userAgent`）・アクセスログ |
| ヘッダー | `X-Gnosis-Echo: 1`（画面の移動の要求だけ） | サーバー側の計測・アクセスログ |
| ページの変数 | `window.__gnosisEcho === true`（ページのスクリプトより先に入る） | GTM のトリガーの例外 |

GTM で除外する例: 変数「JavaScript 変数」で `__gnosisEcho` を作り、各タグのトリガーに
「例外: `__gnosisEcho` 等しい `true`」を付ける。

echo のブラウザの UA は、末尾の名乗りのほかは Chrome と同じ形にする（Electron の既定の UA から `Electron/<版>` と
アプリ名の語を外す）。`Electron/` を見て古い画面を出すサイトがあるため（Google のログインは簡易版の画面になる）。

## 開発ボード

チームの開発ボードが Web のページとしてあるなら、`project.yaml` の `boards` に名前と URL を書く。アプリの「タスク」の見出しの横に並び、押すと echo のブラウザのタブで開く。

```yaml
# project.yaml
boards:
  - name: 開発
    url: https://board.example.com/dev
```

- `url` は https だけ。ほかの URL を書くと `project.yaml` を読むときにエラーになる
- 押したときだけ開く（自動では開かない）。ふつうのサイトとして開くので、ログインはほかのタブと同じ保存済みのものを使う

## 共通オプション

| オプション | 説明 |
| --- | --- |
| `--project <dir>` | 対象プロジェクト。省略時はカレントから上に `project.yaml` を探す |
| `--json` | 機械可読な出力 |
| `--help` | ヘルプ |

## アプリ無しで回す（echo の鍵）

expectAi・タスクの節は AI に判断を頼み、テストの秘密（`valueFrom`）は OS のキーチェーンから読む。CI のようにアプリもキーチェーンも無いところでは、**echo の鍵**を環境変数 `GNOSIS_ECHO_KEY` に入れれば、CLI がそのテスト先の AI の接続とテストの秘密を使って回す。

1. アプリで echo にサインインし、使うテスト先を開く
2. 設定 → アカウント の「CI の鍵を作る」で、入れる AI の接続とテストの秘密を選んで「作る」。出た鍵（`gek2.` で始まる 1 本）を写す。鍵はこのときだけ表示される
3. CI の Secrets に入れて渡す

```yaml
# GitHub Actions の例
env:
  GNOSIS_ECHO_KEY: ${{ secrets.GNOSIS_ECHO_KEY }}
  # 鍵に AI の接続が複数入っているときは、名前か id で選ぶ（無ければ最初のもの）
  # GNOSIS_ECHO_AI_CONNECTION: Claude
```

- 鍵は**テスト先 1 つ分**。アプリは鍵ごとに「箱」を作り、選んだものだけを、その箱だけの鍵で暗号化してサーバーに置く。サーバーは中身を読めず、鍵で読めるのはその箱だけ（共有のほかの秘密・ほかの鍵の箱は、暗号文も取れない）
- 別のテスト先で使うと止める（ほかのテスト先の秘密を混ぜない）
- 箱の中身は、鍵を作ったアプリが同期のたびに置き直す（AI のキーやテストの秘密を変えても、CI が古いままにならない）。鍵を作ったアプリが無くなったら、ほかの端末で鍵を外して作り直す
- テストの秘密は、使えるページの縛りも一緒に入る。人が同じ名前の `GNOSIS_ECHO_SECRET_<名前>` を入れていれば、そちらが勝つ
- 鍵が無ければ今までどおりアプリに頼む（`--ai claude|codex` を付ければタスクの節はその CLI に頼む）。鍵があって使えない（形が違う・外された・別のテスト先）ときは、何が足りないかを出して止める
- 鍵が漏れたら、アプリの 設定 → アカウント でその鍵を「外す」。その時点でサーバーから読めなくなる（箱とトークンが消える）。すでに CI が読んだ秘密は戻らないので、必要なら中身の秘密（パスワード・AI のキー）を替える
- ChatGPT プランの接続はその端末のログインを指すので、鍵に入れられない（CI では API キーの接続を使う）
- 保存したログイン・認証アプリの鍵は、まだ鍵に入れられない（CI でのログインの口ができたら足す）

## 環境変数

| 変数 | 用途 |
| --- | --- |
| `PLAYWRIGHT_BROWSERS_PATH` | ブラウザの場所。アプリ同梱のランチャーは未設定なら `<アプリ>/Resources/ms-playwright` を入れる |
| `GNOSIS_ECHO_RUNNER` | ランナー実体のパスを明示する（配置を変えた環境用） |
| `GNOSIS_ECHO_BUNDLED` | アプリ同梱のランチャーが `1` を入れる（`agent-context` の `environment.bundled`） |
| `GNOSIS_ECHO_SECRET_<名前>` | キーチェーンが使えない環境で `valueFrom: <名前>` の値を渡す |
| `GNOSIS_ECHO_ORIGINS_<名前>` | 上の値を入れてよいページ（カンマ区切りの URL / origin）。無ければどこにも入らない |
| `GNOSIS_ECHO_ENV_<名前>` | テストの `{{env.名前}}` の値（`project.yaml` の `env` より優先） |
| `GNOSIS_ECHO_BASE_URL` | その 1 回の実行だけ対象の URL（`baseUrl`）を替える。Web のテスト先だけ |
| `GNOSIS_ECHO_KEY` | echo の鍵（アプリの 設定 → アカウント の「CI の鍵を作る」）。あれば、そのテスト先の AI の接続とテストの秘密で回す |
| `GNOSIS_ECHO_AI_CONNECTION` | 上の鍵で使う AI の接続の名前か id（無ければ鍵の最初の接続） |
| `GNOSIS_ECHO_USER_DATA` | アプリの設定領域（userData）の場所を明示する。実行記録の DB（`records.sqlite`）と「あなたの名前」（`identity.json`）をアプリと共有するために使う。未設定なら OS ごとの既定の場所 |
| `GNOSIS_ECHO_EDITION` | 使うデータと鍵の版。`release` = 配布版 / `dev` = 開発版（`gnosis-echo-dev`）。アプリと同梱の CLI は自分の版に決まる。リポジトリの CLI は、未設定なら開発版のデータがある PC では開発版、無ければ配布版 |
| `GNOSIS_ECHO_RUNS_QUOTA_MB` | 実行記録（`runs/`）の保存上限（MB、プロジェクトごと）。実行が終わるたびに超えたぶんを古いランから消す。未設定ならアプリの「設定 → 保存容量」の値（それも無ければ 200）、`0` で消さない |
| `GNOSIS_ECHO_TRACKERS` | `send` で計測・広告の送信を止めない・`mark` で送って GA に内部トラフィックの印を付ける（project.yaml の `trackers.mode` が無いとき）。未設定は止める。アプリは「設定 → ブラウザ」の値を渡す |
| `GNOSIS_ECHO_NET_BIN` | echo-net（IP 制限のあるテスト先への VPN の中継口）の場所を明示する。未設定なら配布物の `net/` か、ソースのビルド（`packages/net/bin`） |
| `GNOSIS_ECHO_GITLAB_HOST` | 自前ホストの GitLab のホスト名（例: `gitlab.example.co.jp`）。保存した GitLab トークンは `gitlab.com` とここに書いたホストにだけ送られる |

## 失敗したテストの調べ方

失敗ステップの直前まで再生して、その画面に実在する role と name を取る:

```bash
node packages/runner/dist/index.js --workspace <プロジェクト> --snapshot --case <id> --until <n>
```

`--until n` は「先頭 n ステップを再生した状態」。失敗が index=1 なら `--until 1`。
