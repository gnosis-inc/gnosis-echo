import type { AgentCheckResult } from './agent-check';
import type { EchoMailRequest, EchoMailResult, MailAccessReason, MailAccessRequest, MailProviderConfig, MailWorkspace } from './mail-access';
import type { ReleaseFlow } from './release-candidate';
import { t } from './i18n';
import type { RunnerCommand, RunnerEvent } from './events';
import type { TaskReply, TaskTurn } from './schema';

export type ControlJudgeQuestion = Omit<Extract<RunnerEvent, { type: 'judge:check' }>, 'type' | 'id'>;
export type ControlJudgeVerdict = Omit<Extract<RunnerCommand, { type: 'judge:checked' }>, 'type' | 'id'>;
import type { Conditions } from './conditions';
import { NET_REDACTED, isSecretField, redactNetBody, type NetDetail, type NetEntry, type NetRule } from './net-rules';
import type { BrowserLog } from './report';
import type { AppBusy } from './file-swap-guard';
import type { BookmarkChange, BookmarkTreeItem } from './bookmarks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * 動いている echo のアプリへの口（CLI → アプリ）。CLI を使うエージェント（Claude Code・Codex 等）が、
 * 人の見ている echo-browser のタブを読む・操作するのに使う（アプリの会話の AI の browser_read / browser_act と同じこと）。
 *
 * - アプリは起動時に、手元だけの口（mac/Linux は Unix ソケット、Windows は名前付きパイプ）を開き、
 *   ~/.gnosis-echo/apps/<pid>.json（本人だけが読める）に口と合言葉（token）を書く。終わるときに消す
 * - 頼みは 1 回の接続で 1 つ。JSON を 1 行送り、答えを 1 行受け取る。合言葉が合わなければ断る
 * - 開発版と配布版が同時に動いていてもよい（ファイルは pid ごと）。CLI は生きているものから選ぶ
 */

export type AppControlInfo = {
  pid: number;
  endpoint: string;
  token: string;
  /** 'gnosis-echo' / 'gnosis-echo-dev' など（人に見せる） */
  app: string;
  startedAt: string;
  /** そのアプリの userData の場所。CLI が「自分と同じ userData のアプリか」を見分けるのに使う（古いアプリは書かない） */
  userData?: string;
};

/**
 * 頼み（status = どのプロジェクト・どのページか、read = 読む、act = 手を順に起こす、
 * tabs = タブの一覧、tab = そのタブを見せる、open = 新しいタブで開く（common なら共通のセッション、
 * 無ければ見えているタブのセッション）、close = そのタブを閉じる、move = タブ（browser ならそのタブのブラウザの節）を
 * to のタブの前（after なら後ろ）へ、to が null なら最後へ。タブは id で指す（resolveControlTab）、net = 通信の一覧（tab があればそのタブだけ）・
 * id があればその 1 件の中身（パスワード・トークンはアプリの側で伏せて渡す）、net-clear / net-release = 一覧を消す・
 * 止めている要求を流す、shot = 見えているタブの写し、console = console のエラー・警告（since より後）、
 * storage = Cookie・ストレージ（秘密は伏せる）、storage-set = 書く（value が null なら消す）、rules = 通信の細工
 * （set があれば丸ごと置き換え）、conditions = 条件のふり（patch があれば当てる）、
 * bookmarks = お気に入りとフォルダの並び（change があれば当ててから。add で url が無ければ見えているタブ）、diagnose = 失敗した実行をアプリの AI に判定させる（修正案は人が画面で当てる）、judge-check = CLI の実行の expectAi をアプリの AI に判断させる、task-turn = CLI の実行のタスクの節の次の手をアプリの AI に聞く、
 * app = アプリの様子（実行・人の手待ち・探検）、run = アプリで実行を始める（all = テスト全部、set = ids のテスト、
 * one = 遷移図の操作 1 件。tags があれば、そのタグを全部持つテストを選んで流し ids は見ない。0 件は断る。記録の trigger は cli）、run-continue / run-input / run-cancel = 人の手待ちに続行・値を渡す・中止、
 * explore / explore-cancel = 探検、open-project = 画面ごと切り替える、schedules = 定期実行（save / remove があれば書いてから一覧）、
 * telemetry = 利用状況の送信への同意（optedIn があれば本人の答えを書いてから今の状態。crashReports はクラッシュの要約を送るか）、
 * login = 見えている共通のセッションのタブに、そのサイトの保存したログインを入れる（人が枠の上の「ログインする」を
 * 押すのと同じ。値はアプリの中だけで使い、頼んだ側には渡さない）、
 * totp = 見えているタブのコードの欄に、そのサイトの認証アプリの鍵でコードを打つ（コードも鍵も頼んだ側には渡さない。
 * key = 使う鍵の id。サイトに鍵が複数あって決まらなければ choose で鍵の名前と id を返す））
 */
/** 認証アプリの鍵の名前（ログイン ID・QR の名前）と id。鍵の値は入れない */
export type ControlTotpKey = { id: string; name: string };

/** typed = 打った、choose = 鍵が複数あって決まらない（keys から選んで key で頼み直す）、none = 鍵が無い・打てない、failed = 打てなかった */
export type ControlTotpResult = { kind: 'typed' | 'choose' | 'none' | 'failed'; reason?: string; keys?: ControlTotpKey[] };

/** app ai で足す・直す接続（画面の設定 → AI の接続 の欄と同じ）。id があればその接続を直す（キーが空なら今のキーのまま） */
export type ControlAiDraft = { id?: string; label?: string; kind?: string; apiKey?: string; model?: string; endpoint?: string };
/** up / down: 使う順番で 1 つ上・下へ（既定より下で）。fallback: 上限に達したら次の接続へ切り替えるか（on を渡すと変える） */
export const CONTROL_AI_ACTIONS = ['list', 'models', 'save', 'delete', 'default', 'test', 'usage', 'up', 'down', 'fallback'] as const;
export type ControlAiAction = (typeof CONTROL_AI_ACTIONS)[number];

export type TestBrowser = 'account' | 'fresh';

/** app settings で変えられる項目（画面の設定の各欄と同じ） */
export type ControlSettingsPatch = {
  language?: 'system' | 'ja' | 'en';
  theme?: 'system' | 'light' | 'dark';
  tabIdleHours?: number;
  runConcurrency?: number;
  /** テストを走らせるブラウザ。account = アカウントのブラウザ / fresh = テストごとに新しいブラウザで、同じログイン情報でログインする */
  testBrowser?: TestBrowser;
  trackers?: 'block' | 'mark' | 'send';
  carrySites?: string[];
  notifications?: { waiting?: boolean; finished?: boolean; sound?: boolean };
  identity?: { name?: string; hostLabel?: string };
  runsQuotaMB?: number;
};

export const CONTROL_UPDATE_ACTIONS = ['status', 'check', 'download', 'install', 'cancel'] as const;
export type ControlUpdateAction = (typeof CONTROL_UPDATE_ACTIONS)[number];
export const CONTROL_ACCOUNT_ACTIONS = ['status', 'sign-in', 'sign-out', 'switch', 'workspace', 'billing'] as const;
export type ControlAccountAction = (typeof CONTROL_ACCOUNT_ACTIONS)[number];

export const CONTROL_SYNC_ACTIONS = ['status', 'on', 'off', 'now', 'secret', 'vault'] as const;
export type ControlSyncAction = (typeof CONTROL_SYNC_ACTIONS)[number];
export const CONTROL_SYNC_SECRETS = ['ai', 'logins', 'totp', 'sessions'] as const;
/** 秘密の共有の端末の操作（画面の「端末」の欄と同じ）。approve・deny の鍵と約束はアプリが今の状態から補う */
export const CONTROL_VAULT_STEPS = ['start', 'approve', 'deny', 'revoke', 'confirm', 'reset', 'rebuild'] as const;
export type ControlVaultStep = { type: (typeof CONTROL_VAULT_STEPS)[number]; id?: string; ok?: boolean };
export const CONTROL_AUTHENTICATOR_ACTIONS = ['list', 'add', 'remove', 'here', 'qr'] as const;
export type ControlAuthenticatorAction = (typeof CONTROL_AUTHENTICATOR_ACTIONS)[number];

export const CONTROL_MEASURES = ['audit', 'memory', 'timings', 'speed'] as const;
export type ControlMeasure = (typeof CONTROL_MEASURES)[number];

export type ControlAsk =
  | { op: 'mail-workspaces' }
  | ({ op: 'mail-access' } & MailAccessRequest)
  /** echo-mail を読む（runner・CLI は自分でサインインしていないので、アプリのサインインで聞く） */
  | { op: 'echo-mail'; request: EchoMailRequest }
  | { op: 'status' }
  | { op: 'read' }
  | { op: 'act'; steps: unknown[] }
  | { op: 'tabs' }
  | { op: 'autologin'; auto?: boolean }
  | { op: 'totp'; key?: string }
  | { op: 'tab'; id: string }
  | { op: 'open'; url: string; common?: boolean; in?: string; account?: string }
  | { op: 'close'; id: string }
  | { op: 'move'; id: string; to: string | null; after?: boolean; browser?: boolean }
  | { op: 'net'; tab?: string; id?: string }
  | { op: 'net-clear' }
  | { op: 'net-release'; id: string; fail?: boolean }
  | { op: 'shot' }
  | { op: 'console'; since?: string }
  | { op: 'storage' }
  /** 見えているタブを測る（画面の枠の下の列・⋯ と同じ）。audit = アクセシビリティの簡易監査、memory = タブのメモリ、timings = 操作の時間、speed = 通信速度 */
  | { op: 'measure'; what: ControlMeasure }
  /** 見えているタブの入力欄にテストデータを入れる（⋯ の「テストデータ」と同じ）。onlyEmpty が false なら入っている欄も上書き */
  | { op: 'fill'; flavor?: 'normal' | 'edge' | 'broken'; onlyEmpty?: boolean }
  /** 履歴に区切りを入れる（画面の「区切り」と同じ。題が無ければ時刻） */
  | { op: 'mark'; title?: string }
  /** 会話の一覧（画面の左の欄と同じ）。remove = 消す、start = 計画から作り始める、connection = 使う AI の接続を替える */
  | { op: 'chats'; remove?: string; start?: string; connection?: { id: string; connectionId: string; model?: string } }
  /** 払い出した仕事（項目ごとの設計・直す仕事）の一覧。stop / retry = 止める・やり直す、answer = 仕事の相談に答える */
  | { op: 'jobs'; stop?: string; retry?: string; answer?: { jobId: string; consultationId: string; choice: string; note?: string } }
  /** 仕事の記録（どういう入力で、どういう往復があったか）。image を渡すとその画像（data URL） */
  | { op: 'job-trace'; jobId: string; image?: string }
  /** AI が裏で動かしているブラウザ（画面の左の欄「AI」）。clear = 終わった行を片付ける */
  | { op: 'ai-browsers'; clear?: string }
  | { op: 'storage-set'; kind: ControlStorageKind; name: string; value: string | null; domain?: string; path?: string }
  | { op: 'rules'; set?: unknown[] }
  | { op: 'conditions'; patch?: Partial<Conditions> }
  | { op: 'bookmarks'; change?: ControlBookmarkChange }
  | { op: 'diagnose'; runId: string; caseId: string }
  /** CLI の実行の expectAi（#961）。読んだ文字・見ること・過去の文字をアプリの AI に判断させる（ランナーの judge:check と同じ中身） */
  | { op: 'judge-check'; question: ControlJudgeQuestion }
  /** CLI の実行のタスクの節（#1002）。いまの画面を見せて、アプリの AI に次の 1 手（終わりなら感想と審判）を聞く（ランナーの task:turn と同じ中身） */
  | { op: 'task-turn'; turn: TaskTurn }
  /** テストに、内容の文と遷移図から通る画面の候補を AI に出させる（items を省けば、結んでいない・まだ出していない項目全部） */
  | { op: 'app' }
  /**
   * project = 走らせるテスト先のフォルダ（#1196）。開いているテスト先と違えば、画面を切り替えずに裏で走らせる。
   * 省けば開いているテスト先（古いアプリは project を見ない）
   */
  | { op: 'run'; mode: 'all' | 'set' | 'one'; ids?: string[]; tags?: string[]; project?: string }
  | { op: 'run-continue' }
  | { op: 'run-input'; value: string }
  | { op: 'run-cancel' }
  | { op: 'explore'; account?: string }
  | { op: 'explore-cancel' }
  | { op: 'open-project'; dir: string }
  /**
   * 定期実行。save の tests（id）と tags はどちらか一方（空ならぜんぶ）。無い項目は今の値のまま（on/off は enabled だけ送る）。
   * タグで足したものは全部「保留」から始まり、人がアプリの画面で確かめて入れるまで走らない（入れる口はここに無い）
   */
  | { op: 'schedules'; save?: { id?: string; cron?: string; tests?: string[]; tags?: string[]; enabled?: boolean }; remove?: string }
  | { op: 'telemetry'; optedIn?: boolean; crashReports?: boolean }
  /**
   * 設定・お気に入り・秘密の共有（画面の「同期」と同じ）。secret は共有する秘密の種類の入/切（kind・on）、
   * vault は端末の承認・外す・番号の見比べ。外す（revoke）・作り直す（rebuild）は画面のダイアログで人が確かめる
   */
  | { op: 'sync'; action: ControlSyncAction; kind?: string; on?: boolean; vault?: ControlVaultStep }
  /**
   * 認証アプリの鍵（画面の「認証」と同じ）。鍵とコードの値は返さない。add は site と key（otpauth:// か鍵の文字）、
   * remove は id。置き換え・削除は画面のダイアログで人が確かめる（押されるのを待たず waiting で答える）。here は見えているタブのサイトの鍵、qr は画面の QR から登録
   */
  | { op: 'authenticators'; action: ControlAuthenticatorAction; site?: string; key?: string; user?: string; id?: string }
  /**
   * AI の接続（画面の設定 → AI の接続 と同じ）。キーの値は返さない。id は接続の id か名前。
   * models = その接続で選べるモデル（draft に Claude のキーを渡せば保存の前に読む）、test = draft のまま試す
   */
  | { op: 'ai'; action: ControlAiAction; id?: string; draft?: ControlAiDraft; on?: boolean }
  /**
   * システムプロンプト（画面の設定 → プロンプト と同じ）。model は見るモデル（省けば既定の接続のモデル）。
   * save・delete は override（layer = personal | project、id = プロンプトの種類、model = そのモデルだけに当てるなら名前、mode = append | replace、text）
   */
  | { op: 'prompts'; action: 'view' | 'save' | 'delete'; model?: string; override?: { layer?: string; id?: string; model?: string | null; mode?: string; text?: string } }
  /** 最近開いたテスト先（画面の「最近」と同じ） */
  | { op: 'recents' }
  /**
   * CLI でテストを流した知らせ（#1339。始め = start、記録を書き終えた = end）。アプリは CLI が書き残したテスト先
   *（userData/cli-targets/）と dir を左の一覧に足し、開いているテスト先と同じなら実行の履歴を読み直す
   */
  | { op: 'cli-run'; dir: string; phase: 'start' | 'end'; runId?: string }
  /**
   * 共通のセッションで保存したログイン（画面の設定 → 保存したログイン と同じ。値は返さない）とメールのコードの結びつけ。
   * forget = そのサイトのログインを忘れる（origin）、unlink = メールのコードの結びつけを外す（id）
   */
  | { op: 'logins'; action: 'list' | 'forget' | 'unlink'; origin?: string; id?: string }
  /**
   * 開いているテスト先の設定（project.yaml。画面のテスト先の設定と同じ）。set = patch の項目だけ今の値に重ねて保存
   * （対象の URL を変えるときは、その URL を検証してよいと画面で確かめてあることが要る）。electron = リポジトリの Electron のアプリを試すテスト先にする
   */
  | { op: 'config'; action: 'show' | 'set' | 'electron'; patch?: Record<string, unknown> }
  /** 左の一覧のテスト先（画面の左の欄と同じ）。remove = 一覧から外す（dir はフォルダか名前。フォルダ・会話は消さない） */
  | { op: 'targets'; action: 'list' | 'remove'; dir?: string }
  /** 診断情報（画面の「診断情報を書き出す」と同じ中身。テスト対象の URL や秘密は入らない） */
  | { op: 'diagnostics' }
  /** アプリの更新（画面の「更新」と同じ）。install は答えてから再起動する */
  | { op: 'update'; action: ControlUpdateAction }
  /**
   * echo のアカウント（画面のアカウントの欄と同じ）。sign-in は既定のブラウザでサインインの画面を開く（人が済ませる）。
   * id はアカウントの id（switch・sign-out）かワークスペースの id（workspace・billing）
   */
  | { op: 'account'; action: ControlAccountAction; id?: string; add?: boolean }
  /** この PC の設定（画面の設定と同じ）。set の項目だけ変える。prune = 実行記録を上限まで整理する */
  | { op: 'settings'; set?: ControlSettingsPatch; prune?: boolean }
  /** 右の欄を別窓に出す（popout: true）・元の窓に戻す（false）。省けば今どちらかを返す */
  | { op: 'side'; popout?: boolean }
  /**
   * Electron のテスト先のリポジトリを準備する（project.yaml の target.prepare）。start は画面の「準備する」と同じで、
   * 初めて・コマンドが変わったときはアプリが人に確かめる（CLI からは省けない）。status は進み具合、stop は止める
   */
  | { op: 'app-prepare'; action: 'start' | 'status' | 'stop' }
  /**
   * PR / MR の確認項目（アプリの画面と同じ保存・検証）。account / lang を省くと見えているタブのアカウントとアプリの言語。
   * read は AI を使わない。prepare だけが AI に候補を頼む。add / edit / rm は id（固定）で指す
   */
  | { op: 'review-guide'; url: string; account?: string; lang?: 'ja' | 'en'; action: ControlGuideAction }
  /**
   * 変更の流れ（開発中の自動起動。CLI の checks）。change-start = コミット（ref。省けば HEAD）か PR / MR の URL を変更にして AI を流し始める。
   * dir はその worktree のテスト先のフォルダ。いま開いているテスト先と違えば、switch のときだけ切り替えて始め、auto なら何もしない。
   * auto = hook からの呼び出し（流すのは設定「自動で確かめる」が入のときだけ。切なら行を足すだけ。すぐ返す）
   */
  | { op: 'change-start'; dir?: string; ref?: string; auto?: boolean; switch?: boolean }
  | { op: 'change-list'; old?: number }
  | { op: 'change-stop'; id: string }
  | { op: 'change-takeover'; id: string }
  | { op: 'change-remove'; id: string }
  /** 設定「自動で確かめる」の AI の確認。when = merge（PR / MR が取り込まれたとき）か commit（手元でコミットしたとき）。省けば両方 */
  | { op: 'change-auto'; on?: boolean; when?: 'merge' | 'commit' }
  /** git の追跡（左上の「git の追跡」と同じもの）。target を渡せばそのテスト先の track（追跡）・ai（AI の確認）を入・切、away = 席を外している間も AI を使うか。どれも省けば読むだけ */
  | { op: 'git-track'; target?: string; track?: boolean; ai?: boolean; away?: boolean }
  /** 変わった画面と「見た」の印。screen を渡せば on（既定 true）でその画面を見た・外す（画面の「見た」と同じ保存処理）。省けば読むだけ */
  | { op: 'change-seen'; id: string; screen?: string; on?: boolean }
  /** 左の欄の「変更の流れ」（リリース候補と変更ごとの確かめの状態）。select で候補（比較範囲の id）を選ぶ・null で外す。省けば読むだけ */
  | { op: 'review-flow'; select?: string | null }
  | { op: 'login' }
  /** 見えているタブで「パスワードを保存しますか」と聞いているのに答える（save = 保存する、false = 保存しない） */
  | { op: 'save-login'; save: boolean }
  /** echo のブラウザに入っているパスキーの一覧（秘密鍵は返さない）。rm があればその id を消してから */
  | { op: 'passkeys'; rm?: string }
  /**
   * 会話の AI にタスクを頼む（A2A の message/send）。taskId が無ければ新しい会話を作り、あればその続き（質問への答え・追加の依頼）。
   * 続きを送れるのは CLI から作った会話だけ。projectRoot があれば、アプリがそのテスト先を開いているときだけ受ける。
   * title は会話の題にする依頼の文（text には CLI が添えた開発中の変更が続くので、題はこちらから作る）
   */
  | { op: 'task-send'; text: string; taskId?: string; projectRoot?: string; title?: string }
  /** タスクの様子（A2A の tasks/get） */
  | { op: 'task-get'; taskId: string }
  /** 考えている返事を止める（A2A の tasks/cancel。ブラウザを操作している最中なら次の手の前で止まる） */
  | { op: 'task-cancel'; taskId: string };
/**
 * タスクの状態（A2A の TaskState のうち使うもの）。working = 考えている、input-required = AI が質問している・長くなって一度止めた
 * （続きを送れば続く）、auth-required = 人がアプリでログインするのを待っている、completed = 返事をした、failed = 返事を作れなかった、
 * canceled = 止めた、unknown = 分からない（echo が考えている最中に止まった）。終わったと分からないものを completed にしない
 */
export type ControlTaskState = 'working' | 'input-required' | 'auth-required' | 'completed' | 'failed' | 'canceled' | 'unknown';
/** タスクの中で AI がしたこと（最後の依頼の後の分）。tool = 道具でしたことの 1 行、question = 質問（choices は答えの候補） */
export type ControlTaskEntry =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; text: string; ok: boolean; url?: string }
  | { kind: 'question'; text: string; choices: string[] }
  | { kind: 'plan'; text: string };
/** タスク = CLI から頼んだ会話 1 本（id は会話の id。アプリの会話の一覧に出て、人も見て答えられる） */
export type ControlTask = {
  id: string;
  title: string;
  state: ControlTaskState;
  /** 状態の一文（最後の返事・質問・失敗の理由） */
  message: string;
  entries: ControlTaskEntry[];
  /** 考えているテスト先の名前 */
  project: string | null;
  updatedAt: string;
  /** 確かめの記録。確かめなかった依頼（質問・調べもの）では null。この欄を知らないアプリの答えには無い */
  check?: ControlTaskCheck | null;
};
/**
 * agent send の確かめの結果。写真は返さず、記録の番号と見方（gnosis-echo show --run <runId>）を返す。
 * result は確かめが終わるまで null。項目の pending はまだ確かめていない
 */
export type ControlTaskCheck = {
  /** 記録の番号。残せなかったら null（error に理由） */
  runId: string | null;
  projectRoot: string;
  result: AgentCheckResult | null;
  items: Array<{ title: string; expected: string; result: AgentCheckResult | 'pending'; observed: string; url?: string }>;
  error?: string;
};

/**
 * A2A（Agent2Agent）の Task の JSON にする（CLI の --json）。運び方は A2A の HTTP ではなく手元の口だが、
 * 中身の形は A2A に合わせ、A2A を話すエージェントがそのまま読めるようにする
 */
export function toA2aTask(task: ControlTask): Record<string, unknown> {
  const parts = (text: string) => [{ kind: 'text', text }];
  return {
    kind: 'task',
    id: task.id,
    contextId: task.id,
    status: {
      state: task.state,
      timestamp: task.updatedAt,
      ...(task.message ? { message: { kind: 'message', role: 'agent', messageId: `${task.id}-status`, taskId: task.id, contextId: task.id, parts: parts(task.message) } } : {}),
    },
    history: task.entries.map((e, i) => ({
      kind: 'message',
      role: 'agent',
      messageId: `${task.id}-${i}`,
      taskId: task.id,
      contextId: task.id,
      parts: parts(e.text),
      metadata: { echo: e },
    })),
    metadata: { echo: { title: task.title, project: task.project, ...(task.check !== undefined ? { check: task.check } : {}) } },
  };
}

/** パスキーの一覧の 1 行。where = 共通のセッションか、いまのテスト先のアカウント */
export type ControlPasskey = { id: string; rpId: string; userName: string; where: { common: true } | { account: string } };
export type ControlGuideCheck = { kind?: 'change' | 'preserve'; title?: string; steps?: string; expected?: string; prerequisites?: string; pageId?: string };
export type ControlGuideAction =
  | { kind: 'read' | 'prepare' }
  | { kind: 'add'; check: ControlGuideCheck }
  | { kind: 'edit'; id: string; check: ControlGuideCheck }
  | { kind: 'rm'; id: string };
/** 確認項目の答え。項目は手順で結果ではない（result は常に unverified） */
export type ControlGuide = {
  pr: { url: string; repo: string; number: number; title: string; head: string; ancestor: string; merged?: boolean; state?: 'open' | 'merged' | 'closed' };
  account: string;
  lang: string;
  /** 保存した項目があるか。unsaved = 画面での保存に失敗し、まだアプリの中だけにある */
  saved: boolean;
  unsaved: boolean;
  description: string;
  instructions: string;
  checks: Array<{
    id: string; kind: 'change' | 'preserve'; title: string; steps: string; expected: string; prerequisites: string; pageId: string;
    source: 'ai' | 'manual'; file?: string; quote?: string; page: { id: string; name: string; path: string; route?: string } | null; result: 'unverified';
  }>;
  unknowns: string;
  /** --page に渡せる画面（見えているタブと同じアカウントなら既知の画面、ほかは保存した画面） */
  pages: Array<{ id: string; name: string; path: string; route?: string }>;
};
/** 変更の行（開発中の自動起動）。state: idle = まだ流していない・skipped = 確かめる前に新しい版に替わった（前の版だけ）・queued = ほかの AI・テストが終わるのを待っている（終わったら自動で始まる）・planning = 確認項目を作成中・running・waiting = 人の対応待ち・done・stopped・failed（message に理由） */
export type ControlChange = {
  id: string; at: string; url: string; head: string; label: string; title: string; branch: string;
  trigger: 'cli' | 'hook' | 'watch' | 'ui'; run?: string; error?: string;
  state: 'idle' | 'skipped' | 'queued' | 'planning' | 'running' | 'waiting' | 'done' | 'stopped' | 'failed'; message: string;
  summary?: { ai: number; human: number; judgement: number; tests: number; testsPassed: number };
  /** いま開いているテスト先（ブランチ）で作った変更か */
  current: boolean;
  /** 人が「見た」とした変わった画面の id */
  seen?: string[];
  /** 新しい版に置き換わった（前の版） */
  superseded?: { head: string; at: string };
  /** 溜まった変更をまとめて 1 回で確かめたときの、その全部の名前 */
  batch?: string[];
};
/** AI が調べた変更 1 件。tokens = その確認が使った量（入力と出力。記録を始める前の確認には無い）、superseded = 新しいコミットに置き換わった */
export type GitTrackCheck = { id: string; label: string; title: string; state: ControlChange['state']; message: string; at: string; tokens?: number; superseded?: true };
export type GitTrackTarget = { path: string; name: string; current: boolean; track: boolean; ai: boolean; checks: GitTrackCheck[] };
/** away = 席を外している間も AI の確認を始めるか、today = 今日この PC の echo が使ったトークン（全部の AI） */
export type GitTrackView = { targets: GitTrackTarget[]; away: boolean; today: number };
/** 変更の変わった画面（AI の確認の対象）。seen = 人が「見た」とした */
export type ControlChangeScreen = { id: string; name: string; path: string; seen: boolean };
/** お気に入りの変更。add の url を省くと見えているタブ（⌘D と同じ） */
export type ControlBookmarkChange = Exclude<BookmarkChange, { kind: 'add' }> | { kind: 'add'; url?: string; title?: string; folder?: string };
/** caller = 頼んだ CLI の名乗り（#1438。--caller・GNOSIS_ECHO_CALLER・無ければフォルダ名）。前の版の CLI は付けない */
export type ControlRequest = ControlAsk & { token: string; caller?: string };

/** CLI の名乗りの長さの上限（左の欄に「CLI-名前」で出す） */
export const CALLER_MAX = 32;
/** 名乗りを左の欄・一覧に出せる形に（制御文字と前後の空白を除き、空白は 1 つに、長ければ切る）。空なら '' */
export function cleanCaller(raw: unknown): string {
  // eslint-disable-next-line no-control-regex
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, CALLER_MAX).join('');
}
/** 名乗りの見せ方（左の欄のグループ・操作中の行・browser tabs）。名乗りが無ければ「CLI」 */
export const callerLabel = (caller: string): string => (caller ? `CLI-${caller}` : 'CLI');

let controlCaller: string | undefined;
/** この後の callApp に添える名乗り（CLI が起動したときに 1 回決める） */
export function setControlCaller(caller: string | undefined): void {
  controlCaller = caller ? cleanCaller(caller) || undefined : undefined;
}

export type ControlPage = { url: string; title: string; outline: string };
export type ControlStepResult = { n: number; describe: string; ok: boolean; reason?: string; note?: string };
/**
 * id = タブを指す名前（t12 など。アプリを閉じるまで変わらない）。n = 左の欄の並び（1 から。⌘1〜 と同じ。
 * 人が並べ替える・開く・閉じるとずれるので、タブを指すのには使わない）、session = 誰として（「共通」・アカウント@端末・「新しいセッション 2」など）、
 * group = AI が立てたタブならその AI のタブグループ（AI の仕事の id。CLI の open で立てたものは cli:名乗り、前の版は cli）
 */
/**
 * active = 人に見えているタブ、cli = 頼んだ CLI が操作するタブ（browser open で裏に開いた・browser tab で選んだ。前の版のアプリは付けない）、
 * callers = このタブを操作先にしている CLI の名乗り（名乗らない前の版の CLI は ''）
 */
export type ControlTab = { n: number; id: string; session: string; title: string; url: string; active: boolean; group?: string; review?: string; cli?: boolean; callers?: string[] };
/** 残した新しいアカウント（タブを全部閉じても残っている。人が左の欄の ＋ で開く） */
export type ControlKeptAccount = { session: string; fresh: number; device: string };

/**
 * CLI が渡したタブの指し方から、そのタブ。id（browser tabs の t12）だけを受け付ける。released = 使われずに echo が閉じたタブの id
 * 並びの番号は一覧を取った後に人が並べ替える・開く・閉じるとずれ、別のタブを操作・閉じてしまうので断る
 */
export function resolveControlTab(tabs: readonly ControlTab[], want: string, released?: ReadonlySet<string>): { tab: ControlTab } | { error: string } {
  const w = want.trim();
  // いまの n 番の id は教えない（それで頼み直すと、ずれた番号のまま別のタブを指してしまう）
  if (/^\d+$/.test(w)) return { error: t('番号ではなく id でタブを指してください（browser tabs の行の先頭の t12 など。番号は並べ替え・開閉でずれる）') };
  const tab = tabs.find((tb) => tb.id === w);
  if (tab) return { tab };
  // echo が閉じた AI・CLI のタブ（30 分使わなかった）: id の打ち間違いと思って探し回らないように
  if (released?.has(w)) return { error: t('タブ「{id}」は 30 分使われなかったので echo が閉じました（戻るなら browser open で開き直す）', { id: w }) };
  return { error: t('タブ「{id}」はありません（browser tabs で id を確かめる）', { id: w }) };
}

/**
 * open の開き先（--in / --account）を、開いたあとの一覧で確かめる。開いたタブは見えているタブ（active）。
 * 開き先を知らない前の版のアプリは指定を読み捨てて見えているタブのセッションに開くので、違う所に開いたら断る
 * （黙って別のアカウントで操作を続けさせない）。合っていれば null
 */
export function openLandedWrong(ask: { in?: string; account?: string }, tabs: readonly ControlTab[]): string | null {
  if (!ask.in && !ask.account) return null;
  // 開いたタブ: 今のアプリは裏に開いて CLI の操作先にする（cli）。前の版のアプリは前に出す（active）
  const opened = tabs.find((tb) => tb.cli) ?? tabs.find((tb) => tb.active);
  const want = ask.in ? tabs.find((tb) => tb.id === ask.in)?.session : undefined;
  const ok = opened && (ask.in ? want !== undefined && opened.session === want : opened.session.startsWith(`${ask.account}@`));
  return ok ? null : t('開き先の指定どおりに開けませんでした（開いたのは {session}。アプリが前の版なら再起動してから頼む）', { session: opened?.session ?? '-' });
}

export type ControlStorageKind = 'cookie' | 'localStorage' | 'sessionStorage';
/** 見えているタブの Cookie・ストレージ（storage の答え。秘密は redactStorage で伏せてある） */
export type ControlStorage = {
  url: string;
  origin: string;
  cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite?: string }>;
  localStorage: Array<{ name: string; value: string }>;
  sessionStorage: Array<{ name: string; value: string }>;
};

/**
 * 保存したログインを入れた結果（login の答え）。logged-in = ログインできた、handed = コードの欄など人の手が要る
 * （そこまでは入れた）、failed = 入れられなかった・入れてもログイン画面のまま、none = 入れるものが無い
 * （共通のセッションのタブでない・ログイン画面でない・そのサイトのログインを保存していない）
 */
export type ControlLoginResult = { kind: 'logged-in' } | { kind: 'handed' | 'failed' | 'none'; reason: string };

/** アプリの様子（app の答え） */
export type ControlAppState = {
  projectRoot: string | null;
  /** 走っている実行（無ければ null）。waiting = 人の手を待っている 1 件 */
  run: {
    runId: string | null;
    waiting: { caseId?: string; kind: 'login' | 'continue' | 'input'; text: string } | null;
    /** 走らせているテスト先のフォルダ・画面で開いていないテスト先を裏で走らせているか（古いアプリには無い） */
    projectRoot?: string;
    background?: boolean;
  } | null;
  /** 探検しているアカウント（無ければ null） */
  exploring: string | null;
  /**
   * 終わった実行の要約（アプリを起動してから。新しい順に 20 回まで。古いアプリには無い）。app run --wait が結果と終了コードに使い、
   * 無いことで「別のテスト先の実行（op run の project）に対応していないアプリ」と見分ける
   */
  finished?: ControlRunSummary[];
};
/**
 * 終わった実行の要約。skipped = ログインが無く走らせなかったテスト（実行の記録の manifest には載らない）と理由、
 * cancelled = 人が中止した
 */
export type ControlRunSummary = {
  runId: string;
  projectRoot: string;
  background: boolean;
  passed: number;
  failed: number;
  skipped: Array<{ caseId: string; reason: string }>;
  cancelled: boolean;
};
/** 準備の様子（app prepare の答え）。log は出力の終わりの数行（手元の場所は ~ に伏せてある）、error は最後に失敗した理由 */
export type ControlPrepareState = { canPrepare: boolean; preparing: boolean; appOpen: boolean; log: string[]; error: string | null };
/**
 * 定期実行（開いているプロジェクトの分。next = 次に走る時刻）。by = どれで選んだか（all / tests / tags）、count = いま走る件数、
 * held = タグに合うが人がまだ画面で確かめていないテスト（走らない）、login = 対象が使うのにログインを保存していないアカウント
 * （定期実行では頼めず、そのテストを飛ばす）、error = 書き方の誤り・いま走らせられない理由（0 件・全部保留）
 */
export type ControlSchedule = {
  id: string;
  cron: string;
  tests?: string[];
  tags?: string[];
  by: 'all' | 'tests' | 'tags';
  count: number;
  held: Array<{ id: string; title: string }>;
  login: Array<{ id: string; label: string }>;
  enabled: boolean;
  next: string | null;
  lastFiredAt?: string;
  error?: string;
  /** 最後に来た回に実際に起きたこと（desktop の ScheduleOutcome と同じ形。アプリがそのまま返す） */
  last?: {
    due: string;
    at: string;
    times: number;
    waited?: boolean;
    error?: string;
    result?: { runId?: string; passed: number; failed: number; skipped: number; cancelled: boolean; finishedAt: string };
  };
  /** いま走っている */
  running?: boolean;
};

export type ControlReply =
  | { ok: true; op: 'mail-workspaces'; items: MailWorkspace[] }
  | { ok: true; op: 'mail-access'; config: MailProviderConfig }
  /** 使えない理由（契約なし・サインインなど）。文は受け手が作る */
  | { ok: true; op: 'mail-access'; reason: MailAccessReason }
  | { ok: true; op: 'echo-mail'; result: EchoMailResult }
  /** 読めなかった理由（契約なし・サインインなど）。runner はこれで時間切れを待たずに失敗する */
  | { ok: true; op: 'echo-mail'; reason: MailAccessReason }
  | { ok: true; op: 'status'; app: string; projectRoot: string | null; projectName: string | null; browserOpen: boolean; url: string | null; title: string | null; savedLogin?: string | null; totp?: ControlTotpKey[]; autoLogin?: 'running' | 'failed' | 'handed' | null; savePrompt?: string | null; /** テストを流している・確認項目を組み立てている間（ファイルを入れ替える git の操作を断る。古いアプリには無い） */ busy?: AppBusy | null }
  | { ok: true; op: 'autologin'; session: string; saved: boolean; auto: boolean; state: 'running' | 'failed' | 'handed' | null }
  | { ok: true; op: 'totp'; result: ControlTotpResult; page: ControlPage | null }
  | { ok: true; op: 'read'; page: ControlPage | null }
  | { ok: true; op: 'act'; results: ControlStepResult[]; stopped: boolean; page: ControlPage | null }
  | { ok: true; op: 'tabs'; tabs: ControlTab[]; page: ControlPage | null; kept?: ControlKeptAccount[] }
  | { ok: true; op: 'net'; entries: NetEntry[]; tabs: ControlTab[] }
  | { ok: true; op: 'net-detail'; detail: NetDetail }
  | { ok: true; op: 'done' }
  | { ok: true; op: 'judge-check'; verdict: ControlJudgeVerdict }
  | { ok: true; op: 'task-turn'; reply: TaskReply }
  | { ok: true; op: 'shot'; dataUrl: string }
  | { ok: true; op: 'console'; logs: BrowserLog[] }
  | { ok: true; op: 'storage'; storage: ControlStorage }
  | { ok: true; op: 'measure'; what: ControlMeasure; value: unknown }
  | { ok: true; op: 'fill'; filled: number }
  | { ok: true; op: 'mark'; entry: unknown }
  | { ok: true; op: 'chats'; chats: unknown[]; started?: unknown }
  | { ok: true; op: 'jobs'; jobs: unknown[] }
  | { ok: true; op: 'job-trace'; trace: unknown[]; image?: string | null }
  | { ok: true; op: 'ai-browsers'; items: unknown[] }
  | { ok: true; op: 'rules'; rules: NetRule[] }
  | { ok: true; op: 'conditions'; conditions: Conditions }
  /** changed = 足した・作った・触ったものの id */
  | { ok: true; op: 'bookmarks'; items: BookmarkTreeItem[]; changed?: string }
  | { ok: true; op: 'app'; state: ControlAppState }
  /** app run を始めた（runId = 始めた実行、background = 画面で開いていないテスト先を裏で走らせた） */
  | { ok: true; op: 'run'; runId: string | null; projectRoot: string; background: boolean }
  | { ok: true; op: 'login'; result: ControlLoginResult; page: ControlPage | null }
  | { ok: true; op: 'save-login'; site: string; saved: boolean }
  | { ok: true; op: 'passkeys'; passkeys: ControlPasskey[]; removed?: string }
  | { ok: true; op: 'schedules'; schedules: ControlSchedule[]; tagSelection?: true }
  | { ok: true; op: 'ai'; connections: unknown[]; models?: string[]; modelsError?: string; usage?: unknown; tested?: true; fallback?: boolean }

  | { ok: true; op: 'settings'; settings: unknown; pruned?: unknown; relaunch?: true }
  | { ok: true; op: 'update'; status: unknown; installing?: true }
  | { ok: true; op: 'account'; auth: unknown; workspaces?: unknown; billing?: unknown }
  /** waiting = 画面のダイアログで人の確かめを待っている（その文）。CLI・MCP は押されるのを待たずに答える */
  | { ok: true; op: 'sync'; status: unknown; waiting?: string }
  | { ok: true; op: 'authenticators'; items: unknown; here?: unknown; added?: unknown; cancelled?: true; waiting?: string }
  | { ok: true; op: 'prompts'; view: unknown }
  | { ok: true; op: 'recents'; items: unknown[] }
  | { ok: true; op: 'cli-run' }
  | { ok: true; op: 'logins'; logins: unknown[]; mailCodes?: unknown[] }
  | { ok: true; op: 'targets'; targets: unknown[]; closed?: true }
  /** originConfirmed = 対象の URL を検証してよいと確かめてあるか（URL が無ければ null） */
  | { ok: true; op: 'config'; config: unknown; originConfirmed: boolean | null }
  | { ok: true; op: 'diagnostics'; bundle: unknown }
  | { ok: true; op: 'telemetry'; consent: 'enabled' | 'pending' | 'disabled'; reason?: string; ask: boolean; crashReports?: boolean }
  | { ok: true; op: 'side'; popout: boolean }
  | { ok: true; op: 'app-prepare'; state: ControlPrepareState }
  | { ok: true; op: 'review-guide'; guide: ControlGuide }
  | { ok: true; op: 'task'; task: ControlTask }
  /** change = 変更（auto で別のブランチ・何もしなかったときは null と skipped）、started = いま流し始めたか */
  | { ok: true; op: 'change'; change: ControlChange | null; started: boolean; skipped?: string }
  | { ok: true; op: 'git-track'; view: GitTrackView }
  /** autos = 合図ごとの入・切（auto はどちらかが入）。片方だけ変えられない前のアプリは返さない */
  | { ok: true; op: 'changes'; auto: boolean; autos?: { merge: boolean; commit: boolean }; changes: ControlChange[] }
  | { ok: true; op: 'change-screens'; change: ControlChange; screens: ControlChangeScreen[] }
  | { ok: true; op: 'review-flow'; flow: ReleaseFlow }
  | { ok: false; error: string };

const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;

/** ストレージの値の秘密を伏せる（名前がパスワード・トークン等なら丸ごと、JSON ならその項目、JWT は形で） */
function redactStorageValue(name: string, value: string): string {
  if (isSecretField(name)) return NET_REDACTED;
  const body = redactNetBody(value);
  let line = body;
  if (body !== value) {
    // 伏せた JSON は 1 行に戻す（一覧の 1 行 = 1 項目を崩さない）
    try {
      line = JSON.stringify(JSON.parse(body));
    } catch {
      // JSON でなければそのまま
    }
  }
  return line.replace(JWT, NET_REDACTED);
}

/** 画面の外（CLI）に渡す文の中の JWT（ログインの印）を伏せる。タスクの返事に AI が読んだ値が混ざっても外へ出さない */
export function redactSecretText(text: string): string {
  return text.replace(JWT, NET_REDACTED);
}

/**
 * 画面の外（CLI）に渡す Cookie・ストレージ。HttpOnly の Cookie（ページの JS も読めない＝ログインの印）と、
 * 秘密らしい名前・JSON の項目・JWT は伏せる。テナント選択のような印は読めるように残す
 */
export function redactStorage(view: ControlStorage): ControlStorage {
  const pairs = (list: ControlStorage['localStorage']) => list.map((x) => ({ ...x, value: redactStorageValue(x.name, x.value) }));
  return {
    url: view.url,
    origin: view.origin,
    cookies: view.cookies.map((c) => ({ ...c, value: c.httpOnly ? NET_REDACTED : redactStorageValue(c.name, c.value) })),
    localStorage: pairs(view.localStorage),
    sessionStorage: pairs(view.sessionStorage),
  };
}

export function controlDir(): string {
  return path.join(os.homedir(), '.gnosis-echo', 'apps');
}

/** Unix ソケットのパスに使える長さ（macOS は終わりの 0 を入れて 104 バイト） */
const SOCKET_PATH_MAX = 103;
const SHORT_DIR = '/tmp/gnosis-echo-';

/** 口の名前。~/.gnosis-echo/apps に置く。HOME が長くて入りきらなければ、本人だけが入れる短いフォルダを /tmp に作って置く */
export function controlEndpoint(pid: number): string {
  const tag = crypto.randomBytes(6).toString('hex');
  if (process.platform === 'win32') return `\\\\.\\pipe\\gnosis-echo-${pid}-${tag}`;
  const file = path.join(controlDir(), `${pid}-${tag}.sock`);
  return Buffer.byteLength(file) <= SOCKET_PATH_MAX ? file : path.join(fs.mkdtempSync(SHORT_DIR), 'app.sock');
}

export function newControlToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

/** 口を片付ける（短いフォルダに置いたものは、空になったフォルダごと） */
function removeEndpoint(endpoint: string): void {
  if (process.platform === 'win32') return;
  fs.rmSync(endpoint, { force: true });
  if (!endpoint.startsWith(SHORT_DIR)) return;
  try {
    fs.rmdirSync(path.dirname(endpoint));
  } catch {
    // もう無い・空でない
  }
}

/** 口の案内を書く（本人だけが読める） */
export function writeControlInfo(info: AppControlInfo): string {
  const dir = controlDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${info.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(info), { mode: 0o600 });
  return file;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // 権限が無いだけなら生きている
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * CLI と同じ userData で動いているアプリだけに絞る。CLI のテストのように userData を使い捨ての場所へ向けた CLI が、
 * 手元のアプリの一覧へ試しのテスト先を足さないように。userData を書かない古いアプリは、userData を明示していない CLI からだけ受け取る
 */
export function appsSharingUserData(apps: AppControlInfo[], userData: string, explicit: boolean): AppControlInfo[] {
  const want = path.resolve(userData);
  return apps.filter((a) => (a.userData ? path.resolve(a.userData) === want : !explicit));
}

/** 動いているアプリ（新しく起動した順）。死んだプロセスの案内は消す */
export function listRunningApps(): AppControlInfo[] {
  // 使い捨ての HOME で動く CLI（echo で echo を確かめる・画面での確かめ）が、手元のアプリの AI を探すための置き場。読むだけ
  //（アプリが口を書くのは controlDir のまま。試される echo には GNOSIS_ECHO_* を渡さないので、こちらに紛れ込まない）
  const dir = process.env.GNOSIS_ECHO_PARENT_APPS_DIR || controlDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: AppControlInfo[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const info = JSON.parse(fs.readFileSync(file, 'utf8')) as AppControlInfo;
      if (typeof info.pid !== 'number' || typeof info.endpoint !== 'string' || typeof info.token !== 'string') continue;
      if (!alive(info.pid)) {
        fs.rmSync(file, { force: true });
        removeEndpoint(info.endpoint);
        continue;
      }
      out.push(info);
    } catch {
      // 書きかけ・壊れた案内は飛ばす
    }
  }
  return out.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
}

/**
 * --app の指定に合うアプリ。数字なら pid、それ以外はアプリの名前（gnosis-echo / gnosis-echo-dev など）で、
 * 同じ名前がいくつもあれば新しく起動したもの（apps は新しい順）。合わなければ null
 */
export function findApp(apps: AppControlInfo[], want: string): AppControlInfo | null {
  const w = want.trim();
  if (/^\d+$/.test(w)) return apps.find((a) => a.pid === Number(w)) ?? null;
  return apps.find((a) => a.app === w) ?? null;
}

/** アプリに 1 つ頼む。timeoutMs で打ち切る */
export function callApp(info: AppControlInfo, req: ControlAsk, timeoutMs = 120_000): Promise<ControlReply> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(info.endpoint);
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(t('echo のアプリが時間内に答えませんでした')));
    }, timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(`${JSON.stringify({ ...req, token: info.token, ...(controlCaller ? { caller: controlCaller } : {}) })}\n`));
    sock.on('data', (c: string) => {
      buf += c;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      clearTimeout(timer);
      sock.end();
      try {
        resolve(JSON.parse(buf.slice(0, i)) as ControlReply);
      } catch {
        reject(new Error(t('echo のアプリの答えを読めませんでした')));
      }
    });
    sock.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(t('echo のアプリにつなげませんでした: {message}', { message: e.message })));
    });
  });
}

const LINK_OP = 'run-link';
const LOGIN_LINK_OP = 'login-link';
/**
 * CLI の実行をアプリのタブで走らせるための、つなぎっぱなしの頼み（1 回の頼みと答えでなく、閉じるまで行を行き来する）。
 * CLI は runner の知らせ（tab:open・cdp:out・step:end など）を送り、アプリは runner への指示（tab:ready・cdp:in など）を返す
 */
export type ControlRunLinkRequest = { op: typeof LINK_OP; projectRoot: string; title: string; accounts: string[] };
/**
 * CLI のログイン（gnosis-echo login）をアプリのタブで受ける頼み。アプリはそのアカウントのタブを裏で開いて人を待つ。
 * CLI → アプリ: login:save（端末の Enter）・login:cancel。アプリ → CLI: login:saved・login:unconfirmed（まだログイン画面）・
 * login:cancelled（人がやめた）・login:gone（タブが閉じた）・login:failed（error つき）。ログインの中身は流さない
 */
export type ControlLoginLinkRequest = { op: typeof LOGIN_LINK_OP; projectRoot: string; account: string };
export type ControlLinkRequest = ControlRunLinkRequest | ControlLoginLinkRequest;
/** つなぎっぱなしの口の片側。send = 1 行送る、onMessage = 1 行届いた、onClose = 切れた（どちらから閉じても 1 回） */
export type ControlLink = {
  send: (msg: unknown) => void;
  onMessage: (cb: (msg: Record<string, unknown>) => void) => void;
  onClose: (cb: () => void) => void;
  close: () => void;
};

/** ソケットを行の口にする。rest = もう読んでしまった残り */
function linkOver(sock: net.Socket, rest = ''): ControlLink {
  const msgs: Array<(m: Record<string, unknown>) => void> = [];
  const closes: Array<() => void> = [];
  const early: Array<Record<string, unknown>> = [];
  let closed = false;
  let buf = rest;
  const feed = () => {
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (!m || typeof m !== 'object') continue;
      if (msgs.length) for (const cb of msgs) cb(m as Record<string, unknown>);
      else early.push(m as Record<string, unknown>);
    }
  };
  const end = () => {
    if (closed) return;
    closed = true;
    for (const cb of closes) cb();
  };
  sock.on('data', (c: string) => {
    buf += c;
    // 1 行が大きすぎる（CDP の写しでもここまでは要らない）なら切る
    if (buf.length > 64_000_000) return sock.destroy();
    feed();
  });
  // 最初の答えと同じ塊で届いた続きも渡す（次の行が来るまで待たせない）
  if (rest) feed();
  // 相手が送り終えたら切れたとみなし、こちらも閉じる（Windows の名前付きパイプは close が遅れて届く）
  sock.on('end', () => {
    end();
    sock.end();
  });
  sock.on('close', end);
  sock.on('error', () => undefined);
  return {
    send: (msg) => {
      if (!closed && !sock.destroyed) sock.write(`${JSON.stringify(msg)}\n`);
    },
    onMessage: (cb) => {
      msgs.push(cb);
      for (const m of early.splice(0)) cb(m);
    },
    onClose: (cb) => (closed ? cb() : closes.push(cb)),
    close: () => {
      end();
      sock.end();
    },
  };
}

/**
 * つなぎっぱなしの口を開く（CLI 側）。アプリが受けたら最初に { ok: true } が返る。断られたら理由つきで reject
 */
export function linkApp(info: AppControlInfo, req: Omit<ControlRunLinkRequest, 'op'> | ControlLoginLinkRequest, timeoutMs = 10_000): Promise<ControlLink> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(info.endpoint);
    sock.setEncoding('utf8');
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(t('echo のアプリが時間内に答えませんでした')));
    }, timeoutMs);
    const first = (c: string) => {
      buf += c;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      clearTimeout(timer);
      sock.off('data', first);
      let r: { ok?: boolean; error?: string } = {};
      try {
        r = JSON.parse(buf.slice(0, i)) as typeof r;
      } catch {
        // 下で断られた扱い
      }
      if (r.ok !== true) {
        sock.destroy();
        reject(new Error(r.error ?? t('echo のアプリの答えを読めませんでした')));
        return;
      }
      resolve(linkOver(sock, buf.slice(i + 1)));
    };
    sock.on('data', first);
    sock.on('connect', () => sock.write(`${JSON.stringify({ op: LINK_OP, ...req, token: info.token })}\n`));
    sock.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(t('echo のアプリにつなげませんでした: {message}', { message: e.message })));
    });
  });
}

/**
 * 口を開く（アプリ側）。handle が頼みに答える。返り値の close で閉じて案内を消す。
 * 合言葉の比べ方は時間で漏れないように timingSafeEqual
 */
export async function serveControl(opts: {
  app: string;
  userData?: string;
  handle: (req: ControlRequest) => Promise<ControlReply>;
  /** つなぎっぱなしの頼み（{@link ControlLinkRequest}）。無ければ断る。受けるなら最初に { ok: true }、断るなら { ok: false, error } を送って閉じる */
  link?: (req: ControlLinkRequest, conn: ControlLink) => void;
}): Promise<{ info: AppControlInfo; close: () => void }> {
  const info: AppControlInfo = {
    pid: process.pid,
    endpoint: controlEndpoint(process.pid),
    token: newControlToken(),
    app: opts.app,
    startedAt: new Date().toISOString(),
    ...(opts.userData ? { userData: opts.userData } : {}),
  };
  fs.mkdirSync(controlDir(), { recursive: true, mode: 0o700 });
  const want = Buffer.from(info.token);
  const server = net.createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('error', () => undefined);
    sock.on('data', (c: string) => {
      buf += c;
      if (buf.length > 1_000_000) return sock.destroy();
      const i = buf.indexOf('\n');
      if (i < 0) return;
      const line = buf.slice(0, i);
      const rest = buf.slice(i + 1);
      buf = '';
      const send = (r: ControlReply) => sock.end(`${JSON.stringify(r)}\n`);
      let req: ControlRequest;
      try {
        req = JSON.parse(line) as ControlRequest;
      } catch {
        return send({ ok: false, error: t('頼みを読めません') });
      }
      const got = Buffer.from(typeof req.token === 'string' ? req.token : '');
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return send({ ok: false, error: t('合言葉が違います') });
      if ([LINK_OP, LOGIN_LINK_OP].includes((req as { op?: string }).op ?? '')) {
        if (!opts.link) return send({ ok: false, error: t('このアプリはつなぎっぱなしの頼みを受けません') });
        sock.removeAllListeners('data');
        const { token: _token, ...linkReq } = req as unknown as ControlLinkRequest & { token: string };
        opts.link(linkReq, linkOver(sock, rest));
        return;
      }
      opts.handle(req).then(send, (e: unknown) => send({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(info.endpoint, () => resolve());
  });
  if (process.platform !== 'win32') fs.chmodSync(info.endpoint, 0o600);
  const file = writeControlInfo(info);
  return {
    info,
    close: () => {
      server.close();
      fs.rmSync(file, { force: true });
      removeEndpoint(info.endpoint);
    },
  };
}
