# OSS 公開の当日（スイッチの入れ方）

ここにはリポジトリ側の仕組みと手順だけを書く。
公開の日にやるのは `scripts/publish.mjs` のスイッチを入れることだけにし、中身は前もって `status` / `check` / `ruleset --dry-run` で試せる。

## 仕組み

| コマンド | 何をする | private のままでも |
| --- | --- | --- |
| `node scripts/publish.mjs status` | 公開か・Discussions・Ruleset・Actions の承認制・脆弱性の報告口・secret scanning・Dependabot・CODEOWNERS の誤りを出す | できる |
| `node scripts/publish.mjs check --words-file <ファイル> --domains <ドメイン>` | 読むだけの検査（下）。見つかれば 1 で終わる | できる |
| `node scripts/publish.mjs fresh --words-file <ファイル> [--yes]` | 履歴を引き継がない 1 コミットを作って検査し、`--yes` なら非公開で空の新しいリポジトリへ push して変数・Environment・ラベル・版の下限を写す（下の「履歴を引き継がずに公開する」） | できる |
| `node scripts/publish.mjs discussions` | Discussions を開く | できる（2026-11-04 に開いた） |
| `node scripts/publish.mjs public --yes` | 検査し、#561 完了・Actions 停止を確認して **public にする（戻せない）** | — |
| `node scripts/publish.mjs ruleset [--dry-run]` | main と `v*` タグの Ruleset を作る・更新する（名前 `main` / `release tags`、何度でも） | 403（Free プランは public だけ） |
| `node scripts/publish.mjs settings` | 初回の貢献者の Actions を承認制・Actions の PR 承認を off・脆弱性の非公開報告・secret scanning と push protection・Web 編集の sign-off・Dependabot | 一部 422/404 |
| `node scripts/publish.mjs verify` | `ci.yml` を 1 回手で回して待ち、main に効いている rules を出す | できる（課金が通れば） |
| `node scripts/publish.mjs all --yes --words …` | check → discussions → public → ruleset → settings。検査・#561 の完了・Actions の停止を確認してから公開。秘密の移行後に verify は別途実行 | — |

GitHub の操作は `gh`（リポジトリの admin のアカウントで）。

### Ruleset `main` の中身

| 規則 | 設定 | 効くのは |
| --- | --- | --- |
| `deletion` / `non_fast_forward` | main を消せない・force push できない | 全員（bypass 以外） |
| `pull_request` | PR 必須、承認 1 で **CODEOWNERS の承認が要る**（全ファイルの受け手は本人）、承認の後に push されたら承認を消す（`dismiss_stale_reviews_on_push`・`require_last_push_approval`）。マージの形は絞らない | bypass 以外 |
| `required_status_checks` | `result`（ci.yml の集約）と `signoff`（dco.yml。fork 以外は skipped = 成功扱い）。GitHub Actions からの報告に限る | bypass 以外 |
| bypass | リポジトリの **admin ロール**を **PR 経由でだけ**（直接の push・force push は admin もできない） | 本人と、本人のアカウントで動くエージェント |

- エージェントの PR は GitHub App `gnosis-snail`（コードと PR の書き込みだけ・このリポジトリだけ・bypass なし）が出す。リスク 3 は本人が Approve → Merge で入れる（bypass は要らない）。リスク 0・1・2 は本人のアカウントで `npm run review -- <PR> --merge` を回すと、下と同じ道で入る。`.github/workflows/` を変える PR だけは、App に権限が無いので本人のアカウントで出す。
- 本人が作った PR は、本人のアカウントで（エージェントも）`npm run review -- <PR> --merge` を回し、リスク 0・1・2 なら承認なしで入る。GitHub では自分の PR を承認できないので、マージの API で bypass を使う（`gh pr merge` は bypass を使わずに止まる）。それ以外の人の PR には bypass を使わず、承認が要る。ただし **CI の `result` が成功するまで、bypass があってもマージしない**（`scripts/review.mjs` の `blockingChecks`。未開始・実行中・失敗も止める）。
- 外の人の PR は、CI（`result`）と DCO（`signoff`）が緑で、本人の承認が付くまでマージできない。流れは「本人が差分を見て CI を許可し、Approve → `npm run review -- <PR> --merge`」で、リスク 0・1・2 ならそのまま入り、3 は本人がマージする。Approve が最新のコミットに無ければ、AI のレビューも始まらない。Dependabot の PR も同じ門を通る（守りは [docs/review/README.md](review/README.md#外の人の-pr)）。
- fork の PR は `ci.yml`・`dco.yml` を自分で書き換えて `result`・`signoff` を緑にできる（`pull_request` は PR 側の定義で動く）。だから CODEOWNERS（`.github/` と `scripts/` を含む）の承認を必須にし、Actions に PR を承認させない（`settings`）。
- `v*` タグの Ruleset `release tags`: 作る・消す・動かすのは admin だけ。public では write の人が誰でもタグを打って `package.yml` に署名の秘密（`MAC_CERTS`・`APPLE_*`・`RELEASE_TOKEN`）を使わせられるため。署名の秘密は Environment `release`（使えるのは main と release ブランチだけ）に置いてある。新しいリポジトリでは人が入れ直す（下の手順）。
- ジョブの名前（`result` / `signoff`）を変えたら `REQUIRED_CHECKS` も変える（`scripts/publish.test.mjs` が見張る）。
- 組織の既定の権限は write なので、メンバーも main には PR でしか入れられない。メンバーのブランチからの PR は DCO の対象外（dco.yml）。

### check が見るもの

1. gh のアカウントが admin か
2. 開いている PR の一覧（公開すると履歴を触りにくくなるので、入れるものは先に入れる）
3. 全ブランチ・タグと閉じた PR の中身（`refs/pull/*/head`）を専用の参照に取得し、浅い履歴も全履歴にする。手元に無くても GitHub に残り、public で誰でも見える
4. 出してはいけない語（顧客の名前など。**リポジトリには書かず** `--words-file`（1 行 1 語、`#` の行は飛ばす）か `--words`（カンマ区切り）か `PUBLISH_DENY_WORDS` で手元から渡す。語句は空白で分けずにそのまま探す）が、今の木・全コミットの文面・過去の中身・リモートのブランチ名・Issue と PR の題と本文（通常コメント・行コメント・レビューの総評も全ページ取得して手元で照合）・Release の本文に無いか。出力には語そのものを出さない
5. 秘密（gitleaks、全履歴）
6. メール（作者・コミットした人・Co-authored-by と Signed-off-by）。GitHub の noreply・`noreply@…`・`--domains` のドメイン以外に印（個人のメール・PC のホスト名は全コミットで見える）
7. 見える範囲（ブランチ・タグ・Release・Actions の run の数。Issue と PR は閉じたものも全部見える。Actions のログと画像・Release の添付・Wiki は #561 で人が見る）

検査に必要な取得・検索が失敗した場合や gitleaks が使えない場合も、公開を止める。メールに印があれば止まり、本人が公開してよいと確認したドメインだけ `--domains` に渡す。

4 と 6 は 2026-12-22 に本人が「履歴を引き継がない新しいリポジトリで公開する」と決めた（#561・#1520）。手順は下の「履歴を引き継がずに公開する」。

### 問い合わせ先（どこも同じ先を指す）

| 何 | 先 | 書いてある場所 |
| --- | --- | --- |
| 不具合・要望 | [Issues](https://github.com/gnosis-inc/gnosis-echo/issues)（テンプレート: 不具合・要望） | README・CONTRIBUTING・サイトの「問題を報告する」・Issue テンプレート |
| 使い方の質問・相談 | [Discussions](https://github.com/gnosis-inc/gnosis-echo/discussions) | README・CONTRIBUTING・サイト（`released` のとき）・Issue テンプレートの案内 |
| 社外に出せない内容・開けないサイトの解除 | echo-support@gnosis-tech.net（アプリのメニュー「ヘルプ → 問い合わせる…」も同じ） | README・CONTRIBUTING・サイト・規約と個人情報の扱い・行動規範 |
| 脆弱性 | [Private vulnerability reporting](https://github.com/gnosis-inc/gnosis-echo/security/advisories/new)（`settings` で on）と echo-security@gnosis-tech.net | SECURITY.md・CONTRIBUTING・Issue テンプレートの案内 |

### public で変わること（CODEOWNERS・Dependabot）

- CODEOWNERS は本人（admin）だけ。public でも fork からの PR にレビュー依頼が本人へ届く。`npm run review` のリスク判定（CODEOWNERS に当たる PR はリスク 3）はそのまま。誤りは `status` で見る（`codeowners/errors`）。
- Dependabot の alerts と security updates は on のまま。version updates（`.github/dependabot.yml`、cooldown 3 日）も変わらない。Dependabot の PR は Ruleset の門を通るので、本人が `npm run review -- <PR> --merge` で入れる。
- `pr-size.yml` は `pull_request_target` で main 側のスクリプトだけを動かし、PR のコードは checkout しない（fork から来ても秘密は渡らない）。`package.yml` の秘密は手動実行とタグだけ。
- Actions は public で無料枠になる。`verify` が最初の 1 回。

## 履歴を引き継がずに公開する

今のリポジトリは名前を変えて非公開のまま残し、同じ名前 `gnosis-inc/gnosis-echo` で今の main の木だけを 1 コミットにした新しいリポジトリを作って公開する。
同じ名前にするのは、README・サイト・更新の配信・Go のモジュールのパス・Azure の署名の認証（OIDC の subject）がこの名前を指しているため。

| 何 | どう引き継ぐ |
| --- | --- |
| 中身 | 古い方の main の木をそのまま。親の無いコミット 1 つ、作者は `gnosis-echo <noreply@gnosis-echo.com>`（`--author` で変えられる） |
| 変数・Environment `release`（使えるブランチと変数）・ラベル | `fresh --yes` が写す |
| 版の番号 | `fresh --yes` が古い方の Release の一番大きい版を変数 `ECHO_VERSION_FLOOR` に置き、版出し（`release-cut.mjs`）と毎晩の開発版はそれより上から数える。無いと 0.0.1 から出し直して自動更新が届かない |
| `#561` の確認 | `public` は変数 `ECHO_HISTORY_REPO`（古い方）の #561 を見る |
| 秘密・Webhook | 要るものだけ人が入れ直す（GitHub から値を読み戻せない。`fresh --yes` が名前の一覧を出す） |
| Issue・PR・Release・Actions の記録・`refs/echo/reviews` | 引き継がない。古い方に非公開で残る。要る Issue は本文を見てから新しく書き直す（転送しない） |

## 当日の手順

1. 開いている PR を入れるか閉じる。`node scripts/publish.mjs fresh --history gnosis-inc/gnosis-echo --to <何でも> --words-file ~/.gnosis-echo/publish-audit-words.txt` で、今の main から作るコミットの検査が通ることを確かめる（`--yes` なしは書かない）。
2. 古い方の Actions を止め（Settings → Actions → General で無効、動いている run は中止）、毎日の版出しを起こす launchd も止める。
3. 古い方の名前を変え、新しい方を**仮の名前**で作る（2026-12-24 に本人がエージェントに任せた）:
   `gh repo rename gnosis-echo-history -R gnosis-inc/gnosis-echo` → `gh repo create gnosis-inc/gnosis-echo-next --private`
   最初から `gnosis-echo` で作らない。改名の後に同じ名前のリポジトリができると、向き先が古いままの手元（ほかの人の PC も）からの push がそこへ届き、
   古い履歴が混ざる（ブランチを消しても SHA で見える）。混ざったら公開に使わず、作り直す。
   push する人全員に、古い手元の `origin` を `gnosis-echo-history` へ向け直してもらう（`git remote set-url origin https://github.com/gnosis-inc/gnosis-echo-history.git`）。
4. `node scripts/publish.mjs fresh --yes --to gnosis-inc/gnosis-echo-next --words-file ~/.gnosis-echo/publish-audit-words.txt`（行き先が非公開で空のときだけ書く）。
5. 本人が入れ直す: リポジトリの `CLOUDFLARE_API_TOKEN`、`release` の 7 つ（Apple の署名 5・R2 2）、TaskHub の Webhook。`SARASHINA_API_KEY`（もう使っていない）と `ECHO_RUNNER_READ_TOKEN`（公開リポジトリの CI は社内の PC を使わない）は入れない。写ってきた変数 `SARASHINA_TRIAL_SHA` は消す。`release` の Required reviewers は付けない（2026-12-24 本人決定。付けると毎日の版出しが承認待ちで止まる。利用者が増えたら見直す）。
6. 非公開のまま確かめる: `gh workflow run ci.yml`。Cut Release は名前が `gnosis-echo` のときだけ動くので、改名した後に `dry_run` で回して次の版が `ECHO_VERSION_FLOOR` より上になること。
7. 全員の向け直しが済んだら `gnosis-echo-next` を `gnosis-echo` に改名し、ブランチが `main` と Dependabot だけであることを確かめる（秘密・変数・Webhook は改名しても残る）。新しい方を clone し直した手元で `check --words-file … --domains gnosis-tech.net`（古い手元は `git log --all` に古い履歴が入っているので使わない）→ Actions を止めて `all --yes --words-file …`（public → Ruleset → settings）→ Actions を再開して `verify`。
8. 確かめる:
   - `status` で 公開 PUBLIC・Ruleset `main` と `release tags` あり・必須チェック `result, signoff`・承認制 `first_time_contributors`・Actions が PR を承認できる off・非公開報告 on。
   - 小さな PR を 1 つ作り、本人の `npm run review -- <PR> --merge` で入る（bypass）。`git push origin main` が拒まれる。
   - 別のアカウントで fork して PR を出し、`signoff` が動くこと・承認が付くまでマージボタンが押せないこと・Actions が承認待ちになることを見る。
9. 手元を作り直す: 新しい方は古い履歴とつながらないので、Orca のワークスペース、2 台の PC の「ソースから更新」の作業フォルダ（`~/Library/Caches/jp.gnosis.echo.source-update`）は clone し直す。TaskHub の取り込み先も新しい方へ。
10. 公開後にやること（別の Issue）: サイトの `released` を true に、`@gnosis-echo/protocol` を npm へ、Windows の署名、Notion の段 5 を「済」に。

## 未決（定例で決める。今の設定はこう）

| # | 問い | 今 |
| --- | --- | --- |
| 1 | 公開後も本人・エージェントは bypass を続けるか | 続ける（admin ロール、PR 経由でだけ）。CI が成功するまでマージしないのは `npm run review` が止める |
| 3 | マージの形 | 絞らない（merge / squash / rebase）。決まったら `allowed_merge_methods` を変える |
| 4 | PR・Issue の言語 | 日本語・英語どちらでも。テンプレートは併記 |
