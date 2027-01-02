/**
 * ヘルプと、ステップの書き方リファレンス。
 *
 * ここを丁寧に書いてあるのは、**LLM がこの出力だけを読んでテストを書けるようにする**ため。
 * schema.ts の zod 定義が唯一の真実なので、定義を変えたらこの文面も合わせて直す。
 */
import { t } from './i18n';

const HELP_PARTS = [
  t(`gnosis-echo — 手作業のテストを自動化し、録画・スクショ・trace で結果を残す`),
  t(`使い方:
  gnosis-echo <コマンド> [オプション]`),
  t(`言語:
  出力は GNOSIS_ECHO_LANG=ja|en で日本語か英語（無ければ端末のロケール）。`),
  t(`コマンド:
  init [dir] --url <URL> [--name <名前>]
      テスト対象サービス1つぶんのプロジェクトを作る。dir を省略すると、
      カレントが git リポジトリの中ならそのルートの echo-test/ に作る
      （既に echo-test/<app>/ が並んでいればその隣）。リポジトリでなければカレントに作る。
      _local/（この PC だけの設定）を無視する .gitignore も書く。`),
  t(`  list [--json]
      テスト（tests/。操作と確認を順序つきでつないだもの）と遷移図（model/。対象の画面と、画面でできる操作）の一覧。
      テストは機能ごとの最後の結果・使うアカウント・直すところも出す。まだ遷移図に移していない古い形の操作（cases/）があれば別に出す。`),
  t(`  code-review <番号|PRのURL|MRのURL> [--dry-run] [--merge] [--wait]
      GitHub / GitLab のコードレビュー。現在のリポジトリの docs/review/ を使う。--wait は中継所に札を出し、誰かの受け手が回すのを待つ。
  code-review docs check
      手元の設定・担当の文書・信頼する人の書き方を確認する。
  code-review runner start|stop|status
      受け手。~/.gnosis-echo/code-review/runner.json の repo の札を、枠が余っているときに手元で回す（docs/code-review/runner.md）。
  code-review results <番号|PRのURL|MRのURL> [--head <sha>] [--json]
      変更ごとに手元へ残したコードレビューの結果（リスク・変わること・直すもの・指摘）。`),
  t(`  model show [--json] [--account <id>] [--all]  |  model import [--json] [--keep-cases]
      **遷移図** = 対象サービスの画面と、画面のあいだの手（移動・操作）。model/screens/<画面 id>.yaml（共有）。
      show は有効な気づきと手の「変える状態」も表示する。--all で人が未確認の許可と、この PC だけのセキュリティの気づき（受動の確認）も出す
      （--json では画面ごとに security: 件数 count・確かめた時刻 checkedAt・手元の記録を読めない unread）。
      探検（アプリ）・AI・記録が足す。操作の id はテストの節から use: <id> で使え、run --op <id> で 1 件だけ走る。
      show は画面ごとに手を並べる。import は今ある操作（cases/ の木）を再生して遷移図の手に移す
      （再生できなかった操作は開始画面からの操作として残す。移した操作のファイルは消える。数分）。`),
  t(`  model screen add --title <名前> --path <パス> [--kind page|menu|dialog]  |  model screen edit <画面 id> [--title …] [--path …] [--kind …] [--start]  |  model screen rm <画面 id>
  model connect <元の画面 id> <先の画面 id>  |  model move <手 id> [--to <画面 id>] [--control <role>:<name> [--selector …] | --goto]
  model hand edit <手 id> [--title <名前>] [--file <yaml> | --stdin]  |  model hand rm <手 id>   （どれも [--json]）
      **遷移図を人が直す**（画面の遷移図の編集と同じ）。screen edit --start でその画面を開始画面にする。
      connect は 2 つの画面を移動の手でつなぐ（先の画面へのリンクが分かっていればそれを押す、無ければ URL で開く）。
      move は移動の手の行き先・押すもの（--goto で URL を開く移動に）を直す。hand edit の YAML は steps: / cleanup: を書く（画面の「直した案を採る」と同じ）。`),
  t(`  test tags <id> [タグ…]  |  test devices <id> [端末…]   [--json]
      テストのタグ・流す端末を、並べたものに置き換える（画面のテストの詳細の付け外しと同じ。何も並べなければ外す = 主の端末だけ）。`),
  t(`  test add (--file <yaml> | --stdin) [--tag <名>] [--json]
  test check <id> [--json]  |  test show <id> [--json]  |  test rm <id>
      **テスト** = 操作と確認を順序と前後関係のある DAG でつないだもの（tests/<id>.yaml）。
      1 本で 1 つの機能を、アカウントをまたいで確かめる（例: 一般のメンバーとしてチャットを作る →
      管理者の自分のチャットに無い → フィルターで出る）。書き方は gnosis-echo schema --test。
      add は検証して書き、直すところ（after の先が無い・値が届かない・確認に原因が無い等）があれば
      終了コード 1 で列挙する。check は直すところだけ、show は展開した実行順（節・アカウント・最後の結果）。
      --tag <名> はテストの tags に足す（タグ = グループ。run --tag で選ぶ。英数字と - _ だけ・小文字）。`),
  t(`  checks screens [--screen <画面 id>] [--json]
      **テストが通る画面**。遷移図の上で通る画面（テストの route）を、テストごとに出す（! = 遷移図を通らない。--screen でその画面を通る行だけ）。`),
  t(`  run [--all | --test <id> ... | --op <操作id> ... | --tag <名> ...] [--json] [--device <端末>] [--retries <n>] [--auto-continue] [--run <実行ID>] [--storage <file> | --no-login]
      実行する。既定は --all = テスト（tests/）全部（直すところのあるものは飛ばす）。
      --test <id> でテスト 1 本、--op <id> で遷移図の操作 1 件（行き方・後始末つきで、節 1 つのテストとして走る）。
      --tag <名> でそのタグを持つテストだけ（繰り返せば全部持つもの = AND）。合うテストが 0 件なら終了コード 1。
      中で使うアカウント全部のログイン状態（アプリの「アカウント」で保存したもの）を渡す。
      名前付きのアカウントで保存が無ければ、走らせない（CLI は人に頼めない）。
      失敗が1件でもあれば終了コード 1。--json で機械可読な要約（テストは節ごと・機能ごとの結果も）。
      ブラウザの窓は echo の外に出さない。
      echo のアプリが動いていて、このテスト先が左の一覧にあれば、アプリのタブで走らせる（別のテスト先が前に出ていてもよい。人は echo の中で見られる）。
      人の操作を待つ手（awaitUser）は、そのタブで人が操作して「続ける」を押すまで待つ（10 分まで）。
      --no-login・--storage・--clerk・環境変数のログイン・CI なら自前のブラウザ（人からは見えない。awaitUser があると止まるので --auto-continue を付ける）。
      --retries <n> で、落ちたテストを最大 n 回やり直す（既定は project.yaml の retries、無ければ 0）。やり直して通ったテストは
      成功かつ flaky（--json では cases[].flaky・attempts と、要約の flaky、result.json の flaky・attempts。落ちた回は attempt-<n>/（result.json・画像・録画ごと））。
      flaky を隠さず、直す対象として残すためのもの（終了コードは成功と同じ 0）。
      端末を決めていない節のあるテストは、テストの devices の端末ごとに 1 回ずつ走る（書いていなければ project.yaml の devices の先頭 = 主の端末だけ）。
      --device <端末> でその端末だけにする。結果の名前は「テスト@端末」（PC はテストの id のまま）。`),
  t(`  run の --skip-tasks とタスクの節:
      タスクの節（task）は、動いているアプリ（このプロジェクトを開いているもの。--app で選べる）の AI が 1 手ずつ動かす。
      アプリが無ければその節は「判断できなかった」で失敗し、失敗がそれだけなら終了コード 3（対象が壊れたのではない）。
      --skip-tasks でタスクの節と、それに頼る節を走らせない（回していない。テストの合否に数えない）。
      タスクの節のあるテストは --test か --tag で選んだときだけ走る。--all（既定）では理由つきで飛ばす（--skip-tasks を付ければ入る）。
      --app any はプロジェクトを問わず、動いている echo のアプリの AI に頼む（プロジェクトの prompts/ の上書きは効かない）。
      同じリポジトリの別の worktree でこのテスト先を開いているアプリにも頼む（prompts/ の中身が同じときだけ）。
      --ai claude,codex は Claude が使えないときだけ Codex に切り替える。--ai claude|codex はアプリに聞かず、手元のその CLI に 1 手ずつ聞く（アプリ不要。画面での確かめ npm run review -- screen が使う。組み込みの指示文だけで、claude は道具なし）。`),
  t(`  run の CI でのログイン（--storage <アカウント>=<file> / 環境変数 / --clerk）:
      アプリで保存したログインの無い CI では、アカウントごとに次のどれかで渡す（アカウント = project.yaml の accounts の id。as の無い節は default）。
      --storage <アカウント>=<file> を繰り返すと、外で作った storageState（Playwright の JSON）をアカウントごとに使う。
      GNOSIS_ECHO_ACCOUNT_<アカウント>_USERNAME / _PASSWORD（/ _TOTP = 認証アプリの鍵）で、走らせる前にログイン画面に入れてログインする。
      --clerk は Clerk のアプリ用: CLERK_SECRET_KEY と CLERK_PUBLISHABLE_KEY から Testing Token をもらって Bot 対策を通し、
      アカウントのブラウザを開くたびに _USERNAME のメールアドレスで sign-in ticket を作ってその場でサインインする（パスワードは要らない）。
      環境変数のログインは保存を読まず毎回入る。トップが公開のサービスは GNOSIS_ECHO_ACCOUNT_<アカウント>_LOGIN_URL（/sign-in など）でログイン画面を指す。
      端末やテナントを Cookie で覚えるサービスは GNOSIS_ECHO_ACCOUNT_<アカウント>_COOKIES（名前=値; 名前=値）で、ログインの前に Cookie を入れる。
      どの値も GNOSIS_ECHO_ACCOUNT_<アカウント>_ORIGIN（https://… のカンマ区切り）のページにだけ入れる。無ければどこにも入れない。
      <アカウント> は id を大文字にし、英数字以外を _ にしたもの（sales-lead → SALES_LEAD）。`),
  t(`  run の CI 向けの出力 (--out / --junit / --summary):
      --out <dir>      その回の証拠（録画・trace・スクショ・result.json）を <dir> にコピーする（artifact に上げやすい）。
      --junit <file>   JUnit XML を書く（テスト = testsuite、節 = testcase、失敗は failure）。
      --summary <file> Markdown の結果表を書く。付けなくても環境変数 GITHUB_STEP_SUMMARY があればそこへ追記（GitHub の Job Summary）。
      書けなくても run の結果と終了コードは変わらない。`),
  t(`  runs [--json]
      過去の実行の一覧。`),
  t(`  runs stats [--days <日数>] [--trigger <始まり方>] [--json]
      期間（既定 30 日）の成功率（成功 / (成功 + 失敗)。止めたものは数に入れない）と、落ちた理由の内訳。
      全体・テスト別・端末別に出す。理由は結果の error から機械的に分ける（AI は使わない）:
      login・crashed・definition・unreachable・mismatch・element・timeout・stopped・unknown（証拠が消えた）・other。
      --trigger でその始まり方の実行だけ（manual / cli / schedule …。毎朝の定期実行だけなら schedule）。`),
  t(`  show [--run <実行ID>] [--case <id>] [--json]
      実行結果の詳細（ステップごとの成否・エラー・スクショ/録画/trace のパス）。
      テストの実行なら機能ごと・節ごとの結果と、作ったものの名前（値）も出す。
      --run 省略時は最新の実行。--case にはテストの id も渡せる。`),
  t(`  diagnose [--run <実行ID>] [--case <id>] [--app <pid|名前>] [--json]
      失敗した実行を、動いているアプリの AI に判定させる（ログイン・テスト・製品・環境のどれか、根拠、修正案）。
      --case 省略時はその実行の失敗全部。結果は show と同じ形で出す。修正案を当てるのは人（アプリの結果の画面）。
      アプリでこのプロジェクトを開いていること（判定はアプリの AI の接続を使う）。`),
  t(`  mcp [--app <pid|名前>]
      **MCP サーバー**（標準入出力）。Claude Code・Claude Desktop・Codex などに echo の道具として登録する
      （例: claude mcp add gnosis-echo -- gnosis-echo mcp）。道具は browser（status・read・act・tabs・open・close・
      login・totp・shot・console・net・storage）・app（status・run・continue・input・cancel）・agent（send・get・cancel）と同じ口で、
      守りも CLI と同じ（保存したパスワード・認証アプリのコードは AI に渡らない）。アプリが動いていなければ道具が断る。`),
  t(`  agent send "<依頼>" [--task <id>] [--no-wait] [--timeout <秒>] [--file <path> | --stdin] [--no-context] [--app <pid|名前>] [--json]  |  agent get <id>  |  agent cancel <id>
      **動いているアプリの会話の AI にタスクとして頼む**（A2A の message/send・tasks/get・tasks/cancel）。
      Claude Code などのエージェントが、開発を進めながら「この画面が動くか確かめて」を echo に任せる口。
      send は新しい会話を作って依頼を送り、終わるまで待って返事を出す（道具でしたことは待つ間に stderr へ）。
      会話はアプリの一覧に出て、人も見て答えられる。AI が質問したら状態は input-required で、
      agent send --task <id> "<答え>" で続ける（人がアプリで答えてもよい）。--json は A2A の Task の形。
      画面で確かめた結果は項目ごとに 通った / 違った / 確かめられなかった で返り、写真つきの記録が残る（見るのは show --run <番号>）。
      待った send の終了コードは、全部通ったか確かめの無い依頼が終わったら 0、違った項目があれば 1、確かめられなかった項目があれば 3
      （質問・失敗・止めた・--timeout で待ちきれなかったは 1）。
      テスト先の中から頼むと、アプリが同じテスト先を開いているときだけ受ける。
      **依頼は具体的に**（曖昧だと echo が推測で違う所を確かめ、失敗が返る）: 確かめたいこと・どこで・誰として・前提とデータ・
      手順・期待する結果（文言・件数・URL）・しないこと。手本は agent-context の agentRequest。長い依頼は --file で。
      新しい依頼には開発中の変更（ブランチ・最新のコミット・変えたファイル）を自動で添える（--no-context で添えない）。`),
  t(`  notes [show|list|add|confirm|share|delete] …
      **note = 全エージェント共通のメモリ**（危険操作・作成時の気づき・実行時の注意・地図）。
      テストを書く前に読み、気づいたことは残す。AI が書いた「許可」の note（押してよい等）は
      人が confirm するまで効かない。手元（_local/notes、git 外）に書かれ、share で notes/（git）へ。
        gnosis-echo notes                              # エージェントが読む形（効くものだけ）
        gnosis-echo notes list [--all]                 # 手元・共有・状態。--all でこの PC だけのセキュリティの気づきも
        gnosis-echo notes add "歯車は右上の名前の無いボタン" --kind design
        gnosis-echo notes add "『テナント削除』は押さない" --kind danger --effect restrict
        gnosis-echo notes confirm <id> | share <id> | delete <id>
      画面・手・要素の話は --on で遷移図に気づきとして付ける（model show で一緒に見える）。
      見出しは分かった事実を一行で（エラー文を見出しにしない）。どこにも付かない全体の話だけ note に。
        gnosis-echo notes add "戻るには /workspaces を開く" --on h-1a2b3c --kind run --title "ワークスペースを選ぶと / からは選び直せない"
        gnosis-echo notes add "文字を押すとメニューが開く" --on s-1a2b3c --target text:team-a --title "右上のアカウント表示はボタンではない"
        gnosis-echo notes add "歯車で設定を開く" --on s-1a2b3c --target button --selector "button.gear" --title "歯車から設定を開ける"
        gnosis-echo notes confirm i-… | delete i-…     # 気づき（id が i- で始まる）`),
  t(`  look [--account <id>] [--path <path>] [--json]
      **対象の画面を読む。** そのアカウントのログイン状態で対象を開き、path（省略なら開始画面）の
      AI 向けの読み取り（押せる要素・見出し）を出す。テストを書く前に、画面に何があるかを確かめる。
      ログイン画面なら「ログイン画面です」と出るので、login でログインを保存してから読み直す。`),
  t(`  login [--account <id>] [--timeout <分>] [--app <pid|名前>] [--json]
      **ログインを保存する。** 動いている echo のアプリがタブを裏で開き、人がそのタブでパスワード・二段階認証を入れてログインする。
      ログインできたとアプリが見たら保存して終わる。端末の Enter か、echo のお知らせの「ログインできた」でも保存できる
      （既定 10 分で諦めて終了コード 1）。アプリが動いていなければ終了コード 1。--app <pid|名前> でアプリを選ぶ。
      保存先はアプリの「アカウント」と同じ。`),
  t(`  agent list  |  agent delete <会話の id>  |  agent start <会話の id>  |  agent connection <会話の id> <接続の id> [--model <モデル>]
  app jobs  |  app job [stop|retry|trace|answer] <仕事の id> …  |  browser ai [clear <id>]   （どれも [--json]）
      **会話・仕事・AI のブラウザの管理**（画面の左の欄・仕事の一覧と同じ）。agent list は会話の一覧（続きは agent send --task <id>）、
      start は会話の計画から作り始める。app jobs は払い出した仕事と、答えを待っている相談。
      app job answer <仕事の id> <相談の id> "<返事>" で相談に答える（この項目をやめるなら --hold）。
      app job trace <仕事の id> は仕事の記録（--image <ファイル名> [--out <path>] でその画像）。browser ai は AI が裏で動かしているブラウザ。`),
  t(`  app ai [list|usage|models|add|edit|test|default|up|down|fallback|delete] [<接続の id か名前>] [--json]
      **AI の接続**（画面の設定 → AI の接続 と同じ。キーの値は出さない）。list は使う順の一覧（★ が既定でいちばん上）、usage は今日・7 日・今月に使った量、
      models <接続> は選べるモデル。add --kind <anthropic|openai|azure|compatible|bedrock|vertex> [--label] [--model] [--endpoint] で足し、
      edit <接続> で直す（キーを省けば今のまま）。キーは --key-env <環境変数の名前> か --key-stdin で渡す（コマンドの行に書かない）。
      test は保存した接続か下書きのまま試す。default で既定にし、up / down で使う順を 1 つ上・下へ、delete で消す。
      fallback [on|off] は上限に達したら次の接続へ切り替えるか。ChatGPT プランは画面でログインしてから。`),
  t(`  app update [status|check|download|install|cancel]  |  app account [status|sign-in|sign-out|switch|workspace|billing] [<id>]   （どれも [--json]）
      **アプリの更新と echo のアカウント**（画面の更新・アカウントの欄と同じ）。update install は取ってきた更新を入れて再起動する。
      account sign-in は既定のブラウザでサインインの画面を開く（済ませるのは人。--add で別のアカウントを足す）。
      account switch <アカウントの id>・workspace <ワークスペースの id> で切り替え、billing [<ワークスペースの id>] で契約の状態を見る。`),
  t(`  app sync [status|on|off|now]  |  app sync secret <ai|logins|totp|sessions> on|off  |  app sync vault [start|approve|deny|revoke|confirm|reset|rebuild] …
  app authenticators [list|here|add|remove|qr]   （どれも [--json]）
      **同期と認証アプリの鍵**（画面の「同期」「認証」と同じ）。sync は設定・お気に入り・秘密の共有を同じアカウントの PC とそろえる。
      vault approve|deny|revoke <端末の id>・confirm yes|no（両方の PC の番号が同じなら yes）で端末を承認する。
      authenticators add <サイトの URL> (--key-env <環境変数の名前> | --key-stdin) [--user <ログイン ID>] で鍵を足す（鍵とコードの値は出さない。
      コードは browser totp で欄に打つ）。置き換え・remove <id> は画面のダイアログで人が確かめる。qr は見えているタブの QR から登録する。`),
  t(`  app prompts [list|show|set|delete] [<種類>] [--file <path>] [--model <モデル>] [--layer personal|project] [--only-model <モデル>] [--replace]
  app recents  |  app diagnostics [--out <file>]   （どれも [--json]）
      **システムプロンプトの上書き・最近開いたテスト先・診断情報**（画面の設定 → プロンプト、最近、診断情報を書き出す と同じ）。
      prompts は --model のモデルに実際に渡る文と上書きを見る。set は --file（- で標準入力）の文を後ろに足す（--replace で置き換え）。
      --layer project はテスト先の prompts/ に書く（このテスト先を使う設定にしたときだけ効く）。diagnostics の中身にテスト対象の URL や秘密は入らない。`),
  t(`  app config [show|set|electron] [--value <JSON> | --file <path>] [--json]
      **開いているテスト先の設定**（画面のテスト先の設定と同じ。project.yaml）。show は今の値と、対象の URL を検証してよいと確かめてあるか。
      set は渡した項目だけ今の値に重ねて保存する（例: --value '{"name":"shop","stepTimeoutMs":15000}'）。対象の URL を変えるときは、
      その URL を検証してよいとアプリの画面で人が確かめてあることが要る。electron はリポジトリの Electron のアプリを試すテスト先にする。`),
  t(`  app logins [list|forget|unlink] [<サイトの URL か id>]  |  app targets [list|remove <フォルダか名前>]   （どれも [--json]）
      **共通のセッションで保存したログインと左の一覧のテスト先**（画面の設定 → 保存したログイン、左の欄 と同じ）。
      logins はサイトごとのパスワード・認証アプリ・パスキーの有無と、メールのコードの結びつけ（値は出さない）。forget でそのサイトのログインを忘れ、
      unlink で結びつけを外す（結びつけを作るのは画面で人が選んだときだけ）。targets remove は一覧から外すだけ（フォルダ・会話は消さない）。`),
  t(`  browser [status|read|act|login|totp|save-login|passkeys|tabs|tab|open|close|move|autologin|net|apps] [--app <pid|名前>] [--json]
      **動いている echo のアプリの、人がいま見ているブラウザのタブを読む・操作する。**
      テストを作るのではなく、頼まれた操作をその場でする（アプリの会話の AI と同じ口）。
      ログイン状態はそのタブのまま。操作したことは人の操作と同じく履歴に残る。アプリが動いていなければ終了コード 2。
        gnosis-echo browser status                     # どのプロジェクト・どのページを開いているか・保存したログインがあるか
        gnosis-echo browser read                       # 押せる要素・入力欄・見えている文字を 1 行ずつ（CLI のタブ。無ければ見えているタブ）
        gnosis-echo browser act --steps '[{"action":"click","describe":"「保存」を押す","role":"button","name":"保存"}]'
        gnosis-echo browser act --file steps.json | --stdin
        gnosis-echo browser login                      # 共通のセッションのログイン画面に、そのサイトの保存したログインを入れる（値は渡らない）
        gnosis-echo browser totp [--key <id>]          # 見えているタブのコードの欄に、そのサイトの認証アプリの鍵でコードを打つ（コードも鍵も渡らない）
        gnosis-echo browser save-login yes             # 「パスワードを保存しますか」に答える（no で保存しない。status に出ている間は act を受け付けない）
        gnosis-echo browser passkeys                   # echo のパスキーの一覧（id・rpId・ユーザー名・共通かアカウントか）。rm <id> で消す
        gnosis-echo browser tabs                       # 左の欄のタブ（id・セッション・題・URL。▶ が見えているタブ、← CLI-名前 がそのタブを操作している CLI）
        gnosis-echo browser tab t3                     # t3 を CLI のタブにする（人の見ているタブは替えない。read / act / shot はそのタブに効く）
        gnosis-echo browser open https://example.com --common   # 共通のセッションに新しいタブを裏で開き、CLI のタブにする（開き先のフラグが無ければ CLI のタブか見えているタブのセッション）
        gnosis-echo browser open https://example.com --in t3     # t3 のタブと同じブラウザ（ログイン状態）に開く
        gnosis-echo browser open https://example.com --account admin   # テスト先のアカウント admin のブラウザに開く（開いていなければ開く）
        gnosis-echo browser close t3                   # t3 のタブを閉じる（ログインした「ブラウザ N」は、タブを全部閉じてもタブの無い節で残る。tabs に出る）
        gnosis-echo browser move t3 t1                 # t3 のタブを t1 の前へ（--after で後ろ、t1 の代わりに end で最後。--browser でブラウザごと）
        gnosis-echo browser autologin off              # 見えているタブのセッションの自動ログインを切る（ログアウトした画面を確かめる前。on で戻す・無しは今の状態）
        gnosis-echo browser net --only failed          # 通信の一覧（id・タブ・状態・メソッド・URL。--only failed|api|doc・--url・--tab・--limit）
        gnosis-echo browser net n42                    # その通信のヘッダーと本文（パスワード・トークンは伏せてある）
        gnosis-echo browser apps                       # 動いているアプリ（pid・名前・プロジェクト）。--app で選ぶ
      タブは browser tabs の id（t3 など）で指す。番号は人が並べ替える・開く・閉じるとずれるので受け付けない。
      手は Step の JSON（click / fill / select / press / hover / scroll / goto（開く先は path）。ほかに back / forward / reload）。
      指し先は read の行の role と名前（「- button "保存"」→ role: button, name: 保存）。行に text="…" / selector="…" が
      添えてある要素はそれを使う。止まった手で終わり、結果といまの画面を出す（失敗・人が止めたら終了コード 1）。
      1 回に 20 手まで。画面が変わる手の後は、出た画面を見てから次を頼む。
      送信・削除・購入など取り返しのつかない手は、起こす前に依頼者に確かめる。パスワード・認証コードは入れない（保存したログインがあれば login、無ければ人に頼む）。
      プロジェクトと関係の無いサイト（メール・管理画面など）は open --common で共通のセッションに開く（プロジェクトの
      アカウントのセッションにほかのサイトのログインを混ぜない）。
      --caller <名前>（または環境変数 GNOSIS_ECHO_CALLER）で名乗る。開いたタブは左の欄で「CLI-名前」のグループにまとまり、
      CLI のタブ（read / act / shot の先）も名乗りごとに分かれる。名乗らなければ今いるフォルダ（git の中ならリポジトリ）の名前。
      アプリがいくつも動いていれば、近くのプロジェクトを開いているもの → いちばん新しく起動したもの。--app で指定できる。`),
  t(`  browser [shot|history|console|storage|rule|conditions|bookmark] …
      **echo-browser の検証の道具**（右のタブ・枠の下の列と同じ）。見えているタブ（セッション）に効く。
        gnosis-echo browser shot [--out a.jpg]         # 見えているタブの写しを JPEG に書き、パスを出す（Read で見られる）
        gnosis-echo browser history [--day YYYY-MM-DD] # 人がアプリのブラウザでした操作（いまの区切り。手は Step の JSON）。アプリ無しで読める
        gnosis-echo browser console [--since <分>] [--level error|warning]   # console のエラー・警告
        gnosis-echo browser storage                    # Cookie・localStorage・sessionStorage（HttpOnly の Cookie・トークンは伏せてある）
        gnosis-echo browser storage set <cookie|local|session> <名前> <値>   # 書く（--delete で消す。Cookie は --domain / --path も）
        gnosis-echo browser audit                      # アクセシビリティの簡易監査（名前の無い入力欄・ボタン、alt の無い画像、コントラスト不足、見出しの飛び）
        gnosis-echo browser [memory|timings|speed]     # タブのメモリ / 最近の操作にかかった時間 / いまの通信速度
        gnosis-echo browser fill [normal|edge|broken] [--all]   # 入力欄にテストデータを入れる（既定は空の欄だけ）
        gnosis-echo browser mark ["題"]                 # 履歴に区切りを入れる（報告・テストをここから作れる）
        gnosis-echo browser rule                       # 通信の細工の一覧
        gnosis-echo browser rule add --pattern '*example.com/api/*' --fail 503 [--method POST] [--times 1]
                                                       # 細工を足す（--fail <status> / --error <理由> / --delay <ms> / --hold / --replace <status> --body <本文>）
        gnosis-echo browser rule rm|on|off <id>  |  rule clear
        gnosis-echo browser net clear  |  net release <id> [--fail]   # 一覧を消す・「止めておく」で止めた要求を流す
        gnosis-echo browser conditions [--geo tokyo] [--network slow3g] [--timezone UTC] [--locale en-US] [--clock d7] [--reset]
                                                       # 条件のふり（位置・回線・時間帯・言語・時刻）。値なしでいまの条件と選べるもの
        gnosis-echo browser bookmark                   # お気に入り（URL 欄の下の列）とフォルダを並びの順で（id・題・URL）
        gnosis-echo browser bookmark add [<URL>] [--title <題>] [--folder <id>]   # 足す（URL を省くと見えているタブ。⌘D と同じ）
        gnosis-echo browser bookmark folder <名前>  |  rename <id> <名前>  |  rm <id>   # フォルダを作る・名前を変える・外す（フォルダを消しても中身は列に戻る）
        gnosis-echo browser bookmark move <id> [--folder <id> | --top] [--before <id>]   # 動かす（--top は列にじかに。省くと --before と同じところ、無ければ最後）
      お気に入りはプロジェクトをまたいで echo 本体に 1 つ（人の画面の列と同じもの）。rm はその常駐タブも閉じる。--json は { items: 列の順の木, changed: 触った id }。
      細工と条件のふりは人の画面にもそのまま効く。試し終えたら rule clear / conditions --reset で戻す。`),
  t(`  review checks <PR / MR の URL> [--account <id>] [--lang ja|en] [--app <pid|名前>] [--json]
  review add <URL> --kind change|preserve --title <題> --steps <操作> --expected <期待> [--prerequisites <前提>] [--page <画面 id>]
  review edit <URL> <id> [--kind …] [--title …] [--steps …] [--expected …] [--prerequisites …] [--page …]
  review rm <URL> <id>  |  review prepare <URL>  |  review flow [select <比較範囲の id> | clear] [--json]
      **PR / MR の確認項目**（アプリの PR 確認の画面で人が整理した「行う操作・期待する結果・維持する動作」）を、動いているアプリを通して読み書きする。
      画面と同じ保存・検証を通り、画面に開いている同じ PR にはすぐ反映される。保存ファイルを直接書き換えない。
      checks = 説明・作成者の確認手順・確認項目（固定の id）・まだ分からないこと。AI は使わない。
      add / edit / rm = 人が書いた項目として足す・直す・消す（id で指す。edit は渡した欄だけ変える）。
      prepare = AI に確認候補を頼み、前の AI の候補と置き換える（人が書いた項目は残す。数分かかる）。
      項目は確認の手順で、結果ではない（--json の各項目の result は常に unverified）。項目があるだけで確認済みにしない。
      --account / --lang を省くと、見えているタブのアカウントとアプリの言語。別のアカウント・言語・PR の版の項目は混ざらない。
      flow = 左の欄の「変更の流れ」（リリース候補＝選んだ比較範囲と、その変更ごとの確かめの状態・影響画面・確認 n / m）を読む。AI は使わない。
      flow select <id> / flow clear = リリース候補を選ぶ・外す（id は --json の candidates。画面と同じ保存処理を通り、画面もすぐ読み直す）。
      テストがまだ無ければ rows は null で、要確認は数えられない（0 件と区別する）。状態はこの PC に保存した PR 確認（その変更の版を確かめたもの）だけから。`),
  t(`  changes start [--change <sha|PR / MR の URL>] [--url <実行先>] [--auto] [--json]
  changes list [--old [<件数>]]  |  changes stop <id>  |  changes takeover <id>  |  changes rm <id>  |  changes auto [on|off] [merge|commit]  |  changes hook [show|install|rm]  |  changes seen <id> [<screen>] [--off]
      **開発中の自動起動**: コミット（省けば HEAD）か PR / MR を「変更」にして、動いているアプリで PR 確認と同じ AI の確認を流す。
      アプリは AI のタブを開き、影響する画面を順に確かめる。左の欄「変更」に行が増え、流した・人が触る・判定だけの数が出る。
      review checks（PR / MR の確認項目の読み書き）とは別物。
      start は流し始めたらすぐ返る（様子は changes list）。--url でこのブランチ（worktree）だけの実行先を先に置く（_local の上書き）。
      いま開いているテスト先と別のブランチからは始めない（echo はブランチを切り替えない。そのブランチは PR を出して --change <PR の URL> で確かめる）。
      --auto は Claude Code の hook 用: 近くにテスト先が無い・アプリが動いていない・別のブランチなら何もせず 0 で終わり、
      設定「自動で確かめる」（changes auto on。既定 off）が入のときだけ AI を流す。切なら行を足すだけ。
      stop = AI を止める。takeover = AI を止めて、そのタブを人が引き取る（画面の「止めて自分で触る」と同じ）。rm = 変更の行を消す（流している最中は消せない）。
      seen = 変わった画面（AI の確認の対象）と「見た」の印を出す。画面の id を渡すと「見た」にし、--off で外す（画面の「見た」と同じ）。
      list --old = 前の版（新しい版に置き換わった変更）を新しい方から出す（省くと 20 件）。結果か、確認しなかった・始められなかった理由が付く。
      hook install = 本人の ~/.claude/settings.json に PostToolUse の hook を足す（プロジェクトの .claude には書かない）。`),
  t(`  changes track [<テスト先>] [on|off] [--ai on|off] [--away on|off] [--json]
      git の追跡（画面の左上の「git の追跡」と同じ）。テスト先ごとに、追跡（リモートの取得・追いつき・変更の行）と AI の確認を入・切し、
      最近の調査と使ったトークンを出す。--away on = 席を外している間も AI の確認を始める（既定 off。戻ったら続ける）。`),
  t(`  browser smoke <計画.yaml> --base <URL> [--label <名前>] [--version <版>] [--only <確認の名前>] [--out <フォルダ>] [--app <pid|名前>] [--json]
      **同じ確認の計画を、実行先（ローカル・ステージングなど）ごとに流す軽い確認（スモーク）。** PR のマージ前に、変えた画面をローカルとサーバーで見る。
      テスト（tests/）ではなく CI でも動かない（動いているアプリの、見えているタブで、確認ごとに act → 期待の照合 → 写し、を順にする。ログインはそのタブのまま）。
        gnosis-echo browser smoke smoke/pr-12.yaml --base http://localhost:3000 --label local --version abc1234
        gnosis-echo browser smoke smoke/pr-12.yaml --base https://staging.example.com
      計画の YAML:
        name: pr-12                      # 省くとファイル名。結果のフォルダ名になる
        checks:
          - name: settings             # 結果のファイル名
            steps:                       # act と同じ Step（20 手まで）。goto の path は --base に対して解く（/settings → http://localhost:3000/settings）
              - { action: goto, path: /settings, describe: 設定を開く }
              - { action: click, role: button, name: タグの設定, describe: 「タグの設定」を押す }
            expect:                      # 画面の行（read と同じ）に含まれる文字（/…/ で囲めば正規表現）。無ければ手が通るだけを見る。長い画面は途中で切れるので上の方の文字にする
              - 'dialog "タグの設定"'
      結果は _local/smoke/<計画名>/<ラベル>/<時刻>/（worktree でも本体の _local）に、確認ごとの <名前>.json（種類・手ごとの可否・見当たらない期待。入れた値は残さない）・
      <名前>.read.txt・<名前>.jpg と summary.json（実行先・ラベル・申告の版・時刻・流していない確認）。ラベルの既定は実行先のホスト（localhost-3000）。実行先ごとに分かれるので混ざらない。
      種類: ok / stopped（人が止めた。残りは流さない）/ environment（実行先と違うホストの画面。ログイン画面へ飛ばされたら、そのタブで人が先にログインする）/
      unreachable（最初の goto から開けない）/ step-failed / expect-missing。ok 以外が 1 つでもあれば終了コード 1。
      配置された版は確かめない（--version をそのまま claimedVersion に記録する。無ければ不明。版の分からない結果を確認済みにしない）。--only で名前（先頭一致）を絞る。`),
  '  inbox probe <id> --json | inbox wait <id> [--to <address>] [--from <address>] [--subject <text>] [--contains <text>] [--since <ISO>] [--timeout-ms <ms>] --json | inbox connect <id> --origin <url> | inbox disconnect|status <id> | inbox workspaces | inbox check <workspace> google|microsoft [--json] | inbox address <id> [--json] (docs/mail-testing.md)',
  t(`  accounts [list|add|update|rm|forget|logout] …  |  inbox [list|add|rm|try|probe|wait|connect|disconnect|status|workspaces|check] …  |  files [list|add|place|keep|rename|rm|track|pull|store] …  |  results [status|set|connect|send|disconnect|clear] …
      **プロジェクトの設定とファイル**（アプリの「アカウント」「受信口」「ファイル」と同じ。アプリ無しで扱える）。
        gnosis-echo accounts                           # アカウント（id・名前・ログインを保存してあるか）
        gnosis-echo accounts add member --label 一般のメンバー [--note 説明]   # update も同じ形。rm <id> は遷移図の参照を外して消す
        gnosis-echo accounts forget member  |  accounts logout member   # 覚えたログインを忘れる・ログイン状態を消す（アカウントは残す）
        gnosis-echo inbox                              # 受信口（expectMessage が読むメール・Slack）
        gnosis-echo inbox add --value '{"id":"alerts","kind":"slack","channel":"C0123456789","tokenFrom":"SLACK_TOKEN"}'   # --file でも。--replace <id> で書き換え
        gnosis-echo inbox try mail                     # つながるかと、この 1 日の新しいもの 5 件（件名・宛先だけ）
        gnosis-echo files                              # files/（upload が上げる）・使っているのに無いもの・受け取ったファイル
        gnosis-echo files add a.pdf  |  files keep <受け取った名前>  |  files rename <名前> <新しい名前>  |  files rm <名前> [--received]
        gnosis-echo files store <フォルダ> [--clear]  |  files track <名前>  |  files pull   # 大きいファイルは名札（<名前>.dvc）だけ git に入れ、本体は置き場（共有フォルダなど）に置く。実行の前に自動で取る
        gnosis-echo files place <files/ の中の名前> <置くファイル>   # テストが使うのに無いファイルを、その名前で置く（あれば上書き）
        gnosis-echo results                            # 結果の保存先（場所・この PC でつないであるか）
        gnosis-echo results set s3 --bucket <名前> --region <リージョン> [--folder <フォルダ>] [--no-photos]   # echo --workspace <id> / gcs --bucket / azure --container <URL> も。project.yaml に書く
        gnosis-echo results connect --stdin  |  results disconnect  |  results clear   # 鍵は標準入力から渡し、この PC にだけ置く。人がつなぐまで、場所が変わったらつなぎ直すまで送らない
        gnosis-echo results send                       # 送れずに残った結果を送り直す（実行が終わるたびに自動で送る）
      受信口のパスワード・トークンは secret の参照名だけを書く。CLI・画面・AI のどれで足しても、送り先には秘密を使わせない
      （人が gnosis-echo secret allow で送り先を確かめてから使える）。`),
  t(`  app [status|run|continue|input|cancel|explore|open|schedule|telemetry|side|prepare] …
      **動いている echo のアプリに頼む**（実行・探検・定期実行。結果はアプリの画面にも出る）。
        gnosis-echo app status                         # 実行中か・人の手を待っているか・探検中か
        gnosis-echo app run [--test <id> …|--tag <名> …] [--op <操作id>] [--project <フォルダ>] [--wait]   # アプリで実行（無指定はテスト全部。--tag は繰り返すと AND、0 件は失敗）。--wait で終わるまで待って show、全部成功でなければ終了コード 1
        # --project がアプリで開いているのと別のテスト先なら、画面を切り替えずに裏で走らせる（ログインは頼まずにそのテストを飛ばし、人の操作が要る手は失敗。走るのは一度に 1 つで、実行中なら断る）。省けばアプリで開いているテスト先
        gnosis-echo app continue  |  app input <値>  |  app cancel   # 人の手待ちを続ける・値を渡す・中止（探検中なら探検を止める）
        gnosis-echo app explore [--account <id>] [--wait]   # 探検（遷移図を広げる。そのアカウントのログインが要る）
        gnosis-echo app open <フォルダ>                # アプリで別のプロジェクトを開く
        gnosis-echo app telemetry [on|off]   # 利用状況の送信への同意（答えは本人に聞く）
        gnosis-echo app telemetry crash [on|off]   # クラッシュの要約を公開の Issue として送るか（答えは本人に聞く）
        gnosis-echo app side [popout|dock]   # 道具の窓を別窓に出す・元の窓に戻す（無指定は今どちらか）
        gnosis-echo app prepare [status|stop] [--wait]   # Electron のテスト先のリポジトリを準備する（project.yaml の target.prepare。初めてはアプリが人に確かめる）
        gnosis-echo app schedule [add --cron "0 9 * * 1-5" [--test <id> … | --tag <タグ> …] | on|off|rm <id>]   # アプリの定期実行（--tag は tests/<id>.yaml の tags、複数は全部持つもの。--test と同時は不可）
        # --tag で足した定期実行は、合うテストが全部「保留」から始まり、人がアプリの画面で入れるまで走らない。合うテストが 0 件の回は走らず行にエラー
      CLI の run と違い、アプリの中で走る（人がアプリで見られる。ログインが要ればアプリが人に頼む）。
      continue / input は人が済ませた・人に聞いた値だけを渡す。パスワード・認証コードを自分で作らない。`),
  t(`  app settings [--json]  |  app settings set <鍵> <値> [<鍵> <値> …]  |  app settings prune
      **この PC の echo の設定**（画面の設定と同じ）。鍵: language（system / ja / en。変わればアプリが再起動）・theme（system / light / dark）・tab-idle-hours・
      run-concurrency（1〜8）・test-browser（account / fresh。fresh はテストごとに新しいブラウザ）・trackers（block / mark / send）・carry-sites（共通のログインのサイト。カンマ区切り）・notify-waiting / notify-finished / notify-sound（on / off）・
      name（あなたの名前）・host-label（この PC の名前）・runs-quota-mb（実行記録の保存上限）。prune は実行記録を上限まで整理する（実行中は断る）。`),
  t(`  git [status|catch-up|log|diff|stage|pull|stash|branch|commit|push|pr] …
      **テストのプロジェクトを git で扱う。** パスはプロジェクトのフォルダからの相対で、触るのは
      プロジェクトの中だけ（モノレポのサービスのコードは巻き込まない）。既定のブランチ（main 等）には
      直接コミット・push しない（先にブランチを切る）。
        gnosis-echo git status [--no-fetch]            # ブランチ・リモート・プロジェクトの中の変更・共有のブランチとの差
        gnosis-echo git catch-up                       # 取得して早送りで追いつく（リポジトリ全体が進む。手元の変更と重なれば何もしない）
        gnosis-echo git log [--limit 20]               # プロジェクトに触れたコミット
        gnosis-echo git show <sha> [file]              # コミットの中身（ファイルを渡すとその差分）
        gnosis-echo git diff <file…> [--staged]        # 作業中の差分（--staged はステージ済み）
        gnosis-echo git stage <file…> / git unstage …  # ステージする・外す
        gnosis-echo git discard <file…> --yes          # 未ステージの変更を捨てる（取り消せない）
        gnosis-echo git undo                           # 直前のコミットを取り消す（変更はステージに戻る）
        gnosis-echo git fetch                          # リモートの最新を取るだけ
        gnosis-echo git pull [--rebase] / git sync     # 取り込む（既定は早送りだけ）/ 取り込んでから push
        gnosis-echo git stash ["メモ"] / git stash pop # 変更を退避する・戻す
        gnosis-echo git abort / git continue           # マージ・rebase の途中をやめる / 衝突を直して続ける
        gnosis-echo git branch                         # ブランチの一覧
        gnosis-echo git branch echo/cleanup --create   # 今の位置から切って移る（変更は付いてくる。既にあるブランチへの切り替えはしない）
        gnosis-echo git commit --message "古い形の操作を消す" [paths…]
                                                       # 省略でプロジェクトのフォルダ全部（追加・変更・削除）
        gnosis-echo git push                           # push して PR/MR を作る画面の URL を出す
        gnosis-echo git pr --title "ログインのテストを足す" [--body "…"] [--draft]
                                                       # push して PR/MR を作る（ログインが無ければ作る画面の URL）
        gnosis-echo git issue --title "保存で 500" [--body "…"] [--assignee <login>] [--label <名>] [--milestone <題>] [--type <種類>]
                                                       # push 先に Issue を作る（--assignee・--label は繰り返せる）
        gnosis-echo git issue --options                # 選べる担当者・ラベル・マイルストーン・種類
        gnosis-echo git issue --repo <URL>             # リモートの無いテスト先で、Issue を出すリポジトリを選ぶ（覚える）`),
  t(`  ref <list|sync|search|show|save|allow> …
      **対象サービスの中身（ソース・ドキュメント）を読む。** テストは対象の仕様を
      知らないと設計できない。project.yaml の references に宣言された場所だけを、
      読み取り専用で確認する（宣言外のパスへは出られない）。
        gnosis-echo ref list                           # 登録された参照と利用可否
        gnosis-echo ref sync [id]                      # GitHub 等の git 参照を取得/更新
        gnosis-echo ref allow <id>                     # リポジトリの外のフォルダの参照を、この PC で読めるようにする
        gnosis-echo ref search "フォルダ" --ref frontend  # 横断検索（grep 相当）
        gnosis-echo ref search "自動更新" --ref frontend --path apps/web/src
                                                       # 相対パス前方一致で絞る（100件上限対策）
        gnosis-echo ref show frontend src/App.tsx --lines 1-120
        gnosis-echo ref save --file refs.json          # references を丸ごと置き換える（JSON の配列。- で標準入力・--value でも）
      references の宣言例（project.yaml）。ローカルパスのほか、GitHub / GitLab の
      リポジトリ URL（浅く clone して読む。認証はこの PC の git 設定に乗る）や、
      Notion 等のページ URL（導線。中身は読まない）も書ける:
        references:
          - id: frontend
            path: ../../myservice/repo        # ローカル
          - id: backend
            url: https://github.com/org/api   # git（ref sync で取得）
          - id: spec
            url: https://www.notion.so/…      # web（ブラウザで開く導線）`),
  t(`  connect <status|login|set|test|rm> [github|gitlab|notion|gdrive]
      **private なサービスへの接続。** 対象のソース・ドキュメントは private 運用が普通
      なので、参照（ref）を読むための認証をここで管理する。トークンは OS キーチェーン。
        gnosis-echo connect status                     # 各サービスの接続状態
        gnosis-echo connect login github               # ブラウザで GitHub にログインしてつなぐ
        printf %s "ghp_..." | gnosis-echo connect set github --stdin
        gnosis-echo connect set gdrive --file sa.json  # サービスアカウントの JSON キー
        gnosis-echo connect test notion                # 実際に API を叩いて確認
      GitHub は保存トークンが無くても gh CLI のログインに自動で乗る。
      git の clone は常にこの PC の SSH 鍵 / credential helper が最優先。`),
  t(`  mobile doctor [--json]  |  mobile setup [--json]
      doctor: この PC で Android のアプリを試せるか確かめる（PC の Node.js・Android SDK・adb・エミュレータ・仮想の端末・つながっている端末・Appium）。
      何も入れない。足りないものは入れ方を出す。試せなければ終了コード 1。
      setup: Appium とその Android 用のドライバを echo の置き場（~/.gnosis-echo/appium）へ PC の npm で入れる（初回は数分・約 260MB）。
      入っていれば何もしない。スマホのテストを流すには先に入れておく（テストの実行ができたら、初めて試すときに echo が自動で入れる予定）。入れられなければ終了コード 1。`),
  t(`  secret <set|allow|check|rm|mv|status> [名前]
      パスワード等を **OS キーチェーン**に保存する（Windows 資格情報マネージャー /
      macOS キーチェーン / Linux Secret Service）。テスト資産には参照名だけを書き、
      値はここから解決する。表示系コマンドは値を出力しない。
      秘密は使えるページ（--origin / allow で決めた origin）にだけ入る。
        printf %s "パスワード" | gnosis-echo secret set EXAMPLE_PASSWORD --origin https://app.example.com --stdin
        gnosis-echo secret allow EXAMPLE_PASSWORD https://admin.example.com   # 使えるページを足す
        gnosis-echo secret mv EXAMPLE_PASSWORD ADMIN_PASSWORD   # 名前を変える（テストの valueFrom も書き換える）
        gnosis-echo secret check EXAMPLE_PASSWORD     # 登録の有無だけ返す
        gnosis-echo secret status                      # キーチェーンが使えるか`),
  t(`  net <add|list|check|rm> [名前]
      IP 制限のあるテスト先へ通す接続。種類は 2 つで、取り込む中身で見分ける。
      - WireGuard の設定ファイル（.conf）: echo の中だけで VPN を張る（OS の VPN には触らない）
      - コマンドで開く中継（JSON）: echo が指定のコマンド（ssh -D など）を起動し、それが開く SOCKS5 を通す
      中身はこの PC の echo に暗号化して置き、テスト先の project.yaml には net: <名前> だけを書く。書いたテスト先は、
      タブ・実行・起動の確認がその接続を通り、つながらなければテストを始めずに理由を言って止まる（終了コード 2）。
      鍵・コマンドの全文は出力しない。
        gnosis-echo net add customer-vpn --file ./wg0.conf   # 取り込む（同じ名前は置き換え）
        gnosis-echo net add bastion --file ./bastion.json    # コマンドで開く中継を取り込む
        gnosis-echo net check customer-vpn                   # つながるか。名前を省くと project.yaml の net
        gnosis-echo net list                                 # 一覧（鍵・コマンドの全文は出さない）
        gnosis-echo net rm customer-vpn                      # 外す`),
  t(`  ci [status|tick|handoff|install|uninstall|resume|pause <分>] [--config <yaml>] [--dry-run] [--json]
      **この PC で CI（GitLab の runner）を回すときの面倒を見る。** PC の空き具合（使っているか・電池・CI に届くか）で
      同時に拾うジョブの数を決める（tick を 30 秒ごとに回す）。handoff はスリープの直前に、走っているジョブを CI に返す
      （CI 側の retry で別のマシンがやり直す）。pause は分の間だけ拾わない。設定は <アプリのデータ>/ci-host.yaml:
        reach: [https://gitlab.example.com/api/v4/version]     # 届くかを確かめる URL（200 か 401 なら届いている）
        policy: { maxJobs: 3, busyJobs: 1, idleSeconds: 600, minBattery: 10 }
        gitlab: { config: ~/.gitlab-runner/config.toml, label: <launchd のラベル>, dockerSocket: <docker の socket> }
      install は macOS の launchd に runner 本体（label）・30 秒ごとの tick（label.tick）・スリープ前の handoff
      （label.sleep。sleepwatcher があるとき）を入れる。今の PATH と proxy の変数を渡す。uninstall で外す（runner の登録はそのまま）`),
  t(`  watch run --plan <yaml> --out <dir> [--base <URL>]
  watch judge --plan <yaml> --watch <dir> [--e2e <run --json の出力>] [--e2e-reason <文>] [--meta <名前>=<値> ...] [--out <dir>] [--json]
      **変更（デプロイ・切り替え・メンテナンス）の前・最中・後に、決まった速さで要求を送り続けて合否を出す。**
      run は計画（YAML）の requests を rate 件/秒で順に送り、phase.command（状態を JSON で出すコマンド）で変更の始まりと終わりを決め、
      終わってから stop.afterSeconds 経ったら止まる。結果は <dir>/samples.jsonl と watch.json。
      judge は区間（前・最中・後）ごとのエラー数・p50/p95 を出し、前後を比べ、criteria で pass / fail / inconclusive を決める。
      --e2e に gnosis-echo run --json の出力を渡すと E2E の結果も合否に入る。record.json と record.md を書き、終了コードは 0 / 1 / 3。
      ヘッダーの秘密は {valueFrom: 名前}（テストの秘密と同じく、使えるページの baseUrl にだけ付く）。`),
  t(`  schema [--test] [--json]
      ステップ（テストの節に書く手）の書き方リファレンス。--json でステップの JSON Schema を出す。
      --test でテスト（tests/<id>.yaml）の書き方。--test --json でその JSON Schema。
      テストを書くときは両方読む。`),
  t(`  accept-terms [--yes]
      利用規約・プライバシーポリシー（https://gnosis-echo.com/terms/ ・ /privacy/）への同意と、
      「検証するのは、自分が管理しているか、検証する権限を持っているサービスだけ」という宣誓を記録する。
      アプリの初回起動で同意していれば要らない。run・login・look は同意が無いと動かない（CI では最初に --yes で）。`),
  t(`  agent-context
      LLM エージェント向けの要約を JSON で出す（コマンド一覧・終了コード・
      ステップ/テストの JSON Schema・実行環境）。エージェントは最初にこれを読む。`),
  t(`共通オプション:
  --project <dir>   プロジェクトのディレクトリ。省略時はカレントから上に project.yaml を探す。
  --json            機械可読な出力（LLM が読む場合はこれを使う）。
  --help            このヘルプ。`),
  t(`終了コード:
  0 = 成功 / 1 = テスト失敗 / 2 = 使い方の誤り・実行不能`),
];

export const HELP = HELP_PARTS.join('\n\n') + '\n';

/** そのコマンドの説明だけ（gnosis-echo help <コマンド>）。無ければ null */
export function helpFor(command: string): string | null {
  if (!/^[a-z][a-z-]*$/.test(command)) return null;
  // 行の頭（2 字下げ）か「  |  」の後ろに、そのコマンドの名前がある節
  const head = new RegExp(`(?:^ {2}|\\| {2})${command}(?= |$)`, 'm');
  const parts = HELP_PARTS.filter((p) => head.test(p));
  return parts.length > 0 ? parts.join('\n\n') + '\n' : null;
}

export const STEP_REFERENCE =
  [
  t(`ステップの書き方（テストの節の steps・check.steps・cleanup に並べる手）`),
  t(`すべてのステップに共通:
  action:    操作の種類（下記のいずれか）
  describe:  そのステップが何を確かめるのかを人が読む日本語で書く（必須）
             レビュー時はこの文と録画・スクショを突き合わせるので、
             「クリックする」ではなく「ログインボタンを押す」のように具体的に書く。`),
  t(`  timeoutMs: そのステップだけの待ち上限(ms)。省略時は project.yaml の stepTimeoutMs。
             AI の分析結果など数分〜十数分かかる確認には 600000〜1200000 を付ける（5 分では終わらないことがある）。`),
  t(`  extendWhileProgressing: true（確認の手 expectVisible / expectHidden / expectText / expectUrl だけ）。
             project.yaml の stepTimeoutMs より長い timeoutMs も必ず付ける（無ければ延長しない）。
             timeoutMs で時間切れになったとき、画面を AI が見て処理が進んでいればもう一度 20 分待つ。
             アプリの中の実行だけで効き、CLI・CI では延長しない。延長したことは結果の手の extended に残る。`),
  t(`要素の指定（click / fill / press / select / upload / hover / drag / expectVisible / expectHidden / expectText / expectEnabled / expectDisabled / expectValue / expectAttribute / expectCount で使う）:
  role + name   アクセシビリティ由来の指定。**第一候補**。UI の見た目が変わっても壊れにくい。
                role は button, link, heading, textbox, checkbox, radio, combobox,
                option, tab, listitem, row, cell, img, alert, dialog, menuitem, menu,
                switch, searchbox, tablist, tabpanel, table, columnheader, gridcell, list,
                navigation, main, region, group, tooltip, status, progressbar, treeitem,
                spinbutton, article, paragraph のいずれか。
                name は画面に見えるラベル文字列。
  text          文字列を含む要素を探す。
  selector      CSS セレクタ。動的なクラス名に依存しやすいので最後の手段。`),
  t(`操作の種類:
  goto            path: "/" のようにパスを渡す。project.yaml の baseUrl と結合される。
  reload          いまの画面を再読み込みする（保存した値が再読み込みの後も残っているか、など）。
  goBack          ブラウザの「戻る」。goForward は「進む」。reload と同じく、goto と同じに読み込みが終わるまで待つ。
                  戻る先が無くても失敗にしない。着いた画面は後ろの expectUrl・expectText 等で確かめる。
  closeTab        いまのタブ（押して別窓・新しいタブで開いた画面）を閉じて、残っているタブのうち最後に開いたもの（ふつうは開いた元のタブ）へ戻る。
                  別窓のプレビューを見終えて一覧で続けるときなど。タブが 1 つだけなら失敗。Electron のアプリでは使えない。
  click           要素をクリックする。
  hover           要素にマウスを乗せる（ホバーで出るメニュー等）。
  drag            要素を掴んで to の要素へ落とす（並び替え・かんばんの列移動・ツリーの移動・ドロップ領域）。
                  to は要素指定と同じ形（role+name / selector / text）。edge: top / bottom / left / right で
                  落とす先のどの端に落とすか（省略で中央。「上に入れる / 下に入れる」を分けるとき）。
                    - action: drag
                      describe: 「りんご」を「ぶどう」の位置へ動かす
                      text: りんご
                      exact: true
                      to: { text: ぶどう, exact: true }
                  落とした後の並びは expectText 等で確かめる。
  press           key: "Enter" のようにキーを押す。要素指定があればその要素で押す。
                  チャットの送信など Enter で確定する UI に使う。
  select          value: "選択肢の表示名" を <select> で選ぶ。
  upload          file: "sample.csv" のようにプロジェクトの files/ からの相対パスを渡す。
                  要素指定は <input type=file> か、それを開くボタン。省略時は最初のファイル入力。
  fill            value: "入力する文字列" を要素に入力する。
                  **パスワード等の秘密は value に書かず valueFrom を使う**:
                    - action: fill
                      describe: パスワードを入力する
                      role: textbox
                      name: パスワード
                      valueFrom: EXAMPLE_PASSWORD
                  valueFrom は実行時に OS キーチェーン（無ければ環境変数
                  GNOSIS_ECHO_SECRET_<名前>）から解決される。テスト資産・steps.jsonl・trace に値は残らない。
                  ※ ただし**スクリーンショットには入力した文字が写る**（パスワード欄は
                    ブラウザが伏字にするので読めないが、メール欄などはそのまま見える）。
  expectVisible   要素が表示されていることを確認する（見えなければ失敗）。
                  readable: true で人の目に読めるかも見る（画面を撮って測る）: 文字と実際に後ろに描かれた色の
                  コントラスト比が minContrast（既定 3。WCAG の普通の文字で見るなら 4.5）未満・幅か高さが 0・
                  透明・画面の外は失敗。framed: true はそれに加えて、枠線か背景で周りと区切られていること。
                  部品の更新で色・枠が消えると困るボタン・見出し・警告に付ける（失敗の理由に文字色・背景色・比が出る）。
  expectNoOverlap ページ全体で、押せるもの（ボタン・リンク等）の真ん中が手前の要素に覆われていないかと、文字同士の重なりを確認する
                  （要素指定は書かない）。aria-hidden・inert・disabled・見えないもの・開いたモーダルの外は除く。新しいテスト先の初期テストが使う。
  expectHidden    要素が無い/見えないことを確認する（エラーが出ていない、ダイアログが閉じた等）。
                  ※ SPA では描画前に通ってしまうので、直前に肯定形の確認を置くこと。
                  ※ 始めから無い要素は、一覧を下まで送って続きを読み込んでから「無い」と言う。
                    長い一覧では読み終わらず失敗するので、検索・絞り込みで狭めてから確かめる。
                  appearFirst: true で「出てから消える」を待つ（送った直後でまだ出ていない「停止」等、
                  処理の完了を待つとき。timeoutMs の間に一度も出なければ失敗）。
  expectText      contains: "含まれていてほしい文字列" を確認する。
  expectEnabled   要素が押せる（入力できる）ことを確認する。disabled・aria-disabled でないこと。
  expectDisabled  要素が押せない（入力できない）ことを確認する。
  expectValue     入力欄・選択欄の値を確認する。value: "完全一致" か contains: "含まれる文字"。
                  select は選んでいる項目の表示名でも value 属性でも書ける。
  expectAttribute attribute: aria-pressed のように属性を指し、value: "true" で値を確認する（value を省くと「その属性がある」）。
  expectCount     要素指定に当たる要素の件数を確認する。count: 3（ちょうど）/ min: 1 / max: 10（0 件も書ける）。
                  上の確認はどれも、満たされるまで timeoutMs の間くり返し見る。
  expectUrl       contains: "/admin" のように、現在の URL に含まれる文字列を確認する。
                  take: { name: itemId, pattern: "/items/([^/?#]+)" } で URL の一部（括弧の中。パスの一節）を、
                  take: { name: itemId, query: id } でクエリの値を取り出し、後ろの手で {{itemId}} と書く
                  （取り出せるまで待つ。take があれば contains は省ける）:
                    - action: expectUrl
                      describe: 作った案件の id を URL から取る
                      take: { name: itemId, pattern: "/items/([^/?#]+)" }
                    - action: goto
                      describe: 作った案件の画面に戻る
                      path: /items/{{itemId}}
  expectNumber    画面の数を読んで比べる。equals / lessThan / lessOrEqual / greaterThan / greaterOrEqual のどれか 1 つに数か {{name}} を書く。
                  カンマ・円・¥・%・全角を読む（12% は 12、△ ▲ −・(1,000) は負）。要素の文字の最初の数を使い、他の数が混ざるなら pattern: '合計 ([\\d,]+)' で絞る。
                  sum: true で当たった要素すべての和（一覧の各行の金額 = 合計欄）。無ければ 1 要素だけで、複数当たれば失敗。within: 許す差。
                  合計欄は expectText の take で値にして比べる:
                    - action: expectText
                      describe: 合計欄の金額を取る
                      selector: "[data-testid=total]"
                      take: { name: total, pattern: '[¥\\d,]+' }
                    - action: expectNumber
                      describe: 各行の金額の和が合計欄と等しい
                      selector: "[data-testid=row-amount]"
                      sum: true
                      equals: "{{total}}"
  expectMessage   inbox: "dev-mail" の受信口（project.yaml の inboxes）に、テストが始まった後に届いたメール・Slack を待つ。
                  to / from / subject / contains（任意）で絞る。take: { name: joinUrl, pattern: "https://\\S+" } で
                  本文から値を取り出し、後ろの手で {{joinUrl}} と書く。既定 2 分待つ。
  request         HTTP リクエストを送る（準備・後片付けで API を直接叩いてデータを作る・消す。ブラウザは使わない）。
                  method（既定 GET）/ url（http(s) の絶対 URL か、/ で始まる baseUrl からの相対）/ body（文字）/ status（期待する状態コード。省略で 2xx）。
                  headers の値は文字か { valueFrom: 秘密の名前, prefix: "Bearer " }（秘密は許可した送り先にだけ付く。リダイレクトは辿らない）。
                  take: { name: itemId, json: "data.items.0.id" }（または pattern）で応答から値を取り、後ろの手・後片付けで {{itemId}} と書く。
                    - action: request
                      describe: 項目を API で作る
                      method: POST
                      url: https://api.example.com/items
                      headers: { authorization: { valueFrom: API_TOKEN, prefix: "Bearer " } }
                      body: '{"name":"echo-{{token}}"}'
                      take: { name: itemId, json: id }
                  証跡に残すのは method・URL（クエリ無し）・状態コードだけ（ヘッダ・本文・応答は残さない）。
                  take に secret: true を付けた値（新しいトークン等）は、取った送り先の origin にだけ使え、結果にも伏せる。API だけの秘密は gnosis-echo secret allow <名前> <API の origin> で送り先を許可する
                  （画面の origin と違うことが多い）。ブラウザのログイン（Cookie）は使わないので、API 用のトークンを secret に登録して headers に付ける。
                  取れていない {{itemId}} のような値が残る手は送らない。探検（explore）では使えない。
  expectLooks     baseline: "chart.png" の見た目と要素を比べる（looks/ の中の基準の写し。キャンバス・グラフ等）。
                  基準が無ければ今の見た目を保存して通す。tolerance: 違ってよい升の割合（既定 0.02）。
  expectAi        points: ["分析の文面が出ている", "質問に答えている"] を AI が中身を見て確かめる（要素を省けばページ全体）。
                  文字が出そろうのを待ち、同じ手が前に通った回の文字と比べて、いつもと性格の違う出力も失敗にする。
                  アプリの中か、アプリを起動したままの CLI で動く。compare: false で過去と比べない。
  draw            path: [{x: 0.1, y: 0.2}, {x: 0.9, y: 0.8}] の点を順になぞる（要素の中の割合）。
  scroll          要素（無ければページ）を to: end / start、または by: 縦の px だけ送る。
  click / hover の at: {x, y} で要素の中の位置を押す（キャンバス・地図等）。
  click の button: right で右クリック（右クリックのメニューを開く）、middle でホイールクリック（省略は左）。
  click の double: true でダブルクリック。
  download        要素を押して、始まるダウンロードを受け取る（CSV・Excel の出力ボタンなど）。
                  受け取ったファイルは証跡の downloads/ に残る。生成に時間がかかるなら timeoutMs を延ばす。
  expectDownload  直前の download で受け取ったファイルを確認する。
                  contains: 中身に含まれる文字列 / notContains: 中身に含まれてはいけない文字列 / fileName: ファイル名に含まれる文字列（どれも任意。
                  無ければ空でないファイルが届いたことだけを見る）。
                  CSV・テキスト・JSON（UTF-8 / Shift_JIS）はそのまま、HTML・RTF・PDF・
                  Excel / Word / PowerPoint（.xlsx も .xls も）・OpenDocument・zip の中身は文字を取り出して比べる。
                  表はセルがタブ区切りになる（"渋谷店\\t1200"）。画像の中の文字は見られない。
                  取り出した文字は証跡の downloads-text/<名前>.json に残る（何と比べたかを後から見られる）。
                  notContains は contains と一緒に書く。読めない部分があれば（zip の読めない中身・文字の無い PDF のページ等）失敗にする。
                  Word のヘッダー・脚注、Excel のコメント、HTML の属性は比べる文字に入らない。
                    - action: download
                      describe: CSV 出力を押す
                      role: button
                      name: CSV出力
                    - action: expectDownload
                      describe: 出力した CSV に今月の売上が入っている
                      fileName: .csv
                      contains: 渋谷店,1200
                  PDF の見た目（画像・図形で描かれたハンコ・印影・図）は文字に出ないので、ページを画像にして確かめる:
                  looks: "stamp.png" で looks/ の基準の写しと比べる（expectLooks と同じ比べ方。基準が無ければ保存して通す。tolerance も同じ）、
                  points: ["承認欄に 2 つの赤いハンコがある"] で AI に見てもらう（データで中身が変わる PDF にも使える。過去の実行とは比べない。
                  アプリの中か、アプリを起動したままの CLI で動く）。pdfPage: 見るページ（1 から、last で最後。既定 1）、
                  area: { x, y, width, height } でページの中を切り出す（左上からの割合）。looks は承認欄などに area で絞り、データで変わる所を外す。
                  確かめたページの画像が、その手の写し（結果の紙芝居）になる。
                    - action: expectDownload
                      describe: 承認欄にハンコが押されている
                      pdfPage: last
                      area: { x: 0.6, y: 0.75, width: 0.35, height: 0.2 }
                      looks: approval-stamp.png
  awaitUser       message に指示文。ブラウザを開いたまま止まり、人が手で操作してから続行する。
  awaitUserInput  **人にその場で値を聞いて入力する。2段階認証のワンタイムコード用。**
                  prompt に依頼文、要素指定で入力先を指す。timeoutMs は既定5分。
                    - action: awaitUserInput
                      describe: メールに届いた認証コードを入力する
                      role: textbox
                      name: 認証コード
                      prompt: メールに届いた6桁のコードを教えてください
                  CLI では値の受け取り方を run 側で指定する:
                    --input <値>          最初から分かっている場合
                    --input-file <パス>   待っている間に人がファイルへ書き込む
                                          （Discord 越しの受け渡しはこれを使う。
                                            受け取ったら中身は即座に消され、使い回されない）
                  TTY があれば端末でそのまま聞く。値は証跡に残さない。
  awaitUser       message: "…" を出してブラウザを開いたまま止まる。
                  パスワード入力など人にしかできない操作に使う。
                  CLI では echo のアプリのタブで人が操作する。**アプリを使えない無人実行では止まるので、--auto-continue が必要**。`),
  t(`環境ごとの値（手の文字のどこにでも書ける）:
  {{env.名前}}     環境変数 GNOSIS_ECHO_ENV_<名前> → project.yaml の env の順に読む。
                  同じテストを、環境変数を変えるだけで別の環境・別のデータに当てる（staging の案件 ID など）。
                    - action: goto
                      describe: 案件の画面を開く
                      path: /cases/{{env.CASE_ID}}
                  値は証跡にそのまま残る。秘密は {{}} で差し込めない（入力欄に入れる秘密は fill の valueFrom）。
  対象の URL は環境変数 GNOSIS_ECHO_BASE_URL でその 1 回だけ替えられる。`),
  t(`例（YAML）:
  - action: goto
    describe: トップページを開く
    path: /
  - action: click
    describe: 「ログイン」リンクを押す
    role: link
    name: ログイン
  - action: fill
    describe: メールアドレスを入力する
    role: textbox
    name: メールアドレス
    value: test@example.com
  - action: expectVisible
    describe: ダッシュボードの見出しが表示される
    role: heading
    name: ダッシュボード
  - action: expectText
    describe: 残高が表示されている
    selector: "[data-testid=balance]"
    contains: "円"`),
  t(`テストに書くには:
  ステップは単独では保存しない。テスト（tests/<id>.yaml）の節に並べて gnosis-echo test add で書く。
  書き方は gnosis-echo schema --test。
  cases/ に from:（親）と test: true で木を作る書き方は古い形で、テスト一覧にも run にも出ない。新しく書かない。`),
  ].join('\n\n') + '\n';

export const TEST_REFERENCE =
  [
  t(`テストの書き方（gnosis-echo test add に渡す YAML）`),
  t(`テスト = 操作と確認を、順序と前後関係のある DAG でつないだもの。1 本で 1 つの機能を全力で確かめる
（関連する機能も順序つきで通る）。操作は「1 人のアカウントとして 1 つのことをやり切る手の列」で、
遷移図の操作（gnosis-echo model show で id が見える）を節の use: で使うか、節の steps: にその場で書く。
確認は「前の操作が作った・変えたものを名指しして、期待どおりかを見る」。
共通の前提（テナント選び・管理画面へ行く等）は親ノードにせず、各テストの最初の節に書くか、
遷移図の操作にして use: で使う。名前付きのアカウント（as）の節は、アプリで保存したログイン状態から始まるので、ログインの手は書かない。`),
  t(`テストは tests/<id>.yaml だけ。cases/ に from:（親）と test: true で木を作る書き方は古い形で、
テスト一覧にも run にも出ない。新しく書かない（残っていれば list が「直すところ」として出す）。`),
  t(`  id:        英数字と . _ -
  title:     人が読む名前
  purpose:   このテストで何を確かめたいか（1〜2 文）
  features:  確かめる機能の名前の配列。結果は機能ごとに 確かめた / 落ちた / 確かめられなかった で返る
  exclusive: true なら共有の状態を変えるので、他のテストと同時に走らせない（任意）
  tags:      タグの配列（任意）。グループ = タグ（smoke・nightly など）。英数字と - _ だけ・小文字。run --tag <名> で選ぶ
  number:    番号（任意。1-1 のような枝番は文字のまま）
  devices:   流す端末の配列（任意。pc・"iPhone 15" など）。無ければ主の端末（project.yaml の devices の先頭）だけで流す。
             project.yaml に端末を足しても、ここに書いたテストしかその端末では流れない
  nodes:     節の配列。各節は use・steps・check・task のどれか 1 つだけを持つ（1 つ以上）
    id:      節の id
    after:   この節の前に終わっていなければならない節の id の配列（省略 = 前後関係なし。実行順は書いた順）
    as:      誰として（project.yaml の accounts の id）。無ければ use した操作の as → 前の節 → 既定
    on:      どの端末で（pc か "iPhone 15" など）。無ければ前の節の端末（as で別の人に替わったら引き継がない）→ 実行の端末。
             端末を決めていない節があるテストはテストの devices ごとに走り、全部の節が決めていれば 1 回だけ走る
    use:     遷移図の手（model/。gnosis-echo model show）か、別のテスト（tests/<id>）の id
    steps:   その場に書く操作の手（gnosis-echo schema の形）
    makes:   この節が作る値（名前 → 型紙）。後ろの手で {{名前}} と書くと実行時の値に置き換わる
             例  makes: { chat: "echo-test-{{token}}-chat" }   ({{token}} は実行ごとの符号)
             ※ {{…}} を含む文と、途中に「: 」を含む文は YAML では引用符で囲む
               （{ } は流れ形式の記号、「: 」はキーの区切りと読まれるため。例  title: "テナント: A"）
    cleanup: この節で作ったものを消す手。本編の成否に関わらず、作った節の分だけ逆順に走る
    check:   確認
      confirms: どの機能を確かめるか（features のどれか）
      steps:    expect… を 1 つ以上（そこへ行く手を前に置いてもよい）
      causedBy: この確認が見る変化を起こした節の id（肯定の確認は必須。効き目 = その操作を抜くと落ちること）
      pairOf:   対になる確認の id（「無い → 有る」の対。否定の確認は causedBy か pairOf）
      waiver:   効き目を確かめられない理由（前の状態に戻れない等。人が認めたときだけ）
    task:    手順を書かず、AI に利用者として頼む（AI がその人として画面を触り、できた / できなかったと感想を返す。アプリの AI が動かすので、アプリでプロジェクトを開いたまま実行する）
      goal:     終わりの状態が分かる 1〜2 文（必須。「〜になっている」で書く）
      persona:  利用者の役柄。誰が・何を知っていて・何を知らないか（必須）
      done:     終わりの見分け方（任意）
      start:    最初に開く所（任意。無ければ前の節の続きの画面）
      limits:   止める条件 { minutes, actions, tokens }（任意。既定 10 分・50 手・200 万トークン）
      confirms: どの機能を確かめるか（任意。features のどれか）`),
  t(`検査（test add / test check が返す「直すところ」）:
  - after の先がある・循環しない（入れ子の use も）
  - 値は、前の節（after を辿って届く節）か自分が作ったものだけ使える
  - 確認は expect を 1 つ以上持ち、confirms はテストの機能のどれか
  - 肯定の確認は causedBy、否定の確認は causedBy か pairOf を持つ（無ければ waiver）
  - テストの機能ごとに確認が 1 つ以上ある
  - as のアカウントは project.yaml にある
  - task の後ろで同じアカウントを使う節は、最初の手を goto にする（use は行き方を辿り直すのでよい）。共通のセッションでは task を書けない`),
  t(`注意（走らせられるが、直したほうがよいもの。test add / test check が「注意」として返し、終了コードは 0 のまま）:
  - use: が古い形の操作（cases/）を指している（gnosis-echo model import で遷移図に移し、手の id を使う）
  - 人の操作を待つ手（awaitUser / awaitUserInput）がある。無人の CLI では --auto-continue か --input が無いと進まず、
    確認の中にあれば、その確認は人の目頼みで自動では何も確かめていない
  - tags に形に合わないものがある（英数字と - _ だけ・小文字。長さ・個数に上限）。合わないものは落として走る`),
  t(`ログインの共有:
  同じアカウントの節・テストは、アプリで保存した 1 つのログイン（サーバー側のセッション）を共有する。
  テナントの切り替え・ログアウトのようにセッションを書き換える操作は、同時に走る他のテストを壊す。
  そういうテストは exclusive: true にして cleanup で元に戻す。直列でも、サーバー側に残った切り替えは次の実行に
  持ち越され、ログアウトすれば保存したログインごと使えなくなる。戻せないなら専用のアカウントで走らせる。`),
  t(`例（YAML）:
  id: filter-others-chat
  title: フィルターで他の人のチャットを見られる
  purpose: 管理者がフィルターで他のユーザーのチャットを見られること
  features: [チャットのフィルター]
  nodes:
    - id: a1
      as: member
      steps:
        - { action: click, describe: 「新しいチャット」を押す, role: button, name: 新しいチャット }
        - { action: fill, describe: "名前に {{chat}} と入れる", role: textbox, name: 名前, value: "{{chat}}" }
        - { action: click, describe: 「作成」を押す, role: button, name: 作成 }
      makes: { chat: "echo-test-{{token}}-chat" }
      cleanup:
        - { action: click, describe: "{{chat}} を削除する", role: button, name: 削除 }
    - id: c1
      after: [a1]
      as: admin
      check:
        confirms: チャットのフィルター
        pairOf: c2
        steps:
          - { action: expectHidden, describe: "自分のチャットに {{chat}} が無い", text: "{{chat}}" }
    - id: a2
      after: [c1]
      as: admin
      steps:
        - { action: click, describe: フィルターを「すべて」にする, role: button, name: すべて }
    - id: c2
      after: [a2]
      as: admin
      check:
        confirms: チャットのフィルター
        causedBy: a2
        steps:
          - { action: expectVisible, describe: "{{chat}} が出る", text: "{{chat}}" }`),
  t(`走らせる: gnosis-echo run --test filter-others-chat --json
  中で使うアカウント全部のログイン状態（アプリの「アカウント」で保存したもの）が要る。
  結果は機能ごと（features）と節ごと（units）に返り、作ったものの名前は values に入る。`),
  ].join('\n\n') + '\n';
