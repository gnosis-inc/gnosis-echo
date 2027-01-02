# 開発ガイド

[← echo の README](../README.md)

開発環境、実装仕様、配布手順の詳細です。コマンドはリポジトリのルートで実行します。

## 動かす

### 開発時

```bash
npm install
npm run build
npm run dev -w @gnosis-echo/desktop
```

`npm run setup` で `npm install` と `npm run build` に加えて Playwright のブラウザ本体（約300MB）も入ります。
同梱の echo-net（`packages/net`。IP 制限のあるテスト先へ、echo の中だけで張る WireGuard の中継口）は Go で作ります（1.21 以降なら `packages/net/go.mod` の toolchain の版を自動で取ってくる）。
Go が無ければ `npm run build` は echo-net を飛ばして続け（その版では VPN の接続が使えない）、テスト（`npm test -w @gnosis-echo/net` = `go test`）も飛ばします。CI（`CI=true`）と配布物（`npm run bundle -w @gnosis-echo/net`。mac・Windows・Linux 向けを全部作る）は Go が無ければ失敗します。
開発起動（`npm run dev`）の保存先（userData）は、チェックアウト（worktree）ごとに別（`@gnosis-echo/` の `desktop-dev-<8 桁>`）。新しい worktree で起こしたアプリには、手元の配布版のテスト先・記録・ログインは見えない。従来の共有の場所を使うときは `GNOSIS_ECHO_USER_DATA="$HOME/Library/Application Support/@gnosis-echo/desktop" npm run dev`（CLI も同じ変数で同じ場所を指せる）、別の場所なら `--user-data-dir`。

ブラウザ本体は開発起動（`npm run dev`）のたびにアプリが確かめ、無ければ自分でダウンロードする
（進み具合は端末に出る。終わるまでは試し走り・記録・実行が「ブラウザを準備しています」で止まる）。
手で入れるなら `npx playwright install chromium`。

依存パッケージの方針（サプライチェーン対策。npm 11.10+ / 12 で効く）:

- `.npmrc` の `min-release-age=3` で、公開から 3 日未満のバージョンは解決しない。急ぎの修正を入れるときだけ `--min-release-age=0` を付ける。
- 依存の install スクリプトは `package.json` の `allowScripts` で許可したもの（electron・esbuild）だけ動く。新しく必要になったら `npm approve-scripts <pkg>` で中身を確認してから追加する。
- CI（`.github/workflows/supply-chain.yml`）で lockfile・レジストリ署名・`npm audit` を検査し、Dependabot（`.github/dependabot.yml`）が 3 日のクールダウン付きで更新 PR を出す。

秘密情報（API キー・トークン）の混入防止:

- コミット前に [gitleaks](https://github.com/gitleaks/gitleaks) がステージした差分を検査する（`.githooks/pre-commit`）。`npm install` で有効になる（`prepare` が `core.hooksPath` を `.githooks` に向ける）。gitleaks 本体は各自で入れる（macOS: `brew install gitleaks`）。入っていないとコミットが止まる。
- CI（`.github/workflows/secrets.yml`）でも全履歴を検査する。フックを素通りした分（`--no-verify` など）はここで落ちる。
- 誤検知は `.gitleaks.toml` の説明どおり、行末の `gitleaks:allow` か allowlist で狭く許可する。

PR を出す前の検査:

- `npm run ci` で、CI（`.github/workflows/ci.yml`）と同じビルド・型・テストを手元で回す。origin/main から変わったファイル（未コミット・新しいファイルを含む）で範囲（core / protocol / runner / cli / desktop / site）を決め、依存する側も走らせる。判定できないとき（知らない場所・依存や CI の定義の変更）は全部。中身は `scripts/ci.mjs`。
- main の見張り（`.github/workflows/main-guard.yml`、中身は `scripts/main-guard.mjs`）: Ruleset が効くまではマージボタンが CI の赤を通すので、main への push の CI が終わるたびに、赤い・動かなかった（課金の停止などでジョブが始まらない）なら「main の CI が赤い」Issue（ラベル main-red）を 1 つだけ開いて追記し、緑に戻れば閉じる。入った PR の最後の版で `result` が成功していなければ、その PR に知らせて merged-red のラベルを付ける。止めはしない。main-red の Issue が開いている間は、main を先に直す
- 範囲を指定するなら `npm run ci -- --areas desktop`、全部なら `npm run ci -- --all`。
- GitHub CI は同じ OS の中も `repo`（共通の検査と残りのワークスペース、LP の dogfood）・`runner`・`desktop` の 3 ジョブに分け、別のマシンで同時に回す。`repo` は変更範囲がある限り必ず回り、全範囲では npm が見つけた新しいワークスペースも受け持つ。隔離したテストの別回しはそのワークスペースのジョブだけ。必須チェックは引き続き全ジョブを集計する `result`。
  - #952 の調査: [分割前の全範囲 CI](https://github.com/gnosis-inc/gnosis-echo/actions/runs/43644652500) は Linux 17 分 37 秒・Windows 20 分 20 秒。Linux の内訳は画面確認 4 分 17 秒、runner 6 分 16 秒、desktop のテスト約 3 分で、それらとほかのワークスペースを順に回していた。依存の取得・ビルドより、この直列実行が主な待ち時間だった。
  - 直近 100 件で約 173 分と出る [11/9 の実行](https://github.com/gnosis-inc/gnosis-echo/actions/runs/42558854682) は `run_attempt=2`。最初は 03:54 UTC に plan が失敗し、06:33 UTC の再実行から 06:47 UTC の終了までは約 13 分。最初の開始から再実行までの待ちも含むため、所要時間を比べるときは各 attempt・ジョブの開始と終了で比べる。
  - **Windows は PR では既定で回さない**（#1057。11 月は PR の push ごとの Windows が Windows 分の 8 割・約 1.2 万分だった）。Windows 用の分岐（`win32`）のあるファイル（`scripts/` も含む）と `ci.yml` を触った PR は自動で回す。それ以外で Windows でだけ壊れうる変更（パス・改行・子プロセス・秘密の保存先・セッションや同期の状態ファイル・ソースから更新・インストーラ）なら、PR にラベル `ci:windows` を付けてから push する（付けただけでは CI は起きず、Re-run も前のラベルのままなので回らない）。すぐ回すなら `gh workflow run CI --ref <ブランチ>`（手動実行は全範囲・Windows も回る）。main への push も同じ判定（#1221。ラベルは無いので、`win32` の辺りか `ci.yml` を触ったときだけ）で、落ちれば main-red の Issue で知らせる。main が Windows で赤いまま関係の無い push が続くと Windows は回らないので、直したら `gh workflow run CI --ref main` で確かめる（main での手動実行も main-red に数えるので、全部緑なら閉じる）。判定は `scripts/ci.mjs` の `windowsGate`
  - **Linux・Windows は社内の PC（セルフホストランナー）で回す**（#1221）。plan が組織のランナー一覧を読み、`self-hosted`・OS（`linux` / `windows`）・`gnosis` のランナーが 1 台でも online ならそちら、全部止まっていれば GitHub のマシン（`ubuntu-latest` / `windows-latest`）に振る。一覧を読むトークンは secret `ECHO_RUNNER_READ_TOKEN`（無ければ GitHub のマシン）。fork の PR は社内の PC で回さない。どこで回ったかは plan の要約に出る。PC の登録は `.github/self-hosted-runner/README.md`。判定は `scripts/ci.mjs` の `placeRunners`。Screens も同じ振り分けを使い、Linux の Docker は 1 台・同時 1 ジョブで回す（#1430）。社内の PC で落ちた行は、同じ CI の中で GitHub のマシンでやり直してそちらの結果を採る（#1390。`retry-plan` → `retry`、行は `retryMatrix`）。やり直しで通ったら `result` に warning が出るので、続くなら PC の調子を見る
  - Trivy・Supply chain・Secrets も CI と同じく、同じ PR に新しい push が来たら前の実行を止める（main の push は止めない）
  - 手元の `npm run ci` は同じ検査を順に回す（ポート・ビルド出力を共有するため、同じ作業フォルダでは並列にしない）。CI の 1 ジョブだけ再現するなら `npm run ci -- --all --group runner` など。
- 自動でアプリを起動するとき（測定・エージェントの確認）は、起動引数 `--background-window` を付ける。ウィンドウは透明で触れず、Dock にも出ない（開発起動だけで効く）。キー入力の行き先にもならない。mac は OS 側でアプリが一瞬前に来ることがあるので、すぐ隠して元のアプリへ返す。`scripts/perf.mjs` と `echo-test/desktop` は付けてある。
- 性能の約束: `node scripts/perf.mjs`（`npm run ci` の desktop の範囲でも回る）で、本物のアプリ（`apps/desktop/out/` の開発起動。配布版の値ではない）を使い捨ての userData と HOME で 3 回起動し、最初の画面が描かれるまで・起動から描かれて 3 秒後までに main プロセスが固まった一番長い時間（`GNOSIS_ECHO_PERF=1` のときだけ動く `app/perf-probe.ts` が一番最初から見張る）・メモリ（全プロセス）・CLI の起動を測って、真ん中の値（一番悪い値も並べる）を `scripts/perf-budget.json` の予算と比べる。今は止めずに知らせるだけ（`mode: advisory`）。測れなかった値も知らせる。
  - HOME も分けるので、測っている間に手元の CLI・AI の操作が測定用のアプリへ流れない。使い捨ての userData が効いていなければ止める
  - 画面の無い Linux では `xvfb-run` の中で回す（CI は desktop の範囲で Electron 本体と xvfb を入れる）。Windows では測らない（開発起動が gnosis-echo:// の登録を書き換えるため）
  - ウィンドウが出る前と後のどちらに 2 秒の同期処理を入れても「詰まり」が予算を超えて知らせることを確かめてある（#193 のような詰まりを捕まえるため）
  - 初回起動（空の userData）の値なので、データが溜まった人の起動・タブを触る場面はまだ測っていない
- 画面から呼べる関数（`apps/desktop/src/preload/index.ts` の `api`）を足す・消すときは、`scripts/surface-parity.json` の行も同じ PR で直す。1 行に、同じことができる CLI のコマンド（`"cli": "browser tabs"`。ヘルプに書いてあるもの）・会話の AI の道具（`"ai": "browser_read"`）、画面だけのものなら `"screen": "理由"`、まだどちらでもできなければ `{}`（抜け）を書く。`npm run ci` が `node scripts/surface-parity.mjs check` で表と今のコードを突き合わせ、表に無い関数・無いコマンドや道具を書いた行があれば止める（抜けがあっても止めない）。抜けの一覧は `node scripts/surface-parity.mjs report`
- 会話の AI は道具 `echo` で CLI をそのまま使う。CLI のコマンドを足したら、AI に使わせるかを `apps/desktop/src/main/chat/echo-cli-policy.json` に書く（`allow` = 使える・`confirm` = `allow` のうち消すと戻せない手で、人が確認の窓で許してから走る・`read` = `allow` のうち何も変えない手で、テストや AI の確認が動いている間の会話でも使える・`human` = 人が確かめる手・`tool` = 専用の道具がある・`outside` = 端末や CI から使うもの）。同意・秘密の登録・この PC の好きなファイルを読み書きする手・コマンドを走らせる手は `allow` に入れない。表に書いた CLI がここに無ければ `surface-parity.mjs check` が止める
- CLI にも専用の道具にも無い画面の機能は、会話の AI が道具 `echo_screen` で画面と同じ関数を呼ぶ。`apps/desktop/src/main/chat/echo-screen-policy.json` に 1 行足し、`do`（そのまま）・`ask`（人が確認の窓で許してから。同意・秘密・支払い・外への書き込み・この PC のファイルやコマンド・戻せない手は必ずこれ）・`other`（呼べない。`use` に代わり）を選ぶ。秘密の引数は `secret`（何番目か）、結果を AI に返さないものは `hide`、返事の途中ではできないものは `after`。`args` は preload の書き方と同じにする（ずれると check が止める）
- 落ちたり通ったりするテスト（フレーキー）は、リトライで隠さずに期限つきで隔離する。`node scripts/flaky.mjs hunt <テストのファイル> [--times 10]` で何度も回して確かめ、`scripts/flaky.json` に `name`（テスト名そのまま）・`file`（packages/ か apps/ の下）・`since`（足した日）・`until`（since から 30 日以内）・`why`・`issue`（直す Issue）を足す。`npm run ci` は期限内のものを外して回し（止めない）、範囲内のものだけ別に回して、落ちた理由と件数を最後の要約に出す。期限の 7 日前から知らせ、過ぎるとまた止める（直してから一覧から外す）。一覧は `node scripts/flaky.mjs list`。
- main の CI（push）が落ちると、ラベル `main-red` の Issue 1 本に落ちたテストの名前と入った PR が書かれ、同じ範囲・同じ OS で緑になると自動で閉じる（`scripts/main-red.mjs`）。PR の CI（と手元の `npm run ci`。`gh` があれば）は落ちたとき、最後の要約で「落ちたテスト」と「今の main でも落ちているテスト」を分けて出す。後者は main を先に直す。どちらも知らせるだけで止めない（#916）。
  - 名前の一致で外すので、別のファイルに同じ名前のテストがあれば一緒に外れる（名前は重ならないように）
  - 自分の変更で落ち始めたテスト・毎回落ちるテスト（`hunt` が別に出す）は不安定ではなく壊れているので、隔離せず直す
  - 配布（`package.yml`）・LP（`site.yml`）・`scripts/` のテスト・dogfood には隔離は効かない（配布では止めるのが正しい）
- 手元（mac・日本時間）で通って CI（ubuntu / windows・UTC）でだけ落ちるテストの型（時刻・stderr の警告・改行とパス・git の名前・時間の下限）がある。テストを書くときに気をつける
- echo で echo を確かめる（dogfood）: `echo-test/site/` は LP（gnosis-echo.com）を対象にした echo のプロジェクト。`npm run ci -- --areas dogfood` で LP をビルドして 127.0.0.1:4321 で配り、CLI で全テストを当てる。同意と証拠は使い捨ての HOME に置くので、手元の userData は変わらない。テストは手で書かず `node packages/cli/dist/bin.js test add --file <yaml> --project echo-test/site` で足す。LP・CLI・ランナー・core を触ると CI でも回る。
  - `echo-test/desktop/` はアプリ本体（Electron。`apps/desktop` をソースから起動）を対象にした echo のプロジェクト。Electron のアプリを試す仕組みそのものの確かめも兼ねる。`npm run ci -- --areas desktop` でアプリをビルドしたあと、同じく使い捨ての HOME で CLI から全テストを当てる（落ちたら止める）。画面の無い Linux では `xvfb-run` の中で回す。Windows でも回す（echo が起動するアプリには `GNOSIS_ECHO_UNDER_TEST=1` が付き、試される echo は gnosis-echo:// を OS に登録しない。手元の echo のサインインの戻り先を奪わない）。テストは日本語の画面の名前で書いてあるので、`project.yaml` の起動の引数 `--lang=ja` で画面を日本語に決める（アプリは `--lang` を OS の言語より先に見る。英語の mac・CI の Linux でも日本語になる）。テストは `--project echo-test/desktop` で `test add` する。アプリ本体・ランナー・core を触ると CI でも回る
  - 手元の変更を見るテスト（`open-changes`）のために、回す前に使い捨てのテスト先（手元に変更のある git リポジトリ。`echo-test/desktop/fixture.mjs` が `.fixture/` に作る）を用意し、起動の引数 `--open-project=` で規約への同意のあとに開かせる（開発起動だけで効く。フォルダ選択はネイティブのダイアログでテストから触れないため）。`--window-menu` は、mac でも Windows / Linux と同じ ☰ のメニューを出す（開発起動だけで効く。どの OS でも同じ手で回すため）。このテスト先には試すテスト（`fixture-tests/hello.yaml`）と、それが当たる小さなサイト（`fixture-site.mjs`。127.0.0.1:4390。`scripts/ci.mjs` が回す間だけ立てる。同じ PC の別の実行（ほかのワークスペースの `npm run ci` など）が使っていたら、借りずに終わるまで待つ（`scripts/serve-own.mjs`。LP の 4321 も同じ）。本物のサービスには当てない）が入っていて、`run-result`（テストを流して結果と録画を見る）が使う。サイトには、ユーザー名・パスワードのあとに認証コード（6 桁の TOTP）を求めるログイン（`/login` → `/mfa` → `/home`）もあり、`auto-login`（一度ログインして鍵を登録すると、ログアウトしても保存したログインと認証アプリの鍵で自動で入り直す）が使う。試験のログインと鍵は本物のサービスのものではない。ログインと鍵を開発者の PC のキーチェーンへ書かないよう、起動の引数 `--memory-keyring`（開発起動だけで効く。キーチェーンの代わりにメモリを使う）を付けている
  - 作っている途中に手元で確かめるときは `npm run echo-test -- desktop`（または `site`）。要るビルドだけして、同じ使い捨ての HOME で回す。`--test <id>` / `--tag <名>` で選べる（省けば全部）。ビルドを済ませて回し直すなら `--no-build`。落ちたら使い捨ての HOME を消さずに残し、最後の行に `EVIDENCE_HOME=<場所>` を出す（証拠の `steps/` のスクショ・trace を見る。見終えたら消す）。Windows でも回る（試される echo は gnosis-echo:// を登録しない）
  - CI で echo-test が落ちたときは、使い捨ての HOME の証拠（`evidence` の画面写し・録画・trace・試したアプリのログ）を Artifacts の `echo-test-evidence-<OS>-<グループ>` に残す（7 日。`ECHO_CI_EVIDENCE` に写して上げる。`scripts/ci.mjs` の `saveEvidence`）。CI でだけ落ちたときは、まずこれを見る
- 画面: `npm run build -w @gnosis-echo/desktop` のあと `node apps/desktop/scripts/screens.mjs <フォルダ>` で、Electron を起動せずに renderer の場面を撮る（初回起動・ホームに加えて、テスト先を開いたブラウザと道具の窓のタブ 6 種・遷移図・テスト・アカウント・道具の窓と会話の窓を 300 / 420px に狭めた場面・1024px の窓。日本語と英語）。`window.echo` はモックで、場面ごとの返り値は `SCENES` にある（`run` が撮る前に押す操作、`side` が道具の窓と会話の窓の幅、`width` が窓の幅。押す場所は言語に依らない `data-tab` / `data-nav`）。ページのエラーが出たら失敗する（`npm run ci` の desktop の範囲でも回る）。PR では `.github/workflows/screens.yml` が main と見比べ、変わった画面の前・後・差分を Artifacts の screens に置く（`screens-diff.mjs`）。道具の窓や入力欄に部品を足したら、300 / 420 の場面が崩れていないかをここで見る。

### CLI（端末から / LLM から使う）

デスクトップアプリと同じテスト資産を、CLI で作成・実行・確認できる。
**LLM にテストを書かせて実行させる**ための入口でもある。

CLI はアプリに同梱されている。アプリの「設定 → コマンドライン」で
「コマンドラインツールをインストール」すると、端末で `gnosis-echo` が使える
（Node や `npx playwright install` は不要）。以下はリポジトリから使う場合。

```bash
npm run build                                   # core / runner / cli
node packages/cli/dist/bin.js --help            # 使い方
node packages/cli/dist/bin.js schema            # 書けるステップの一覧
node packages/cli/dist/bin.js agent-context     # LLM エージェント向けの要約（JSON）

# 対象サービス1つぶんのプロジェクトを作る
node packages/cli/dist/bin.js init ./projects/example --url https://example.com

# 遷移図（対象の画面と、画面でできる操作）はアプリの探検・AI・記録が作る。CLI からは見る・1 件だけ走らせる
node packages/cli/dist/bin.js model show --project ./projects/example
node packages/cli/dist/bin.js run --op <操作id> --json --project ./projects/example
# テスト（操作と確認を順序つきでつないだもの。節は use: <操作id>）を書いて実行（--json で機械可読な結果。書き方は schema --test）
node packages/cli/dist/bin.js test add --file test.yaml --project ./projects/example
node packages/cli/dist/bin.js run --all --json --project ./projects/example
```

終了コードは 0=全成功 / 1=失敗あり / 2=使い方の誤り。実行記録と録画・スクショ・trace は
アプリと同じ場所（アプリ設定領域の DB と `evidence/`）に残るので、あとからアプリでも開ける。

- リファレンス: [docs/cli.md](./cli.md)
- **LLM 向け手順書**: [docs/llm-guide.md](./llm-guide.md)

### 配布用パッケージ（macOS / Windows）

```bash
npm run stage:browsers -w @gnosis-echo/desktop   # 初回のみ。同梱用ブラウザを vendor/ に用意
npm run package -w @gnosis-echo/desktop          # 実行中のOS向けにビルド
```

開発中に自分の PC で使う版は、次の 1 回で作れます（依存・同梱ブラウザの用意まで含む）。
こうして作った版は、以後 **main の進みを自分で見つけて、アプリの中から更新できます**
（mac と Windows。[docs/release.md](./release.md) の「ソースから更新」）。

```bash
npm run package:local -w @gnosis-echo/desktop -- --seed-from /Applications/gnosis-echo.app
# → apps/desktop/release/mac-arm64/gnosis-echo.app（--seed-from は同梱ブラウザの引き継ぎ元。初回は省略可）
# Windows → apps\desktop\release\win-unpacked（フォルダごとリポジトリの外に移して gnosis-echo.exe を起動する）
```

#### 開発版と配布版を分ける

普段使う echo を **開発版**（`gnosis-echo-dev`。白黒のアイコン）として入れると、**配布版**（`gnosis-echo`）と並べて使え、
配布版のデータを何度でも空にして初回のインストールから確かめられる。2 つはアプリの ID・データ・保存した秘密・キーチェーンの鍵が別
（`packages/core/src/edition.ts`）。サインインの戻り（`gnosis-echo://`）は共通で、サインインを始めた方が受け取る。

最初の 1 回（mac）は、echo を終了してから `npm run edition -- switch`。今の echo のアプリとデータを開発版に引き継ぎ、配布版を空で入れ直して両方を開く。
途中で mac がキーチェーンの確認を 2 回出すので「許可」を押す。前のデータは消さずに残す。1 つずつ進めるときと、その後は次のとおり。

```bash
# switch と同じことを 1 つずつ。作る間は echo を開いたままでよい。写すときは両方の echo を終了しておく
npm run edition -- install dev        # この checkout から作って /Applications/gnosis-echo-dev.app に入れる
npm run edition -- copy-data          # 今の echo のデータを開発版へ写す（元は変えない。鍵の確認が 2 回出る）
npm run edition -- install release    # 配布中の正式版に入れ替える（--channel rc / dev、--from <.app> も）

# 初回の確認をするたびに
npm run edition -- reset release --open   # 空にして開く。前のデータは隣のフォルダに残る
npm run edition -- restore release        # 残したデータに戻す
npm run edition -- status                 # 両方の状態
```

- `copy-data` のあと、配布版を空にするまでは両方を同時に開かない。同じサインインと定期実行を 2 つのアプリが持つので、定期実行が 2 回走り、片方のサインアウトがもう片方にも効くことがある
- 前の版の形でキーチェーンに 1 件ずつ残っている秘密（一度も使っていないもの）は `copy-data` で写らず、`reset --full` でも消えない。残っていれば件数を知らせる
- `reset release --full` はキーチェーンの鍵と mac の許可（通知・Bluetooth など）も初回と同じにする。鍵は別の名前で残し、`restore` でデータと一緒に戻る（許可は次に使うときに mac が聞き直す）
- まだ出していない変更を配布版として確かめるときは、`npm run package:local -w @gnosis-echo/desktop -- --edition release` で作り、
  出てきた `.app` を `npm run edition -- install release --from <.app>` で入れる
- 開発版も「ソースから更新」で新しくなる（開発版のまま）。分けていない今までの版は、更新しても今までの名前とデータのまま
- `npm run dev` とリポジトリの CLI（`npm run cli`）は、開発版のデータがある PC ではその秘密とデータを使う。配布版の方を使うときは `GNOSIS_ECHO_EDITION=release`
- 端末の `gnosis-echo` がどちらを指すかは、使う方のアプリの設定 →「コマンドライン」で入れ直して決める
- Windows は `package:local ... --edition dev` で作れる（`npm run edition` は使えない）。データは `%APPDATA%\@gnosis-echo\desktop-dev`
- 毎晩の開発版（「受け取る版」→ 開発版（毎晩））は配布版の先の版で、ID もデータも配布版のもの。ここでいう開発版とは別

手元で配る版を作るなら `make` が早い（CI が止まっていても作れる。**Windows 版・Linux 版は mac からも作れる**）。
対象 OS 用の同梱ブラウザ（`vendor/ms-playwright-<対象>-<CPU>`）と keyring の `.node` の用意まで自分でやる。

```bash
make package-win           # release/ に インストーラ(.exe) と portable(.exe)。x64
make package-mac           # release/ に .dmg と .zip（mac でだけ）
make package-linux         # release/ に .AppImage。x64
make package-linux-arm64   # release/ に .AppImage。arm64（Apple Silicon の Docker でそのまま動かせる）
make package-all           # mac・Windows・Linux(x64)
```

Linux 版を mac で動かして確かめるなら arm64 版を Docker で（x64 はエミュレーションで node ごと落ちる）:

```bash
docker run --rm --platform linux/arm64 -v "$PWD/apps/desktop/release/linux-arm64-unpacked:/app" \
  mcr.microsoft.com/playwright:v<playwright の版>-noble \
  xvfb-run -a /app/gnosis-echo --no-sandbox --remote-debugging-port=9333
```

Linux 版の制限: スマホのパスキー（Bluetooth）は入っていない（noble の linux 用を同梱していない）。
AppImage は FUSE（Ubuntu 22.04 以降は `libfuse2`）が要る。秘密の保存は Secret Service（GNOME Keyring 等）を使う。

OS を明示する場合:

```bash
npm run package:mac   -w @gnosis-echo/desktop   # release/ に .dmg
npm run package:win   -w @gnosis-echo/desktop   # release/ に インストーラ(.exe) と portable(.exe)
npm run package:linux -w @gnosis-echo/desktop   # release/ に .AppImage（開発機での動作確認用）
```

> **ビルドは対象OS上で行う必要があります。** 同梱する Playwright のブラウザ
> （Chromium / headless shell / ffmpeg）は OS ごとに別物で、`playwright install` は
> 実行した OS 向けのものしか取得できません。したがって mac 上で Windows 版は作れません。
> 開発機が mac / WSL の場合は **GitHub Actions（`.github/workflows/package.yml`）**を
> 使ってください。Actions の画面から手動実行（対象OSを選択可）でき、`v*` タグを
> push したときにも走ります。成果物は artifact としてダウンロードできます。

**Windows 版の注意点**
- インストーラは **ユーザー配下にインストール**します（`nsis.perMachine: false`）。
  管理者権限が不要になり、かつ Windows のパス長制限(260文字)を避けられます
  （同梱ブラウザは `resources/ms-playwright/chromium-<rev>/chrome-win/...` と深いため、
  Program Files 配下だと上限に当たりやすい）
- **コード署名が無いビルド**（`ECHO_WIN_SIGN_*` 未設定。docs/release.md）では、初回起動時に SmartScreen の警告が出ます
  （「詳細情報」→「実行」で起動可）。配布時は利用者に伝えてください
- 配信版で自動更新できるのはインストーラ版だけです。portable 版は新しい版があるとダウンロードページを案内します。
  手元でビルドしたフォルダ形式（`win-unpacked`）の版は「ソースから更新」で main の進みに追従します
- 録画・スクショ・trace の保存先はアプリ設定領域（`userData/evidence/`。使用量は「設定 → 保存容量」に出ます）です。
  echo は Documents 等のユーザーのフォルダに自分から物を置きません

利用者のPCには Node も Playwright も不要です。ランナー（esbuild で1ファイル化）、
Playwright 本体、Chromium・ffmpeg をすべて `Resources/` に同梱し、実行時は
`PLAYWRIGHT_BROWSERS_PATH` で同梱ブラウザを指します（利用者環境では外部通信が
絞られている前提のため、初回ダウンロード方式は採らない）。
初回起動はウェルカム画面から始まります（サンプルの展開や、この PC のフォルダの走査はしません）。

**自動更新・署名・公証**は CI の変数・シークレットがあるときだけ有効になり、無ければ従来どおり
未署名・更新確認なしのビルドになります。配信先の設定、draft Release の作り方、手元での確認方法は
[docs/release.md](./release.md) を参照してください。

起動すると（ウェルカム画面でプロジェクトを開くと）主画面は **テスト**（操作と確認を順につないだもの）の一覧です。
1 行が 1 本のテストで、状態の丸印・確かめる機能（最後の結果で色が付く）・使うアカウント・最後の実行・「実行」「結果」が並び、
行を押すとその下に詳細（機能ごとの結果、直すところ、アカウントごとの帯に節を並べた図）が開き、節を押すとその手がスクショ付きの紙芝居で見えます。
**操作**（1 人のアカウントとして 1 つのことをやり切る手の列）は画面を持たず、**遷移図**の手として残ります。
遷移図は echo がテストを作るための裏の情報なので、アプリの画面には出しません（見るのは `model show`、操作 1 件だけの実行は `run --op <id>`、直すのは `model hand`）。
ライトテーマです。

1. **⏺ 記録で作成** はアプリの中のブラウザ（ブラウザモード）を開いて区切りを打つだけ。操作は全部裏の履歴に残り、
   遷移図には自動で反映される。終わったら枠の下の列の「テストに」（右の会話で AI に頼む。AI は `browser_history` で操作を読む）。
   別の記録モードは無い
2. 上部の **「＋ テストを作成」**（押すと「⏺ 記録で作成」「✨ AI と話して作る」の分岐が出る）で始める。
   「AI と話して作る」は右に **会話** のパネルを開く（下部バーの「会話」、⌘4 でも）。一度きりの
   生成ではなく、会話の中でテストを決めていく:
   資料（チェックリスト・仕様書・画面の写し）を落とすか一文で書く → AI が対象の画面を読み、
   **確認項目に分けたカード**（作る／保留と理由。チェックで入れ替え可）を返す → 分からないこと
   （いまの人は管理者か、どのファイルを使うか）は**質問のカード**で聞いてくる → 答えたり
   「#26 も作って」と言ったりすると計画を直す → 「N 件をまとめて作り始める」で**全項目を
   いちどに払い出す**。項目ごとに裏のブラウザで AI が**画面を見ながら 1〜数手ずつ操作**し（写しと
   押せる要素の一覧を見て、通った手だけがテストに積まれる。止まったらその手だけ直す）、確認の手まで
   積んだら**新しいブラウザで最初から通し再生**して、通ったものだけを保存する。作ったものは確認の後に
   「必ず実行」で消して、消えたことまで確かめる。同時に 3 件まで並べて進める（共有の設定を変える
   項目は「1 件ずつ」の印が付き、他が止まっている時だけ走る）。分からないことがあると、その項目だけが
   **会話に相談を出して**（AI の発言として並ぶ。選択肢は無い）返事を待ち、他の項目は止まらない。並べて進める項目は
   同じログインとデータを使うので、ほかと重なっていた項目が行き詰まったときは、相談の前に 1 回だけ、ほかが終わるのを
   待って 1 件だけで試し直す（仕様の判断・人にしかできないことは、待たずに相談する）。相談が来ると
   本文がその仕事のブラウザ（**開いたまま待っている**）に切り替わり、AI が気にしている要素に枠が付く。
   会話の入力欄の上に「返事: 〜」の札が出るので、そのまま文を書くか、**その場で操作して見せる**（その操作は
   人の手としてテストに入る）か、両方。「保留にする」は答えではなく、その項目をやめる操作（仕事の行の「やり直す」で、教えたことを引き継いで最初から組み立て直せる）。開いたまま待つのは
   5 件まで・30 分までで、それを超えた相談は相談したときの写しがカードに出て、返事をすると AI が開き直して
   続ける。アカウントのログインが無い・切れたときは相談ではなく、ログインの待ち（ブラウザの下の列）になる（同じアカウントを待つ項目が何件あっても 1 回）。
   作っている間に話しかけたことは、組み立てている途中の項目にも次の区切りで伝わる。仕事の行の「記録」で、
   AI が見たもの・呼んだ道具・返ったものを順に読める。
   1 件できるごとに一覧に増え、途中で止めても作れた分は残る。アプリを閉じても、次に開いた時に
   途中の項目は順番待ちから再開し、相談は答えを待ち続ける。
   AI が返事を考えている間も、項目を組み立てている間も、**別のテスト先に切り替えてよい**。返事と組み立ては
   始めたときのテスト先に対して裏で続き（席の上限 3 件は全部のテスト先で共通）、左端の帯のそのテスト先に
   「AI が作業中」の印が出る。裏に回したテスト先の AI は、見えているブラウザ（人のタブ）を読む・操作する・
   ログインを頼むことはせず、「そのテスト先を開いてから」と断る（`ChatController` の `thinking`、
   `JobRunner` の `homes`）。別のテスト先で別の会話を同時に考えさせられる。切り替え後に始まった裏の組み立ては、
   echo のタブを借りずにランナー自身のブラウザで動く。AI のタブがある裏のテスト先のブラウザは、裏に回す上限でも閉じない。
   テスト先を「閉じる」のは、AI が動いている間はこれまでどおりできない（裏のブラウザごと閉じるため）。
   読んだ画面がログイン画面なら作らずに先にログインを頼む（実行中の「対応待ち」と同じ「ブラウザ」で
   ログイン → 保存 → 続き）。ログインの手順そのものはテストにならない（ログインはアカウント
   機能が担う）。会話はプロジェクトごとにアプリ設定領域に残り、あとから続けられる。
   AI が見るのは開始画面だけではない。プロジェクトを開いた時（とログインを保存した直後）に
   裏のブラウザが対象を**探検**し、「画面」（URL ではなく、メニューやモーダルが開いた状態も
   別の画面）と「そこへ行く移動」を**遷移図**（`model/screens/`。プロジェクトと一緒に共有される）に
   書く（深さ 2・8 分まで。削除・送信・保存などの語を持つボタンと入力欄は触らない）。
   裏の作業なので、走っていても左の欄やお知らせには出さない（様子は CLI の `app status`、止めるのは `app cancel`）。
   決まった手順で押すだけで、AI は呼ばない。8 分・80 画面で自分で終わり、固まっても 9 分で終わる（それでも残れば
   アプリが落とす）。同時に走るのは 1 本だけで、「止める」は待っている自動の探検もやめる。
   計画と組み立てはこの遷移図を見るので、歯車の先のメニュー項目や名前の無いアイコンボタンにも
   手が届く（組み立ての AI は遷移図を引き、行き方どおりにその画面へ行ける）。組み立ての途中で
   見つけた遷移図に無い画面（何かを作った後にしか出ない画面など）は、来た手ごと遷移図に足される。
   遷移図が足りなければ、AI がその画面から先だけを探検させる。探検し直して通らなくなった移動は
   消さずに「古い」の印が付く。画面の写しとクッキー・localStorage・sessionStorage は開発用に手元
   （`_local/model/`。git に入れない）に持つ。
   遷移図を見る画面は無い。CLI の `model show` で見て、`app explore` で作り直す。
   人が直すときも CLI（`model screen`・`model connect`・`model move`・`model hand`）か、会話で AI に頼む。人が足した画面は、
   探検が同じパス・同じ種類の画面を見つけるとそこに重なる（題は人のまま、要素と見分けの素材は探検が埋める）。
   今ある操作（`cases/` の木）は ⌘K の「操作（cases/）を遷移図に移す」（CLI は `model import`）で
   遷移図の手になる（木を再生して前後の画面を当てる。再生できなかったものは開始画面からの操作として残る）。
   プロジェクトが対象の git リポジトリの中にあれば、そのリポジトリが**自動の参照**になる
   （「設定 → 参照」に「自動」として出る。宣言は要らない）。AI は計画の前にソースを読み取り専用で
   下調べし、画面の文言・aria-label・data-testid・メニューの中身を根拠にする。echo のフォルダ自身と
   .env は読まない
   AI が気づいたことや相談で人が教えたことは、遷移図の画面・手の `insights` に残る。
   画面の要素は役割と名前、名前の無い要素は selector で指す。共有の `model/screens/*.yaml` に保存され、
   画面を見るとき・手を使うときに AI へ渡る。危険操作の気づきは最初から渡し、AI が書いた許可は人が確かめるまで渡さない。
   CLI の `model show` で見て、`notes add --on <画面・手 id>`・`notes confirm`・`notes delete` で足す・確かめる・消す（会話で AI に頼んでもよい）。
   どの画面・手にも付かない全体の話は従来の note（`_local/notes/`、共有は `notes/`）に残す。
   古い note は自動では移さない。会話で「note を遷移図に移して」と頼むと、AI が付け先と重複を整理して移す。
   テナント選択など元に戻らない状態は、AI が手の `changes: [テナント選択]` に付ける。
   行き方は同じ状態を変える手を避けて探し、避けられず操作が二重になる場合は保存・実行前に理由を返す。
   戻し方は `model/resets.yaml`（AI は `state_reset`、CLI は `model reset`）に残す。その状態を変える手を使うテストは、
   ブラウザごとの最初にこの手を流して開始状態へ戻り、戻した先の画面から行き方を辿る（複数あればファイルの順、画面は最後の `to`）。
   何度流しても安全な手だけを残す。戻し方が無い状態は今までどおり前のテストの続きから始まる。
   画面の**目印**（`marks`、役割＋名前）は、テストの節が始まる前に居るはずの画面（遷移図の手の画面・節の `from`・前の節の行き先）を
   見分けるのに使う（#986）。書かなければ echo がその画面の手が触る要素と、同じパスの別の画面に無い要素から選ぶ。
   スマホだけ欄が閉じているように端末で作りが違うときは、手と目印に `devices` を付ける（無ければ全部の端末）。
3. 下部のステータスバーの **「▶ ぜんぶ実行」** で全テストが走り、録画・スクショ・trace が
   保存される。テストは既定で 1 件ずつ走る。並列はベータで、「設定 → 実行」で 1〜8 件に上げられる
   （同じアカウントのテストは保存した 1 つのログインを共有するので、テナント切り替えのようにセッションを書き換える対象では互いを壊す）。
   設定・権限・グループのような共有の状態を変えるテスト（AI と話して作ったときに印が付く。印が無くても、
   後片付けをするのに作るものの名前が固有でないテスト）は、ほかと重ならないよう 1 件だけで走る。
   2 段階認証の入力など人の手が要る場面は一度に 1 件ずつ前に出し、その間もほかのテストは走る。実行中は一覧の行に **実行中 / 対応待ち / 順番待ち / 成功 / 失敗 / 中止 / 未実行**
   の状態が出て、画面の隅の小窓（PiP）にブラウザの実況が映り、ペットの echo がいま何を
   しているかを言う（⤢ で拡大）。2段階認証コードなど人の手が要る「対応待ち」になると、
   小窓が琥珀色になって真下に入力欄が出る。アプリを見ていない時は OS 通知（対応待ちの発生と
   「ぜんぶ実行」の終了。押すとアプリが前に出て該当箇所へ）、Dock / タスクバーのアイコンには
   進捗バーと「対応待ちの件数」のバッジが出る。通知の ON/OFF は「設定 → 通知」。
   「中止」はいまのテストの録画・trace を閉じてから止まり、一覧では「中止」として残る。
   「設定 → 自動で確かめる」の定期実行で 毎日・平日・曜日・数時間ごと＋時刻 を選んで実行できる（画面は cron を見せず `lib/schedule-text.ts` で行き来、保存は cron。`run/scheduler.ts`。設定は userData の settings.json の
   `schedules` にプロジェクトの鍵ごと。開いているプロジェクトの分だけ、来た回を 1 回、実行中なら空くまで待つ。
   ログインは頼まず、awaitUser で止まるテストは待たずに失敗にし、記録の trigger は `schedule`）。サーバー実行の定期とは別物。
   閉じている・寝ている間は走らず、PC を起こす仕組みや常駐（ログイン項目・トレイ）は作らない（#554）。実行中は `powerSaveBlocker`（prevent-app-suspension）で眠らせず、
   走っているテストの全部が人の手待ちになったら外す（`RunController` の `keepAwake`）。最後の回に起きたこと
   （来ていた時刻・走らせた時刻・溜まっていた回数・待った・始められなかった理由・結果）は `Schedule.last` に持ち、
   行の 2 段目に出す（`lib/schedule-text.ts` の `describeOutcome`。決まった説明文は置かない）
   対象は **ぜんぶ / テストの id（`tests`） / タグ（`tags`）のどれか 1 つ**（`resolveTarget`。id とタグを両方は持たない。タグ指定は旧版が「ぜんぶ」と読まないよう settings.json の `tagSchedules` に保存する。
   タグの形と選び方は core の `test-tags.ts`（`normalizeTag`・`hasAllTags`。`app run --tag`・画面の「タグで実行」と同じ。複数なら全部持つテスト）。
   タグに合うテストが 0 件・全部保留なら走らせず、その回は消化して理由を `Schedule.last.error` に残す（黙って「ぜんぶ」や成功に化けさせない）。
   タグで選ぶ行は、人が画面で確かめて入れたテストの id を `known` に持ち、合っていても `known` に無いテストは **保留** として走らせない
   （git pull で来た・タグが付け替えられたテストが、人の目を通らずに保存したログインで走らないように。守るのは「入るテストが増えたこと」だけで、入れた id の中身の書き換えは止めない。中身は PR のレビューで見る）。
   `known` を足すのは、画面でタグを付け替えて保存したとき（並べた一覧のうちチェックしたものだけ。保存のときに数え直さない）と、行の「入れる」を押したときだけ。
   入/切・時刻だけの変更では触らない。CLI（`app schedule add --tag`）・制御口から足したものは全部保留から始まり、入れる口は制御口に無い（画面だけ）。「ぜんぶ」に保留は無い。
   対象（走るもの・保留）が使うのにログインを保存していないアカウントは、行に「ログイン」として並べる（`ScheduleView.login`）。定期実行は人にログインを頼まずそのテストを飛ばすので、入れるときにその場でログインしておける
4. 同じバーの **「アカウント」** を押すと、Zed の左ドックのように左からパネルが
   開く（普段は畳まれている）。テストの行から結果を開くと、録画を再生しながらステップを
   クリックして確認できる。結果画面の上にそのテストの過去の結果（日時・誰が・ブランチ）が並び、
   押すとその回に切り替わる
5. アプリで失敗すると、設定済みの AI がその時点のスクショ・読み取り・実行の定義から原因を判定する。
   ログイン画面、テストの組み立て・古さ、製品の不具合、環境に分け、根拠が足りなければ「判断できない」とする。
   テストの問題なら、手を置く画面や `changes` の修正案を結果画面に表示する。
   **「承認して遷移図に適用」** を押すまでは定義を変えず、適用後もその回は失敗として残す。
   提案後に手が編集されていたら適用を止める。AI が未設定・呼び出しに失敗した場合も実行結果と証拠は残り、結果画面から判定を頼み直せる。
   失敗した結果画面の **「✨ AIにテストを直させる」** では、依頼文（任意。「結果が出る前に
   押している。待ちを入れて」など）を添えて修理を頼める。作るときと同じやり方で、AI が止まった手の前までを
   再生した画面から、実行記録（各ステップのタイミング）とエラーを見ながら 1 手ずつ直し、新しいブラウザで
   最初から通った案だけを返す（相談が出たら会話で返事する）。旧/新を見比べてから適用（＋再実行）する

6. タイトルバー中央の **「テスト・操作・設定を探す」（⌘K / Ctrl+K）** で、テスト・まとまり・
   操作（ぜんぶ実行・記録で作成・パネル開閉など）・設定項目を 1 つの検索で呼び出せる。
   **⌘/** でショートカット一覧（定義は `apps/desktop/src/renderer/src/lib/shortcuts.ts` の 1 か所。
   ⌘F 一覧の検索欄 / ⌘⏎ 開いているテストを実行 / ⇧⌘⏎ ぜんぶ実行 / ⌘. 中止 / ⌘1〜5 パネル）。
   Windows では ⌘ が Ctrl になる。キーの変更はできない
7. 設定（⌘,）の左上に **検索欄** がある。「url」「アドレス」「テレメトリ」のような言いかえ語でも
   当たり、選ぶと該当タブへ移動してその行が光る

## 構成

```
packages/core       テスト資産のスキーマ(zod) / ワークスペース読み書き / イベント定義
packages/cli        CLI（人と LLM の入口）。プロジェクト作成・テスト追加・実行・結果表示
packages/runner     Playwright を動かす子プロセス。stdout に JSONL でイベントを流す
  src/driver.ts       対象種別の差し替え口
  src/drivers/web.ts  Webアプリ用（現在の唯一の実装）
apps/desktop        Electron。main が実行を指揮し、renderer(React) がレビュー画面
  src/renderer/src/lib/  ショートカット定義・設定検索などの純粋ロジック（npm test で node:test が走る）
apps/site           gnosis-echo.com（ダウンロード・使い方のサイト）
```

### 設計上の決めごと

**お金・本人の情報・重要な設定に触れるサイトは開かせない。**
金融機関・行政の手続き・パスワード管理・ドメイン登録業者の管理画面などは、echo-browser でもランナーでも開けません。一覧と管理の決まりは [開かせないサイト](blocked-sites.md)。

**受信ポートを一切開かない。**
ローカルHTTPサーバを立てず、Electron IPC と 子プロセスの stdio だけで通信します。
社内セキュリティでIPに穴あけできない環境（example-app）を前提にしているためです。
録画も独自プロトコルを使わず、バイト列をIPCで渡して描画側で Blob URL にしています。

**ランナーは常に別プロセス。**
ブラウザが固まってもUIが落ちません。起動には Electron 同梱の Node
(`ELECTRON_RUN_AS_NODE`) を使うので、利用者のPCに Node は不要です。

**更新・終了で echo を止めても、止まったものは次に開いたとき続きから。**
更新（配信版・ソースから更新）はいつでも再起動してよい（実行中でも断らない）。止まったものは、
変わるたびに書いておいた控えから、次にそのプロジェクトを開いたとき（起動直後は画面が読み込めてから）続きを始めます。

- アプリの中のブラウザ: セッション（アカウント×端末）・タブの URL・前に出ていたタブ、並べた B と入力の同期
  （`_local/browser/layout.json`、プロジェクトの場所ごと。`packages/core/src/browser-layout.ts`）。
  指定の無い「開く」（ブラウザモードに入った）でその並びに開き直す。人が「閉じる」をしたとき・対象の URL を替えたときは消す。
  ページに打ちかけの入力は残らない（ログイン状態はいつもどおりアカウントの保存ファイル）
- 会話の返事: AI が考えている最中に止まった会話（ファイルの `phase: thinking`）を、一言添えて考え直す（`ChatController.resumeInterrupted`）
- 組み立ての仕事: ターンの区切りごとに AI との履歴と下書きの区切り・値・誰として操作していたかを
  `jobs/<id>.trace/resume.json` に控え（`apps/desktop/src/main/jobs/job-resume.ts`）、席が取れたら
  ブラウザを開き直して下書きを再生し、同じ履歴の続きから AI を呼ぶ。止まっている間に答えた相談はそこで伝え直す。
  直す仕事はこれまでどおり止める（頼んだ結果の画面が待っている間だけ意味がある）
- 実行: 頼まれた中身（ぜんぶ・1 件・テスト・選んだテスト）と結果の決まったテストを設定（`pendingRun`）に控え、
  残りのテストを新しい実行として流す。止まったときに走っていたテストは最初から
- 手で始めた探検: 設定（`pendingExplore`）に控えて探検し直す（自動の探検は、記録が無ければ開いたときにまた走る）

ランナーは親（echo・CLI）がいなくなったら自分で終わる（`packages/runner/src/index.ts` の `watchParent`）。
親だけ終わるとブラウザごと取り残され、Windows では入れ替えも止めるため。

**新しいタブが開いたら、そちらを操作する。**
対象サービスが `window.open` や `target="_blank"` で新しいタブを開いたら、人と同じように
ランナーもそのタブへ移り、以降の操作・画面の写し・ログイン画面の見立てはそのタブで行います
（閉じられたら残っているタブへ戻る）。Playwright の page イベントはタブの初期化後に届いて
遅いので、ページ側で `window.open` と `_blank` のクリックを捕まえて先に知らせ、新しいタブが
読み込まれるまで次の手順を待たせます（`packages/runner/src/drivers/tabs.ts`）。
録画（video）は最初のタブのものです。trace と各手順のスクショは移った先のタブを写します。

**真実はファイル。テスト資産に DB は置いていません。**
テスト資産を「持ち出し可能な独立したファイル」として扱う制約に従っています。
一方、**実行記録**（誰が・どこで・いつ・どの定義で・どの環境に・どうだった）は資産ではなく
この PC の状態なので、アプリ設定領域の SQLite（`userData/records.sqlite`、`node:sqlite`）に
追記します（`packages/core/src/records.ts` / `record-store.ts`）。アプリと CLI が同じファイルに書き、
「誰が」は `userData/identity.json` の名前（設定 → あなたの名前）、「どこで」は PC の名前、
「どの定義で」は model/・tests/ を含むリポジトリの commit です。録画・trace の実体はファイルのままで、
DB はその所在と容量だけを持ちます。結果画面と過去の結果はこの DB から読みます。

**アプリの中のブラウザ（echo-browser）は本物の Chromium を窓に埋める。**
プロジェクトを開くと本文はブラウザモードから始まる（ブランチを替えたときも）。ヘッダーの「ブラウザ」モードでは、対象のページを Electron の `WebContentsView`
（`apps/desktop/src/main/browser/browser-host.ts`）で echo の窓に埋めて、人がそのまま操作します。

- セッション: 1 つの枠（ペイン）はアカウント×端末ごとのセッション（`BrowserHost`、Cookie を共有しない別のブラウザ）を何個も持つ
  （`apps/desktop/src/main/browser/browser-pane.ts` の `SessionPane`）。管理者と一般ユーザーの両方でログインしたままタブで行き来できる。
  枠の頭にアカウント・端末の札は無い（いまのアカウント・端末は左の欄の節で見る）。
  **左の欄**（`BrowserSide.tsx`。枠の頭の左端のボタンで開け閉め、覚える。変更・テストの並びの「ブラウザ」でページへ戻る）にセッションを節にしてタブを縦に並べる（Arc の形）。
  節の ＋ はそのセッションに新しいタブ（`browser:tabOpen`）、カーソルを寄せたテスト先のまとまりの下に出る「＋ タブ」は、そのテスト先の別のアカウント・端末・新しいブラウザ（画面の中のメニュー、`sessions:newTabMenu`）。テスト先の ⋯ の「ブラウザを選んで新しいタブ」からも同じように選べる（一覧は `target-menu.ts` の `browserRows`）。
  2 つ並べているときは 左 / 右 のペインを続けて出す。横のタブの列は無い。見えるのは 1 つのセッションの 1 つのタブ。
  **echo 共通のセッション**（`packages/core/src/common-sessions.ts`）: どのプロジェクトでも使う場所（メール等）のログイン状態。
  **echo を使っている端末に 1 つだけ**で、echo 本体の `userData/common-sessions/default.json`（storageState）に置き、ログインすればそのまま書き戻る。
  同じサービスの 2 つ目のアカウントはそのサービスのアカウント切り替え（Google のアカウント追加等）で持つ。共通のセッションは操作を
  履歴・遷移図に残さず、ダウンロードは OS のダウンロードのフォルダへ（プロジェクトに何も書かない）。
  Cookie が 1 つも無い状態で保存を上書きしない。左の欄では一番上の節「共通のセッション」、節の右クリックでログイン状態を消す。
  鍵は `common:default@<端末>`。新しいタブは Google（`COMMON_START_URL`）から。共通のセッションを何個も持てた頃の置き場
  （`index.json` と名前付きの `<id>.json`）は起動時に `migrateCommonSessions` が default.json へまとめる。
  URL 欄のすぐ下の列は**お気に入り**（`BookmarkBar.tsx`。Chrome のブックマークバーの位置で、左の欄を畳んでも見える。2 つ並べているときは左のペインだけで、右は同じ高さを空ける。`packages/core/src/bookmarks.ts`、置き場は echo 本体の `userData/bookmarks/`）。
  お気に入り 1 つに**常駐のタブが 1 つ**（共通のセッションの中、タブの `favorite` にお気に入りの id）。押すとそのタブへ切り替えるだけで
  読み直さない（無ければ元のページで作る）。そのタブは左の欄の一覧に出さず、列のボタンが代わり（見ている = on、読み込んである = loaded）。
  並びの保存には入れず（押したときに開く）、⌃Tab でも回らない。開くのは共通のセッション。足すのは列の ☆・⋯ の「お気に入りに足す」・⌘D（アプリメニュー「ブラウザ」）・タブの右クリック「お気に入りに」で、
  共通のセッションのタブならそのタブがそのまま常駐のタブになる。右クリックで 元のページに戻す / いまのページを元のページにする /
  閉じる（お気に入りは残る）/ URL をコピー / 外す
  セッションの最後のタブを閉じるとセッションごと閉じる（ほかに無ければ対象の URL で開き直す）。ログイン状態の書き戻しはセッションごと
- タブ: 同じアカウント×端末の中で複数のページ（対象が `window.open` / `target=_blank` で開くものは同じ枠の新しいタブ）。
  左の欄の ＋ と ⋯ の「新しいタブ」、アプリメニュー「ブラウザ」（⌘T 新しいタブ・⌘W タブを閉じる・
  ⌃Tab 次のタブ・⌘[ ⌘] 戻る進む・⌘R 再読み込み。2 つ並べているときはページに焦点がある方に効く。ブラウザが見えていなければ
  ⌘W はウィンドウを閉じる）。見えるのは 1 つで、ほかは隠す。端末のふり（スマホ）は UA を最初から当て、画面の大きさ・密度・タッチは CDP の
  Emulation で**最初の読み込みが終わってから**当てて読み直す（読み込み前に当てると Electron 44 の WebContentsView が
  SIGSEGV で落ちる。`enableDeviceEmulation` も同じ）
- 普通のブラウザの操作: アプリメニュー「ブラウザ」に ⌘⇧T 閉じたタブを開き直す（`SessionPane.reopenClosed`、セッションが閉じていれば開き直す）・
  ⌘L アドレス欄へ・⌘F / ⌘G / ⌘⇧G ページ内を検索（枠の頭の下に 1 段。`findInPage`）・⌘D お気に入りに足す・⌘⇧R キャッシュを使わずに再読み込み・
  ⌘⇧C URL をコピー・⌘P 印刷・⌥⌘I ページの開発者ツール。「表示」の ⌘+ ⌘- ⌘0 はブラウザが見えていればページ（同じ origin のタブは同じ倍率、
  100% 以外は URL 欄の右に倍率）、なければアプリの画面。echo の画面そのもの（左の一覧・上の帯・会話・道具）はいつでも ⌥⌘+ ⌥⌘- ⌥⌘0（Windows は Ctrl+Alt）と 設定 → 外観「画面の大きさ」で変わり、
  ディスプレイごとに覚える（`app/ui-zoom.ts`、settings.json の `uiZooms`）。renderer が測って main に渡す場所は CSS px なので、main で拡大率を掛けてから view に当てる。ページに焦点があるときの ⌘F・⌘1〜9（9 は最後）・⌥⌘↑ ↓・⌘⇧[ ]・⌥⌘← →・Ctrl+PageUp/Down・
  拡大のキーはページの `before-input-event` で拾う（`page-keys.ts`。⌘F・⌘1〜5 はアプリのショートカットと重なるのでメニューの accelerator にできない。
  JIS 配列の ⌘;・⌘⇧; はメニューの accelerator では拾えない）。焦点が echo 側（左の欄・URL 欄・会話の欄など）にあるときは renderer の keydown で拾う（`lib/shortcuts.ts` の `browserTabKey`）:
  ⌥⌘↑ ↓・⌘⇧[ ]・⌥⌘← →・Ctrl+PageUp/Down・⌘1〜9 は、ブラウザが見えていて ⌘K・⌘/・設定が開いていなければどこでも効く（焦点が道具の窓にあっても ⌘4 で note を開かない #1410）。
  ブラウザが見えていないとき（遷移図・テスト・変更など）の ⌘1〜9 はパネル（⌘1 アカウント・⌘3 会話・⌘4 note・⌘5 遷移図）。⌘/ の一覧の「ブラウザ」には、タブが左の欄に縦に並ぶので上下の ⌥⌘↑ ↓ を出す（Windows は Ctrl+PageUp/Down）。⌘ クリック・中クリックのリンクは裏のタブ。右クリックに 画像（開く・保存・コピー）と
  選んだ文字の検索
- 操作は遷移図へ自動で反映する（`packages/core/src/model-reflect.ts` の `reflectMove`、溜めるのは `main/map/map-reflect.ts`）。
  対象の中で開いた画面が無ければ画面を足す（path と題だけ。`/items/123` と `/items/456` のように番号・id だけ違うパスは同じ画面）。
  ある画面で手を重ねて別の画面へ移ったら、その手の列をその画面から出る手として足す（同じ手が既にあれば足さず、行き先だけ補う）。
  入力の値は `{{名前}}` にして遷移図には残さない。パスワード欄（記録では値が空）を含む手は上げない（ログインはアカウントの仕事）
- ページは native の view なので DOM を重ねられない。更新のお知らせはタイトルバーの小さなボタンに出してページの枠を削らず、
  中身を開いている間と、設定などのダイアログが開いている間は view を隠す
- 誰として（アカウント）× どの端末で を 1 組にして開く。ログイン状態はランナーと同じ保存ファイル
  （`userData/sessions/<鍵>/<アカウント>.json`、Playwright の storageState の形）から読み、Cookie が変わる・移動するたびに
  書き戻す（`packages/core/src/storage-state.ts` が形の変換。Electron 側には残さない = partition に `persist:` を付けない）。
  ログアウト状態でログイン済みの保存を上書きしない。IndexedDB（Firebase Auth のトークンの置き場）も同じ形で持つ:
  書き戻すとき見えているタブの origin の分を読み（`packages/core/src/indexed-db.ts` の `indexedDbCollectScript`。JSON で表せない値を
  含むもの・大きすぎるものは前の分を残す）、開くときは preload がページのスクリプトより先に、データベースを作る更新の中で
  レコードまで入れる（`restoreIndexedDB`。ページの open はそれが終わるまで待たされる）。これが無いと、開き直すたびに
  Cookie のセッションは生きているのに画面側は未ログイン（「ゲスト」）に見える
- パスキー: Electron の Chromium は Mac のパスキー（Touch ID / iCloud キーチェーン）につながらず（Windows Hello は未確認）、
  そのままでは `navigator.credentials.create` が返ってこない。そこでタブごとに CDP の仮想の認証器（`WebAuthn.addVirtualAuthenticator`）を
  **最初の移動の前に**付け、作られた・使われた鍵（`WebAuthn.credentialAdded` / `credentialAsserted`）をアカウントごとに
  `userData/sessions/<鍵>/<アカウント>.passkeys.json`（秘密鍵を含む。`packages/core/src/passkeys.ts`）に保存して
  ほかのタブ・次に開くときに入れる。人にとっては「echo のブラウザに入っているパスキー」で、対象には echo 用に別に登録する。
  - 人の確認: 認証器は普段「押されない」（`automaticPresenceSimulation: false`。頼みは返らずに待つ）。preload の
    `passkey-script.ts` がページの世界の `create` / `get` を包み、`browser:passkeyBegin` で main に頼む → main が
    `systemPreferences.promptTouchID`（Touch ID、無ければ・断れば Mac のパスワード。`main/browser/passkey-guard.ts`）→
    通ったらそのタブの認証器だけ押された状態にして本物を呼ぶ → 署名のイベントか `browser:passkeyEnd` か 30 秒で戻す。
    包みを迂回した頼み（iframe の素の `navigator.credentials` 等）は待つだけで署名されない。待っている途中で押された状態にしても
    その頼みは通らないので、順番は必ず「確認 → 押された状態 → 頼む」。Mac 以外は確認の手段が無いので確認なしで通す
  - 保存の暗号化: `safeStorage`（Mac はキーチェーンの鍵）で書く。開けない保存（dev 版と配布版で鍵が違う等）は `readPasskeys` が
    null を返し、その間は上書きしない（対象に登録した鍵を失わないため）。暗号化できない OS では平文（0600）
  - Electron には鍵を選ぶ画面が無く、`allowCredentials` が空の `get`（ユーザー名なしのログイン）は断られるので、包みが echo の持つ
    その rpId の鍵の id を補う。main は送り主のページのホストで rpId を確かめる。`mediation: 'conditional'` は触らない（候補の画面が無い）
  - `credentialDeleted` は受けない（ほかのタブへ写すときの `removeCredential` でも出て区別できない）。右タブ「データ」の「パスキー」で
    そのサイトの鍵を見て消せる。アカウントを消すと一緒に消え、ログイン状態の破棄では消えない
  - スマホのパスキー（FIDO の hybrid。Chrome の「別の端末を使う」と同じ）: `get` で echo の鍵が無いとき・`create` は、ページを隠して
    枠に QR を出す（`BrowserState.passkey`、`BrowserFrame` の `.bf-passkey`。`create` は「この PC に作る」で echo の鍵にも切り替えられる）。
    スマホが QR を読むと Bluetooth で合図を出すので `@stoprocent/noble` で拾い（使うときに初めて読む。Mac は初回に Bluetooth の許可を聞く。
    .node は束ねられないので、配布物では `Resources/ble/node_modules` に置いたものを読む。`electron-builder.yml`）、
    拾うのは main でなく utilityProcess（`main/browser/ble-scanner.ts`、1 回ごとに起こして止める。配布版の Mac は bluetoothd が
    アプリ本体の状態を取れず合図を 1 件も渡さないが、ヘルパーからならデーモン扱いで渡る。dev の Electron.app では再現しない）、
    合図から中継サーバー（Google の cable.ua5v.com / Apple の cable.auth.com）に WebSocket でつなぎ、Noise で握手して CTAP2 の
    makeCredential / getAssertion を 1 通やりとりする（`main/browser/hybrid-session.ts`、暗号と形は `packages/core/src/hybrid.ts`・
    `cbor.ts`、Chromium の `device/fido/cable` と同じ）。このときブラウザの役（clientDataJSON を送り主のページの origin で作る・
    返事を WebAuthn の JSON にする。証明を求められなければ fmt none にして AAGUID を伏せる）は `packages/core/src/webauthn-ctap.ts`、
    包みが PublicKeyCredential の形にして返す。iPhone は端末の紐づけをしないので毎回 QR。Windows は未確認
  - Trusted Types を求めるページ（Google のログイン等）では、隔離された世界でも文字列の `eval` が止められる。だから preload は
    パスキーの包みを先に入れ、記録・確認・データ投入のスクリプトは止められたら諦めて進む（そのページでは記録されない）
- 人の操作は、対象のページに入れる preload（`apps/desktop/src/preload/browser.ts`）がランナーの記録モードと同じ
  記録スクリプト（`packages/core/src/recorder-script.ts`）で捕まえ、押した直後の写しと一緒に
  履歴（`<project>/_local/history/<日>.jsonl`、写しは `shots/<日>/`。`packages/core/src/history.ts`、14 日で消す）に残す。
  直後の移動・ダウンロード・通信の失敗は同じ手に付く。入力した値も入る（手元だけ。パスワード欄は記録スクリプトが落とす）
- キーは雑音（入力欄の中の文字・カーソル移動・Tab で次へ・ページのスクロール）を手にせず、Escape・ファンクションキー・
  修飾キー付きのショートカット（入力欄の中のコピー・貼り付け・全選択・取り消しは除く）・入力欄の外の矢印 / Backspace / Delete 等と、
  ページが既定の動きを止めたキー（候補の ↓・「/」で検索・Tab で確定 等。止めたかは次のキーか 0ms 後に見る）を `press` にする。
  入力欄の Enter は今までどおり fill を確定させてから。⌘ / Ctrl は `ControlOrMeta`（どちらの PC で再生しても同じ）。
  確かめは `packages/runner/test/keys.test.mjs`
- native の view の上に DOM は重ねられない。だから、ページに重なるもの（札のメニュー・⋯）は native のメニュー、
  「前回の写しと見比べる」間は view を隠して renderer が写しを出す。会話はブラウザモードでは右タブ「会話」に据え付ける
  （`ChatPanel` の `docked`。遷移図では浮くカードのまま）。枠の位置は renderer が測って `browser:bounds` で送る
- 通信の一覧（右タブ「通信」）からは、受動の確認（#572）として気になる点（HTTPS でない・mixed content・Cookie の属性・URL の秘密らしき名前・表示中の失敗）を
  その画面の「セキュリティ」の気づきに付ける（`apps/desktop/src/main/map/net-insights.ts`、計算は core の `net-findings.ts`）。
  Set-Cookie は CDP の `Network.responseReceivedExtraInfo` から名前と属性だけを取り出す（`ResponseCookies` が転送・通知順の前後を対応付ける。値はキューに残さない）
- 履歴は人には一覧で見せない（右タブ「履歴」は無い）。裏の記録として持ち、遷移図への自動反映・AI の道具 `browser_history`・
  バグ報告・「今日見た画面」の塗りに使う。人が触るのは枠の下の列の「区切り」「テストに」だけ
- 対象のページには echo の API を一切見せない（preload は contextBridge で API を出さず、`browser:step` / `browser:seed` を送るだけ。
  ページの世界に入れるのはパスキーの `create` / `get` の包みだけ。
  main は送り主がそのページのときだけ受ける）
- 並べる（A/B）: ⋯の「並べる」で右に 2 つ目のペイン（別のアカウントか別の端末）。`BrowserPanes`
  （`apps/desktop/src/main/browser/browser-panes.ts`）が `BrowserHost` を 2 つ持ち、IPC は `pane`（'a' / 'b'）で振り分ける。
  「入力の同期」が on の間は、片方で人がした手（click / fill / select / press）と URL 欄・戻る・進む・再読み込みをもう片方にも
  入れる（同期先は向こうのペインの見えているセッション）。手は記録スクリプトが window に置く `__echoFind`（role+name / text / selector の逆引き）で要素を探して起こす
  （`mirror-script.ts`。記録スクリプトは preload の隔離された世界 999 で動くので `executeJavaScriptInIsolatedWorld`）。
  起こした手は向こうの履歴にも残るが、1.5 秒は同期し返さない（往復しない）。ログイン待ち・会話に添えるは A だけ
- ブランチ: 左の欄の上にいまのブランチ（worktree、2 つ以上あるとき）。押すと native のメニュー（`browser:menu` の `branch`）。切り替えはそのフォルダを開くのと同じで、ブラウザを
  同じアカウント×端末で開き直してブラウザモードに戻す（`browser:mode`）。**このブランチだけの対象 URL** は
  `_local/targets.json`（`packages/core/src/local-target.ts`。`_local` はブランチをまたいで同じ場所なので、鍵はプロジェクトの
  フォルダ）。`Project.readConfig()` が baseUrl を差し替えるので実行・探検・ブラウザ・CLI の全部に効く。置くのは CLI の
  `changes start --url` だけで、設定画面には入力欄を置かない（別の URL を試すなら別のテスト先を足す）。上書きがある間だけ、設定画面に値と
  「上書きをやめる」を出す。`config:get` は `readProjectConfig()`（ファイルの値そのもの）＋ `localBaseUrl`。上書き中はヘッダーの対象 URL に
  「このブランチだけ」の札を出す（ファイルから読んだ対象 URL は必ず見せる）
- バグ報告（右タブ「報告」。使われていないため入口は隠している。`App.tsx` の sideTabItems に足せば戻る）: 範囲（今の区切り / 今日）の手と写し、その間の console のエラー・警告と失敗した通信
  （`BrowserHost` がメモリに 500 件まで覚える `logbook`。両ペインを合わせる）、誰が・どこで（ブランチ @ コミット・アカウント・端末）を
  1 つに（`packages/core/src/report.ts`。本文は `reportMarkdown`）。「AI に書いてもらう」は題・再現手順・期待・実際だけを
  `structured` で書き直し、技術情報は AI を通さずそのまま付く。出口は issue（GitHub / GitLab の新規 issue 画面を題と本文入りで開く。
  `issueUrl`。URL に入り切らなければ本文は clipboard）・会話（写しを添付し入力欄に本文を入れる。Chat の `seed`）・コピー。
  renderer で `fetch('data:…')` は CSP が止めるので、写しの data URL は自分で File にする
- 要素を見る: 枠の頭のボタンで、対象のページの中（preload の隔離された世界、`apps/desktop/src/preload/verify-script.ts`）に
  小さな札（要素を見る / ×）を出す。要素にカーソルを乗せると枠と「種類 「名前」 幅×高さ」の札が出る（名前は記録スクリプトの
  `__echoTarget` と同じ決め方。名前が無ければ赤）。クリックは横取りせず、記録にも載せない。影を閉じた `<echo-verify>` 1 つだけをページに足す。
  ページが変わるたびに main が `__echoSetVerify('inspect')` で出し直す。閉じるはページ側から `browser:verify` で main に戻る。
  （以前は表示 / 文字 / 見た目 / URL の確認を置く道具だったが、使われていないので #851 でやめた）
- 会話の切れ目（#1543）: 1 時間触れていない会話の次は新しい会話から始め、「前の会話を続ける」で戻れる
  （`apps/desktop/src/renderer/src/lib/chat-rest.ts`。待っていること・見ていない返事・書きかけがあれば残す）。
  「テストに」は別の用件なので、時間に関係なく新しい会話に入れる（`App.tsx` の `chatForNewTopic`）
- 「テストに」: 新しい会話に「いまの区切りの操作をテストにしてください」を入れる。AI は道具 `browser_history` で
  いまの区切りの手を読む（`packages/core/src/history-ai.ts` の `historyForAiText`。手は Step の JSON のまま、入力した値だけ
  `{{名前}}`（手の文の「〜」から。重なれば番号）に置き換えて値は渡さない）。テストの書き出しは会話の AI の普段の経路
- 会話の AI がブラウザを操作する（テストではなく、頼まれた操作をその場で）: 道具 `browser_read` / `browser_act` が、人の見ている
  ペイン A のタブを読む・操作する（`apps/desktop/src/main/browser/page-driver.ts`、`BrowserHost.aiRead` / `aiAct`）。読むのは
  記録スクリプトの `__echoOutline`（押せる要素・入力欄・見えている文字を 1 行ずつ。名前の決め方が記録と同じなので、行の role + 名前を
  そのまま手の指し先にできる）。押す・打つ・キーは CDP の `Input.*`（本物のイベント。`isTrusted` を見る画面でも効く）、
  `<select>` だけは `mirrorScript`。起きた操作は記録スクリプトに人の操作と同じく捕まり、履歴に残る（そのまま「テストに」できる）。
  操作の間は左の欄「AI」に「操作 · タブの題」と今の手、「止める」で返事ごと止める（`chat:stopTurn`）。取り返しのつかない操作の
  前に聞くのはシステムプロンプトの決まり（承認の仕組みは作らない）。upload・drag・draw・確認の手はまだできない
- テストデータ投入: ⋯ の「フォームに入れる › 正常な値 / 境界の値 / 壊れた値」（空の欄だけ。「入っている欄も上書き」もある）。
  値は core の `testdata.ts`（type 属性 → name / id / placeholder / label の語 → 既定、で種類を見分ける。maxLength・min・max を守る）、
  集めて入れるのは preload の `data-script.ts`（value の setter ＋ input / change なので制御された入力欄にも入り、
  記録スクリプトにも「〜に入力する」として捕まる）。`browser:fill` でも呼べる。checkbox / radio / file は触らない
- 条件のふり: 画面の入口は枠の下の「通信速度」（回線）だけ。位置情報・時間帯・言語・時刻は CLI の `browser conditions` と AI の道具から（#721 で画面の道具は外した）。選択肢と札の文と時刻をずらすスクリプトは core の
  `conditions.ts`、当てるのは `BrowserHost.setConditions` → CDP（`Emulation.setGeolocationOverride` / `Network.emulateNetworkConditions` /
  `Emulation.setTimezoneOverride` / `Emulation.setLocaleOverride`、時刻は `Page.addScriptToEvaluateOnNewDocument` で `Date` を差し替え
  る＝時計は止めずに進む）。全タブに当てて見えているタブを読み直す。新しいタブは最初の読み込み後に当てて読み直す（端末のふりと同じ注意）。
  `navigator.language` はロケールの上書きでは変わらない（Intl と Accept-Language が変わる）。
  アカウント×端末を開き直すと戻る
- Cookie / ストレージ: 右タブ「データ」（`StoragePanel.tsx`）に、いまのページから見える Cookie と origin の localStorage /
  sessionStorage。値は押すまで伏せる。足す・変える・消す（`browser:cookie:set` は value null で消す、`browser:storage:set` も同じ）。
  Cookie は session の `cookies.set/remove`、ストレージはページで `setItem / removeItem`。どちらもログイン状態の保存に書き戻る
- 開発者ツール: 右タブ「開発者ツール」に、見えているタブの Chrome の DevTools をそのまま出す（別窓にしない）。
  main の `browser/devtools-dock.ts` が DevTools 用の WebContentsView を作って `setDevToolsWebContents` で渡し、
  renderer の `DevToolsPanel.tsx` が測った道具の窓の中の場所に重ねる（ページと同じく native なので、ダイアログ・ページに重なるメニューの間は隠す）。
  DevTools を出す view は一度も読み込んでいないものでなければならないので、ページごとに 1 つ作る。タブを替えたら前のは隠すだけで、
  そのタブを閉じるまで開いたまま（戻ると console・通信の記録が残っている。別窓だった頃と同じ）。右タブで他を見ている間も隠すだけ。
  頭の 1 行は調べているページ（2 つ並べているときは console・検証を最後に押した方）。
  枠の下の console・⋯ の「開発者ツール」・ページの右クリック「検証」はどれもここを開く（「検証」はその要素を選ぶ）。⌥⌘I は開け閉めの切り替え。
  テスト先を開いていない画面でも同じ道具の窓に出す。別窓の DevTools は無い。
  道具の窓（`ToolWindow.tsx`）は会話の窓と同じく、ページの上の透明な view（`about:blank#echo-tools`。`main/app/over-views.ts`）に載せる（#1580）。
  重なりの順は ページ < 後ろの窓 < 前の窓 < ペット で、DevTools は道具の窓のすぐ上に付いて動く。
  DevTools は native なので道具の窓の DOM より上に出る。道具の窓に重ねる吹き出し・メニューを足すときは `data-over-page` を付ける
- アクセシビリティの簡易監査: 右タブ「データ」の「監査」。preload の `audit-script.ts`（隔離された世界）が、名前の無い入力欄・
  名前の無いボタンとリンク・alt の無い画像・コントラスト不足（文字色と親をたどった最初の不透明な背景、AA。計算は core の
  `a11y.ts`）・見出しの飛び を集める。行を押すと `__echoFlashTarget`（要素を見る道具の枠を借りる）でページの中の要素が光る。
  背景画像の上の文字は測れないので見逃す側に倒す
- ログイン（設定の「先にログイン」・会話の AI の login・実行中の依頼）は全部このブラウザで待つ（`startLoginFor` → `BrowserHost.waitForLogin`）。
  ログイン画面の見立て（URL の語・見えるパスワード欄。core の `urlLooksLikeLogin`）が外れ、対象宛ての Cookie が付いた時点で
  保存して「ログインできた」とする。見立てが外れたときの逃げ道が枠の下の列の「ログインできた」、待つのを止めるのが「やめる」。
  以前の「裏のブラウザを映す」ログインモードはアプリから消した（`login-controller.ts`・`LoginScreen` の映す部分・`session:input` 等）。runner の `--login` は CLI の `login` が使う

```
<repo>/echo-test/              プロジェクト = テスト対象サービス1つ + そのテスト全部の箱
  project.yaml                 対象サービスの定義（name / baseUrl / ブラウザ等）
  model/screens/<画面id>.yaml  遷移図 = 対象の画面と、画面から出る手（移動・操作）（= 共有する資産）
  tests/<id>.yaml              テスト = 操作と確認を順序つきでつないだもの（= 共有する資産）
  cases/<id>.yaml              古い形の操作（⌘K「操作（cases/）を遷移図に移す」で model/ へ）
  （実行の証拠はここではなく userData/evidence/<鍵>/<runId>/<caseId>/ に置く。下記）
```

`files/` は `upload` ステップが選ぶファイル（CSV 等）の置き場、`looks/` は `expectLooks` の基準の写しの置き場で、`model/`・`tests/` と同じく持ち運ぶ資産です。
共有するのは `model/`・`tests/`（と `files/`・`looks/`）だけです。

操作の手（click・fill・press・select・hover・drag・draw・scroll・download）は、要素が見つからなければ確認の手と同じく一覧を下まで送って続きを出させてから探します（`packages/runner/src/drivers/lazy-list.ts`。無限スクロールの一覧の 2 ページ目以降の行）。

右タブ「テストの材料」（`FilesPanel.tsx`、core の `project-files.ts`・`project-secrets.ts`・`inbox.ts`）が `files/` と「受け取ったファイル」（`_local/downloads/`）とシークレットと受信口を並べます。

外に届くもの（メール・Slack）を確かめる方法は 2 つ（#542）:

- **受信口**: `project.yaml` の `inboxes`。種類は `mailpit`〔開発・検証環境の Mailpit。url、認証つきなら user ＋ `passwordFrom`〕/ `imap`〔host・port・tls・mailbox・user ＋ `passwordFrom`。Microsoft 365 は `oauth: microsoft`〕/ `gmail`〔Gmail API、`oauth: google`〕/ `slack`〔channel・`tokenFrom`〕。echo は動いているサービスを確かめる道具なので、手元・開発環境でしか届かない Mailpit と、会社のメールでほぼつながらないパスワードの IMAP は画面の選択肢から外し、既にあるその受信口を直すときだけ出す（`inbox-form.ts` の `freeKindsFor`、#1256）。Mailpit・IMAP・Slack は無料、Gmail と Microsoft は有料で、トークンを取るたびに echo サーバーでワークスペースの契約を確かめる（core `mail-oauth.ts`・`mail-access.ts`。更新トークンは OS の秘密の置き場）。パスワード・トークンはシークレットの参照名だけを書く。値は送り先（`inboxDestination`: `imap://<ホスト>:<ポート>` / Mailpit の origin / Slack の API の origin）が秘密の使えるページにあるときだけ送り、受信口を保存しただけでは送り先は足さない（`project.yaml` は受け取ったものなので、host を差し替えて手元の秘密を送らせない）。読むのは core `inbox.ts`（IMAP は imapflow、メールの中身は postal-mime で、日本語の ISO-2022-JP も読める）。入口は `expectMessage`・AI の道具（`inbox_list` / `inbox_configure` / `inbox_probe` / `inbox_read`、desktop `jobs/agent-job.ts`）・CLI `inbox`・右タブの受信口（`InboxesSection.tsx`。「試す」はこの 1 日の新しい 5 件。有料のメールは件名も伏せて数と時刻だけ）・ログインのメールのコード（下）。使い方は [mail-testing.md](mail-testing.md)。サーバーが配る受信箱 `echo-mail` はまだ無い（#587）
- **ログインのメールのコード**: ログインがコードの欄で止まり認証アプリの鍵が無いとき、人が画面の帯でそのサイト×ログイン ID に受信口を結びつけると、届いたコードを 1 回だけ入れて続ける（desktop `browser/mail-code-login.ts`・`MailCodeBar.tsx`、core `mail-code-links.ts` と `inbox.ts` の `waitLoginCode`）。結びつけは端末の `mail-codes.json` に置き、`project.yaml`・AI・CLI からは作れない
- **共通のセッションの節**: テストの節に `in: common` を書くと、その節は echo 共通のセッションのログイン状態（アプリがランナーに `GNOSIS_ECHO_COMMON_SESSION` で渡す）で開いた別のブラウザで走る（`goto` は絶対 URL）。計画では `@common`（`COMMON_ACCOUNT`）という名前で、アカウントではないのでログインを頼まず、ログイン状態を書き戻さず、後ろの節は前の人を引き継ぐ

- アプリの中のブラウザで人がファイルを選ぶと、そのファイルを `files/` に写し、記録の `upload` の `file` を写した先にします。中身が同じファイルが既にあれば写さずにそれを使い、名前だけ同じなら `-2` などの番号を付けます。実体のパスは、対象ページの preload が `webUtils.getPathForFile` で取ります
- アプリの中のブラウザでダウンロードしたファイルは `_local/downloads/` に置きます（この PC だけ・git に入らない）。保存先は聞きません。「テストで使う」で `files/` へ移します
- 名前を変えると、そのファイルを使っている `upload` の手（`tests/`・`model/`・`cases/`）も書き換えます。消すと OS のゴミ箱へ送ります
- テストが使っているのに `files/` に無いファイルは「無いファイル」として先頭に出し、その場で置けます
- シークレットは `fill` の `valueFrom` が指す参照名で、値は OS キーチェーン（`core/secrets.ts`）にだけ置きます。キーチェーンは名前を並べられないので、登録した名前は `_local/secret-names.json` に覚えます（値は書かない）。一覧は覚えた名前と手が使っている名前で、値の無いものは「未登録」。値を入れる・名前を変える（使っている `valueFrom` も書き換え、値はキーチェーンの中で移す）・消すができます
- Windows の資格情報は 1 件 UTF-16 で 1280 文字まで。それを超える値（サービスアカウントの JSON キーなど）は `core/keychain-chunks.ts` が複数の項目に分けて置きます（元の名前の項目は組と件数の目印だけ、中身はサービス名 `<元のサービス>-chunks`。2 組 × 32 件の固定の並びで、残骸まで消せます）。読めない値は「無い」と扱いません。書き換えと削除は一時フォルダのロックファイルでプロセスをまたいで順番にし、消せなければ失敗を画面と CLI に伝えて名前を残します。平文のファイルには逃がしません。他の OS は分けません
- アプリの中のブラウザで人がパスワード欄に打った値は、手には書かず（記録スクリプトは空の値の `fill` を送り、値は preload が別に渡す）、main がキーチェーンに入れて手を `valueFrom` にします。名前は `<ホスト>-password`（同じ値なら既にある名前、重なれば `-2`）。ログインの画面（`urlLooksLikeLogin`）とログインを待っている間は今までどおり空のまま（ログインはアカウントの仕事）

**実行の証拠（録画・trace・スクショ）はプロジェクトの中には置きません。** アプリ設定領域の
`userData/evidence/<プロジェクトの鍵>/<runId>/<caseId>/` に置き、何がどこにあるかは実行記録の DB
（`userData/records.sqlite`）が持ちます。プロジェクトを対象サービスのリポジトリの中に置く運用で、
数十 MB の動画がリポジトリに紛れ込まないためです。古い `runs/` がプロジェクトの中に残っていれば、
アプリか CLI がそのプロジェクトを開いたときに取り込んで移し、`runs/` は消します。
証拠は 1 回の実行で数十 MB になるので、プロジェクトごとに **保存上限（既定 200MB）** を持ち、
実行が終わるたびに超えたぶんを古い実行から消します（いちばん新しい実行は消さない。記録は残る。
`packages/core/src/retention.ts`）。上限は「設定 → 保存容量」（この PC の設定。CLI も同じ値を読む。環境変数
`GNOSIS_ECHO_RUNS_QUOTA_MB` があればそちらが先）で変えられ、0 にすると消しません。
テストに関わるものは「資産」（model/・tests/ = 持ち出し可能な定義。プロジェクトの中）と「状態」
（実行記録と証拠 = この PC のもの。アプリ設定領域）に二分され、状態は共有しません。
対象サービスが変われば別プロジェクトです。

プロジェクトは対象サービスの**リポジトリの中**に置くのが基本です（1ウィンドウ=1プロジェクト）。
置き場所は決め打ちで、対象サービスが 1 つなら `<repo>/echo-test/project.yaml`、
モノレポなら `<repo>/echo-test/<app>/project.yaml`。画面では「テスト先」と呼び、「リポジトリから取り込む」で
GitHub・GitLab の接続から clone（置き場は userData/repos/<ホスト>/<パス>）するか、URL・この PC のフォルダを選ぶと、ここを見てプロジェクトを開きます:

- 1 つあればそのまま開く。複数あれば選ぶ
- まだ無ければ、その場で `echo-test/` に作って開く（名前はリポジトリ名。CLI の `gnosis-echo init` と同じで、
  `_local/` を除外する `.gitignore` も書く。リポジトリ自身は自動の参照になる）。対象の URL は聞かず、
  開いた画面の先頭で入れる（`project.yaml` の `baseUrl` は空を許し、入るまで実行・記録・ログイン・探検・AI は断る）
- 選んだフォルダ自体が `project.yaml` を持つなら、従来どおりそれを開く

テスト定義を git に入れるのはエンジニアとエージェントです。ビジネス側は確認項目を書き、結果を見る人で、
git には触れません（結果の共有はサーバー版で）。リポジトリを使わないお試しは「＋ 新しいテスト先」で
URL を入れるだけ。プロジェクトは userData/targets/<ホスト> に作り、名前はホスト名になります（画面にパスは出さない）。echo は Documents 等に既定の置き場を持たず、起動時にこの PC のフォルダを
走査することも、サンプルを置くこともしません（別の PC や画面共有で手元のフォルダ構成が出ないように）。

**ログインは準備ではなく、実行の途中で頼む。一度ログインしたら、しばらく使い回す。**
example-app のように MFA が必須のサービスでは、テストのたびに自動ログインすることはできません。
かといって「先にログイン状態を保存してから」にすると、テストを始めるまでが遠くなります。
そこで、テストを実行して**ログインが必要になった時点**で実行を「対応待ち」にし、本文の「ブラウザ」に
ログイン画面を映して人に頼みます（メール・パスワード・MFA すべて手で）。「ログインできた」で
ブラウザの状態（Cookie / localStorage / IndexedDB = Firebase Auth の永続化先）を保存し、
そのままテストが始まります。以後の実行・記録・AI生成・修正案はこのログイン済み状態から始まります。

- 名前付きのアカウントで保存が無い → テストを始める前に頼む。
- 保存が切れている／既定アカウントでログインが要るサービスだった → テストが**ログイン画面で失敗した**
  時点で気づき（前にログインを頼んだ画面と同じ場所・ログイン画面らしい URL・パスワード欄）、
  ログインを頼んでそのテストを最初からやり直す。判定は失敗の直後にだけ行うので、通っている
  テストは止めない。自分でログインするテスト（秘密の入力や人への依頼を含む）は対象外。
- 「ログインしない」と答えたアカウントには、その実行の間はもう聞かない。

**ログインは echo のタブで行う。** 本文の「ブラウザ」にそのアカウントのタブを開き、人がそこでログインします。
右の会話はそのまま残るので、AI と話しながらログインできます。echo の外にブラウザの窓は出しません。
CLI の `gnosis-echo login` も同じで、動いているアプリにつなぎ（`login-link`）、アプリがタブを裏で開いて
お知らせで人を呼び、ログインできたら保存します（`apps/desktop/src/main/run/cli-waits.ts`。人の見ているタブは替えません）。
入力した値はログにも記録にも残しません
（パスワードを証跡に残さないため）。保存先はアプリ設定領域（`userData/sessions/`）で、
プロジェクトフォルダには置きません（フォルダを共有しても資格情報が漏れないように）。
ログイン状態の保存（`sessions/`・`fresh-sessions/`・`common-sessions/`）は OS のキーチェーンの鍵
（ツール自身の秘密 `GNOSIS_ECHO_SESSION_KEY`）で AES-256-GCM に暗号化して書きます（`packages/core/src/session-crypt.ts`）。
ランナーと CLI も同じファイルを読むので Electron の safeStorage ではなくキーチェーンの鍵にし、ランナーは Playwright に
パスではなく復号した中身を渡します（`packages/runner/src/echo-context.ts`）。前の版の平文は起動時に暗号化し直します。
キーチェーンを見るのは `GNOSIS_ECHO_SESSION_KEYCHAIN` を入れたときだけで、試験は環境変数の鍵か平文で動きます。
**鍵を作るのは配布版のアプリ本体が起動するときだけ**（`prepareSessionKey`）で、そのあと環境変数を `read` にするので、開発起動・CLI・ランナーは読むだけ。mac のキーチェーンの項目は
作ったアプリの署名に結び付くので、開発版の Electron や node が作ると配布版が読めず平文で書き続けてしまう。
あるのに読めない鍵は作り直さない（上書きすると暗号化済みの保存がすべて開けなくなる）。配布版で鍵が使えないときは
`session-log` に `session-key state=…` を残す。直すにはキーチェーンアクセスで「gnosis-echo / GNOSIS_ECHO_SESSION_KEY」を消して配布版を開き直す
（その鍵で暗号化された保存があれば開けなくなり、ログインし直しになる。先にどのファイルが暗号化済みかを確かめる）。
AI の接続の API キーは `settings.json` に、配布版では Electron の safeStorage で暗号化した形で置きます（`packages/ai/src/ai-key-seal.ts`）。前の版の平文は、キーチェーンの確認で本体が止まらないよう起動時でなく人が AI を使い始めるとき（会話の送信・接続の試験と保存）に暗号化し直します。断られた・使えないときは `session-log` に残し、その版では聞き直しません。開発起動と暗号化が使えない環境は平文（0600）です。読めないキーは AI に送らず、入れ直すよう知らせます。実行後の失敗判定は人がいないことがあるので、この起動でまだ鍵を使っておらずウィンドウも前面にないときは、キーを開かず理由を結果に残します。これで防げるのはファイルのコピーやバックアップからの漏えいで、同じユーザーで動くコードは防げません。過去のバックアップには前の平文が残るので、気になるときはキーを作り直します。暗号化の前の版に戻すとキーは認証エラーになるので入れ直します。
下のバーの「アカウント」から、先にログインしておく・ログインし直す・破棄することもできます。
CLI（無人実行）は人に頼めないので、保存済みの状態を使うだけです。

**「誰として動くか」はアカウントとしてプロジェクトに、ログイン状態は各PCに。**
マルチテナント・権限機能のあるサービス（example-app）は、管理者/一般ユーザー/別テナントのように
複数の立場で検証する必要があります。`project.yaml` の `accounts` に名前と役割だけを定義し
（共有される資産。パスワードは持たない）、ログイン状態はアカウント id ごとに
`userData/sessions/<project>/<accountId>.json` に保存します（各PCの状態。`<project>` は
git 管理下なら本体リポジトリ由来のキーで、ブランチをまたいで共有されます。下の「ブランチ」参照）。
テストの節に `as: <accountId>` を書くと、その節はその人として走ります。1 本のテストの中でアカウントを
またげるので（A が共有 → B に見える等）、権限の確認も 1 本に書けます。`as` の無い節は use した操作の `as` →
前の節 → 既定アカウント（`default`）の順に決まります。

```yaml
# project.yaml
accounts:
  - id: admin
    label: 管理者（tenant-a / admin）
  - id: member
    label: 一般ユーザー（tenant-a / member）

# tests/share-visible.yaml の節（抜粋）
nodes:
  - id: a1
    as: admin
    steps: [ … ]
  - id: c1
    after: [a1]
    as: member
    check: { … }
```

**利用状況の送信は同意制、既定は送らない。クラッシュの要約も別の同意で、既定は送らない。**
匿名の利用状況（使った日・使った機能とその始め方・件数や所要時間の段階・成否・版・OS・ランダムな匿名 ID）は、
初回起動の画面か「設定 → プライバシー」で協力を選んだ人からだけ送ります。対象サービスの URL・画面・スクショ・
アカウント情報・テスト内容は送りません（イベントは許可リスト＋zod で検証し、URL やパスらしい
文字列が混ざれば捨てる。`packages/core/src/telemetry.ts`）。`DO_NOT_TRACK=1` /
`GNOSIS_ECHO_TELEMETRY_DISABLED=1` / CI 環境では常に送りません。送信先は `apps/telemetry`（Cloud Run の小さなサービス。BigQuery に保存し 13 か月以内に削除）。
**開発起動は送りません**（送信層は no-op で同意の画面も出ない。`GNOSIS_ECHO_TELEMETRY_PREVIEW=1` で画面だけ確認、
`ECHO_TELEMETRY_URL` で手元の受け口に送れる。配布版が本当に送るか・同意しないと送らないかの確かめ方は apps/telemetry/README.md）。送る内容か送信先を変えたら `TELEMETRY_CONSENT_VERSION` を上げる。
CLI はアプリ同梱版だけが送り（同意とアプリの版は `settings.json` から読む）、送るのはコマンドの種類だけ。アプリが起動した CLI は数えない。
クラッシュダンプは Crashpad で `userData/Crashpad/` に保存するだけで送らず、異常終了の要約を
`userData/diagnostics/crash-log.jsonl` に残します。「ヘルプ → 診断情報を書き出す…」で、
伏せ字にした要約を利用者が自分でファイルに書き出せます。
「クラッシュの要約を送る」（`settings.telemetry.crashReports`。利用状況の同意とは別、CLI は `app telemetry crash on|off`）を
on にした配布版だけ、on にした後の記録を `apps/telemetry` の `/crash` に送り、受け口が GitHub の Issue（label `crash`）にします。
送れる項目は `packages/core/src/crash-report.ts` の許可リスト（メッセージ本文・関数の名前・外のパスは送らない。
対象ページのタブが落ちたのは `kind: tab` で端末に残すだけ）。
記録時の送信可否と、端末内だけの同意の識別子（`crashConsentId`）を各記録に残します。
DO_NOT_TRACK・CI などで禁止していた間の記録は、禁止を外しても送りません。
on/off のたびに識別子を変えるので、止める前の未送信分は時計を戻しても復活しません。
識別子の無い古い記録も送らず、識別子自体は要約にも診断情報の書き出しにも含めません。
送信中に off にした場合は通信を中断します（受け口に届いた分は取り消せません）。
429・408・5xx・通信失敗では送信済みの境界（`crashReportedUpTo`）を進めず、次の起動かクラッシュ時に
同意と記録を読み直して送り直します。古い同意の応答で新しい同意の境界は更新しません。
`node --test apps/desktop/test/crash-send.test.mjs` は、保存先を共用する別々の Electron と
手元の HTTP 受け口で、この禁止・再送・同意切替を検証します（画面の無い Linux は xvfb が必要）。

**要素の指定は role + name を第一候補に。**
CSSセレクタより壊れにくく、同じアクセシビリティ情報を将来LLMに渡す入力
（`ariaSnapshot`）にも使えます。DOM全体を送るとトークン上限に当たる制約への備えです。

**ステップの時刻は録画基準。**
`tStartMs` は録画開始からの経過msなので、自然言語の判定条件と動画の再生位置が同期します。
レビュー画面でステップをクリックすると、その瞬間まで動画が飛びます。

## 画面の言語（日本語・英語）

- 画面の文言は日本語で書き、`t('ぜんぶ実行')` で包む（`apps/desktop/src/renderer/src/lib/i18n.ts`）。差し込みは `t('{n} 件', { n })`。
  同じ日本語で場所により英語が変わるときは `tc('status', '中止')`（辞書の見出しは `中止#status`）。
- 英語の辞書は `apps/desktop/src/renderer/src/i18n/en/*.ts`（見出しは日本語そのもの）。**日本語を変えたら同じ変更で辞書も変える**。
  `apps/desktop/test/i18n.test.mjs` が、辞書に無い日本語・使われていない見出し・包まれていない日本語を落とす。
- 言語は 設定 → 言語（未設定は OS が日本語なら日本語、それ以外は英語）。変えると画面を読み直す。
- AI の組み込みのシステムプロンプトも言語ごと（英語は `packages/ai/src/system-prompts-en.ts`。日本語を直したら英語も直す）。
- システムプロンプトは「設定 → プロンプト」（「実験的機能」のまとまり・ベータ）でモデルごとに見られ、上書き（追記・置き換え）できる。上書きは個人（この PC）か、プロジェクトの `prompts/`（git で共有）に置く。
  ファイル名は `<id>.md`（全モデル）か `<id>@<モデル名>.md`。プロジェクトの上書きは、その PC で「使う」にしたときだけ当たる。中身は `packages/ai/src/system-prompts.ts`。
- main・core・ランナー・CLI の文も同じ書き方（`packages/core/src/i18n.ts` の `makeT`。辞書は各パッケージの `src/i18n/en/`、
  main は `apps/desktop/src/main/i18n/en/`）。抜けは各パッケージのテストが `scripts/i18n-check.mjs` で落とす。日本語のまま残す
  文字列（対象のページの日本語を読む正規表現・保存する値・読み戻す画面名）は、そのテストの `ALLOW` に理由と一緒に書く。
- 言語はプロセスの始めに環境変数 `GNOSIS_ECHO_LANG`（`ja` / `en`）で決まる。アプリは起動の最初（`main/app/lang-boot.ts`）に設定から決めて書き、
  子のランナー・CLI も受け継ぐ。言語を変えるとアプリは再起動する。CLI を単独で使うときは `GNOSIS_ECHO_LANG` が無ければ端末のロケール。

## ブランチ（git worktree）

プロジェクト（`echo-test/` など）は対象サービスのリポジトリの中に置いて git 管理する想定です。
すると `git worktree` で切った作業ツリーにも同じ場所にプロジェクトが現れ、エージェントが
そこで新しいテストを作ります。アプリはそれらを**同じプロジェクトのブランチ**として
ヘッダー下のタブに並べ、切り替えられます（worktree が 2 つ以上あるときだけ出ます）。

- 一覧は保存せず毎回 `git worktree list` に聞きます。worktree が作られれば現れ、消せば消えます
- テスト・実行結果はブランチごと。アカウントのログイン状態は本体リポジトリ単位で共有
- `project.yaml` が無いブランチ（echo を入れる前のブランチ等）は薄く表示され、開けません
- 実行・記録中は切り替えられません
- git 管理外のフォルダはこれまで通り 1 つのプロジェクトとして開きます

## テスト（操作と確認の DAG）

テストは `tests/<id>.yaml` に 1 本 1 ファイルで書きます。操作と確認を、順序と前後関係のある DAG でつないだもので、
1 本で 1 つの機能をアカウントをまたいで確かめます。節は `use`（遷移図の操作・別のテスト）・`steps`（その場の手）・
`check`（確認）・`task`（目的と利用者の役柄だけを書き、AI がその人として触る。#1002）のどれか 1 つを持ちます。全部の項目は
`gnosis-echo schema --test` で見られます。

```yaml
# tests/get-started.yaml
id: get-started
title: Get started からインストール手順に辿り着ける
purpose: トップから Get started を押すと、インストールのコマンドが読めること
features: [インストール手順]
nodes:
  - id: a1
    steps:
      - action: goto
        path: /
        describe: トップページを開く          # describe = 結果画面で人が読む文
      - action: click
        role: link                            # selector / role+name / text のいずれかで要素指定
        name: Get started
        describe: 「Get started」をクリックする
  - id: c1
    after: [a1]
    check:
      confirms: インストール手順
      causedBy: a1                            # この確認が見る変化を起こした節
      steps:
        - action: expectText
          selector: article
          contains: npm init playwright
          describe: 本文にコマンドが載っている
```

**テストは定義の共有であって、実行の共有ではありません。** テストごとに毎回クリーンなブラウザで独立に走らせます
（堅牢性と録画の完結性を優先）。結果は節ごと・機能ごとに返ります。

`cases/` に `from:`（親）と `test: true` で木を作る書き方は古い形です。`test: true` の付いたノードはテスト一覧にも
実行にも出ません（CLI の `list` が直すところとして出す）。残っている古い操作は ⌘K「操作（cases/）を遷移図に移す」
（CLI は `model import`）で遷移図に移します。

使えるステップ（`action`）の一覧。要素の指定は `role`+`name` / `selector` / `text` のいずれか。

| action | 追加フィールド | 意味 |
|---|---|---|
| `goto` | `path` | baseUrl からの相対パスへ移動 |
| `click` / `hover` | 要素指定, `at`(任意) | クリック / マウスを乗せる。`at` は要素の中の位置（`{x, y}`、左上 0・右下 1 の割合）で、キャンバス・地図・グラフ等の名前の無い面を押すとき |
| `draw` | 要素指定, `path` | 要素の上をなぞる（押す → `path` の点〔割合〕を順に動かす → 離す）。描画・範囲選択・自作のスライダーのつまみ |
| `scroll` | 要素指定(任意), `to`(任意) / `by`(任意) | スクロールする。要素が無ければページ、要素がスクロールしなければいちばん近いスクロールする親。`to` は `end`（既定）/ `start`、`by` は縦の px |
| `drag` | 要素指定, `to`（要素指定）, `edge`(任意) | 掴んで `to` の要素へ落とす（並び替え・かんばんの列移動・ツリーの移動・ドロップ領域）。`edge` は `top` / `bottom` / `left` / `right` で落とす先の端。HTML5 の DnD もポインター・マウスで作られた並び替えも同じ手で動く |
| `reload` / `goBack` / `goForward` | なし | 再読み込み・ブラウザの戻る・進む。`goto` と同じく読み込みが終わるまで待つ。戻る先が無くても失敗にしない（着いた先は後ろの確認の手で見る） |
| `closeTab` | なし | いまのタブ（押して別窓・新しいタブで開いた画面）を閉じて、残っているタブのうち最後に開いたもの（ふつうは開いた元のタブ）へ戻る。別窓のプレビューを見終えて一覧で続けるときなど。タブが 1 つだけなら失敗。Electron のアプリでは使えない |
| `fill` | 要素指定, `value` | 入力欄に入力 |
| `press` | 要素指定(任意), `key` | キーを押す（`Enter` で送信するチャット UI・`Escape`・`ArrowDown`・`ControlOrMeta+k` など。`ControlOrMeta` は Mac で ⌘、ほかで Ctrl）。要素指定が無ければページに対して押す |
| `select` | 要素指定, `value` | `<select>` で選択肢（表示名）を選ぶ |
| `upload` | 要素指定(任意), `file` | プロジェクトの `files/` にあるファイルを選ぶ |
| `expectVisible` / `expectHidden` | 要素指定 | 要素が見えている / 消えている（`expectHidden` に `appearFirst: true` で、出てから消えるのを待つ） |
| `expectText` | 要素指定, `contains` | 要素の文字に `contains` が含まれる |
| `expectUrl` | `contains`, `take`(任意) | 現在の URL に `contains` が含まれる。`take: { name, pattern }`（URL 全体への正規表現。1 つ目の括弧）か `take: { name, query }`（クエリの値）で取り出した値は、後ろの手で `{{name}}` と書いて使う（取り出せるまで待つ。`take` があれば `contains` は省ける） |
| `download` | 要素指定 | 押して始まるダウンロードを受け取る（証跡の `downloads/` に残る） |
| `expectDownload` | `contains`(任意), `notContains`(任意), `fileName`(任意), `looks` / `points` / `pdfPage` / `area` / `tolerance`(任意) | 直前に受け取ったファイルの中身・名前に含まれる。`notContains` は中身に含まれないこと（CSV・テキストは UTF-8 / Shift_JIS、HTML・RTF・PDF・Excel / Word / PowerPoint の新旧・OpenDocument・zip の中身は取り出した文字。表はセルをタブ区切り。結果のコマのファイル名から中身を見られる）。PDF は見た目も確かめられる（#1183）: `pdfPage`（1 から、`last`）のページを同梱の Chromium で描き（`runner/src/pdf-look.ts`。テストのブラウザとは別に画面なしで立ち上げ、通信は pdfjs の部品と PDF だけ）、`area`（割合）で切り出して、`looks` は `expectLooks` と同じ比べ方で `looks/` の基準と、`points` は `expectAi` と同じ口で AI に（過去とは比べない）。描いた画像がその手のコマの写しになる |
| `expectMessage` | `inbox`, `to` / `from` / `subject` / `contains`(任意), `take`(任意) | 受信口（`project.yaml` の `inboxes`）に、テスト 1 件が始まった後に届いた条件に合うメール・Slack の投稿を待つ（既定 2 分）。`take: { name, pattern }` で本文から取り出した値は、後ろの手で `{{name}}` と書いて使う（`expectText` にも `take` がある） |
| `expectNumber` | 要素指定, `equals` / `lessThan` / `lessOrEqual` / `greaterThan` / `greaterOrEqual` のどれか 1 つ（数か `{{値}}`）, `sum`(任意), `pattern`(任意), `within`(任意) | 要素の文字の最初の数（全角→半角、カンマ・円・¥・$・% を読み飛ばす。12% は 12、△ ▲ − と `(1,000)` は負。`pattern` の 1 つ目の括弧で絞れる）を比べる。`sum: true` は当たった要素すべての和（なければ 1 要素だけで、複数当たれば失敗）。`within` は許す差。時間切れまで読み直す。合計欄は `expectText` の `take` で値にして `equals: "{{total}}"` と書く |
| `expectLooks` | 要素指定, `baseline`, `tolerance`(任意) | 要素の見た目を基準の写し `looks/<baseline>`（.png、CSS の px）と比べる。8px の升で、1px 以内のずれ・アンチエイリアスは同じとみなし、違う升の割合が `tolerance`（既定 0.02）を超えたら失敗。基準が無ければ今の見た目を保存して通す（新しい基準は git の差分で人が見る） |
| `expectAi` | 要素指定(任意), `points`, `compare`(任意) | AI が中身を見て確かめる（#961）。要素（省けばページ全体）の文字が 3 秒変わらなくなるまで待ち、`points`（見ること、自然文で 1〜10 個）と、同じ手（同じ節・アカウント・対象・`points`・`describe`）が前に通った回に読んだ文字（新しい順に 5 件まで）を添えて AI に判断させる。見ることのどれかを満たさない・いつもと性格が違う出力（形式の崩れ・極端に短い・別の言語・エラーや謝罪の文）なら失敗。言い回しの揺れは失敗にしない。`timeoutMs` まで文字が変わり続けたら判断せずに失敗。`points` か `describe` を書き直すと比べる過去なしから始まる（意図した変化の受け入れはテストの書き直し＝PR）。`compare: false` で過去と比べない。アプリの中の実行と、アプリを起動したままの CLI で動き、AI に頼めない実行では理由つきで失敗する。読んだ文字と判断は結果の `steps[].observed` に残る |
| `awaitUser` | `message` | ブラウザを開いたまま止まり、人に操作してもらう |

どのステップにも `timeoutMs` を付けられます（そのステップだけの待ち上限）。AI の分析結果の
ように数分かかる確認には `timeoutMs: 180000` のように付けます。既定は project.yaml の
`stepTimeoutMs`。

落ちたテストをやり直すなら `project.yaml` の `retries: 1`（か `gnosis-echo run --retries 1`）。やり直して通ったテストは成功かつ flaky として結果に残る（隠さない。#1074）。

確認の手（`expectVisible` / `expectHidden` / `expectText` / `expectUrl`）に `extendWhileProgressing: true` を付け、
`stepTimeoutMs` より長い `timeoutMs` を付けておくと、アプリの中の実行で時間切れになったとき、その時点の画面を AI に見せて
「処理がまだ進んでいるか」を判断させ、進んでいれば同じ確認をもう一度、20 分待ちます（1 回だけ。#528）。付けていない手は今までどおりです。

- 時間切れの 30 秒前から画面がまったく変わっていなければ AI を呼ばずに失敗のまま（動きの無い「処理中」の文字だけの画面は延長されません。回るアイコン等がある画面は毎回 AI に聞きます）
- ログイン画面で止まっていれば AI に送りません（人にログインを頼める実行なら、ログインの依頼に回します）
- AI に送るのは入力欄と埋め込みのページ（iframe）を塗った画像・手の説明・待った時間だけです。画面の読み取り文字列とURLは送りません。撮影前と送信直前のログイン画面の確認ができないとき、撮影に失敗したとき、撮影中にページ遷移したときも送りません
- `appearFirst` の確認で、出たことを確かめ済みなら、延長では残りの「消える」だけを待ちます
- 延長しなかった理由は失敗の文に、延長したことは結果の手の `extended` とテストの画面に残します（通っても隠さない）
- CLI だけの実行（ランナーに `--judge-progress` が無い）・AI がつながっていない実行では延長しません。CLI では失敗の文に「`timeoutMs` を延ばしてください」と添えます。CI でも通すテストは、延長に頼らず `timeoutMs` を十分に取ってください

## AI の精度を測る

AI に頼む仕事の質は単体テストでは測れないので、決まった題材と正解を置き、モデルやプロンプトを変えたときに同じ題材で比べる
（Issue #552）。測る対象は 1 つずつ増やす。今あるのは **失敗の判定**（`diagnosis`: 落ちたテストを login / test / product / environment / unknown に分ける）と **タスクの節の審判**（`task-verdict`、下に別に書く）。
次の候補は「テストを作る」（検証シートとの対応）と「会話で聞きすぎない」（#444 の比べ方）。

```bash
node apps/desktop/scripts/eval.mjs run diagnosis                                   # Claude（ANTHROPIC_API_KEY、既定のモデル）で全題材を判定
node apps/desktop/scripts/eval.mjs run diagnosis --kind openai --model gpt-5.6     # OPENAI_API_KEY。azure は AZURE_OPENAI_API_KEY と --endpoint
node apps/desktop/scripts/eval.mjs run diagnosis --prompts ./my-prompts --lang en  # プロンプトの上書き（設定 → プロンプト と同じ <id>.md / <id>@<モデル>.md）
node apps/desktop/scripts/eval.mjs run diagnosis --kind claude-cli                 # 手元の claude（サブスク）で試す。画面を Read で読ませるのでアプリと同じ道ではない
node apps/desktop/scripts/eval.mjs compare <結果A.json> <結果B.json>               # 題材ごとに並べて、直った・壊れたを数える
```

- 判定はアプリと同じ道を通す: `failure-diagnosis.ts` の `judgeFailure`（AI に渡す文・スキーマ・修正案の検査）、`systemPrompt('diagnosis')` の上書きの重ね方、`AiProvider`。
  修正案の検査で弾かれた答え・拒否・形の崩れた答えはアプリでも判定失敗になるので、外れに数えて件数も別に出す
- 結果は `apps/desktop/evals/results/`（git には入れない）に JSON で残る。モデル・言語・実際に渡したプロンプトのハッシュ・題材ごとの答えと根拠が入るので、後から 2 つを `compare` できる。API キーは結果にもログにも書かず、プロンプトの上書き元の絶対パスも結果に残さない
- 題材は `apps/desktop/evals/diagnosis/cases/<名前>/`（`input.json` = AI が読む文そのもの（題・手・失敗した手の aria と URL・遷移図）、`screenshot.png` = 失敗した手の画面、`expected.json` = 人が決めた正解と理由）。
  読めることは `apps/desktop/test/eval.test.mjs` が確かめる（core の形が変わって題材が古くなったら落ちる）。測定そのものはお金がかかり結果も揺れるので `npm test`・CI には入れない。
  他人から受け取った題材でも、フォルダの外を指すリンクは読まない（端末の秘密を AI に送らない）。結果には題材ごとのハッシュが入り、`compare` は中身の同じ題材だけを直った・壊れたに数える
- 題材は手で書かない。`apps/desktop/evals/diagnosis/make-cases.mjs` が、小さな固定のサイト（`site/`。ログイン画面・名前の変わったボタン・500・503・応答しない先など）に
  わざと落ちるテストを CLI（`test add` → `run`）で当て、本物の実行結果から書く。使い捨ての HOME で動くので手元の userData は変わらない。
  題・手の文は正解が分からない書き方にする（「レポートを開く」。「サーバーエラーの画面」と書くと画面を見ずに当たる）。
  `--only case-13,case-14` で足した題材だけ書く（流すたびに URL の番号が変わるので、触らない題材は書き直さない）
- case-13 以降は、主のテスト先で実際に起きた失敗の形を作り直したもの（#998）。相手の画面・URL・名前は入れず、同じ形をサイトの mode
  （サーバーの中だけで切り替える振る舞い。前のテストの検索語の名残・畳まれた横の欄・長い一覧・ログイン切れ・選び済みで飛ばす画面など）で起こす。
  スマホの形は `device` で端末を指す。見た目が同じで本当に不具合のもの（対照）も置く（実物の失敗に製品の不具合が少なく、全部 test と答えても高得点になるため）。
  `expected.json` の `from` に元にした形を書く（採点には使わない）
- 採点は正解率・混同表に加えて **不具合の見分け**（不具合を product と言えたか・不具合でないものを product と誤ったか）を出す。
  人が製品を疑うかどうかが変わる一番大事な線なので、プロンプトを変えたらここも比べる
- 判定が外れた実行を題材にする（ユーザーレポートとのつなぎ）: `node apps/desktop/scripts/eval.mjs add diagnosis <実行結果のフォルダ> --expect <分類> --why <理由> [--project <テスト先>] [--to <フォルダ>]`。
  取り出した値・届いたメッセージ・URL の query は落とすが、打った文字・アカウント名・相手の画面は残る。`--yes` を付けるまで書かず、書いた後も `input.json` と `screenshot.png` を目で見てから git に入れる。
  相手の製品が写るものはリポジトリに入れず `--to` で外に置き、`run --cases <フォルダ>` で測る

**タスクの節の審判**（`task-verdict`、#1208）: AI の利用者が「できた」と言った最後の画面を、流れを知らない審判が ok / ng に決める。
審判は「壊れている証拠が無ければ ok」（目的を証明しきれたかではなく、致命的な問題やデグレが無いかを見る）。
画面に写らない性質（音・繰り返し・時刻の補正など）だけで ng にしないことと、終わりの画面が目的と明らかに違う・エラーが出ている・操作が効いていない画面を ng のままにすることの両方を題材で見る。

```bash
node apps/desktop/scripts/eval.mjs run task-verdict --kind claude-cli              # 手元の claude で全題材を審判に当てる
node apps/desktop/scripts/eval.mjs run task-verdict --kind claude-cli --prompts ./old  # 前の指示文（old/task-verdict.md、mode: replace）と比べる
```

- 判定はアプリ・CLI と同じ道（core の `judgeTask`・`verdictSent`、`systemPrompt('task-verdict')` の上書きの重ね方）を通す
- 題材は `apps/desktop/evals/task-verdict/cases/<名前>/`（`input.json` = 審判が読む文そのもの（goal・done・path・last・downloads）、`screenshot.jpg` = 最後の画面の写し、`expected.json` = `{ ok, why }`）。
  echo 自身のテスト（echo-test/desktop）を回したときの本物の入力から作る（相手の製品が写るものは入れない）。ng の題材は、同じ最後の画面に別の目的を付けて作ってよい

## 未実装（意図的に入れていないもの）

PoC のスコープ外です。

- **承認フロー・デグレ警報** — 概念設計（定義・証拠・判定の3層）だけ確定済み。
  判定レイヤーはテストが増えて人が全ランを見なくなる段階で足す
- **会話の続き** — 作っている最中の中止は「いまの項目が終わってから」。止まった項目の
  「自分で見る（ブラウザを開く）」、作った後の項目を同じ会話で直す、Excel への書き戻しは未実装。
- **要件の取り込み（Notion等の連携）** — `packages/adapters` は未作成
- **通知の外部連携（Discord等）** — 未作成。OS 通知（対応待ち・ぜんぶ実行の終了）だけがある
- **小窓から直接ブラウザを操作する** — 画面配信の座標を CDP に中継すれば案B のまま作れる
  ことは PoC で確認済み（IME・ショートカットの中継が未検証）
- **要件変更の検知** — `source.requirementRev` のフィールドだけ用意済み、判定は未実装
- **エクスポート/インポート** — `.echobundle` は未実装
- **Trace Viewer のアプリ内埋め込み** — いまは別ウィンドウで開くだけ
- **署名・公証** — 環境変数があるときだけ行う（docs/release.md）。無ければ macOS は `identity: null`、Windows は未署名（SmartScreen 警告が出る）
- **Windows 実機での動作確認** — パッケージ定義と CI は用意済み。実機での起動・録画確認は未実施
- **API / CLI / モバイル対象** — 差し替え口(`driver.ts`)だけ用意済み
- **デプロイ連動（Webhook）** — アプリは受信ポートを開かないので受けない。サーバー（v0.4）に置く予定（#568）。
  アプリ内の定期実行は上の 3. のとおりある。閉じている・寝ている間は走らず次に見たとき 1 回で、PC を起こす仕組み・常駐は作らない（#554）

## 検証済みのこと

- ケースの成功パス（録画・trace・スクショ・steps.jsonl）と失敗パス（エラー捕捉、以降の `skipped`）
- Electron 同梱 Node 経由でのランナー起動
- 保存ファイルの UTF-8（日本語の judge 文が壊れないこと）
- `tsc` 型チェック（core / runner / desktop すべて）
- パッケージ済み .app 単体での一連のフロー（一覧表示 → ぜんぶ実行 → 失敗検知 →
  結果画面で共有部分/自分の枝のセグメント表示・録画シーク → AI にテストを直させて再実行）。
  同梱 Chromium での実行を含む
- example-app（staging）に対して、保存済みログイン状態で管理者の木 9 本が通ること。
  記録由来の「待ち無し」テストを AI の修正案と Ctrl+Enter 送信で直して通したこと
