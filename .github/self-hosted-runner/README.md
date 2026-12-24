# 社内の PC を CI のランナーにする

CI の Linux・Windows のテストと Screensは、ここで登録した社内の PC（セルフホストランナー）が 1 台でも起きていればそちらで回り、
全部止まっていれば GitHub のマシン（`ubuntu-latest` / `windows-latest`）で回ります（#1221）。振り分けは `.github/workflows/ci.yml` の
plan ジョブ（`scripts/ci.mjs` の `placeRunners`）がします。
リポジトリが private の間だけの仕組みです。公開（public）にすると、社内の PC が起きていても GitHub のマシンで回します
（ランナーのグループは公開のリポジトリを受け付けません。公開のリポジトリは GitHub のマシンが無料です）。

| ラベル | 付け方 |
| --- | --- |
| `self-hosted`・`Linux` / `Windows` / `macOS` | ランナーが自分で付ける |
| `gnosis` | 登録のときにスクリプトが付ける。**gnosis-ci グループのランナーにだけ付ける**（CI はこのラベルで社内の PC を探す） |

## 最初に 1 回（組織のオーナー）

### 1. ランナーグループ gnosis-ci を作る

使えるリポジトリを選んだもの（gnosis-echo など）だけにし、公開リポジトリからは使わせません。
画面なら Organization の Settings → Actions → Runner groups → New runner group。gh なら（`admin:org` の権限が要る）:

```sh
echo=$(gh api repos/gnosis-inc/gnosis-echo --jq .id)
gh api -X POST orgs/gnosis-inc/actions/runner-groups -f name=gnosis-ci -f visibility=selected \
  -F "selected_repository_ids[]=$echo" -F allows_public_repositories=false
```

### 2. fork の PR を社内の PC に入れない（必ず確かめる）

社内の PC で動くのは、CI のコード（PR の中身・依存のインストール）そのものです。fork の PR は ci.yml や `scripts/ci.mjs` を
書き換えて `runs-on` に社内のラベルを書けるので、plan がトークンを渡さないだけでは締め出せません。**締め出すのは GitHub の設定**です:

- Organization の Settings → Actions → General → **Fork pull request workflows in private repositories** を有効にしない（既定は無効）
- ランナーグループの **Allow public repositories** を有効にしない（上のコマンドの `allows_public_repositories=false`）。
  gnosis-echo を公開する日は、社内の PC を PR に使うかをその時に決め直す（公開のままこのグループを使わせない）

これで社内の PC で動くのは、選んだリポジトリに書き込める人のコードだけになります。

### 3. 社内の PC が起きているかを CI が読むトークン

CI は組織のランナー一覧を読んで振り分けます。`GITHUB_TOKEN` では読めないので、読み取りだけのトークンを secret に入れます。
入れるまでは今まで通り GitHub のマシンで回ります。

- 作るもの: fine-grained personal access token（Resource owner は **gnosis-inc**）
  - Organization permissions → **Self-hosted runners: Read-only** だけ。Repository access は「Public repositories」（リポジトリの権限は要らない）
  - 組織でトークンの承認が要る設定なら、Settings → Personal access tokens → Pending requests で承認する
- 入れる場所: gnosis-echo の Settings → Secrets and variables → Actions → **`ECHO_RUNNER_READ_TOKEN`**
- 期限が切れると GitHub のマシンに戻るだけ（CI は落ちない）。plan の要約に「トークンが無い」「読めない」と出たら作り直す

## PC を 1 台登録する

**登録トークン**（1 時間で切れる）を、Organization の Settings → Actions → Runners → New runner で出すか、
`gh api -X POST orgs/gnosis-inc/actions/runners/registration-token --jq .token` で取ります。
スクリプトが聞いてきたら貼ります（画面には出ず、どこにも残りません。Issue・チャットに貼らない）。

どちらも専用のユーザー `gnosis-runner`（管理者ではない）で動き、普段のユーザーのファイルには触れません。
ジョブが終わるたびに作業フォルダと一時フォルダを消します（`*/cleanup.*`。ランナーが `ACTIONS_RUNNER_HOOK_JOB_COMPLETED` で呼ぶ）。
Windows では、消す前に作業フォルダの中の実行ファイルで動き続けているプロセスを止めます（掴まれたファイルが消せず、次のジョブの取り出しが落ちるため）。
`cleanup.*` は登録のときに `C:\actions-runner\hooks\`（macOS は `~gnosis-runner/actions-runner/hooks/`）へ写すので、直したら PC の写しも入れ替えます。

### Windows

1. このフォルダを PC に持っていき（リポジトリを clone しているならそのまま）、**管理者の PowerShell** で:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .github\self-hosted-runner\windows\setup.ps1
   ```

   名前を変えるなら `-Name office-win-1`。Git・GitHub CLI が無ければ winget で入れます。
2. 終わると `C:\actions-runner` に置かれ、サービス `actions.runner.gnosis-inc.<名前>` が `gnosis-runner` で動きます
3. 「全員が読めます」と警告が出たドライブにプロジェクト（`.env`・鍵）があるなら、そのフォルダを閉じます:

   ```powershell
   icacls D:\gnosis /inheritance:d
   icacls D:\gnosis /remove:g *S-1-5-11 *S-1-5-32-545
   ```

4. スリープしないようにする（電源の設定 → スリープ「なし」）。スリープ中は止まっている扱いになり、次の CI から GitHub のマシンに戻る

### Linux（Docker / WSL2）

Docker が動く社内の PC で、GitHub CLI を組織のランナー登録権限があるアカウントで認証してから:

```sh
bash .github/self-hosted-runner/linux/setup.sh gnosis-linux
```

Ubuntu 24.04 のコンテナを作り、`gnosis-ci` グループへ登録します（x64 / ARM64 に対応）。
登録トークンは自動取得して標準入力だけで渡し、Docker の環境設定やファイルには残しません。
ホストのホーム・Docker ソケットは渡さず、ポートも公開しません。コンテナ内の専用ユーザーには、
Chromium の依存・Electron の sandbox を設定するため、**コンテナ内だけ**の sudo を許可しています。
Docker 自体は CI のジョブで使えません。署名・配布・秘密を使う仕事はここでは回しません。
Electron の sandbox のため、[Playwright 公式の seccomp profile](https://playwright.dev/docs/docker)を内容固定で取得して使います。
標準の syscall 制限に名前空間の作成（clone・setns・unshare）の許可を足し、特権コンテナ・SYS_ADMIN は使いません。

1 台（同時に 1 ジョブ）だけを登録し、CPU 2 個・メモリ 4 GB・共有メモリ 1 GB を上限にします。
Windows と同じ PC で動かす場合も Linux の台数を増やさず、Windows 分の余裕を残してください。
Docker / WSL2 の自動起動と PC のスリープ無効化はホスト側で設定します。Docker が起動すればコンテナも再起動します。
ジョブが終わると checkout・一時ファイルを消し、Node・Go・アクションのキャッシュは残します。
フックはイメージに入るので、更新するときは実行中のジョブが無いことを確かめ、登録解除・削除して作り直します。

```sh
docker logs --tail 30 gnosis-linux     # Listening for Jobs と出れば接続済み
docker stop gnosis-linux              # 次の plan から ubuntu-latest に戻る
docker start gnosis-linux             # 再開
# 登録解除（先に GitHub の Runners 画面で Remove しておく）
docker rm -f gnosis-linux             # 作業内容・ランナーの認証情報もコンテナとともに消える
```

Screens も CI と同じ稼働確認を使います。`ECHO_SELF_HOSTED_GROUPS` を設定するときは、
Screens を社内で回すなら `screens` も含めます（例 `repo,runner,screens`）。空なら全部です。
稼働確認後に PC が停止した場合は自動では切り替わりません。Queued の実行を取り消して再実行してください。

### macOS

1. 普段のユーザーで `brew install gh`（Command Line Tools も要る）。そのあと:

   ```sh
   sudo .github/self-hosted-runner/macos/setup.sh
   ```

   `gnosis-runner` のパスワードを聞かれます（ログインに使うので控えておく）。名前を変えるなら `--name office-mac-1`
2. ユーザーの切り替えで `gnosis-runner` に 1 回ログインし、普段のユーザーに戻す（**ログアウトはしない**）。ログインしている間だけ動く
   （画面を使うテストが動くように、LaunchAgent で動かしている）。再起動したらもう一度ログインする
3. 「中を見られます」と出たホームは、`sudo chmod 700 /Users/<名前>` で閉じる

今の ci.yml に macOS のジョブはありません。登録しておくと、macOS のジョブを足したとき（`macos-latest`）にそのまま使われます。
配布物のビルド（package.yml）は署名の秘密を使うので、社内の PC では回しません。

## 掃除は隔離ではない

ジョブの後片付け（作業フォルダ・一時フォルダを消す）は、前のジョブの残りで次のジョブが落ちないためのものです。
ジョブは同じ `gnosis-runner` で動くので、ランナー本体・フック・残すキャッシュ（`_work/_tool`）を書き換えられます。
入れたくないものが動いた疑いがあれば、登録を外し、`C:\actions-runner`（mac は `gnosis-runner` のユーザーごと）を消して作り直してください。

## 社内の網に届く

ジョブ（依存のインストールも含む）は社内の PC で動くので、同じネットワークの NAS・ルーターの管理画面・社内のサービスにも届きます
（GitHub のマシンは社内の網の外でした）。できればゲスト用の網に置くか、ファイアウォールで社内の機器へ届かないようにしてください。

## 確かめる

- Organization の Settings → Actions → Runners に、`gnosis-ci` グループで Idle と出る
- **トークン（`ECHO_RUNNER_READ_TOKEN`）を入れるのは PC を登録したあと**。入れたらすぐ `gh workflow run CI --ref main` で全範囲を回し、plan の要約に
  「Windows は社内の PC で回します」と出て、`test (windows-latest, …)` のログの最初の「Runner name」がその PC になり、緑になることを確かめる
- 社内の PC でだけ落ちるグループがあれば（画面の無いサービスで Electron を起こす desktop など）、リポジトリの変数
  **`ECHO_SELF_HOSTED_GROUPS`** に社内で回すグループだけを書く（例 `repo,runner`）。書かなかったグループは GitHub のマシンで回る。
  直ったら変数を消す
- fork の PR のワークフロー（リポジトリ・組織の Settings → Actions → General）を有効に戻すと、そのまま社内の PC に入れるようになる。変えるときはこの手順書を読み直す

## 外す・止める

- 一時的に止める: Windows はサービスを停止、macOS は `gnosis-runner` をログアウト。止まっていれば次の CI から GitHub のマシンで回る
- 登録を外す: 登録トークンと同じ画面の「Remove」で出る削除トークンで
  - Windows（管理者）: `cd C:\actions-runner; .\config.cmd remove`（トークンを聞かれる）
  - macOS: `gnosis-runner` で `cd ~/actions-runner && ./svc.sh uninstall && ./config.sh remove`

## 困ったとき

- **ジョブが Queued のまま**: PC は online だがジョブを取れていない（固まっている・別のグループ）。サービスを止めれば GitHub に戻る。
  GitHub は、合うランナーが現れるまで最大 24 時間待たせる
- **Windows で `shell: C:\windows\system32\bash.EXE` と出て `npm ci` から落ちる・後片付けが「running scripts is disabled」で落ちる**:
  2026-11-30 より前の `setup.ps1` で登録した PC。管理者の PowerShell で `C:\actions-runner\.env` に次の 2 行を足し、サービスを再起動する
  （`PSExecutionPolicyPreference=RemoteSigned` と、`PATH=<Git の bin>;<もとの PATH>`。Git の bin は `git.exe` のある `cmd` の隣の `bin`）
- **Windows でリンクを作るテストが `EPERM: operation not permitted, symlink` で落ちる**: 2026-12-06 より前の `setup.ps1` で登録した PC。
  `gnosis-runner` にシンボリックリンクを作る権利が無い。管理者の PowerShell で次を流す（権利を足してサービスを再起動する。走っているジョブは落ちる）:

  ```powershell
  powershell -ExecutionPolicy Bypass -File .github\self-hosted-runner\windows\grant-symlink.ps1
  ```
- **Windows の desktop のジョブだけ落ちる**: サービスは画面の無いセッションで動くので、Electron の画面を使うテストが落ちることがある。
  `ECHO_SELF_HOSTED_GROUPS=repo,runner` で desktop を GitHub に戻し、証拠（Artifacts の echo-test-evidence）を Issue に残す
- ランナー本体は自分で新しい版に上がる。setup スクリプトや Dockerfile の版は最初に置くものだけ
