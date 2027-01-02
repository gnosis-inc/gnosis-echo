import fs from 'node:fs';
import { inboxJsonSchema, stepJsonSchema, testGraphJsonSchema } from '@gnosis-echo/core';
import { resolveRunnerEntry } from './run';
import { t, tc } from './i18n';
import { REQUEST_GUIDE, REQUEST_TEMPLATE } from './agent-request';

/**
 * `gnosis-echo agent-context` の出力。
 *
 * LLM エージェントが最初に1回読めば「どのコマンドがあり、何を渡せば、何が返るか」と
 * 「テストとステップの正確な形（JSON Schema）」が分かるようにする。人向けの説明は HELP /
 * STEP_REFERENCE（help.ts）にあり、ここは機械可読の要約。コマンドを足したらここにも足す。
 */
export interface CommandSpec {
  name: string;
  usage: string;
  summary: string;
  /** --json で機械可読な出力を返すか。 */
  json: boolean;
  /** project.yaml が必要か（--project か、カレントから上に探す）。 */
  needsProject: boolean;
}

export const COMMANDS: CommandSpec[] = [
  { name: 'inbox', usage: 'gnosis-echo inbox workspaces|list|add --value <JSON> [--replace <id>]|rm <id>|address <id>|try <id>|probe <id>|wait <id> [--since <ISO>] [--to <address>] [--from <address>] [--subject <text>] [--contains <text>] [--timeout-ms <ms>]|connect <id> --origin <url>|disconnect <id>|status <id>|check <workspace> google|microsoft --json', summary: 'Configure test inboxes (echo-mail: a paid test mailbox from the echo server, {"id":"mail","kind":"echo-mail","workspace":"<org id from inbox workspaces>"}; register <code>+<anything>@<domain> from inbox address <id> on the target account; Gmail, Microsoft IMAP OAuth, Slack; schema --inbox; existing Mailpit and password IMAP inboxes still work but are not recommended: echo verifies live services), connect/disconnect/status for Google/Microsoft OAuth (inbox connect <id> --origin <human-approved-app-origin>; requires an echo sign-in and paid workspace; a person consents in the system browser), diagnose connectivity without exposing messages, wait for a test email, and check whether a workspace may use Gmail / Microsoft mail (inbox check; exit 1 with the reason such as no_contract or signin). Passwords are secret reference names; a human authorizes their destinations with secret allow. See docs/mail-testing.md.', json: true, needsProject: true },
  {
    name: 'agent-context',
    usage: 'gnosis-echo agent-context',
    summary: t('この JSON（コマンド一覧・ステップの JSON Schema・実行環境）を出す。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'schema',
    usage: 'gnosis-echo schema [--test] [--json]',
    summary: t('ステップの書き方。--json でステップの JSON Schema だけを出す。--test でテスト（tests/<id>.yaml）の書き方・JSON Schema。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'accept-terms',
    usage: 'gnosis-echo accept-terms [--yes]',
    summary:
      t('利用規約・プライバシーポリシーへの同意と、権限のあるサービスだけを検証する宣誓を記録する（アプリの初回起動と同じ記録）。run・login・look の前に要る。人が本文を読んで決めることなので、エージェントは自分で --yes を付けず、人に頼む。'),
    json: false,
    needsProject: false,
  },
  {
    name: 'app telemetry',
    usage: 'gnosis-echo app telemetry [on|off] [--json]',
    summary:
      t('動いているアプリの、利用状況の送信への同意を見る・答える（アプリの同意の画面と同じ）。consent が pending で ask が true なら、アプリは答えを待って止まっている。どちらも使える。本人が決めることなので、エージェントは自分で決めず、次を伝えて聞いてから on / off を打つ: 送るのは使った機能と回数（ブラウザ・会話・CLI のコマンドの種類を含む）、件数と所要時間の段階、成否、版、OS と CPU の種類、ランダムな ID。テスト対象や開いたページの URL・画面、会話の文、コマンドの引数、アカウント、テストの内容は送らない。送信先は合同会社gnosis（https://www.gnosis-tech.net/）が管理する Google Cloud で、IP アドレスは保存せず、13 か月以内に削除する。止めても送信済みの分は個別に削除できない。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app telemetry crash',
    usage: 'gnosis-echo app telemetry crash [on|off] [--json]',
    summary: t(
      'クラッシュの要約を送るかを見る・答える（利用状況とは別、既定は送らない）。本人が決めることなので、エージェントは自分で決めず、次を伝えて聞いてから on / off を打つ: echo が異常終了したとき、種類・エラーの名前・echo の中の場所（ファイルと行）・版・OS と CPU の種類を送り、gnosis-echo の GitHub の Issue として公開する。エラーの文、テスト対象や開いたページ、テスト対象のタブが落ちたこと、ランダムな ID は送らない。公開した Issue は誰でも読め、自動では消えない。on にする前に記録したものは送らない。',
    ),
    json: true,
    needsProject: false,
  },
  {
    name: 'app schedule',
    usage: 'gnosis-echo app schedule [list | add --cron "0 9 * * 1-5" [--test <id> … | --tag <tag> …] | on|off|rm <id>] [--json]',
    summary: t('動いているアプリの定期実行を見る・足す・入切・消す。対象はぜんぶ・テストの id・タグのどれか一つ。複数タグは全部持つテスト。CLI のタグ指定は全部保留から始まり、人がアプリの設定で確かめて入れるまで走らない。0 件・全部保留の回は実行せず理由を予定に残す。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app update',
    usage: 'gnosis-echo app update [status|check|download|install|cancel] [--json]',
    summary: t('動いているアプリの更新（画面の更新と同じ）。install は取ってきた更新を入れて再起動する。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app account',
    usage: 'gnosis-echo app account [status|sign-in [--add]|sign-out [<id>]|switch <id>|workspace <id>|billing [<id>]] [--json]',
    summary: t('echo のアカウント（画面のアカウントの欄と同じ）。sign-in は既定のブラウザでサインインの画面を開く（済ませるのは人）。billing は契約の状態。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app sync',
    usage: 'gnosis-echo app sync [status|on|off|now | secret <kind> on|off | vault <step> [<device id>|yes|no]] [--json]',
    summary: t('設定・お気に入り・秘密の共有の同期（画面の「同期」と同じ）。vault は端末の承認（approve <端末の id>）・番号の見比べ（confirm yes|no）など。revoke・rebuild は画面のダイアログで人が確かめ、待たずに理由を出して終了コード 1。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app authenticators',
    usage: 'gnosis-echo app authenticators [list|here|add <site> (--key-env <NAME> | --key-stdin) [--user <id>]|remove <id>|qr] [--json]',
    summary: t('認証アプリの鍵（画面の「認証」と同じ）。鍵とコードの値は出さない（コードは browser totp で欄に打つ）。置き換え・削除は画面のダイアログで人が確かめ、待たずに理由を出して終了コード 1。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app ai',
    usage: 'gnosis-echo app ai [list|usage|models|add|edit|test|default|up|down|fallback|delete] [<connection>|on|off] [--kind <kind>] [--label <name>] [--model <model>] [--endpoint <url>] [--key-env <NAME> | --key-stdin] [--json]',
    summary: t('動いているアプリの AI の接続（設定 → AI の接続 と同じ）を見る・足す・直す・試す・既定にする・使う順を並べ替える・上限での切り替えを決める・消す。キーの値は出さない。キーは --key-env <環境変数の名前> か --key-stdin で渡す（コマンドの行に書かない）。エンドポイントや種類を変えるときはキーも入れ直す。ChatGPT プランは画面でログインしてから。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app prompts',
    usage: 'gnosis-echo app prompts [list|show <kind>|set <kind> --file <path>|delete <kind>] [--model <model>] [--layer personal|project] [--only-model <model>] [--replace] [--json]',
    summary: t('システムプロンプトの組み込みの文と上書きを見る・足す・消す（画面の設定 → プロンプト と同じ）。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app recents',
    usage: 'gnosis-echo app recents [--json]',
    summary: t('最近開いたテスト先（画面の「最近」と同じ）。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app diagnostics',
    usage: 'gnosis-echo app diagnostics [--out <file>]',
    summary: t('診断情報の中身（画面の「診断情報を書き出す」と同じ。テスト対象の URL や秘密は入らない）。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app logins',
    usage: 'gnosis-echo app logins [list|forget <origin>|unlink <id>] [--json]',
    summary: t('共通のセッションで保存したログイン（サイトごと）とメールのコードの結びつけを見る・忘れる・外す（画面の設定 → 保存したログイン と同じ。値は出さない）。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app config',
    usage: 'gnosis-echo app config [show|set|electron] [--value <JSON> | --file <path>] [--json]',
    summary: t('開いているテスト先の設定（project.yaml）を見る・渡した項目だけ変える・Electron のアプリを試すテスト先にする（画面のテスト先の設定と同じ）。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app targets',
    usage: 'gnosis-echo app targets [list|remove <folder|name>] [--json]',
    summary: t('左の一覧のテスト先を見る・一覧から外す（フォルダ・会話は消さない）。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app side',
    usage: 'gnosis-echo app side [popout|dock] [--json]',
    summary: t('動いているアプリの道具の窓（認証・データ・通信・git など）を別窓に出す（popout）・元の窓に戻す（dock）。無指定なら今どちらかを返す（--json は { popout }）。画面の「別窓で開く」「元の窓に戻す」と同じ。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'app prepare',
    usage: 'gnosis-echo app prepare [status|stop] [--wait] [--json]',
    summary: t('Electron のテスト先のリポジトリを準備する（project.yaml の target.prepare の npm ci・ビルドなど。取り込んだばかりのリポジトリは動かない）。start は画面の「準備する」と同じで、初めて・コマンドが変わったときはアプリが確認のダイアログを出して人の答えを待つ（CLI からは省けない。エージェントは人に頼む）。--wait で終わるまで待つ。status は進み具合（--json は { canPrepare, preparing, appOpen, log, error }）、stop は止める（その先の処理までまとめて止める）。終わったら画面の「アプリを開く」で開く。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'init',
    usage: t('gnosis-echo init <dir> --url <URL> [--name <名前>]'),
    summary: t('テスト対象サービス1つぶんのプロジェクト（project.yaml。model/ と tests/ はあとから増える）を作る。'),
    json: false,
    needsProject: false,
  },
  {
    name: 'list',
    usage: 'gnosis-echo list [--json]',
    summary: t('テスト（tests/。機能ごとの最後の結果・使うアカウント・直すところ）と遷移図（model/。画面・移動・操作の数と操作の一覧）の一覧。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'test',
    usage:
      'gnosis-echo test add (--file <yaml> | --stdin) [--tag <name>] | test check <id> | test show <id> | test rm <id>',
    summary:
      t('テスト（操作と確認を順序つきでつないだ DAG、tests/<id>.yaml）を書く・検査する・展開した実行順を見る・消す。add は検証して書き、直すところがあれば終了コード 1 で列挙する。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'checks',
    usage: 'gnosis-echo checks screens [--screen <id>] [--json]',
    summary: t(
      'テストが通る画面。遷移図の上で通る画面（テストの route）を、テストごとに出す。--json は { items: [{ id, number, feature, content, tests, screens: [{ id, title, by, tests }] }] }。',
    ),
    json: true,
    needsProject: true,
  },
  {
    name: 'model',
    usage: 'gnosis-echo model show [--json] [--account <id>] [--all] | model import [--json] [--keep-cases] | model reset [<state> (--goto <path> | --file <steps.yaml>) [--to <screen>] [--account <id>] [--replace] | <state> --remove]',
    summary:
      t('遷移図（対象の画面と、画面のあいだの手。model/screens/<id>.yaml）。show は画面ごとの移動・操作（操作の id はテストの節の use に書ける）。import は今ある操作（cases/）を再生して遷移図の手に移す（数分）。show --all は人が未確認の許可と、この PC だけのセキュリティの気づき（受動の確認）も出し、--json では画面ごとに security: { count（件数）, checkedAt（通信を見て確かめた時刻。null は未確認）, unread（手元の記録を読めない） }。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'run',
    usage:
      t('gnosis-echo run [--all | --test <id> ... | --op <操作id> ... | --tag <名> ...] [--json] [--device <端末>] [--retries <n>] [--auto-continue] [--input <値> | --input-file <パス>] [--storage <file> | --storage <アカウント>=<file> ... | --no-login] [--clerk] [--ai claude|codex|claude,codex]'),
    summary:
      t('実行する。既定はテスト（tests/）全部。ただしタスクの節のあるテストは除く（--test か --tag で選ぶ。--skip-tasks なら入る。除いた理由は skipped）。--test <id> でテスト 1 本、--op <id> で遷移図の操作 1 件（節 1 つのテストとして走る）、--tag <名> でそのタグを持つテストだけ（0 件なら終了コード 1）。--retries <n> は落ちたテストを最大 n 回やり直す（project.yaml の retries が既定）。やり直して通ったテストは成功かつ flaky（cases[].flaky・attempts）。失敗が1件でもあれば終了コード 1。結果は機能ごと（features）・節ごと（units）も返る。タスクの節は動いているアプリの AI が 1 手ずつ動かす。--ai claude,codex は Claude が使えないときだけ Codex に切り替える。--ai claude|codex ならアプリなしで手元のその CLI が動かす（組み込みの指示文だけ）。') +
      t('流したテスト先と結果（録画・スクショ）は echo のアプリの左の一覧と実行の履歴に「コマンドライン」として出る（アプリが閉じていれば次の起動で）。テストはアプリの一覧に出る場所（リポジトリの echo-test/ の下）に置く。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'runs',
    usage: 'gnosis-echo runs [--json]',
    summary: t('過去の実行の一覧。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'runs stats',
    usage: t('gnosis-echo runs stats [--days <日数>] [--trigger <始まり方>] [--json]'),
    summary: t('期間（既定 30 日）の成功率と落ちた理由の内訳（全体・テスト別・端末別）。理由は結果の error から機械的に分ける。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'show',
    usage: t('gnosis-echo show [--run <実行ID>] [--case <id>] [--json]'),
    summary: t('実行結果の詳細（ステップごとの成否・エラー・スクショ/録画/trace のパス。テストなら機能ごと・節ごとの結果と値も）。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'notes',
    usage: 'gnosis-echo notes [show|list [--all]|add|confirm|share|delete] … [--json]',
    summary:
      t('note（全エージェント共通のメモリ。押してはいけないもの・画面の癖・実行の注意）。テストを書く前に notes を読み、気づいたことは notes add で残す。画面・手・要素の話は --on <画面 s-…|手 h-…> で遷移図に気づきとして付ける（--target 役割:名前、名前の無い要素は --target 役割 --selector CSS）。AI が書いた「許可」は人が confirm するまで効かない。list は note と気づきの全部。セキュリティの気づき（この PC だけ）は --all のときだけ。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'look',
    usage: 'gnosis-echo look [--account <id>] [--path <path>] [--json]',
    summary:
      t('対象の画面を、そのアカウントのログイン状態で開いて読む（AI 向けの読み取り）。--json は { account, loggedIn, url, title, login, aria }。login が true ならログイン画面なので、login で保存してから読み直す。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'login',
    usage: t('gnosis-echo login [--account <id>] [--timeout <分>] [--app <pid|名前>] [--json]'),
    summary:
      t('動いている echo のアプリのタブで、人にログインしてもらって状態を保存する（人の手が要る。ログインできたら終わる）。アプリが動いていない・保存できなければ終了コード 1。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'browser',
    usage: "gnosis-echo browser status | read | act (--steps '<JSON>' | --file <json> | --stdin) | smoke <plan.yaml> --base <URL> [--label <name>] [--version <rev>] [--only <name>] | login | totp [--key <id>] | tabs | tab <id> | open <URL> [--common | --in <id> | --account <id>] | close <id> | move <id> <id|end> [--after] [--browser] | apps | bookmark [add|folder|rename|rm|move] [--caller <name>] [--app <pid|name>] [--json]",
    summary:
      t('動いている echo のアプリの、人がいま見ているブラウザのタブを読む（read: 押せる要素・入力欄・文字の行）・操作する（act: Step の JSON の手を順に。click/fill/select/press/hover/scroll/goto/back/forward/reload、指し先は read の行の role と名前）。テストではなくその場の操作。止まった手で終わり、--json は { results: [{ n, describe, ok, reason }], stopped, page }。login = 見えている共通のセッションのタブがログイン画面で、そのサイトのログインを人が保存していれば、それを入れる（人が「ログインする」を押すのと同じ。値は渡らない。--json は { result: { kind: logged-in|handed|failed|none, reason }, page }、logged-in 以外は終了コード 1（handed = コードの欄など人の手待ちも 1）。status の savedLogin に使えるサイトが出る。パスキーだけのサイトは人の確認が要るので入れない）。save-login yes|no = 「パスワードを保存しますか」に答える（status の savePrompt に出ている間は act を受け付けない）。passkeys [rm <id>] = echo のパスキーの一覧・消す（秘密鍵は返さない）。totp [--key <id>] = 見えているタブのコードの欄に、そのサイトの認証アプリの鍵でコードを打つ（コードも鍵も渡らない。送信はしないので act で押す。鍵が複数あって決まらなければ名前と id を返し終了コード 1、--key で選んで頼み直す。status の totp に使える鍵が出る）。パスワード・認証コードを act で入れない。tabs = 左の欄のタブ（id・n・session・title・url・active・group = AI が立てたタブのグループ）、tab <id> = そのタブを見せる、open <URL> = 新しいタブで開く（--common で共通のセッション。プロジェクトと関係の無いサイトはこちら。--in <id> でそのタブと同じブラウザ、--account <id> でテスト先のそのアカウントのブラウザ（開いていなければ開く）、どれも無ければ見えているタブのブラウザ。開いたタブが見えているタブになり、read / act はそのタブに効く。open で開いたタブは、見えていないまま 30 分使わないと echo が閉じるので、戻るなら open し直す）、close <id> = 閉じる、move <id> <先の id | end> [--after] [--browser] = 左の欄の並べ替え（先のタブの前、--after で後ろ、end で最後へ。--browser はそのタブのブラウザ（節）ごと。同じブラウザの中・共通のブラウザ以外だけ、AI・CLI のタブとその位置は動かさない。すでにその位置なら成功）。タブは id（t12 など）で指す（n は並びの番号で、並べ替え・開閉でずれるので指すのに使えない）、apps = 動いているアプリ（--app に渡す pid・名前）、bookmark = お気に入り（URL 欄の下の列）とフォルダの一覧・変更（add [<URL>] / folder <名前> / rename <id> <名前> / rm <id> / move <id> [--folder <id> | --top] [--before <id>]。URL を省いた add は見えているタブ。--folder を省いた move は --before の相手と同じところへ、相手が行き先と別のところなら断る。お気に入りはプロジェクトをまたいで echo 本体に 1 つで人の画面の列と同じ。rm はその常駐タブも閉じ、フォルダの rm は中身を列に戻す。--json は { items: 列の順の木（folder は items を持つ）, changed }）。失敗は終了コード 1、アプリが動いていなければ 2。CLI は --caller <名前>（または環境変数 GNOSIS_ECHO_CALLER）で名乗る。開いたタブは人の画面の左の欄で「CLI-名前」のグループにまとまり、CLI のタブ（read / act / shot の先）も名乗りごとに分かれるので、いくつものエージェントが同時に使っても互いの操作先を奪わない。名乗らなければ今いるフォルダ（git の中ならリポジトリ）の名前。tabs の callers はそのタブを操作先にしている名乗り。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'agent',
    usage: 'gnosis-echo agent send "<request>" [--task <id>] [--no-wait] [--timeout <sec>] [--file <path> | --stdin] [--no-context] [--app <pid|name>] [--json] | get <id> | cancel <id>',
    summary:
      t('動いているアプリの会話の AI にタスクとして頼む（A2A の message/send・tasks/get・tasks/cancel。サブエージェントのように、画面での確認を任せる）。send は新しい会話を作って依頼を送り、終わるまで待つ（--no-wait ですぐ戻る、--timeout <秒> で待つ上限）。続き（AI の質問への答え・追加の依頼）は --task <id>。会話はアプリの一覧に出て人も見て答えられる。--json は A2A の Task（{ kind: task, id, contextId, status: { state: working|input-required|auth-required|completed|failed|canceled|unknown, message, timestamp }, history }）。completed は返事が終わったことだけを表し、画面で確かめた結果は metadata.echo.check に項目ごとに返る（通った / 違った / 確かめられなかった。写真は show --run <check.runId>）。待った send の終了コードは、全部通ったか確かめの無い依頼が終われば 0、違ったら 1、確かめられなかった項目があれば 3、質問・失敗・止めたは 1。get / cancel は頼めたら 0。テスト先の中から頼むと、アプリが同じテスト先を開いているときだけ受ける。アプリが動いていなければ 2。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'review',
    usage: 'gnosis-echo review checks <PR URL> | add <PR URL> --kind change|preserve --title <t> --steps <s> --expected <e> [--prerequisites <p>] [--page <id>] | edit <PR URL> <id> [fields] | rm <PR URL> <id> | prepare <PR URL> [--account <id>] [--lang ja|en] [--app <pid|name>] [--json] | flow [select <range id> | clear] [--json]',
    summary:
      t('PR / MR の確認項目（人がアプリの PR 確認で整理した操作・期待する結果・維持する動作）を、動いているアプリを通して読み書きする。checks は AI を使わず、説明・作成者の確認手順・項目（固定の id）・まだ分からないことを返す。add / edit / rm は画面と同じ検証で人の項目として保存し、画面にもすぐ出る。prepare だけが AI に候補を頼む（人の項目は残す）。保存ファイルを直接書き換えない。項目は手順で結果ではない（result は常に unverified）ので、項目があるだけで確認済みと報告しない。--account / --lang を省くと見えているタブのアカウントとアプリの言語。--json は { pr, account, lang, saved, unsaved, description, instructions, checks: [{ id, kind, title, steps, expected, prerequisites, pageId, page, source, result }], unknowns, pages = --page に渡せる画面 }。flow は左の欄の「変更の流れ」を読む（AI は使わない）: --json は { candidates: 選べる比較範囲, selected: 選んだリリース候補 { from, to, changes: [{ id, at, subject, pr, state: checking|attention|blocked|partial|done|open|unverified, screens, unmapped, targets, rows }], rows: 検証表の集計か null, changedScreens, screensWithoutRows } か null }。rows が null なら検証表の項目がまだ無く、要確認は数えられない（0 件と区別する）。screensWithoutRows は通る行が無い変わった画面（test add の手がかり）。flow select <id>（candidates の id）/ flow clear でリリース候補を選ぶ・外す（画面と同じ保存処理、画面もすぐ読み直す）。状態はこの PC に保存した PR 確認でその変更の版を確かめたものだけから付く（別の PC の確認・別の版の確認は unverified）。done は対象が全部期待どおりで、未対応ファイル（unmappedFiles）・画面不明（unmapped）・失敗したテスト（tests.failed）が無いときだけ。partial は漏れがある。失敗は終了コード 1、アプリが動いていなければ 2。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'code-review',
    usage: 'gnosis-echo code-review <number|PR URL|MR URL> [--dry-run] [--merge] [--wait] | code-review docs check | code-review runner start|stop|status | code-review results <ref> [--json]',
    summary: t('開発者向けのコードレビュー。現在の git リポジトリの docs/review/ を使い、結果は Markdown で出す。--dry-run は書き込まず、--merge は条件を満たす版だけ取り込む。失敗や取り込み停止は終了コード 1。docs check は設定と担当の文書を検証する。--wait は中継所に札を出して受け手の結果を待つ。runner は札を手元で回す受け手（常駐。設定は ~/.gnosis-echo/code-review/runner.json）。'),
    json: false,
    needsProject: false,
  },
  {
    name: 'changes',
    usage: 'gnosis-echo changes start [--change <sha|PR URL>] [--url <base URL>] [--auto] | list [--old [<count>]] | stop <id> | takeover <id> | rm <id> | auto [on|off] [merge|commit] | track [<target>] [on|off] [--ai on|off] [--away on|off] | hook [show|install|rm] | seen <id> [<screen>] [--off] [--app <pid|name>] [--json]',
    summary:
      t('開発中の自動起動。コミット（省けば HEAD）か PR / MR を「変更」にして、動いているアプリで PR 確認と同じ AI の確認を流す（アプリが AI のタブを開き、影響する画面を順に確かめ、関係する既存テストを流す）。review checks（PR / MR の確認項目の読み書き）とは別物。start は流し始めたらすぐ返る（--json は { change: { id, label, title, branch, state: idle|planning|running|waiting|done|stopped|failed, message, summary: { ai, human, judgement, tests, testsPassed }, current }, started, skipped }）。AI のタブは browser tabs の review に変更の名前が出る。既定の操作先（read / act）は人の見えているタブのままで、AI のタブは触らない。いま開いているテスト先と別のブランチ（worktree）からは始めない（echo はブランチを切り替えない。PR を出して --change <PR の URL> で確かめる）。--auto は Claude Code の hook 用で、近くにテスト先が無い・アプリが動いていない・別のブランチなら何もせず 0 で終わり、設定「自動で確かめる」（changes auto on|off [merge|commit]。既定 off。本人が決める）が入のときだけ AI を流す。list = 変更と状態（queued = 順番待ち）、list --old = 新しい版に置き換わった前の版（結果か、確認しなかった理由つき。既定 20 件）、stop = AI を止める、takeover = AI を止めてそのタブを人が引き取る、rm = 変更の行を消す（流している最中は消せない）。seen <id> = 変わった画面（AI の確認の対象）と人の「見た」の印（--json は { change, screens: [{ id, name, path, seen }] }）、seen <id> <screen> で「見た」にし --off で外す（画面の「見た」と同じ保存処理。「見た」は人が見たという印なので、人に頼まれたときだけ付ける）。track = 左上の「git の追跡」（テスト先ごとの追跡と AI の確認の入・切、最近の調査と使ったトークン、席を外している間も AI を使うか。--json は { targets: [{ path, name, current, track, ai, checks }], away, today }。本人が決める）。hook install は本人の ~/.claude/settings.json に書く（プロジェクトには書かない。本人に聞いてから）。AI の観測は結果で、判定（済・未など）ではない。失敗は終了コード 1、アプリが動いていなければ 2。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'git',
    usage: t('gnosis-echo git [status [--no-fetch]|catch-up [--no-fetch]|log|branch [<name>] [--create]|commit --message <msg> [paths…]|push|pr --title <題> [--body <本文>] [--draft]|issue --title <題> [--body <本文>] [--assignee <login>]… [--label <名>]… [--milestone <題>] [--type <種類>]|issue --options|issue --repo <URL>] [--json]'),
    summary:
      t('テストのプロジェクトのフォルダの中だけを git で扱う（パスはそのフォルダからの相対）。既定のブランチには直接コミット・push しない（branch --create で先に切る）。push は PR/MR を作る画面の URL を返す（--json で pullRequestUrl）。pr は push して PR/MR を作る（gh のログインか git の credential helper のトークンを使う。無ければ state: manual と作る画面の URL）。issue は push 先のリポジトリに Issue を作る（トークンは pr と同じ。--json は { state: created|manual, url, number, reason }。manual は作らずに題と本文を入れた作成画面の URL を返し、終了コード 1。人に頼まれたときだけ作る。--assignee・--label（繰り返し可）・--milestone・--type で担当者などを付ける。リポジトリに無い名前なら作らずに候補を出して終了コード 1。付かなかったものは --json の dropped。選べるものは issue --options --json の { assignees, labels, milestones, types }。リモートの無いテスト先（URL だけで始めたもの）では、先に issue --repo <URL> で出す先の GitHub・GitLab のリポジトリを選ぶ。覚えるので次からは要らない。どこに出すかは人に聞く）。status は共有のブランチとの差も返す（--json の catchUp: target・against（upstream / default）・behind・ahead・tests { added, changed, removed }・projectYamlChanged・fetchedAt・fetchFailure { kind: auth|network|not-found|timeout|no-remote|other, message }・canFastForward・block: in-progress|detached|diverged|overlap|no-commits・overlaps）。最後の取得が 5 分より前なら 15 秒まで取りに行く（--no-fetch と CI では行かない。終了コードは変えない）。behind > 0 なら古いテストを見ているので、テストを書く・流す前に catch-up で追いつくか人に聞く。catch-up は取得してから早送りだけで追いつく。ほかのコマンドと違い、進むのはプロジェクトのフォルダだけでなくリポジトリ全体（モノレポならサービスのコードも）。手元の変更と重なる・手元にもコミットがあるときは何もしない。取得に失敗しても前に取得した版と比べて続ける（--json の fetch.ok が false）。--json は { ok: true, state: caught-up|up-to-date, from, to, behind, tests } か { ok: false, reason: in-progress|detached|diverged|overlap|no-commits|no-target|not-git|git-error, message, overlaps }。ok: false は終了コード 1。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'ref',
    usage: 'gnosis-echo ref <list|sync|search|show|save> …',
    summary: t('project.yaml の references に宣言された対象のソース・ドキュメントを読み取り専用で読む。'),
    json: true,
    needsProject: true,
  },
  {
    name: 'ref save',
    usage: 'gnosis-echo ref save (--value <JSON array> | --file <path|->) [--json]',
    summary: 'Replace project.yaml references as a whole (same as saving the target-service references on screen). Pass the full list; read the current one with ref list --json. Each item is {id, path} (a local folder) or {id, url} (a git repository or a web page). The shape is checked before anything is written.',
    json: true,
    needsProject: true,
  },
  {
    name: 'files place',
    usage: 'gnosis-echo files place <name in files/> <file> [--json]',
    summary: 'Put a file at exactly the name a test uses under files/ (same as "place" for a missing file on screen; overwrites). Unlike files add it keeps the given name. Refuses paths outside files/ and links.',
    json: true,
    needsProject: true,
  },
  {
    name: 'connect',
    usage: 'gnosis-echo connect <status|login|set|test|rm> [github|gitlab|notion|gdrive]',
    summary: t('private な参照を読むための認証（トークンは OS キーチェーン）。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'mobile',
    usage: 'gnosis-echo mobile doctor [--json] | mobile setup [--json]',
    summary: t('doctor = この PC で Android のアプリを試せるか（PC の Node.js・Android SDK・adb・エミュレータ・仮想の端末・つながっている端末）。何も入れず、足りないものは入れ方を出す。--json は { ready, sdk, avds, devices, items: [{ id, ok, detail, fix?, optional? }], appium: { installed, appium?, uiautomator2? } }。試せなければ終了コード 1（Appium が無いだけなら 0。mobile setup で入れる）。setup = Appium と Android 用のドライバを ~/.gnosis-echo/appium へ PC の npm で入れる（数分・約 260MB。入っていれば何もしない。--json は { ok, changed?, error?, status }、失敗は終了コード 1）。プロジェクトは要らない。スマホアプリのテストそのものはまだ作っている途中。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'net',
    usage: t('gnosis-echo net <add|list|check|rm> [名前]'),
    summary: t('IP 制限のあるテスト先へ通す接続（WireGuard の設定ファイル）を取り込む・確かめる。テスト先の project.yaml には net: <名前> だけを書く。'),
    json: true,
    needsProject: false,
  },
  {
    name: 'results',
    usage: 'gnosis-echo results [status] | set echo --workspace <id> | set gcs --bucket <name> | set s3 --bucket <name> --region <region> [--endpoint <url>] | set azure --container <url> [--folder <name>] [--no-photos] | connect --stdin | send | disconnect | clear',
    summary: 'Where test results are stored for the team. set writes only the place to project.yaml (shared through git). connect is for a person: it reads the key from standard input, checks the store and keeps the key on this PC; never ask for the key in a conversation. echo itself is connected in the app. disconnect removes the key from this PC; clear also removes the place (stored results stay). Once connected, each run is sent when it ends: results and photos, never video or trace, with known secrets masked; runs that used the common login are sent without photos. send retries what is left (status shows unsent) and exits 1 if some remain; results for the echo store are sent by the app.',
    json: true,
    needsProject: true,
  },
  {
    name: 'secret',
    usage: t('gnosis-echo secret <set|check|rm|mv|status> [名前]'),
    summary: t('パスワード等を OS キーチェーンに保存する。テストには valueFrom で参照名だけを書く。'),
    json: true,
    needsProject: false,
  },
];

export function buildAgentContext(): Record<string, unknown> {
  let runner: string | null = null;
  try {
    runner = resolveRunnerEntry();
  } catch {
    // 見つからないことも環境情報として返す（エージェントが build 不足に気づける）
  }
  const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? null;
  return {
    tool: 'gnosis-echo',
    purpose:
      t('手作業のテストを自動化し、録画・スクショ・trace で結果を残す。プロジェクト（project.yaml のあるディレクトリ）に、テスト（操作と確認を順序つきでつないだ DAG。1 本で 1 つの機能をアカウントをまたいで確かめる）を tests/<id>.yaml、遷移図（対象の画面と、画面のあいだの手。操作 = データを変える手）を model/screens/<id>.yaml として保存する。'),
    workflow: [
      t('gnosis-echo ref list / ref search で対象の仕様を確認する'),
      t('gnosis-echo notes で注意を読み、gnosis-echo model show で使える操作（use: に書ける id）を見る'),
      t('gnosis-echo test add --file <yaml> でテストを書く（testSchema に従う。操作は use: <id> か steps:、確認は check:）。直すところが返ったら直す'),
      t('gnosis-echo run --test <id> --json で実行する（中で使うアカウントのログイン状態がアプリで保存されていること。CI では GNOSIS_ECHO_ACCOUNT_<アカウント>_* の環境変数か --storage <アカウント>=<file>、Clerk なら --clerk。help の「CI でのログイン」）'),
      t('失敗したら gnosis-echo show --json で機能ごと・節ごとの結果と失敗ステップ・スクショのパスを読み、直して再実行する'),
    ],
    commands: COMMANDS,
    globalFlags: {
      '--project <dir>': t('プロジェクトのディレクトリ。省略時はカレントから上に project.yaml を探す。'),
      '--json': t('機械可読な出力。'),
      '--help': t('人向けのヘルプ。'),
    },
    // agent send の依頼の書き方。曖昧な依頼は echo の AI に推測で違う所を確かめさせ、失敗が返って誰の得にもならない
    agentRequest: {
      why: t('agent send の依頼は echo の AI がそのまま読んで画面で確かめる。曖昧だと推測で違う所を確かめて「違った」「確かめられなかった」が返る。下の項目を全部書き、期待する結果は画面で確かめられる形（文言・件数・URL）にする。長くなってよいので --file で渡す'),
      write: REQUEST_GUIDE,
      template: REQUEST_TEMPLATE,
      context: t('新しい依頼には、頼んだ場所の git から開発中の変更（ブランチ・最新のコミット・既定のブランチから変えたファイル）が自動で添わる（--no-context で添えない）。変えた理由や画面との対応はファイル名から分からないので、依頼の文に書く'),
      result: t('state の completed は返事が終わったことだけを表す。合否は --json の metadata.echo.check の result（passed = 通った / failed = 違った / unverified = 確かめられなかった）と items を見る。check が null なら画面では確かめていない。写真は返さず記録に残るので、gnosis-echo show --run <check.runId> --project <check.projectRoot> --json の cases[].checks[].shot のファイルを読む'),
      followUp: t('state が input-required なら echo が足りないことを聞いている。agent send --task <id> "<答え>" で答える。「確かめられなかった」が返ったら、返事にある足りないものを足して頼み直す'),
    },
    exitCodes: { '0': tc('exitCode', '成功'), '1': tc('exitCode', 'テスト失敗'), '2': tc('exitCode', '使い方の誤り・実行不能'), '3': tc('exitCode', '失敗はタスクの節の「判断できなかった」だけ（AI につながらない等。対象の壊れではない）。待った agent send では、違ったものは無いが確かめられなかった項目がある') },
    testSchema: testGraphJsonSchema(),
    stepSchema: stepJsonSchema(),
    inboxSchema: inboxJsonSchema(),
    // 古い形（cases/ の木）を手本にして書かれないよう、形は渡さずに「書かない」とだけ言う
    legacy:
      t('cases/<id>.yaml に from:（親）と test: true で木を作る書き方は古い形で、テスト一覧にも run にも出ない。新しく書かない。残っている古い操作は gnosis-echo model import で遷移図に移す。'),
    // テストの形からは読み取れず、走らせて初めて壊れること
    cautions: [
      t('同じアカウントの節・テストは、アプリで保存した 1 つのログイン（サーバー側のセッション）を共有する。テナント・組織・表示言語の切り替え、ログアウト、パスワード変更のようにセッションそのものを書き換える操作は、同時に走る他のテストを壊す。そういうテストは exclusive: true にし、cleanup で元に戻す。'),
      t('exclusive で直列にしても、サーバー側のセッションに残った切り替えは次の実行にも持ち越され、ログアウトすれば保存したログインごと使えなくなる。戻せない操作は専用のアカウントで走らせるか、notes add --kind danger で残して人に知らせる。'),
      t('一覧は、下まで送ると続きを読み込む作りが多い。確かめる行が何件目にあるかに頼らず、検索・絞り込みで対象が 1 ページ目に来るようにしてから確かめる（他の人やテストが行を足すと押し出される）。ランナーは見つからなければ一覧を送って探し、「無い」は終わりまで読んでから言うが、長い一覧では読み終わらず失敗になる。'),
      t('awaitUser / awaitUserInput は人の操作を待つ。CLI の awaitUser は echo のタブ（保存したログインのブラウザ）で人が操作する。そこで別の人としてログインすると、そのアカウントの保存したログインも替わるので、別の人として入るなら専用のアカウントを使う。無人の CLI では --auto-continue か --input が無いと進まず、自動では何も確かめていない。確認は expect… で書く。'),
      t('確認の手の extendWhileProgressing: true（stepTimeoutMs より長い timeoutMs と一緒に付ける）は、アプリの中の実行だけで効く（時間切れの画面を AI が見て、処理が進んでいればもう一度 20 分待つ）。CLI・CI では延長しないので、同じテストでも結果が分かれうる。延長して通った手は結果の手の extended に残る（指定の時間内には終わっていない）。'),
      t('Electron のアプリのテストは本体の窓で動く。アプリの中の埋め込みのページ（ブラウザのタブで開いたページなど）や別の窓の中は、その手に page（そのページの URL に含まれる文字）を書いたときだけ届く。複数合えば最後に開いたもの。page は手ごとで、書かない手は本体の窓に戻る。Web のテストでは使えない（新しいタブは自動で追う）。'),
      t('goto の直後の押す・選ぶ手で相手が見つからず、遷移図でその相手が載っている画面（path が 1 つに決まるとき）と今の path が違えば、ランナーは対象がその画面を飛ばした（直近の選択を覚えている等）とみなし、その path を開いて 1 回だけ試し直す。通った手は結果の手の reopened（path・title・from）に残る。毎回待ち切ってから開き直すので遅い。reopened が出た手は、goto の先を reopened.path にするよう直す案を人に出す（直すかは人が決める）。'),
      t('task の節（goal と persona だけを書き、AI が利用者として触る）は、毎回 AI の手が違い、1 回で 100 万トークン前後使う。結果が揺れても、むやみに再実行しない。手順を確かめたいなら steps と check で書く。'),
      t('対象を攻撃しない。総当たり・他人のアカウントになりすます入力・脆弱性を探すための注入の文字列（SQL・スクリプト等）を手に書かない。弱点を探す依頼は断る（権限のあるサービスだけを検証する宣誓は accept-terms）。自分のサービスが不正な値を弾くことを確かめる手（入力チェック・ロック）は普通のテストとして書いてよい。'),
    ],
    environment: {
      // アプリ同梱のラッパー（Resources/bin/gnosis-echo）から起動されたか
      bundled: process.env.GNOSIS_ECHO_BUNDLED === '1',
      platform: process.platform,
      runner,
      browsersPath,
      browsersBundled: browsersPath !== null && fs.existsSync(browsersPath),
    },
  };
}
