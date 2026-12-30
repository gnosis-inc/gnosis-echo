# リリース運用（自動更新・署名・公証）

全体の流れの図は [README の「自動デプロイの流れ」](../README.md#自動デプロイの流れ)。流れを変えたら図も直す。
ここにはリポジトリ側の仕組みと手順だけを書く。OSS 公開の当日（public 化・Ruleset・Discussions・問い合わせ先）は [oss-publish.md](oss-publish.md)。

## 仕組み

| 何 | どこで | 無いとき |
| --- | --- | --- |
| 更新の配信先 `ECHO_UPDATE_URL`（generic provider） | リポジトリ変数 `vars.ECHO_UPDATE_URL` | アプリは更新確認をしない（メニューから確認すると「配信先が設定されていないビルド」） |
| macOS 署名 `MAC_CERTS` / `MAC_CERTS_PASSWORD`（手元は `CSC_NAME`） | シークレット | 未署名（従来どおり） |
| macOS 公証 `APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER`（または `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`） | シークレット | 公証なし |
| Windows 署名 `ECHO_WIN_SIGN_ENDPOINT` / `ECHO_WIN_SIGN_ACCOUNT` / `ECHO_WIN_SIGN_PROFILE` / `ECHO_WIN_PUBLISHER`（Artifact Signing。秘密ではない） | Environment「release」の変数（手元は環境変数） | 未署名（SmartScreen の警告が出る） |
| 配布用の別リポジトリ `vars.ECHO_RELEASE_REPO` + `secrets.RELEASE_TOKEN` | 変数・シークレット | このリポジトリの Releases に draft を作る |

- ビルド設定の入口は `apps/desktop/electron-builder.config.cjs`。中身は `electron-builder.yml` を読み、
  上の環境変数に応じて配信先・署名・公証だけを足す。
- `ECHO_RELEASE=1`（Actions の手動実行で `draft_release` にチェック）のときは、配信先と、作る OS の署名（mac は公証も）が
  揃っていなければビルドを失敗させる。未署名の版を正式リリースとして出してしまう事故を防ぐため。
- アプリ側は `apps/desktop/src/main/app/updater.ts`。起動 15 秒後と、その後 6 時間おきに確認する
  （メニュー「gnosis-echo → 自動でアップデートを確認」で切れる）。ダウンロードはユーザーが押したときだけ。
  実行・組み立て・会話の途中でも再起動してよい（止まったものは起動し直したあと続きから。docs/development.md）。
- **未署名の mac 版と Windows の portable 版はアプリ内で更新できない**（Squirrel.Mac は署名必須、
  electron-updater は NSIS 版のみ対応）。これらは「ダウンロードページを開く」を案内する。

## 毎日の版出し（Cut Release）

**版出しは Actions の Cut Release（`.github/workflows/release-cut.yml`）が毎日自動で行う**（Orca の Cut Release に寄せた形。判断は `scripts/release-cut.mjs`）。
人が版を上げる PR・main を release に入れる PR は要らない。

日本時間 13:07 に起き（15:07 は予備。同じ日に 2 回は出さない）、次の順に進む。
**起こすのはオーナーの Mac の launchd が主**（`kind=daily` の workflow_dispatch。下の「決まった時刻に起こす」）で、GitHub の schedule は予備。
schedule は半日以上遅れて届くことがある（2026-12-15 の 13:07 の回は翌日 9:14 に届いた）ので、届いた時刻では捨てず、
cron が本来起きるはずだった日の枠として扱う（その枠がもう公開まで動いていれば何もしない）:

1. **promote（正式に上げる）**: 一番新しい rc が出てから 20 時間（変数 `ECHO_RC_SOAK_HOURS`）たっていて、配っている版より新しければ、
   **作り直さずに**同じ配布物の `latest*.yml` を R2 に置き、Release を pre-release から Latest にする。先に使って確かめたものがそのまま届く
2. **cut（rc を作る）**: main の最新の緑（Issue `main-red` が開いておらず、main の push の最新の CI が成功したコミット）から、
   前の版より後にアプリの中身（`apps/desktop`・`packages`・ルートの `package.json` など）に触れた変更があれば、次の版の **rc** を作る。
   版は使ったタグ（`v1.2.3`。rc も正式も同じ形で、一度使った版は使い回さない）の一番大きいものの patch を上げたもの。
   Package（`package.yml`）を呼び、その版を差し込んで（main の `package.json` には書き戻さない）署名・公証・テスト・Windows のインストール確認をして作り、
   R2 には **先行版のフィード `rc-mac.yml` / `rc.yml` だけ**を置く。Release `v<版>` は pre-release で公開し、本文に rc の印と `[release-slot:<日付>]` を残す
3. **policy**: 上げた・作った Release が決まりどおりかを Release Policy で確かめる（下の「公開後の決まりの確認」）

rc は先行版を選んだアプリにだけ届く（latest*.yml・サイトのダウンロード欄は変わらない）。
つまり毎日「昨日の rc を正式に → 今日の main を rc に」が回り、main に入った変更は 1 日先行版で使われてから利用者に届く。

### 止める・手で起こす

| したいこと | やり方 |
| --- | --- |
| 毎日の版出しを止める | `gh variable set ECHO_AUTO_RELEASE --body off`（未設定も止まる） |
| rc だけ作り、正式には上げない（rc に不具合があったとき） | `gh variable set ECHO_AUTO_RELEASE --body rc`。直したら次の rc が作られ、`on` に戻すと寝かせ終えた最新の rc が上がる |
| 毎日の版出しを動かす | `gh variable set ECHO_AUTO_RELEASE --body on` |
| 判断だけ見る | `gh workflow run release-cut.yml -f kind=auto -f dry_run=true`（誰でも。何も書かない） |
| 未署名で作るところまで通す | `gh workflow run release-cut.yml -f kind=rc -f dry_run=true`（`ci-release-cut-dry-run` に置く。R2・正式な Release には触らない） |
| すぐ rc を作る | `gh workflow run release-cut.yml -f kind=rc -f dry_run=false`（承認する人だけ。minor を上げるなら `-f bump=minor`、版を決めるなら `-f version=1.2.3`） |
| 寝かせを待たずに正式に上げる | `gh workflow run release-cut.yml -f kind=promote -f dry_run=false`（承認する人だけ） |

- 起こせるのは承認する人（`.github/CODEOWNERS` の `*` の行）だけ。schedule は人がいないので、main にある設定だけで動く。
- main が赤い日は cut しない（promote はする。rc は作ったときに緑だった）。15:07 の予備の回でも赤ければ、その日は出さない。
- 途中で落ちたら（mac のランナーが付かない日など）、作りかけは draft のまま残り、その日の枠には数えない。15:07 の予備の回が同じ版で作り直す。手で直すなら同じ run を Re-run する。版は Release を作った時点で使ったことになり、作りかけの draft は次の回で消して作り直す。R2 に置いた分は照らして飛ばす。
- 署名と R2 の秘密は Environment「release」にある。Cut Release は main で動くので、Environment の Deployment branches に **`main` を足しておく**
  （`gh api -X POST repos/gnosis-inc/gnosis-echo/environments/release/deployment-branch-policies -f name=main -f type=branch`）。

### 公開後の決まりの確認（Release Policy）

`.github/workflows/release-policy.yml`（中身は `scripts/release-policy.mjs`）が、Release の公開・編集のたびと Cut Release の最後に次を確かめる。
外れていれば失敗にするだけで、直しはしない（人が見る）。

- タグは `v1.2.3`（正式・rc）か `ci-<名前>`（CI のビルド）だけ。`ci-` は pre-release
- `v` の Release は mac の dmg・zip、Windows の Setup.exe、両 OS の更新フィード、Linux の CLI（0.2.3 から）がそろい、別の版のファイルが混ざっていない
- 正式は置く前のフィードの控え `previous-feeds.tar.gz` を持つ（「前の版に戻す」に要る）。`v` の pre-release は Cut Release の rc（本文に rc の印）だけ
- GitHub の Latest は正式の中で一番大きい版

Actions のトークンで公開した Release では release のイベントが起きない（GitHub の決まり）ので、Cut Release からは workflow_call で呼んでいる。

### 決まった時刻に起こす（launchd）

GitHub の schedule は混んでいると遅れる（12/15 は約 20 時間）。遅れに左右されないよう、オーナーの Mac から決まった時刻に起こす:

```sh
sh scripts/release-kick.sh install   # 日本時間 3:07 に dev-build.yml、13:07 に release-cut.yml -f kind=daily -f dry_run=false
sh scripts/release-kick.sh status    # 読み込まれているかと、最後のログ（~/Library/Logs/gnosis-echo-release-kick.log）
sh scripts/release-kick.sh uninstall
```

起こすのはその Mac の `gh` の人（版出しは承認する人でないと止まる）。眠っていた時刻の分は起きたときに 1 回動き、電源が切れていた日は schedule が拾う。
同じ日の 2 回目は何もしない（版出しは枠の印、開発版は main が進んでいなければ作らない）。

### mac のランナーが付かないとき

GitHub の mac（`macos-latest`、Apple Silicon）は混むと付かないまま 15 分で打ち切られる（"The job was not acquired by Runner of type hosted"。2026-12-15 の開発版）。
開発版は落ちた回を消して最大 3 回まで起こし直し、版出しは 15:07 の予備の回が作り直す。それでも付かない日が続くなら、
リポジトリ変数 `ECHO_MAC_RUNNER` に mac を作るランナーの `runs-on`（JSON）を入れると、そこで作る（例: オーナーの Mac に self-hosted runner を入れて
`["self-hosted","macOS","ARM64","gnosis"]`）。self-hosted で正式な回を作ると署名の秘密がその Mac で使われるので、入れるかはオーナーが決める。

## 毎晩の開発版（Dev Build）

`.github/workflows/dev-build.yml`（Orca の hourly-mac-build に寄せた形）が日本時間 3:07 に、main の先頭が前の開発版からアプリの中身を変えていれば、
正式と同じく署名（mac は公証も。Windows は正式と同じ扱い）して mac・Windows・Linux の CLI を作り（テストも回す）、pre-release `dev-<日付>-<コミット>` に置き、
R2 の開発版のフィード `dev-mac.yml` / `dev.yml` にも置く。版は次の patch の pre-release（`0.2.6-dev.20261215`）。
新しい順に 14 本だけ残す（2 週間さかのぼって、どこで壊れたかを探せる）。手で作るときは `gh workflow run dev-build.yml -f force=true`。
起こすのは launchd が主で schedule は予備（上の「決まった時刻に起こす」）。Release は draft で作り、全部の OS がそろったら公開する。
そろわなければ消して（mac の無い開発版を残さない）、最大 3 回まで起こし直す。

アプリのメニュー（mac は gnosis-echo メニュー）の **「受け取る版」** で、どのフィードを見るかを選ぶ:

| 受け取る版 | 見るフィード | 届くもの |
| --- | --- | --- |
| 正式版（既定） | `latest-mac.yml` / `latest.yml` | 寝かせ終えて正式に上げた版 |
| 先行版 | `rc-mac.yml` / `rc.yml` | 毎日の版出しの rc |
| 開発版（毎晩） | `dev-mac.yml` / `dev.yml` | 毎晩の開発版 |

まだ選んでいない PC は、入っている版が開発版（`-dev.` を含む）なら開発版を、それ以外は正式版を見る（開発版の dmg を入れれば以後は開発版を追う）。
選んだフィードがまだ無い配信先では正式版を見る。版は下げない（開発版から正式版に戻しても、正式版が開発版より新しくなるまで入れ替わらない）。
R2 のサイトのダウンロード欄・`latest*.yml` は開発版で変わらない。開発版の署名と R2 は main の run だけ（ほかのブランチで回すと未署名で作って R2 に置かない）。

## 予備: release ブランチで出す

Cut Release が使えないとき（Environment に main を足す前など）の道。`release` ブランチに入ったものが利用者に届く。
main で `apps/desktop/package.json` の version を上げる PR をマージし、main から `release` への PR をマージすると、Actions の **Package** が次を順に行う:

1. plan: 起こした人が承認する人か、出す版がいま配っている版（`https://gnosis-echo.com/api/release`）より新しいかを見る（`apps/site/scripts/release-version-check.mjs`）。`v<版>` の **draft** Release を作る（前の回が R2 に置く前に止まった draft は作り直す）
2. build（mac・Windows）: Environment「release」の秘密を使って `ECHO_RELEASE=1` で作る。mac は署名・公証（dmg も）、Windows は Artifact Signing で署名（下の「Windows の署名」）。テストが落ちたら出さない。
   Windows は作ったインストーラーを無人で入れ、同梱ブラウザ・更新の配信先（`app-update.yml`）があり起動して落ちないことを確かめる（実機に入れて確かめる代わり）。
   署名した exe は、入れた echo が更新を受け取るときと同じ照合（electron-updater。`apps/desktop/scripts/verify-win-signature.cjs`）を通ることも確かめる
   Linux の CLI（`gnosis-echo-cli-<版>-linux-x64.tar.gz` と `.sha256`。`packages/cli/scripts/pack-linux.mjs`）も ubuntu で作り、解いた CLI だけで echo-test/site を全部回してから添付する（help の「CI（Linux）で使う」と同じ手順）
3. publish: draft の成果物を落とし、GitHub が空白を `.` にした名前を戻して（`restore-asset-names.mjs`）R2 に置く（`apps/site/scripts/upload-release.mjs`。公開ロック → 公開中の版より古くないか → 版入りのファイル → サイト経由で sha512 を確かめ → 最後に `latest*.yml`）。置く前に公開していた `latest*.yml` の控えを `previous-feeds.tar.gz` として Release に添付し、Release を公開する（タグ `v<版>` ができる。リポジトリが private の間は Release も外からは見えない）

Cut Release の build・publish も同じ手順（publish が `--channel rc` で置くところと、pre-release で公開するところだけ違う）。

`latest*.yml` を R2 に置いた瞬間に、配った版へ自動更新が届き、サイトのダウンロード欄も新しい版を指す。サイトのトップは Worker が R2 を見て、配布物があればダウンロード欄・無ければ「準備中」を出すので、最初の版で設定を切り替える PR は要らない（`apps/site/worker/index.mjs` の `homePage`）。

main を release に入れる前に、**main の最新の CI が Windows も含めて緑で、Issue `main-red` が開いていないこと**を確かめる（Cut Release はこれを自動で見る）。

- 秘密を読めるのは Environment「release」の Deployment branches（`release`、Cut Release を使うなら `main` も）の run だけ。手動の `draft_release` も release ブランチで回す
- 正式な回（release の push・`draft_release`）は、起こした人が承認する人（`.github/CODEOWNERS` の `*` の行）でなければ plan で止まる。
  非公開の間は Free プランで Environment の承認（Required reviewers）もブランチの保護も使えないため、組織で書ける人なら誰でも release に push できる。
  これはワークフローの中の確かめなので、release ブランチのワークフローそのものを書き換えた push には効かない。public にしたら Environment の承認と release の Ruleset を足す（#559）
- 途中で落ちたら、直して version を上げ直すか、同じ run を Re-run する（R2 に置いた分は照らして飛ばす）
- 不具合で前の版に戻すときは下の「前の版に戻す」
- リポジトリは public なので `site.config.mjs` の `released` は true（GitHub へのリンクを出す）
- 実機でしか見られないのは Windows の SmartScreen の見え方だけ。サイトの案内（`apps/site/src/help/startup-warning.md`。`site.config.mjs` の `windowsSigned` で署名あり / なしを切り替える）と合っているかを、版を出した後に一度見る

置き場（Environment「release」）:

| 名前 | 種類 | 中身 |
| --- | --- | --- |
| `MAC_CERTS` / `MAC_CERTS_PASSWORD` | シークレット | Developer ID Application の証明書（.p12 の base64）とそのパスワード |
| `APPLE_API_KEY_P8` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER` | シークレット | App Store Connect の API キー（.p8 の中身）・キー ID・Issuer ID（公証） |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | シークレット | R2 の API トークン（Object Read & Write、バケット `gnosis-echo-releases` だけ） |
| `ECHO_UPDATE_URL` | 変数（リポジトリ） | `https://gnosis-echo.com/update` |
| `ECHO_AUTO_RELEASE` | 変数（リポジトリ） | 毎日の版出し: `on`（上げる + rc）/ `rc`（rc だけ）/ `off`・未設定（止める） |
| `ECHO_RC_SOAK_HOURS` | 変数（リポジトリ） | rc を正式に上げるまで寝かせる時間（未設定は 20） |
| `ECHO_WIN_SIGN_ENDPOINT` / `ECHO_WIN_SIGN_ACCOUNT` / `ECHO_WIN_SIGN_PROFILE` / `ECHO_WIN_PUBLISHER` | 変数（Environment） | `jpe.codesigning.azure.net` / `gnosisecho` / `gnosis-public` / `GNOSIS, LIMITED LIABILITY COMPANY`（Windows の署名） |
| `AZURE_CLIENT_ID` / `AZURE_TENANT_ID` / `AZURE_SUBSCRIPTION_ID` | 変数（Environment） | 署名に使うマネージド ID `gnosis-echo-github-signer` とテナント・`gnosis-echo-prod`（OIDC で入るので秘密は無い） |
| `ECHO_WIN_ALLOW_UNSIGNED` | 変数（リポジトリ） | 消した（2026-12-18、Actions で署名できるようになったため）。置くと署名の変数が無い回でも未署名の Windows 版を正式に作れてしまう |
| `CLOUDFLARE_ACCOUNT_ID` | 変数（リポジトリ） | gnosis の Cloudflare アカウント（サイトのデプロイと同じ） |

## 前の版に戻す

`latest*.yml` を置いた瞬間に配った版へ更新が届くので、出した後に不具合が分かったら更新フィードだけ前に戻す（既に入れ替えた人は戻らない。次の版で直す）。
Release に添付した `previous-feeds.tar.gz`（置く前に公開していた `latest*.yml` と、OS ごとに「控えた / 公開前は無かった」の `manifest.json`）を使う:

```bash
gh release download v<版> -p previous-feeds.tar.gz -D /tmp/echo-restore && mkdir -p apps/desktop/release && tar -xzf /tmp/echo-restore/previous-feeds.tar.gz -C apps/desktop/release
read -rs R2_ACCESS_KEY_ID && read -rs R2_SECRET_ACCESS_KEY && export R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
export CLOUDFLARE_ACCOUNT_ID=<gnosis のアカウント ID>
node apps/site/scripts/upload-release.mjs apps/desktop/release --restore
```

最初の版（0.1.0）は両 OS とも公開前に無かったので、両方の yml を消して「更新なし」に戻す（サイトのダウンロード欄も「準備中」に戻る）。
**版入りのファイルは一度置いたら置き換えない**（Worker が 1 年間変わらないものとして返す）。直した版は version を上げて出す。

公開と復旧は R2 の `.publish.lock` で一つずつ実行する。強制終了などでロックが残ったときは、Actions の Package も手元も動いていないことを確かめ、Cloudflare のバケット画面で `.publish.lock` だけ消してやり直す。

## 手元から出す（Actions が使えないとき）

Actions が止まっているときだけ。release の CI/CD と同じものを手元で作って置く（`apps/desktop/release/` は先に空にする）:

```bash
git switch release && git pull && rm -rf apps/desktop/release
export ECHO_RELEASE=1 ECHO_UPDATE_URL=https://gnosis-echo.com/update
CSC_NAME="GNOSIS, LIMITED LIABILITY COMPANY (YDVYGLKK89)" \
APPLE_API_KEY=~/.appstoreconnect/private_keys/AuthKey_<キー ID>.p8 APPLE_API_KEY_ID=<キー ID> APPLE_API_ISSUER=<Issuer ID> \
make package-mac
az login && ECHO_WIN_SIGN_ENDPOINT=jpe.codesigning.azure.net ECHO_WIN_SIGN_ACCOUNT=gnosisecho ECHO_WIN_SIGN_PROFILE=gnosis-public \
ECHO_WIN_PUBLISHER="GNOSIS, LIMITED LIABILITY COMPANY" make package-win   # 下の「Windows の署名」
npm run pack:linux -w @gnosis-echo/cli && cp packages/cli/release/gnosis-echo-cli-* apps/desktop/release/   # Linux の CLI（mac で作るとキーチェーンの部品は入らない。秘密は環境変数で渡す形になる）
read -rs R2_ACCESS_KEY_ID && read -rs R2_SECRET_ACCESS_KEY && export R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
export CLOUDFLARE_ACCOUNT_ID=<gnosis のアカウント ID>
node apps/site/scripts/upload-release.mjs apps/desktop/release
```

`make package-win` はテストもインストールの確かめもしないので、Windows の実機に入れて起動を見てから置く。wrangler の `r2 object put` は 300 MiB までで配布物は置けない（aws CLI を使う）。

## 正式でない回（ci-<ブランチ名>）

`draft_release` を付けずに手動実行した回と、`v*` タグを push した回は、正式リリースではない
**pre-release `ci-<ブランチ名>`**（例 `ci-main`）に成果物を置く。同じブランチで次に回すと作り直される
（古い添付は消える）。人に試してもらう Windows 版の exe はここから取る:
`https://github.com/gnosis-inc/gnosis-echo/releases/tag/ci-main`（private なのでリポジトリを見られる
GitHub アカウントが要る。見られない人には、ダウンロードして渡す）。
タグの push はタグと `package.json` の version が食い違っていたら失敗する。

成果物を Actions の artifact に置かないのは、artifact が組織の保存量（Free プランは 500MB/月）に
数えられ、1 回 600〜800MB の配布物ではすぐ上限に当たって upload が失敗するため（2026-10-18 に発生）。
Release の添付ファイルは数えられない。

## 手元で署名・公証する（Actions が止まっている間）

Apple Developer Program は会社名義（GNOSIS, LIMITED LIABILITY COMPANY、チーム ID `YDVYGLKK89`）。
署名の証明書「Developer ID Application」は作った Mac のログインキーチェーンにあり、公証は App Store Connect の
チームキー（.p8）で行う。どちらも Account Holder にしか作れない。

```bash
CSC_NAME="GNOSIS, LIMITED LIABILITY COMPANY (YDVYGLKK89)" \
APPLE_API_KEY=~/.appstoreconnect/private_keys/AuthKey_<キー ID>.p8 \
APPLE_API_KEY_ID=<キー ID> APPLE_API_ISSUER=<Issuer ID> \
make package-mac
```

- 署名（同梱の Chromium の中まで）→ 公証（Apple に送って数分〜十数分待つ）→ アプリに staple → dmg を署名 → dmg を公証して staple（`scripts/notarize-dmg.mjs`。`latest-mac.yml` の dmg の sha512・size も合わせ直す）、の順に進む。
  初回は codesign が鍵を使ってよいかキーチェーンが聞くので「常に許可」。
- 署名するのは実行ファイル・ライブラリ・バンドルだけ（`electron-builder.config.cjs` の `signIgnore`）。
  資料ファイル（locale.pak・.bcmap・.dat など約 1,000 件）まで 1 つずつ署名すると署名だけで約 5 分かかる。
  資料ファイルはそれを含むバンドルの署名（CodeResources）で守られるので、外しても検証・公証は通る。
  外す一覧に実行コード（Mach-O）が当たると `afterPack` の番人がビルドを止めるので、そのときは一覧から拡張子を外す。
- 確かめ方: `spctl -a -vvv -t exec apps/desktop/release/mac-arm64/gnosis-echo.app` が `accepted` /
  `source=Notarized Developer ID`。dmg は `spctl -a -vvv -t open --context context:primary-signature <dmg>`。Apple 側の記録は `xcrun notarytool history --key … --key-id … --issuer …`。
- 証明書が「有効」に見えない（`security find-identity -v -p codesigning` が 0 件）ときは中間証明書が足りない:
  https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer をログインキーチェーンに入れる。
  キーチェーンアクセスで iCloud を選んだまま .cer を開くと -25294 で入らない。
- 「ソースから更新」の手元ビルド（`build-local.mjs`）も、キーチェーンにこの証明書があれば署名する（公証はしない）。
  署名が版をまたいで同じなので、更新のたびにキーチェーンの許可を聞かれない。

## Windows の署名（Azure の Artifact Signing）

**決定（2026-11-03）: 証明書会社の OV 証明書ではなく Artifact Signing を会社名義で使う。** 署名の情報は手元の PC に置く。

| | Artifact Signing | OV 証明書（国内の代理店） |
| --- | --- | --- |
| 費用 | Basic 月 9.99 USD（月 5,000 署名） | 年 6〜10 万円台 + トークン |
| 秘密鍵 | Azure の中（持たない） | USB トークンかクラウド HSM。.pfx では発行されない |
| mac からの署名 | jsign で可 | トークンは挿した PC だけ |
| SmartScreen | どちらも実績がたまるまで警告が出うる。発行元の名前は出る | 同左 |

- 日本の法人が対象に入っている（[公式の手順](https://learn.microsoft.com/azure/artifact-signing/quickstart)の前提。「日本は対象外」と書く記事は古い）。
  無料・試用・スポンサーの Azure サブスクリプションでは使えない。審査は 1〜20 営業日。
- 発行される証明書は有効 3 日で毎日入れ替わる。タイムスタンプを付けるので、期限が過ぎても署名は有効なまま。
- EV 証明書は SmartScreen を飛ばせなくなったので検討しない。SignPath Foundation（OSS 向け無償枠）は、発行元が会社名にならないので使わない。

### 用意（人の作業）

ポータルでだけできる。代表者の身分証の確認（Microsoft Authenticator）があるので、本人が行う。

1. 従量課金の Azure サブスクリプションを作り、`Microsoft.CodeSigning` を登録する。
2. Japan East に Artifact Signing アカウントを Basic で作る（endpoint は `jpe.codesigning.azure.net`）。
3. 自分に「Artifact Signing Identity Verifier」のロールを付け、Identity validations → Organization → Public で申請する。
   事業者番号は法人番号、メールは自社ドメイン（配布リスト不可、リンクは 7 日で切れる）。後から直せないので、英文の社名は登記・公開情報に合わせる。
4. 完了したら Public Trust の Certificate profile を作り、署名する人に「Artifact Signing Certificate Profile Signer」を付ける。

### 置いてあるもの（2026-12-18）

| もの | 値 |
| --- | --- |
| サブスクリプション / リソースグループ | `gnosis-echo-prod` / `gnosis-echo-signing` |
| 署名アカウント（Basic・Japan East） | `gnosisecho`（endpoint `jpe.codesigning.azure.net`） |
| 証明書プロファイル（Public Trust） | `gnosis-public`。CN = `GNOSIS, LIMITED LIABILITY COMPANY` |
| Actions が入る ID | ユーザー割り当てのマネージド ID `gnosis-echo-github-signer`。フェデレーション資格情報の subject は `repo:gnosis-inc@265273809/gnosis-echo@1353240392:environment:release` だけで（この組織の OIDC の札は組織・リポジトリの番号つきの形で来る。番号なしの形では AADSTS700213 で入れない）、権限は `gnosis-public` への「Artifact Signing Certificate Profile Signer」だけ |

### Actions で署名する（ふだんの道）

正式な回（Cut Release・Dev Build・release ブランチ・`draft_release`）の Windows ジョブが、Environment「release」の変数で署名する（`package.yml`）。

1. Prepare signing: 版を固定した jsign の jar を落としてハッシュで確かめ、`ECHO_JSIGN_JAR` に渡す（`scripts/sign-win.cjs` が `java -jar` で動かす）。openssl も探して `ECHO_OPENSSL` に渡す
2. Azure login: `azure/login` で OIDC で入る。秘密は置かない
3. Package: 頭で署名のトークンを 1 回だけ取って `ECHO_WIN_SIGN_TOKEN` に入れてから electron-builder を動かす。
   GitHub の OIDC の札は数分で切れ、パッケージの途中で az がトークンを取り直せないため（トークンは 1 時間ほど持つ）
4. Verify signature: 入れたあとに、全部の exe の署名が Valid か、入れた echo が更新を受け取るときと同じ照合（electron-updater の `verifySignature` と `app-update.yml` の `publisherName`）を通るか、違う名前では通らないかを見る（`scripts/verify-win-signature.cjs`）

正式でない回（`ci-<ブランチ>`）は Environment を使わないので変数が無く、未署名のまま作る。
Dev Build は main を毎晩この道で署名するので、**main へのマージの審査が実質の署名の門**になる（mac の署名と同じ）。

### 手元で署名する（Actions が止まっている間）

```bash
brew install jsign
az login
ECHO_RELEASE=1 ECHO_UPDATE_URL=https://gnosis-echo.com/update \
ECHO_WIN_SIGN_ENDPOINT=jpe.codesigning.azure.net ECHO_WIN_SIGN_ACCOUNT=gnosisecho \
ECHO_WIN_SIGN_PROFILE=gnosis-public ECHO_WIN_PUBLISHER="GNOSIS, LIMITED LIABILITY COMPANY" \
make package-win
```

- 秘密はどこにも保存しない（`az login` のトークンを都度使う）。署名する人には `gnosis-public` への「Artifact Signing Certificate Profile Signer」が要る。
- 手元は mac から行う（Windows の手元は未確かめ。`sign-win.cjs` は az.cmd をシェル経由で起こすようにしてある）。4 つの変数が一部だけのときはビルドが失敗する。
- `make package-win` はテストを回さないので、署名した版を Windows に入れ、同梱ブラウザでテストを 1 件実行して確かめてから公開する。

### 注意

- `ECHO_WIN_PUBLISHER` が証明書の CN と違うと、**出したあとの自動更新がすべて失敗する**。署名した exe に名前が入っていなければビルドが止まり（`sign-win.cjs`）、
  Actions では electron-updater と同じ照合も通す（上の 4）。社名のカンマは `builder-util-runtime` の `parseDn` が引用符つきの CN として読むので一致する（2026-12-18 に手元で確かめた）。
- 未署名で出した版（0.1.0〜）には `publisherName` が無いので、最初の署名版への更新は発行元を照らさずに入る。照合が効くのはその次の版から。
- サイトの案内は `apps/site/site.config.mjs` の `windowsSigned` で切り替える。**署名した版が正式（latest）として配られてから** true にする。
  先に切り替えると「不明な発行元なら echo ではない」と案内しながら未署名の版を配ることになる。
- 1 回のビルドで署名するのは exe 15 件（本体・インストーラー・アンインストーラー・同梱ブラウザの exe など。自己署名の証明書で数えた）。Basic の枠（月 5,000 署名）に十分収まる。
  DLL と `.node` は署名しない。Windows 11 の Smart App Control が有効な PC で止められないかは未確認。
- 署名して間もない間は、SmartScreen が実績不足で警告を出しうる（発行元の名前は出る）。
- 確かめ方: Windows で `signtool verify /pa /v <exe>`、またはプロパティの「デジタル署名」。手元の mac では `sign-win.cjs` の `signedBy`。

## 手元での確認（配信サーバーを立てる）

```bash
cd apps/desktop
ECHO_UPDATE_URL=http://127.0.0.1:47811/feed npm run package:mac   # http は localhost だけ許可
mkdir -p /tmp/feed/feed && cp release/latest-mac.yml release/*.zip /tmp/feed/feed/
# latest-mac.yml の version を今より大きくしてから
(cd /tmp/feed && python3 -m http.server 47811 --bind 127.0.0.1)
open release/mac-arm64/gnosis-echo.app   # メニュー → アップデートを確認…
```

## ソースから更新（手元でビルドした版）

配信先も署名も無い開発中の版のための仕組み。**手元でビルドした mac 版・Windows 版**は、ビルド元リポジトリの main が
進むとタイトルバーの左に「更新があります」と出し、押すと開く「main に新しい変更が N 件あります」の「更新する」でその PC 上でビルドし直して
自分を入れ替える。マージのたびに手で `package:dir` → `/Applications` に差し替える（Windows なら
`git pull` → `npm run build` → `npm run dev` をやり直す）作業の代わり。

| 何 | どこ |
| --- | --- |
| 実装 | `apps/desktop/src/main/app/source-updater.ts`（git・ビルド・入れ替え）/ `source-policy.ts`（判断）/ `swap-scripts.ts`（入れ替えスクリプト。sh と PowerShell） |
| ビルド手順 | `apps/desktop/scripts/build-local.mjs`（`npm run package:local`。人が手で作るときも同じ） |
| 作業フォルダ | mac `~/Library/Caches/jp.gnosis.echo.source-update/` / Windows `%LOCALAPPDATA%\gnosis-echo\source-update\`（`repo/` = clone と node_modules、`update.log`、`previous/` = 入れ替え前の版 1 世代） |

- **対象になる版**: ビルド時に「コミット」と「origin の URL」を main に焼き込む（`electron.vite.config.ts`）。
  配信先（`ECHO_UPDATE_URL`）が無く、CI 以外でビルドした mac 版（.app）と Windows 版（フォルダ形式の
  `win-unpacked`）がこの方式になる。配信先があるビルドは今までどおり配信版の更新、CI の未署名ビルドは
  更新確認なし。Windows の portable 版（単体 exe）は一時フォルダに展開されて動くので対象外。
- **確認**: 起動 15 秒後、以後 5 分おき、ウィンドウが前面に来たとき（前回から 5 分以上あいていれば）。
  作業フォルダの clone を `git fetch` して、焼き込まれたコミットと origin の既定ブランチを比べる。
  数えるのはアプリの中身（`apps/desktop`・`packages`・ルートの `package.json` / `package-lock.json` /
  `tsconfig.base.json`。`source-policy.ts` の `APP_SOURCE_PATHS`）に触れたコミットだけで、サイト・docs・CI
  だけのマージでは知らせを出さない。
  開発版（`gnosis-echo-dev`、docs/development.md「開発版と配布版を分ける」）も同じ方式で、作業フォルダだけ別（mac は `jp.gnosis.echo.dev.source-update/`）。
  認証は利用者の git の設定に任せる（ターミナルで `git fetch` が通ることが前提。Windows は Git Credential
  Manager に入っている資格情報を使い、ダイアログは出さない）。
- **ビルド**: clone を新しいコミットに合わせ、**そのコミットに入っている** `build-local.mjs` を呼ぶ。
  手順をアプリ側に持たないので、ビルド手順を変えても古いアプリから新しい版を作れる。そのかわり
  `build-local.mjs` の引数（`--seed-from`）と出力の目印（`::step::` / `::app::`）は変えないこと。
  同梱ブラウザ（約 550MB）は動いているアプリから引き継ぐので、Playwright の版が同じなら
  ダウンロードは起きない。lockfile が前回と同じなら `npm ci` も飛ばす。Node.js 22.13 以上と npm が要る。
- **入れ替え**: ビルドが済んだらそのままアプリを終了（「更新する」の 1 回で済む） → 今の版を `previous/` に退避 → 新しい版を同じ場所に置く →
  起動し直す。新しい版が起動しないときは `previous/` の中身（mac は `gnosis-echo.app`、Windows は
  フォルダ）を元の場所に戻せば前の版に戻る。Windows でアプリと作業フォルダが別のドライブにあるとき（アプリは D:、
  作業フォルダは C: など）は、別ドライブへの移動が rename でなくコピー（1GB 近く）になるので、ビルドが済んだら
  アプリが動いている間に新しい版をアプリの隣（`<フォルダ>.new`）へ写し、終了後は同じドライブの中の rename だけで
  入れ替える。前の版も隣（`<フォルダ>.previous`）へ逃がしてから起動し直し、そのあとで `previous/` へ運ぶ
  （運べなければ隣に残り、`update.log` に書く）。
  入れ替えは本体のほかに同じフォルダから動くプロセス（ランナー・同梱ブラウザ・クラッシュ収集、端末や時刻のきっかけから動いている
  CLI とそのブラウザ）が終わるのを待つ（最長 60 秒）。残っていれば止めずに入れ替えをやめ、前の版を起動し直す（保存の途中かも
  しれないものを強制終了しない。何が動いていたかは `update.log` に。知らせは「再起動して更新」に戻るので、終わってから押し直す）。
  隣の `.new` / `.previous` は入れ替えが置いた印（`.gnosis-echo-swap`）のあるフォルダ本体だけを消し、印の無いものやリンクは触らない。
  ウイルス対策・索引がファイルを掴んでいる間は 1 秒おきに最長 60 秒やり直す。
  作業フォルダの中（clone の `release/`）から起動した版は、ビルドが自分自身を消してしまうので断る。
- **main に無い変更を含む版**（作業ブランチや未コミットの変更からビルドした版）は、更新すると main の内容に
  置き換わる。更新のお知らせにその旨を出す。
- 失敗したときはお知らせの「ログを開く」で `update.log` が開く。

最初の 1 回だけは手で入れる（この仕組みが入った版でないと自分を更新できないため）:

```bash
# macOS
npm run package:local -w @gnosis-echo/desktop -- --seed-from /Applications/gnosis-echo.app
# アプリを終了してから（上書きコピーだと古い版のファイルが残るので、先にどかす）
mv /Applications/gnosis-echo.app ~/.Trash/
mv apps/desktop/release/mac-arm64/gnosis-echo.app /Applications/
```

```powershell
# Windows（PowerShell。git と Node.js 22.13 以上が入っていること。D:\gnosis\gnosis-echo に clone してある前提）
cd D:\gnosis\gnosis-echo
npm run package:local -w @gnosis-echo/desktop            # 2 回目以降は -- --seed-from D:\gnosis\gnosis-echo-app
# 出来上がった apps\desktop\release\win-unpacked をリポジトリの外に置き、そこから起動する
# （リポジトリの中に置いたままだと、次に手で package:local したときに消される）
Move-Item apps\desktop\release\win-unpacked D:\gnosis\gnosis-echo-app
& D:\gnosis\gnosis-echo-app\gnosis-echo.exe
```

以後は `npm run dev` ではなく `D:\gnosis\gnosis-echo-app\gnosis-echo.exe` を使う（ショートカットを作っておく）。
main が進むとタイトルバーに知らせが出て、開いて「更新する」を押すとビルドして、済んだら再起動して入れ替わる。

## 公開前の実物での確認（2026-11-04、#557）

対象はコミット `06b3cbd` の macOS arm64 版。版の数字だけを `0.0.2`（A）・`0.0.3`（B）に変え、
`ECHO_RELEASE=1`・`ECHO_UPDATE_URL=https://gnosis-echo.com/update` で署名・公証した。
確認機は macOS 26.5.1 / Apple Silicon。普段使うアプリとは別の場所に A を入れ、専用の userData で起動した。
この記録は **mac と配信の確認分だけ**。Windows の確認が済むまで #557 と公開前の条件は完了にしない。

### mac のアプリ内更新

- A・B ともアプリと dmg が `spctl` で accepted / Notarized Developer ID。
  署名者は `GNOSIS, LIMITED LIABILITY COMPANY (YDVYGLKK89)`。
- A の更新モードは auto。画面が使う更新 API を呼び、`available`（0.0.3）→ `downloading` → `downloaded`（100%）を確認した。
  B の zip は 409,140,811 bytes。初回なので差分用の旧 zip がなく、全体を取得した。
- Squirrel.Mac への引き渡し（`nativeUpdater.update-downloaded`）と入れ替えが成功し、配置先の版が 0.0.3 になった。
  自動再起動は検知してすぐ停止し、専用 userData を指定して起動し直した。更新 API の currentVersion=0.0.3・mode=auto と、
  入れ替え後のアプリの `spctl` accepted / Notarized Developer ID を確認した。
  引数なしの自動再起動で画面が使えるところまでは確認していない（通常の保存先を使わせないため）。
- D1 の channel=update・`gnosis-echo-0.0.3-arm64-mac.zip` は count=1。

### `/dl/` の本番での確認

`gnosis-echo-0.0.2-arm64.dmg`（422,032,790 bytes）を R2 に置き、`https://gnosis-echo.com/dl/` で確認した。

| 要求 | 結果 |
| --- | --- |
| HEAD | 200。Content-Length が実物と一致、Accept-Ranges: bytes、attachment のファイル名も一致 |
| Range: bytes=1000-1999 | 206、Content-Range と 1,000 bytes の内容が実物と一致 |
| Range: bytes=0-999 | 206、先頭からの要求として数えた |
| 全体の GET | 200、422,032,790 bytes。ローカルとのバイト比較と SHA-512 が一致（約26秒） |
| If-None-Match | 304 |
| D1 の downloads | 日付 2026-11-04・channel=dl・上記ファイルの count=2。全体と先頭 Range だけを数え、HEAD・続きの Range・304 は増やさなかった |

### 後片付け

- 更新の告知 `latest-mac.yml` を先に、続いて A・B の配置した zip / dmg / blockmap を R2 から削除した。
  `/update/latest-mac.yml`・B の zip・`/dl/` の A の dmg が 404 に戻ったことを確認した。
- 300MiB を超える zip / dmg は通常の Wrangler のアップロード上限に当たったため、認証付きの一時 Worker から
  50MiB ずつ R2 に multipart で配置した。一時 Worker は確認後に削除した。
- D1 の上記 dl=2 / update=1 の試験用2行を、日付・入口・ファイル名を指定して削除した。
- 試験用アプリ・配布物・更新キャッシュを手元から削除し、ビルド時だけ変えた package.json の版を元に戻した。
  試験用ファイル名は正式公開で使い回さない（取得済みのキャッシュが残ることがある）。

### 残る確認

- mac は通常の保存先を使える検証環境で、引数なしの自動再起動から画面が使えるところまで確認する。
- Windows は #431 の Public Trust 証明書プロファイルが未作成のため未実施。
  署名した2版を作り、実機で更新と `ECHO_WIN_PUBLISHER` / 証明書 CN の一致（社名のカンマを含む）を確かめる。
- Intel Mac は今回の確認対象外。

## 既知の制約

- mac は `macos-latest`（Apple Silicon）でだけビルドしている。Intel Mac 向けは同梱ブラウザが別物のため未対応。
- electron-updater は初回の確認時に `userData/.updaterId`（ランダムな ID）を作り、本来は
  `x-user-staging-id` ヘッダで配信先に毎回送る。端末を識別できてしまうため、echo では固定値で上書きしている
  （送られるのは全端末で同じ値。段階配信の抽選は手元の ID で行われるので影響しない）。
