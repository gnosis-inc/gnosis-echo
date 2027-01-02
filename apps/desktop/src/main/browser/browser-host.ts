import { ICON_LIMIT, firstIcon, iconDataUrl, keepTabIcon, tabIconState } from './tab-icon';
import { waitForTotp } from './totp-wait';
import { ResponseCookies } from './response-cookies';
import { sessionStatePath as statePath } from './session-state-path.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, Menu, app, WebContentsView, clipboard, dialog, nativeImage, session, shell, type NativeImage, type Session, type WebContents } from 'electron';
import { deviceCommand, deviceUserAgent, emulateTouch } from './device-emulation';
import { CHOOSER_CANCEL_JS, CHOOSER_INPUT_JS, CHOOSER_REOPEN_JS, chooserDialog, drivenFromOutside, type ChooserInput } from './file-chooser';
import { outsideTryLogin } from './try-login';
import { onTargetSite, type TabLoginHow, type TabLoginSave } from '../run/cli-waits.ts';
import { mirrorScript } from './mirror-script';
import { logUrl, sessionLog } from './session-log';
import { confirmPasskey, passkeyCodec } from './passkey-guard';
import { runHybrid, type HybridStep } from './hybrid-session';
import { runLoginFlow, scanLogin, type AutofillResult, type LoginScan } from './login-autofill';
import { clearMailCodeHold, inboxUsableFor, mailCodeAllowed, mailCodeSourceFor, mailCodeWhy, withMailCodeLock, type MailCodeSource } from './mail-code-login';
import { handedBounced, handedLoginDone } from './handed-login';
import { resolveInput, searchUrl } from './address-input';
import { nextZoom, pageKey, type PageKey } from './page-keys';
import { uiZoomKey } from '../../renderer/src/lib/ui-zoom';
import { drivePage, readPage, typeKeys, type DriveResult, type DriveStep, type PageView } from './page-driver';
import { CODE_FOCUS_OK, focusCodeField, PAGE_TEXT_JS, readQrFromImage, secretOnShot } from './totp-qr';
import { ensurePageTools } from './page-tools';
import { HIDDEN_WINDOW_REASON, whileDrawn } from './page-drawn';
import { readHighlightPage, type HighlightPage } from './change-highlights';
import { moveTabIn, reviewTabsLast } from './tab-order';
import { blockedFileNavigation } from './file-nav';
import { HumanInput } from './human-input';
import { idleTabIds, type IdleTabView } from './idle-tabs';
import { clearPointer, listenTouch } from './ai-pointer';
import { AiCursor } from './ai-cursor';
import { replaceHostCookies, withSessionState } from './session-sync';
import { mergeStorageState } from './state-merge';
import {
  DEVICES,
  blockedPageSource,
  blockedPageUrl,
  blockedSite,
  type BlockedSite,
  type ControlLoginResult,
  type StorageCookie,
  Project,
  Step,
  captureSecret,
  importFileInto,
  receivedPath,
  appendHistory,
  cookiesFromElectron,
  cookiesToElectron,
  type SharedLoginChange,
  withSharedCookies,
  cookieNamesFor,
  lostCookiesFor,
  emptyStorageState,
  hasAuthStateFor,
  indexedDbCounts,
  keepEmptiedDatabases,
  hasCookiesFor,
  historyShotPath,
  isDeviceName,
  localDay,
  newHistoryId,
  pruneHistory,
  readHistory,
  readStorageState,
  readStorageStateForCompare,
  readSavedLogin,
  loginAutoOf,
  moveSavedLogin,
  copySavedLogin,
  DEFAULT_ACCOUNT,
  forgetFreshStash,
  dropSavedLogin,
  readLoginSecrets,
  loginValueLost,
  setMailCodeLink,
  mailCodeLinkFor,
  loginFillOf,
  addAuthenticator,
  authenticatorName,
  listAuthenticators,
  type Authenticator,
  authenticatorsFor,
  chooseAuthenticator,
  chosenAuthenticator,
  totpKeyFor,
  migrateLoginTotp,
  codeLoginUser,
  isOthersKey,
  pickAuthenticator,
  sameLoginUser,
  readAuthenticator,
  sameIdentity as sameAuthenticator,
  sameTotpKey,
  takeTotpCode,
  takeFreshTotpCode,
  totpCode,
  totpWaitMs,
  freshTotpWaitMs,
  totpUserOf,
  type TotpParams,
  saveLogin,
  addLoginUsername,
  waitsForHumanUser,
  saveCommonLogin,
  sameAsSaved,
  commonLoginPath,
  commonLoginsDir,
  type LoginCredential,
  type LoginSecrets,
  type SavedLogin,
  replaceOriginStorage,
  sameStorageState,
  storageStateText,
  urlLooksLikeLogin,
  writeLoginMeta,
  writeStorageState,
  mergePasskeys,
  passkeyIdsFor,
  passkeysForHost,
  rpIdAllowed,
  PasskeyRequestError,
  assertionFromCtap,
  clientDataJson,
  ctapGetAssertion,
  ctapMakeCredential,
  registrationFromCtap,
  type CreateOptionsJSON,
  type CredentialJSON,
  type GetOptionsJSON,
  passkeysPath,
  readPasskeys,
  writePasskeys,
  clockShiftScript,
  geoPreset,
  hasConditions,
  networkPreset,
  valueFor,
  type Conditions,
  type DataFlavor,
  type FieldInfo,
  type BrowserLog,
  type Device,
  type HistoryEntry,
  type Passkey,
  type StorageIndexedDB,
  type StorageState,
  indexedDbCollectScript,
  NET_BODY_LIMIT,
  RateMeter,
  ActionTimer,
  type ActionTiming,
  type NetSpeed,
  type TabMemory,
  fetchPatterns,
  matchRule,
  cookieAttrsOf,
  type NetDetail,
  type NetEntry,
  type NetSeen,
  type CookieAttrs,
  type NetRule,
  ECHO_HEADER,
  ECHO_HEADER_VALUE,
  electronRequestKind,
  markUserAgent,
  trackerOf,
  gaInternalUrl,
  type NetRelay,
  type TrackerSettings,
} from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import { netRelay } from './net-relays.ts';
import { isHumanOnlyTab, noteNavigation } from './human-only-tabs.ts';
import { SharedLogins } from './shared-logins.ts';
import { humanLoggedOut, otherHostLoginUrl, typedLoginGoesTo, type LoginRef } from './browser-login.ts';
import { codeRefOfPath, resolveUploadRef } from '../code/code-runs.ts';
import { addUnderOverViews } from '../app/over-views.ts';
import { movesWithTarget } from './target-url.ts';

/**
 * アプリの中のブラウザ（echo-browser）。対象サービスのページを echo の窓に埋めた本物の Chromium
 * （WebContentsView）で開き、人がそのまま操作する。
 *
 * - 誰として（アカウント）・どの端末で（device）を 1 組にして開く。ログイン状態は保存ファイル
 *   （ランナーと同じ storageState）から読み、Cookie が変わるたび・移動するたびに書き戻す
 *   （保存が唯一の真実。Electron 側には残さない = partition は persist: を付けない）
 * - タブ: 同じ組の中で複数のページを持てる（対象が window.open / target=_blank で開くものも同じ枠の中）。
 *   見えるのは 1 つだけで、ほかは隠しておく
 * - 人の操作は preload の記録スクリプトから届き、写しと一緒に履歴（_local/history）に残す
 *   （echo 共通のセッションは残さない。プロジェクトのフォルダに何も書かない）
 * - パスキー: タブごとに CDP の仮想の認証器を付け、作られた鍵をアカウントごとに暗号化して保存して持ち回す
 *   （Electron は Mac のパスキーにつながらない。core の passkeys.ts）。作る・使うたびに Touch ID / Mac のパスワード
 * - 画面に重ねるもの（覆い・吹き出し）は native の view より下に描けないので、
 *   「時点の写しを見る」間は view を隠して renderer が写しを出す（setVisible）
 */

/**
 * 誰として・どの端末で。fresh = 「新しいセッション」の番号（アカウントの保存ファイルを読まず・書かない、人が閉じれば消える）。
 * 後から「アカウントとして保存」すると、そのアカウントのセッションになる（saveAs）。
 * common = echo 共通のセッション（端末に 1 つ。account は DEFAULT_COMMON_ID。ログイン状態は echo 本体に置き、操作は履歴・遷移図に残さない）
 * root = そのセッションのテスト先のフォルダ（共通のセッションは持たない）。テスト先が違えば同じアカウントでも別のセッション
 */
export type BrowserIdentity = { account: string; device: Device; fresh?: number; common?: boolean; root?: string };

/** login = 名前の無いブラウザで、account のログイン情報を選んである。favorite = お気に入りの常駐タブならその id（左の欄のタブの一覧には出さず、お気に入りの列のボタンがタブの代わり） */
export type BrowserTabState = { id: string; title: string; url: string; loading: boolean; active: boolean; account: string; device: Device; icon?: string; iconKey?: string; fresh?: number; login?: boolean; common?: boolean; root?: string; favorite?: string; ai?: string; aiLease?: string; aiGroup?: string; review?: ReviewTabMark };

/**
 * PR の確認のタブの印（PR を選ぶと開く PR 用のタブ）。key = テスト先・PR・実行先・アカウント（同じなら新しく作らずそこへ移る）。
 * label は左の一覧に出す `#番号` / `!番号`。environment は実行先を明示したとき（右の欄の「PR」がそれで確認項目を読む）。
 * run = このタブで出している AI の確認・手動の確認（右の欄の「PR」はあればその結果、無ければ確認項目を出す）
 */
export type ReviewTabMark = { key: string; url: string; label: string; /** 変更の題（印の説明に出す） */ title?: string; environment?: { kind: 'local' | 'server'; url: string; claimedSha?: string }; run?: string };

/** CLI（外のエージェント）が `browser open` で立てたタブのグループ */
export const CLI_TAB_GROUP = 'cli';

/**
 * AI が操作しているタブの印（AI のブラウザ = echo のタブ）。id は借りるたびに別（同じ仕事が開き直しても、前の後始末が
 * 新しいタブを閉じない）。row は AI のブラウザの帳簿の行。onPopup = そのタブが開いた別窓（これも AI のタブ。中継に見せる）。
 * seen = 人が前に出した（AI が終わっても残す）
 */
export type AiTabLease = {
  id: string;
  row: string;
  onPopup: (wc: WebContents) => void;
  seen?: boolean;
  /** 仕事が終わっても、人が見ていなくてもタブを残す（テストの実行。終わった画面をそのまま見て触れるように。使われなければ放置の決まりで閉じる） */
  keep?: boolean;
  /** 人がこのタブで操作した手（テストの実行がそのタブを借りているとき。テストの記録に挟む）。無ければ人の手も残さない */
  onHumanStep?: (step: Step) => void;
};

/** 「要素を見る」の道具の種類（今は inspect だけ）。null = 閉じている */
export type VerifyKind = 'inspect';
export const VERIFY_KINDS: readonly VerifyKind[] = ['inspect'];

export type BrowserState = {
  open: boolean;
  account: string;
  device: Device;
  url: string;
  title: string;
  /** 見えているタブの favicon の URL（無ければ null） */
  favicon: string | null;
  loading: boolean;
  /** 見えているタブのページを開けなかった（code は Chromium のエラー名）。その間ページは隠し、枠に理由を出す */
  loadError?: { url: string; code: string } | null;
  canGoBack: boolean;
  canGoForward: boolean;
  /** この画面（最後の移動から）で出た console のエラー数 */
  consoleErrors: number;
  /** この画面で失敗した通信（400 以上・つながらない）の数 */
  failedRequests: number;
  tabs: BrowserTabState[];
  /** 「要素を見る」の道具が出ているか（種類） */
  verify: VerifyKind | null;
  /** 条件のふり（位置・回線・時間帯・言語・時刻） */
  conditions: Conditions;
  /** 保存したログインで自動ログインしている・コードの欄を人に渡して入力を待っている・できなかった */
  autoLogin: 'running' | 'handed' | 'failed' | null;
  /** autoLogin が failed のとき: 保存したパスワードの値が無い（人が一度ログインすれば保存し直す） */
  loginLost?: boolean;
  /**
   * メールのコード（#845）。offer = コードの入力待ちで、受信口に任せられる（host・user はそのサイトとログイン ID）。
   * waiting / typed / done = 受信口から待っている・入れた・ログインできた。handed = 入れられなかった（why）
   */
  mailCode?: MailCodeState | null;
  /**
   * 共通のセッションで、見えているログイン画面のサイトに保存したログインがある（そのサイトの表示名）。
   * 共通は自動で流さず、人が押したときだけ入れる
   */
  savedLogin: string | null;
  /** 名前の無いブラウザのログイン画面で選べるログイン情報（アカウントの id）。無ければ出さない */
  loginChoices?: string[];
  /** 見えているタブが 2 段階認証のコードの画面なのに、echo が鍵を決められなかった（無い・複数ある）。右の「認証」タブを開く */
  codeNeed: boolean;
  /**
   * 共通のセッションで人がログインできた: そのサイトのログインを保存するか、ページの上のモーダルで聞いている（サイトの表示名）。
   * backdrop = 聞いたときのページの写し（その間ページは隠し、写しの上にモーダルを重ねる）
   */
  savePrompt: { host: string; backdrop?: string } | null;
  /** スマホのパスキーを使う QR を出している（その間ページは隠す） */
  passkey: PasskeyPrompt | null;
  /** いま当てている通信の細工の数（枠の下の札） */
  netRules: number;
  /** 見えているタブの拡大（%） */
  zoom: number;
  /** ページ内の検索の結果（検索していなければ null） */
  find: { active: number; matches: number } | null;
  /** 残した新しいアカウントのうち、いま開いていないもの（左の欄にタブの無い節として出す。ペインが足す） */
  kept?: Array<{ fresh: number; device: Device; root?: string }>;
  /** 人が最後のブラウザの最後のタブを閉じて、開いているブラウザが無い（画面は開き直さない。＋ タブで開く。ペインが足す） */
  closed?: true;
};

/** スマホのパスキーの QR（枠の中に出す）。canUseEcho = 「この PC に作る」も選べる */
/** backdrop = 頼んだページのその時の写し（JPEG の data URL）。QR の画面はその上にモーダルで重ねる（native のページは DOM の上に描かれるので、出す間は隠して写しを敷く） */
export type PasskeyPrompt = { kind: 'create' | 'get'; rpId: string; step: HybridStep; qr: string; canUseEcho: boolean; backdrop?: string };

/** ページの包み（preload の passkey-script）に返すもの */
export type PasskeyBeginResult =
  | { mode: 'echo'; ids: string[] }
  | { mode: 'phone'; credential: CredentialJSON }
  | { mode: 'error'; error: string; message: string };

/** アクセシビリティの簡易監査の結果（preload の audit-script が作る） */
export type AuditResult = {
  findings: Array<{ kind: string; label: string; detail: string; target: Record<string, unknown> }>;
  counts: Record<string, number>;
  labels: Record<string, string>;
};

/** いまのページの Cookie とストレージ（右タブ「データ」が見せる。値は押すまで伏せる） */
export type StorageView = {
  url: string;
  origin: string;
  cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite?: string }>;
  localStorage: Array<{ name: string; value: string }>;
  sessionStorage: Array<{ name: string; value: string }>;
  /** このページから使える echo のパスキー（秘密鍵は渡さない） */
  passkeys: Array<{ id: string; rpId: string; userName: string }>;
};

export type BrowserOpenArgs = BrowserIdentity & {
  projectRoot: string;
  /** partition の名前に使う（プロジェクトの鍵） */
  projectKey: string;
  baseUrl: string;
  /** ログイン状態の保存ファイル（無ければ未ログインで開く）。新しいセッション（fresh）では使わない */
  storagePath: string;
  /**
   * 新しいセッション（fresh）のログイン状態の一時の置き場（echo 本体の fresh-sessions/）。開いている間はここへ書き戻し、
   * 更新・終了のあと開き直すときここから読む。人が閉じたら消す。無ければメモリだけ
   */
  stash?: string;
  /**
   * 新しいセッション（fresh）で使うログイン情報（account のもの）。Cookie は stash のまま、保存したログインと認証アプリの鍵だけを借りる。
   * 同じログイン情報をいくつのブラウザで使ってもよい（ブラウザごとにログインする）
   */
  login?: LoginRef;
  /** 裏で開いてログインまで済ませるブラウザ。人が見ていないので、OS の確認が出るパスキーは自動で使わない */
  quiet?: boolean;
  /** 最初のタブをこのお気に入りの常駐タブにする（お気に入りを押して共通のセッションを開いたとき） */
  favorite?: string;
  /** 最初のタブを AI のタブにする（AI の仕事がまだ開いていないセッションで始めたとき） */
  ai?: AiTabLease;
  /** 最初のタブを AI のタブグループに入れる（CLI が --common で立てたタブ） */
  group?: string;
  url?: string;
  /** 計測・広告の送信（プロジェクトの trackers とユーザー設定を決めたもの）。無ければ止める */
  trackers?: TrackerSettings;
  /**
   * 共通のログイン（Google・Vercel など）を入れない。PR の確認（レビュー）のセッションだけ
   *（本番のアカウントも人の Google なども写さない）
   */
  isolated?: boolean;
  /**
   * テスト先の接続（project.yaml の net。#1141）。あればこのセッションの通信を全部その中継口に通す。
   * 開けない（この PC に無い・つながらない）ときは、開いているセッションを閉じずに理由を言って断る
   */
  net?: string;
};

/** 会話の AI・CLI が操作の途中（手と手の間で考えている間も）。カーソルを消さずに置いておく */
let pageAiBusy = false;
export function setPageAiBusy(on: boolean): void {
  pageAiBusy = on;
}

export type BrowserHostDeps = {
  /** 共有中だけ、共通セッションの最後のCookieが消えたことも保存する */
  syncSessionLogout?: () => boolean;
  win: () => BrowserWindow | null;
  /** 対象のページに入れる preload のパス */
  preload: string;
  emitState: (state: BrowserState) => void;
  emitHistory: (entry: HistoryEntry) => void;
  log: (message: string) => void;
  /** 人の手を受け取った（入力の同期が別のペインへ渡すのに使う） */
  /** tabId = 手が起きたタブ（見えていないタブのこともある） */
  onStep?: (step: Step, host: BrowserHost, tabId: string) => void;
  /** files/・受け取ったファイル・シークレットが増えた（右タブ「テストの材料」を読み直す） */
  onFilesChanged?: () => void;
  /** アカウントのログインを保存した（アカウントの一覧の「自動ログイン」「保存済み」を読み直す） */
  onAccountsChanged?: () => void;
  /** ページを開いた・その題が分かった（URL 欄の予測の元） */
  onVisit?: (url: string) => void;
  onTitle?: (url: string, title: string) => void;
  onFavicon?: (args: BrowserOpenArgs, url: string, icon: string) => void;
  /** 通信の細工（プロジェクトの _local/net-rules.json）と、通信の一覧が変わった知らせ */
  net?: NetDeps;
  /** ページに焦点があるときのキー（⌘F・⌘1〜9 など。アプリのショートカットと重なるのでメニューにできないもの） */
  onKey?: (key: PageKey, host: BrowserHost) => void;
  /** ページで押されたリンクを、アプリが自分で受けるか（受けるならページは移らない）。ai = AI のタブ */
  onPageLink?: (pageUrl: string, target: string, ai: boolean) => boolean;
  /** ページの中身ができた（はじめるページに接続の状態を知らせる） */
  onPageReady?: (wc: WebContents) => void;
  /** 開発者ツールを開く（右の欄に出す。at はその場所の要素を選ぶ） */
  onDevTools?: (host: BrowserHost, at?: { x: number; y: number }) => void;
  /** 共通のログイン（Google・Vercel など）。無ければ共通にしない */
  sharedLogins?: SharedLoginsDeps;
  /** このサイトのログインを保存してあるアカウント（名前の無いブラウザのログイン画面で選ぶ） */
  loginsFor?: (projectRoot: string, origin: string) => LoginRef[];
};

/**
 * 共通のログイン: 決めたサイトのログインは echo の中で 1 つ。開くときは共通の分に置き換え、
 * 変わったらほかのブラウザと共通のセッションの保存へ渡す（core の carry-logins）
 */
export type SharedLoginsDeps = {
  /** このブラウザで共通にするサイト（テスト先そのもののサイトは外す） */
  sitesFor: (args: BrowserOpenArgs) => string[];
  /** 共通のセッションの保存にある、そのサイトたちの Cookie */
  read: (args: BrowserOpenArgs, sites: string[]) => Promise<StorageCookie[]>;
  /** このブラウザでそのサイトのログインが変わった（change = このブラウザが変えた分だけ） */
  changed: (from: BrowserHost, site: string, change: SharedLoginChange) => Promise<void>;
};

export type NetDeps = {
  /** このプロジェクトの細工（並びの上が勝つ） */
  rules: (projectRoot: string) => NetRule[];
  /** 細工が当たった（回数を数える・残りの回数を減らす） */
  hit: (projectRoot: string, id: string) => void;
  /** 通信の一覧が変わった（renderer に読み直させる。間引きは呼ぶ側で） */
  changed: () => void;
  /** 下りの速さが変わった（1 秒ごとに測り、変わったときだけ） */
  speed?: (host: BrowserHost, speed: NetSpeed) => void;
  /** 見えているタブの操作の時間計測が変わった */
  timings?: (host: BrowserHost) => void;
  /** 全体の回線の速さ（NETWORK_PRESETS の id。無ければ通常）。開くときに引き継ぐ */
  throttle?: () => string | undefined;
};

/** 外から CDP で動かされている echo か（起動の引数は変わらないので 1 回だけ見る） */
let outsideDriven: boolean | null = null;
const isDrivenFromOutside = () =>
  (outsideDriven ??= drivenFromOutside(process.argv) || app.commandLine.hasSwitch('remote-debugging-port') || app.commandLine.hasSwitch('remote-debugging-pipe'));

/** タブの id はセッション（BrowserHost）をまたいで一意（ペインが 1 列に並べる） */
let tabSeq = 0;
/** 見えていないタブを撮るとき、描かせてから撮り直すまでの間 */
const HIDDEN_SHOT_SETTLE_MS = 200;
/** 通信の行の id もセッションをまたいで一意（CLI がペインの全セッションを 1 列に並べる） */
let netSeq = 0;

/** 見た目の基準のファイル名の元（要素の名前から。区切り・制御文字・先頭の . を除く。長すぎれば切る） */
const looksBaseName = (text: string): string =>
  text.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[.\s-]+|[\s-]+$/g, '').slice(0, 40) || 'looks';

/** URL のホスト名（参照名の元にする）。読めなければ空 */
const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** 手を履歴に書く前に少し待つ時間。その間に移動・ダウンロードが起きたら同じ手に付ける */
const STEP_HOLD_MS = 1500;
/** Cookie が変わってから保存に書き戻すまで（連続する変更を 1 回に） */
const WRITE_BACK_DEBOUNCE_MS = 800;
/**
 * 保存ファイルごとの、閉じる途中（書き戻し中）のセッション。同じファイルを開くときは、これが終わってから読む。
 * プロジェクトを替えると、前のプロジェクトの共通のセッションが書き戻し終わる前に次のプロジェクトで開き直す。
 * 待たないと古い保存（ログイン前）を読み、その状態で書き戻してログインを消す
 */
const closingFiles = new Map<string, Promise<unknown>>();
// 一覧から外れた後も、保存・破棄が終わるまでは受信した Cookie を反映する。
const closingHosts = new Map<BrowserHost, Promise<unknown>>();
export function sessionHostsForSync(file: string, visible: BrowserHost[]): BrowserHost[] {
  return [...new Set([...visible, ...closingHosts.keys()])].filter((h) => {
    const args = h.openArgs;
    return args?.common && !args.fresh && statePath(args) === file;
  });
}

/** ページ側の Promise が完了しなくても、共通の保存キューを占有し続けない。 */
const EXPORT_STATE_MS = 3000;
async function collectBefore<T>(deadline: number, read: () => Promise<T>): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('Session storage collection timed out');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Session storage collection timed out')), remaining);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
/** 履歴の写しの幅（px）。一覧の小さな写しと「時点を見る」の両方に使う */
const SHOT_WIDTH = 1024;
/** 履歴を残す日数 */
const HISTORY_KEEP_DAYS = 14;
/** 接続の中継口を見に行く間隔（echo-net は通信が無いまま 15 分で終わる） */
const NET_REFRESH_MS = 60_000;
/** 接続を開けないときにセッションに入れる、どこにも届かない中継口（選んだ接続を通らずに出ないように） */
const NET_BLOCKED_PROXY = 'http://127.0.0.1:9';
/** contextIsolation のとき preload（と、そこで評価した記録スクリプト）が動く世界の番号（Electron の決まり） */
const PRELOAD_WORLD_ID = 999;
/** 人がログインのフォームを送ってから、ログインできたと見えるまで待つ長さ（2 段階認証を人が通す間も）。過ぎたら保存しない */
const PENDING_LOGIN_MS = 10 * 60_000;
/** コードの画面で、同じタブの同じ URL にもう一度コードを入れるまで（コードが違って弾かれても入れ続けない） */
const CODE_RETRY_MS = 60_000;
/** console・通信の失敗を覚えておく数（バグ報告が範囲で拾う。メモリだけ） */
const LOG_KEEP = 500;
/** パスキーの確認が済んでから、認証器を押された状態にしておく上限（その間に頼まれなければ戻す） */
const PASSKEY_PRESENCE_MS = 30_000;
/** 自動ログインを同じセッションで続けて試さない間隔（できなかったログイン画面で何度も流さない。ログインできたら解く） */
const AUTO_RETRY_MS = 60_000;
/** ログインできてからこの間にまたログイン画面へ戻されたら「弾かれた」と数え、続けてこの回数で流すのをやめる */
const AUTO_BOUNCE_MS = 20_000;
const AUTO_BOUNCE_MAX = 3;
/** コードの入力待ちから最初のログイン画面へ戻されて流し直すのは、ここまで（コードを人が入れても通らない繰り返しを止める） */
const HANDED_BOUNCE_MAX = 2;

/**
 * コードの欄を人に渡した先。mark = 渡したときのそのページのログインの印、seen = 渡したあとコードの欄をページで見たか
 */
type HandedAt = { tab: Tab; origin: string; mark: string | null; seen: boolean };
export type MailCodeState = { phase: 'offer' | 'waiting' | 'typed' | 'done' | 'handed'; host: string; user: string; inbox?: string; why?: string };
/** 帯に出す「メールのコード」の状態と、それを出すタブ・続きに要るもの（止まった流れを始めた時刻・保存したログイン） */
type MailCodeAt = MailCodeState & { tab: Tab; origin: string; startedAt: number; sp: string };
/** 保存したログインを入れ終えてからログインできたと見立てられるまで待つ上限 */
const AUTO_SETTLE_MS = 15_000;
/** AI・CLI が頼んだ保存したログインを、同じサイトで続けて失敗してよい回数（古いパスワードでアカウントを締め出させない） */
const SAVED_FAIL_MAX = 3;

/** 通信の一覧に覚えておく数（セッションごと。メモリだけ） */
const NET_KEEP = 500;
/** 通信の一覧が変わってから renderer に知らせるまで（読み込み中は細かく何度も来る） */
const NET_EMIT_MS = 250;
/** 要求の本文を CDP から受け取る上限（byte） */
const NET_POST_MAX = 64 * 1024;
/** まだ枠を一度も出していないときのタブの大きさ（大きさ 0 のタブは AI が操作できない） */
const FALLBACK_BOUNDS = { x: 0, y: 0, width: 1280, height: 800 };

/** Cookie のドメイン（先頭の . を外した小文字）が host に送られるか。hostOnly はそのホストだけ、そうでなければサブドメインにも */
export function cookieSentTo(domain: string, hostOnly: boolean, host: string): boolean {
  if (!domain) return false;
  if (domain === host) return true;
  return !hostOnly && host.endsWith(`.${domain}`);
}

type NavHow = 'open' | 'typed' | 'back' | 'forward' | 'reload';

type Tab = {
  id: string;
  view: WebContentsView;
  /** 最後の移動でページを開けなかった（次にページが開けたら消す） */
  loadError?: { url: string; code: string } | null;
  counts: { consoleErrors: number; failedRequests: number };
  /** URL 欄・戻る等、人が起こした移動の種類（did-navigate で使って消す） */
  pendingHow: NavHow | null;
  /** ページの別窓として開いたタブの、開いた元のタブ（閉じたら元へ戻る） */
  openerId?: string;
  /**
   * AI が立てたタブのグループ（AI の帳簿の行。CLI が立てたものは CLI_TAB_GROUP）。左の欄ではそのグループの下に並べる。
   * AI の仕事が終わって人のタブとして残っても外さない（Dia のタブグループのように、どの AI が立てたかを残す）
   */
  aiGroup?: string;
  /** 端末のふり（CDP）が効くまで。最初の移動はこれを待つ */
  ready: Promise<void>;
  /** 次の移動を履歴に残さない回数（端末のふりを当てたあとの読み直しなど、人の操作でない移動） */
  skipNav: number;
  /** 条件のふりを当てたか（戻すときに要る） */
  conditioned: boolean;
  /** 時刻をずらすスクリプト（Page.addScriptToEvaluateOnNewDocument の識別子） */
  clockScriptId: string | null;
  /** ページが知らせた favicon の URL（お気に入りのアイコンに使う） */
  favicon: string | null;
  /** ページが知らせた favicon の候補（先頭が favicon。取れなければ次を試す） */
  favicons: string[];
  /** favicon を data URL にしたもの（左の欄のタブに出す。画面は data: の画像しか出せない） */
  icon: string | null;
  /** タブの状態に載せる形（tabIconState） */
  iconState: { icon?: string; iconKey?: string };
  /** favicon を知らせてきたページのオリジン（同じサイトの中の移動ではアイコンを残す。keepTabIcon） */
  iconOrigin: string;
  /** このタブの仮想の認証器（CDP の WebAuthn）。付けられなかったら null */
  authenticatorId: string | null;
  /** 人の確認が済んで、認証器が押された状態でいる間の後始末（時間切れで戻す） */
  presence: NodeJS.Timeout | null;
  /** お気に入りの常駐タブならその id */
  favorite: string | null;
  /** PR の確認のタブならその印 */
  review?: ReviewTabMark;
  /** 自動で始まった確認が裏で開いたタブ。working = 確認が動いている・seen = 人が前に出した（終わっても残す） */
  autoReview?: { working: boolean; seen: boolean };
  /** 通信の一覧と細工のために CDP（Network / Fetch）を付けたか */
  net: boolean;
  netFrameId?: string;
  /** 最後に通信の一覧へ区切りを入れた画面（ハッシュ無し） */
  netPage?: string;
  /** 操作の時間計測（押してから、それで始まった通信が終わるまで） */
  timer: ActionTimer;
  /** 細工で止めている・遅らせている要求の数（ある間は Fetch を止めない。止めると流れてしまう） */
  paused: number;
  /** ページ内の検索の結果 */
  find: { active: number; matches: number } | null;
  /** AI が操作しているタブ（人の手として履歴に残さない） */
  ai: AiTabLease | null;
  /** 最後に使われた時刻（開いた・移動した・人が触った・人の前から下がった）。放っておいたタブを閉じるのに使う */
  usedAt: number;
  /** テストの実行が終わって残したタブ（AI のグループのままでも、放置の決まりは人のタブと同じ設定の時間） */
  keptByRun?: boolean;
  /** 届いた手が人の手か（テストが動かしているタブで、人が挟んだ操作を見分ける） */
  human: HumanInput;
  /** 見えるパスワード欄があるとページが知らせた（URL も読み込みも変わらずに出し入れする SPA のログイン画面） */
  loginScreen: boolean;
  /**
   * ページが入力欄の候補にパスキーを頼んでいる（mediation: 'conditional'）。ids = echo が持つそのサイトの鍵。
   * 保存したログインと同じく、テスト先は自動ログインで・共通のセッションは「ログインする」で選んで返す（resolve）
   */
  passkeyOffer: { rpId: string; ids: string[]; resolve: (r: PasskeyBeginResult) => void; answering?: boolean } | null;
  /** ページが開いた別窓（中身を Chromium が作ったタブ）。名乗りを CDP で渡し続ける */
  popup: boolean;
};

/** 回線の速さを CDP の Network.emulateNetworkConditions の引数に（無ければ通常） */
const networkParams = (id: string | undefined) => {
  const net = networkPreset(id);
  return net
    ? { offline: net.offline, latency: net.latencyMs, downloadThroughput: (net.downKbps * 1024) / 8, uploadThroughput: (net.upKbps * 1024) / 8 }
    : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
};

/** 通信の一覧の 1 行の裏（CDP の id・時刻・ヘッダー。行を開いたときに使う） */
type NetMeta = {
  tab: Tab;
  requestId: string;
  start: number;
  requestHeaders: Record<string, string>;
  postData?: string;
  hasPostData: boolean;
  responseHeaders: Record<string, string>;
  /** ExtraInfo から値を落とした Cookie の名前と属性だけ */
  cookies?: CookieAttrs[];
  pageUrl?: string;
  disturbed?: boolean;
};

type HeldStep = {
  entry: Extract<HistoryEntry, { kind: 'step' }>;
  timer: NodeJS.Timeout;
  /** 撮っている途中の写し。書くのはこれが終わってから */
  shot: Promise<string | undefined>;
  tab: Tab;
};

export class BrowserHost {
  /** Changes immediately on input, before a field loses focus and records its value. */
  reviewInteraction = 0;
  private tabs: Tab[] = [];
  private activeId: string | null = null;
  private ses: Session | null = null;
  private args: BrowserOpenArgs | null = null;
  private bounds = { x: 0, y: 0, width: 0, height: 0 };
  private visible = true;
  /** いま人の前に出ているタブ（下がったときに使った時刻を付ける） */
  private shown: Tab | null = null;
  private storage: StorageState = emptyStorageState();
  /**
   * このブラウザが前回書き戻したときの、混ぜる前の自分の状態（#1346）。次の書き戻しで「このブラウザが変えた分」を見る元。
   * 混ぜた結果（storage）を元にすると、ほかのブラウザの新しいログインを自分の変更と取り違えて、2 回目で古いものに戻す
   */
  private ownBase: StorageState | null = null;
  /** このアカウントのパスキー（保存ファイルと同じ。タブの認証器はこれを写したもの） */
  private passkeys: Passkey[] = [];
  /** 保存はあるのに開けなかった（鍵が違う等）。上書きすると登録済みの鍵を失うので、この間は書かない */
  private passkeysLocked = false;
  /** ほかの端末で消されたパスキーの id（タブに残っていても保存に戻さない） */
  private passkeysRemoved = new Set<string>();
  /** preload に渡した origin（同じ origin に 2 度入れない） */
  private seeded = new Set<string>();
  private writeTimer: NodeJS.Timeout | null = null;
  /** このブラウザで共通にするサイト（開くときに決める） */
  private sharedSites: string[] = [];
  /** 共通のログインを、ほかのブラウザと渡し合う（共通にするサイトが無ければ null） */
  private sharing: SharedLogins | null = null;
  private held: HeldStep | null = null;
  private closing = false;
  /** console のエラー・警告と失敗した通信（新しい順でなく古い順。バグ報告が時刻の範囲で拾う） */
  private logbook: BrowserLog[] = [];
  /** 「要素を見る」の道具。ページが変わっても出し直す */
  private verifyKind: VerifyKind | null = null;
  /** 条件のふり（このアカウント×端末を開いている間） */
  private conditions: Conditions = {};
  /** 人のログインを待っている（設定・会話・実行中の依頼）。ログイン画面でなくなり対象宛ての Cookie が付いたら saved */
  private loginWait: { promise: Promise<{ saved: boolean }>; resolve: (r: { saved: boolean }) => void; loginUrl: string | null } | null = null;

  /**
   * 人が送ったログインのフォーム（ユーザー名とパスワード）。ログインできたと見えたら保存する（テスト先のアカウントはそのまま、
   * 共通のセッションは「保存しますか」を出す）。パスワードが入るのでメモリだけ。閉じれば捨てる
   */
  private pendingLogin: { cred: LoginCredential; tab: Tab; at: number } | null = null;
  /** ユーザー名だけの画面で人が送ったユーザー名（次のパスワードの画面と組にする） */
  private pendingUser: { origin: string; username: string; at: number } | null = null;
  /**
   * 最後に送られたログインの ID（人・AI とも。コードの鍵がその人のものかの照らし合わせだけに使い、保存しない）。username 無し = 送ったが読めなかった、idOnly = ユーザー名だけの画面で送った。
   * サイトは見ない: ログインの画面とコードの画面のサイトが違うことがある。ログインできた・保存したログインを入れ直したら消す
   */
  private typedUser: { tab: Tab; username?: string; at: number; idOnly?: boolean } | null = null;
  /** 保存したログインにユーザー名が無く、人が送ったユーザー名を借りて自動で入れた（ログインできたら保存に足す）。メモリだけ */
  private borrowedUser: { sp: string; origin: string; username: string } | null = null;
  /** 共通のセッションで、保存するか聞いているログイン（聞いたタブ）。メモリだけ */
  private savePromptAt: { cred: LoginCredential; tab: Tab; backdrop?: string } | null = null;
  /** 保存したログインを入れている最中（その間の手は echo のもの） */
  private autoRunning = false;
  private autoLogin: 'running' | 'handed' | 'failed' | null = null;
  /** failed のわけが「保存したパスワードの値が無い」か（loginValueLost） */
  private loginLost = false;
  /**
   * コードの欄を人に渡したタブとサイト（autoLogin が handed の間だけ）。mark = 渡したときのそのページのログインの印、
   * seen = 渡したあとそのコードの欄をページで見たか。
   * そのタブが閉じた・別のサイトへ移ったら待ちをやめる。ほかのタブへ切り替えただけでは続ける（メールでコードを見に行く）
   */
  private handedAt: HandedAt | null = null;
  private mailCodeAt: MailCodeAt | null = null;
  /** コードの入力待ちから最初のログイン画面へ戻されて、保存したログインを入れ直した回数（ログインできたら・頼まれたら 0） */
  private handedBounces = 0;
  /** 共通のセッションで、ログイン画面のタブに入れられる保存したログイン（そのタブと origin）。見えているタブのものだけ出す */
  private savedLoginOffer: { origin: string; tab: Tab } | null = null;
  /** 名前の無いブラウザのログイン画面で出している、選べるログイン情報 */
  private loginOffer: { tab: Tab; refs: LoginRef[] } | null = null;
  /** 人が閉じた保存したログインの案内（origin）。ログインできたら戻す */
  private savedLoginHidden = new Set<string>();
  /** AI・CLI が頼んだ保存したログインを、流してから見立て終わるまで（その間は重ねて流さない） */
  private savedLoginBusy = false;
  /** AI・CLI が頼んだ保存したログインの、サイト（origin）ごとの続けての失敗。ログインできたら消す */
  private savedLoginFails = new Map<string, number>();
  /** スマホのパスキーの QR を出している頼み（1 つだけ） */
  private prompt: { tab: Tab; state: PasskeyPrompt; abort: AbortController; useEcho: () => void; byUser: boolean } | null = null;
  /** 最後に自動ログインを試した時刻（同じログイン画面で何度も流さない） */
  private autoTriedAt = 0;
  /**
   * 最後にログインできたと見立てた時刻・人が最後に操作した時刻と、ログインできた直後に人の操作なしでログイン画面へ戻された回数
   * （流しては弾かれる繰り返しを止める。人がログアウトしたのは数えない）
   */
  private loggedInAt = 0;
  /** 人がログイン情報を選んだところ（ログインできるまで）。自動ログインを切ったアカウントでも、選んだこの 1 回は入れる */
  private chosenNow = false;
  /** 最後の「ログインできた」が、echo が入れたログインによるものか（弾かれた回数を数えるのはこのときだけ） */
  private loggedInByEcho = false;
  /** 入れ終えたあとの見立て（settleAfterFill）の番号。新しく入れ始めたら前の見立ては使わない */
  private settleSeq = 0;
  private humanAt = 0;
  /** 人がメニューから打った認証アプリのコード（記録に届いた手を人の入力と見分け、履歴に残さない。区切りを過ぎれば要らない） */
  private typedCode: { tab: Tab; code: string; until: number } | null = null;
  /** コードの画面で鍵を入れた（試した）タブと URL と時刻（同じ画面で入れ続けない） */
  private codeTried = new Map<string, number>();
  /** コードの画面で鍵を決められなかったタブとサイト（右の「認証」タブで人が選ぶ・登録する） */
  private codeNeed: { tab: Tab; origin: string } | null = null;
  /** echo がコードの画面でコードだけ入れている最中（ID・パスワードは入れていない） */
  private codeOnlyRun = false;
  private autoBounces = 0;
  /** 通信の一覧（古い順。移動の区切りの行も入る） */
  private netLog: NetEntry[] = [];
  private netMeta = new Map<string, NetMeta>();
  /** 「タブ id:CDP の requestId」→ 行の id（転送で同じ requestId が続く間は最後の行） */
  private netByRequest = new Map<string, string>();
  private responseCookies = new ResponseCookies();
  /** 行より先に Fetch.requestPaused が来たときの当たった細工（CDP の requestId → 細工の id） */
  private netPendingRule = new Map<string, string>();
  /** 「止めておく」で止めている要求（行の id → Fetch の requestId） */
  private netHeld = new Map<string, { tab: Tab; fetchId: string }>();
  private netEmitTimer: NodeJS.Timeout | null = null;
  /** 下りの速さ（Network.dataReceived の量から） */
  private meter = new RateMeter();
  private timingTimer: NodeJS.Timeout | null = null;
  private timingKey = '';
  private speedTimer: NodeJS.Timeout | null = null;
  private speedKey = '';

  constructor(private readonly deps: BrowserHostDeps) {}

  /** AI が触っている所と今の手を、ページの上に重ねる（#1517） */
  private readonly cursor = new AiCursor(
    () => this.deps.win(),
    (tabId) => pageAiBusy || Boolean(this.tabs.find((t) => t.id === tabId)?.ai),
  );

  /** AI が触った（ai-pointer の知らせ。自分のタブなら true） */
  aiTouched(tab: unknown, point: { x: number; y: number }, press: boolean): boolean {
    const mine = this.tabs.find((t) => t.view.webContents === tab);
    if (mine) this.cursor.touch(mine.id, point, press);
    return Boolean(mine);
  }

  /** テスト・探検の今の手（カーソルの横に添える。触る点が無い間は出さない） */
  aiSay(tabId: string, text: string): void {
    this.cursor.say(tabId, text, false);
  }

  // ---- 状態 ----

  get isOpen(): boolean {
    return this.tabs.length > 0;
  }

  /** 見えているか（ブラウザモードで、時点の写しやダイアログに隠れていない） */
  get isVisible(): boolean {
    return this.visible;
  }

  get activeTabId(): string | null {
    return this.active?.id ?? null;
  }

  get identity(): BrowserIdentity | null {
    return this.args
      ? { account: this.args.account, device: this.args.device, ...(this.args.fresh ? { fresh: this.args.fresh } : {}), ...(this.args.common ? { common: true } : this.args.projectRoot ? { root: this.args.projectRoot } : {}) }
      : null;
  }

  /** 開いているテスト先（project.yaml のあるフォルダ）。開いていなければ null */
  get targetRoot(): string | null {
    return this.args?.projectRoot ?? null;
  }

  /** いまのページで使う、保存したログインの置き場（共通のセッションはそのサイトの分）。無ければ null */
  savedLoginAt(): string | null {
    const args = this.args;
    if (!args) return null;
    if (!args.common) return loginStorageOf(args);
    try {
      const url = this.active?.view.webContents.getURL() ?? '';
      return commonLoginPath(commonLoginsDir(args.storagePath), new URL(url).origin);
    } catch {
      return null;
    }
  }

  /** 新しいセッションのログイン状態の一時の置き場（無ければ null） */
  get stash(): string | null {
    return (this.args?.fresh && this.args.stash) || null;
  }

  /** ログインを待っている最中か */
  get waitingLogin(): boolean {
    return this.loginWait !== null;
  }

  private get active(): Tab | null {
    return this.tabs.find((t) => t.id === this.activeId) ?? this.tabs[0] ?? null;
  }

  /**
   * 人が最後の人のタブを閉じて、AI のタブ（探検・テストなど）だけが残っている。その間は AI のタブを前に出さない
   * （出すと「人が見た」タブになり、AI が終わっても人のタブとして残る = 閉じても閉じられないように見える #1320）。
   * 人がタブを選ぶ・人のタブを足すと戻る
   */
  private humanGone = false;

  /** 人のタブが無く、AI のタブだけが残っている（ペインが「人が閉じた」と見る） */
  get onlyAiTabs(): boolean {
    return this.tabs.length > 0 && this.tabs.every((t) => t.ai);
  }

  /** id のタブ（閉じていれば null）。id を指さなければ見えているタブ */
  private tabById(id?: string): Tab | null {
    if (id === undefined) return this.active;
    const tab = this.tabs.find((t) => t.id === id);
    return tab && !tab.view.webContents.isDestroyed() ? tab : null;
  }

  /** そのタブの状態（見えていないタブでも）。無ければ null */
  tabState(id: string): BrowserState | null {
    const tab = this.tabById(id);
    return tab ? this.state(tab) : null;
  }

  /** 枠に出す読み込みの失敗。AI・テストが使っているタブは出さない（ページを隠すと操作と写しが止まる） */
  private loadErrorOf(tab: Tab): { url: string; code: string } | null {
    return tab.ai ? null : (tab.loadError ?? null);
  }

  private tabOf(wc: WebContents): Tab | null {
    return this.tabs.find((t) => t.view.webContents === wc) ?? null;
  }

  /** IPC の送り主がこのブラウザのページか（対象のページ以外からの browser:step を受けない） */
  owns(wc: WebContents): boolean {
    return this.tabOf(wc) !== null;
  }

  /**
   * いまの状態。tab を指せばそのタブの URL・読み込み中・倍率で返す（見えていないタブでも。AI の確認が PR 用のタブだけを見る #733）。
   * tabs の active はいつも人が見ているタブ
   */
  state(tab: Tab | null = this.active): BrowserState {
    const wc = tab && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
    return {
      open: this.tabs.length > 0,
      account: this.args?.account ?? '',
      device: this.args?.device ?? 'pc',
      url: wc ? shownUrl(wc) : '',
      title: wc ? wc.getTitle() : '',
      favicon: tab?.favicon ?? null,
      loading: wc ? wc.isLoading() : false,
      loadError: tab ? this.loadErrorOf(tab) : null,
      canGoBack: wc ? wc.navigationHistory.canGoBack() : false,
      canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
      consoleErrors: tab?.counts.consoleErrors ?? 0,
      failedRequests: tab?.counts.failedRequests ?? 0,
      verify: this.verifyKind,
      conditions: this.conditions,
      autoLogin: this.autoLogin,
      ...(this.autoLogin === 'failed' && this.loginLost ? { loginLost: true } : {}),
      mailCode: this.mailCodeAt && this.mailCodeAt.tab === tab ? mailCodeView(this.mailCodeAt) : null,
      savedLogin: this.savedLoginOffer && this.savedLoginOffer.tab === tab ? hostOf(this.savedLoginOffer.origin) : null,
      ...(this.loginOffer?.tab === tab && (this.autoLogin === null || this.autoLogin === 'failed') ? { loginChoices: this.loginOffer.refs.map((r) => r.account) } : {}),
      codeNeed: Boolean(this.codeNeed && tab && this.codeNeed.tab === tab && wc && originOf(wc.getURL()) === this.codeNeed.origin),
      savePrompt:
        this.savePromptAt && this.savePromptAt.tab === tab
          ? { host: hostOf(this.savePromptAt.cred.origin), ...(this.savePromptAt.backdrop ? { backdrop: this.savePromptAt.backdrop } : {}) }
          : null,
      passkey: this.prompt?.state ?? null,
      netRules: this.netRules().filter((r) => r.enabled && r.times !== 0).length,
      zoom: wc ? Math.round(wc.getZoomFactor() * 100) : 100,
      find: tab?.find ?? null,
      tabs: this.tabs
        .filter((t) => !t.view.webContents.isDestroyed())
        .map((t) => ({
          id: t.id,
          title: t.view.webContents.getTitle() || shownUrl(t.view.webContents),
          url: shownUrl(t.view.webContents),
          loading: t.view.webContents.isLoading(),
          active: t === this.active,
          ...t.iconState,
          account: this.args?.account ?? '',
          device: this.args?.device ?? 'pc',
          ...(this.args?.fresh ? { fresh: this.args.fresh, ...(this.args.login ? { login: true } : {}) } : {}),
          ...(this.args?.common ? { common: true } : this.args?.projectRoot ? { root: this.args.projectRoot } : {}),
          ...(t.favorite ? { favorite: t.favorite } : {}),
          ...(t.ai ? { ai: t.ai.row, aiLease: t.ai.id } : {}),
          ...(t.aiGroup ? { aiGroup: t.aiGroup } : {}),
          ...(t.review ? { review: t.review } : {}),
        })),
    };
  }

  /** アカウント×端末を替えて開き直している途中（閉じた瞬間の open=false を renderer に見せない） */
  private switching = false;

  private emit(): void {
    if (this.switching) return;
    this.deps.emitState(this.state());
  }

  // ---- 開く・閉じる ----

  /** 開く・閉じるは 1 つずつ（同時に 2 回 open が来ると、片方が作りかけの session を閉じて open:false を出してしまう） */
  private queue: Promise<unknown> = Promise.resolve();

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * 開く。同じプロジェクト・同じアカウント×端末なら開いたまま（url があればそこへ）。
   * 違えば、いまのを書き戻して閉じてから開き直す。
   */
  open(args: BrowserOpenArgs): Promise<void> {
    return this.serial(() => this.openNow(args));
  }

  /**
   * 閉じる（書き戻してから）。開いていなければ何もしない。
   * forget = 人が閉じた（新しいセッションの一時の置き場も消す）。それ以外（終了・切り替え）は次に開き直すため残す
   */
  close(opts: { forget?: boolean } = {}): Promise<void> {
    // 待ち合わせの印は呼ばれたその場で付ける（serial の順番を待つ間に、別のセッションが同じファイルを読まないように）
    const file = this.args && statePath(this.args);
    const run = this.serial(async () => {
      const stash = this.args?.fresh ? this.args.stash : undefined;
      await this.closeNow();
      // 保存したログインとキーチェーンの値も一緒に消す
      if (opts.forget && stash) forgetFreshStash(stash);
    });
    closingHosts.set(this, run);
    void run
      .catch(() => undefined)
      .then(() => {
        if (closingHosts.get(this) === run) closingHosts.delete(this);
      });
    if (file) {
      closingFiles.set(file, run);
      void run
        .catch(() => undefined)
        .then(() => {
          if (closingFiles.get(file) === run) closingFiles.delete(file);
        });
    }
    return run;
  }

  /** 共通のセッションを開いたまま、いまのプロジェクトのものとして扱う（プロジェクトの切り替え） */
  moveTo(projectRoot: string, projectKey: string): void {
    if (this.args?.common) this.args = { ...this.args, projectRoot, projectKey };
  }

  private async openNow(args: BrowserOpenArgs): Promise<void> {
    const win = this.deps.win();
    if (!win) throw new Error(t('ウィンドウがありません'));
    if (this.tabs.length > 0 && this.args && sameIdentity(this.args, args)) {
      // 開いた後に「VPN 接続」を変えていれば、使い回す前に合わせる（開けなければ理由を言って断る）
      if (!args.common) await this.useNet(args.net);
      this.args.trackers = args.trackers;
      if (args.common) this.moveTo(args.projectRoot, args.projectKey);
      if (args.url) await this.go(args.url);
      this.emit();
      return;
    }
    // 接続を使うテスト先は、先に中継口を開く（開けなければ、いま開いているセッションを閉じる前に断る）
    const relay = args.net && !args.common ? await netRelay(args.net) : null;
    this.switching = this.tabs.length > 0;
    try {
      await this.closeNow();
    } finally {
      this.switching = false;
    }
    const from = statePath(args);
    if (from) await closingFiles.get(from)?.catch(() => undefined);
    return this.openSessionNow(args, relay);
  }

  private async openSessionNow(args: BrowserOpenArgs, relay: NetRelay | null): Promise<void> {
    this.switching = true;
    this.args = args;
    this.closing = false;
    const file = statePath(args);
    const init = () => this.initializeSessionNow(args, relay);
    // 保存の読み込みとCookie復元だけを保護する。ページや認証器の応答待ちで共有全体を止めない。
    const { ses, target } = await (args.common && file ? withSessionState(file, init) : init());
    if (this.args !== args || this.ses !== ses) return;
    ses.cookies.on('changed', (_e, cookie, cause, removed) => {
      // 対象宛ての Cookie が消えた・入れ替わったら記録する（サーバーが消したのか、期限切れか）
      if (target && removed && cookieNamesFor({ cookies: cookiesFromElectron([cookie]), origins: [] }, target).length > 0) {
        sessionLog(`cookie-removed ${logIdentity(args)} ${cookie.name} cause=${cause} at=${logUrl(this.active?.view.webContents.getURL() ?? '')}`);
      }
      if (!this.closing) this.sharing?.changed(cookie.domain ?? '');
      this.scheduleWriteBack();
    });
    ses.on('will-download', (_e, item) => {
      // 受け取ったファイルは右タブ「ファイル」の「受け取ったファイル」に置く（保存先を聞かない）。
      // 共通のセッションはプロジェクトの外なので、ふつうのダウンロードのフォルダへ
      const root = this.args?.projectRoot;
      if (this.args?.common) {
        item.setSavePath(path.join(app.getPath('downloads'), path.basename(item.getFilename())));
        return;
      }
      if (root) {
        let to: string;
        try {
          to = receivedPath(new Project(root), item.getFilename());
        } catch (e) {
          // 置き場がリンクなど、テスト先の中に置けないときは受け取らない（保存先を聞く画面も出さない）
          item.cancel();
          this.deps.log(t('受け取ったファイルを置けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
          return;
        }
        item.setSavePath(to);
        item.once('done', (_ev, state) => {
          if (state === 'completed') this.deps.onFilesChanged?.();
        });
      }
      const h = this.held;
      if (!h || h.entry.step.action !== 'click') return;
      // 押した直後にダウンロードが始まった = その手はダウンロードの入り口（記録モードと同じ扱い）
      clearTimeout(h.timer);
      this.held = null;
      const { action: _click, describe, ...target } = h.entry.step as Step & { describe: string };
      const name = item.getFilename();
      void h.shot.then((shot) => {
        this.commit({ ...h.entry, shot: h.entry.shot ?? shot, step: { ...target, action: 'download', describe: t('{target}でダウンロードする', { target: describe.replace(/をクリックする$/, '').replace(/^Click /, '') }) } as Step });
        this.commit({
          ...h.entry,
          id: newHistoryId(),
          step: { action: 'expectDownload', describe: t('ファイル「{name}」がダウンロードされている', { name }) } as Step,
          shot: undefined,
        });
      });
    });
    // 計測・広告の送信は落とす（GA・広告の学習に echo のアクセスを入れない）。画面とタグの本体は通す。
    // 設定はその都度読む（開いたまま設定を切り替えても効く）
    const blocked = new Set<number>();
    ses.webRequest.onBeforeRequest((details, callback) => {
      // 金融機関など開かせないサイト（blocked-sites-list）への要求は、どの種類でも外へ出さない。
      // 画面の移動は確定前に止めて止めた画面を出す（will-frame-navigate・will-redirect・go）。ここは埋め込み・fetch など
      if (blockedSite(details.url)) {
        blocked.add(details.id);
        callback({ cancel: true });
        return;
      }
      const trackers = this.trackers();
      // 印を付けて送る: GA4 の送信は tt=internal を足した URL へ付け替える（中身はそのまま送られる）
      const marked = trackers.mode === 'mark' && electronRequestKind(details.resourceType) === 'beacon' ? gaInternalUrl(details.url) : null;
      if (marked) {
        callback({ redirectURL: marked });
        return;
      }
      const cancel = trackers.mode === 'block' && trackerOf(details.url, electronRequestKind(details.resourceType), trackers.hosts) !== null;
      if (cancel) blocked.add(details.id);
      callback({ cancel });
    });
    // 画面の移動にだけ echo だと名乗るヘッダーを付ける（ほかの要求に付けると CORS の事前確認が増える）
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') callback({ requestHeaders: { ...details.requestHeaders, [ECHO_HEADER]: ECHO_HEADER_VALUE } });
      else callback({});
    });
    ses.webRequest.onCompleted((details) => {
      if (details.statusCode >= 400 && isPageRequest(details.resourceType)) {
        this.log({ kind: 'request', text: String(details.statusCode), method: details.method, url: details.url, status: details.statusCode, tab: this.tabIdOfContents(details.webContentsId) });
        this.bumpFailed(details.webContentsId);
      }
    });
    ses.webRequest.onErrorOccurred((details) => {
      // 止めた計測の送信・開かせないサイトへの要求は失敗に数えない
      if (blocked.delete(details.id)) return;
      if (details.error !== 'net::ERR_ABORTED' && isPageRequest(details.resourceType)) {
        this.log({ kind: 'request', text: details.error, method: details.method, url: details.url, tab: this.tabIdOfContents(details.webContentsId) });
        this.bumpFailed(details.webContentsId);
      }
    });

    let tab: Tab;
    try {
      tab = this.addTab(undefined, args.ai, undefined, args.group);
      if (args.favorite) tab.favorite = args.favorite;
    } finally {
      this.switching = false;
    }
    this.emit();
    await this.go(args.url ?? args.baseUrl, 'open', tab);
  }

  /** 開いた中継口のポート（echo-net が終わって開き直すとポートが替わる） */
  private netPort = 0;
  private netTimer: NodeJS.Timeout | null = null;
  /** 接続の切り替えの番号と、いま走っている切り替え（useNet） */
  private netGen = 0;
  private netPending: Promise<void> | null = null;

  /**
   * 開いている間、中継口を見に行く（echo-net は通信が無いまま 15 分で終わるので、タブを開いたまま席を外しても切らさない）。
   * 終わっていた・中身を取り込み直して開き直した（ポートが替わった）ら、セッションの中継口を付け替える
   */
  private async refreshNet(): Promise<void> {
    const name = this.args?.net;
    const ses = this.ses;
    const gen = this.netGen;
    if (!name || !ses || this.args?.common) return;
    try {
      const relay = await netRelay(name);
      // 待つ間に選び直した・閉じたなら付け替えない
      if (this.ses === ses && gen === this.netGen && this.args?.net === name && relay.port !== this.netPort) {
        await ses.setProxy({ mode: 'fixed_servers', proxyRules: relay.server });
        this.netPort = relay.port;
      }
    } catch (e) {
      this.deps.log(t('接続「{name}」を保てません: {error}', { name, error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /**
   * 開いているセッションの接続を、テスト先の今の接続（project.yaml の net）に合わせる。タブを開いた後に「VPN 接続」を
   * 選び直した・外したとき、開いたセッションを使い回すとき（人のタブ・テストが借りるタブ）に呼ぶ。外したら OS の道に戻す。
   * 開けなければ、黙って通常の道を通らないよう通信を止めて（届かない中継口にして）理由を投げる
   */
  async useNet(net: string | undefined): Promise<void> {
    const args = this.args;
    const ses = this.ses;
    if (!args || !ses || args.common) return;
    // 同じ接続に切り替えている途中なら、その終わりを待つ（テストに貸す前に通り道が決まっているように）
    if ((args.net ?? undefined) === net) {
      if (this.netPending) await this.netPending;
      return;
    }
    // 切り替えに番号を振る。後から選び直したら、前の切り替えの遅れた結果は使わない
    const gen = ++this.netGen;
    if (this.netTimer) {
      clearInterval(this.netTimer);
      this.netTimer = null;
    }
    this.netPort = 0;
    args.net = net;
    const current = () => gen === this.netGen && this.ses === ses;
    const run = (async () => {
      if (!net) {
        await ses.setProxy({ mode: 'system' });
        return;
      }
      try {
        const relay = await netRelay(net);
        if (!current()) return;
        await ses.setProxy({ mode: 'fixed_servers', proxyRules: relay.server });
        this.netPort = relay.port;
        this.netTimer = setInterval(() => void this.refreshNet(), NET_REFRESH_MS);
        this.netTimer.unref();
      } catch (e) {
        if (!current()) return;
        this.deps.log(t('接続「{name}」を保てません: {error}', { name: net, error: e instanceof Error ? e.message : String(e) }));
        // 選んだ接続を通らずにテスト先へ出ないように、届かない中継口にしておく（開き直せば refreshNet が付け替える）
        await ses.setProxy({ mode: 'fixed_servers', proxyRules: NET_BLOCKED_PROXY }).catch(() => undefined);
        this.netTimer = setInterval(() => void this.refreshNet(), NET_REFRESH_MS);
        this.netTimer.unref();
        throw e;
      }
    })();
    this.netPending = run;
    try {
      await run;
    } finally {
      if (this.netPending === run) this.netPending = null;
    }
  }

  /**
   * テスト先の URL を変えた: 開いたまま新しい URL を対象にし、前のサイトを開いていたタブを移す（#1726）。
   * AI・テストが使っているタブ、PR の確認のタブ、お気に入りの常駐タブは動かさない
   */
  useBaseUrl(from: string, to: string): void {
    const args = this.args;
    if (!args || args.common || args.isolated || args.baseUrl !== from || !to) return;
    args.baseUrl = to;
    for (const tab of this.tabs) {
      const wc = tab.view.webContents;
      if (tab.ai || tab.review || tab.favorite || wc.isDestroyed()) continue;
      if (movesWithTarget(tab.loadError?.url ?? wc.getURL(), from, to)) void this.go(to, 'open', tab);
    }
  }

  private async initializeSessionNow(args: BrowserOpenArgs, relay: NetRelay | null): Promise<{ ses: Session; target: string | null }> {
    this.cookieSyncFailed = false;
    // 全体の回線の速さを引き継ぐ（後から開いたセッションも同じ速さ）
    const throttle = this.deps.net?.throttle?.();
    if (throttle) this.conditions = { ...this.conditions, network: throttle };
    else delete this.conditions.network;
    this.seeded = new Set();
    const from = statePath(args);
    const saved = from ? readStorageState(from) : null;
    this.storage = saved ?? emptyStorageState();
    this.ownBase = null;
    if (args.common && from && fs.existsSync(from) && !saved) this.cookieSyncFailed = true;
    // 共通のログイン（Google・Vercel など）: このブラウザが持っていた分は捨てて、共通の分で始める。
    // 共通のセッションは保存そのものが共通の分なので入れ替えない
    this.sharing?.stop();
    this.sharing = null;
    const shared = this.deps.sharedLogins;
    this.sharedSites = !args.isolated && shared ? shared.sitesFor(args) : [];
    let carried = 0;
    if (!args.common && shared && this.sharedSites.length > 0) {
      try {
        const add = await shared.read(args, this.sharedSites);
        carried = add.length;
        this.storage = { ...this.storage, cookies: withSharedCookies(this.storage.cookies, this.sharedSites, add) };
      } catch (e) {
        // 読めなければ共通にしない（古いログインをほかへ渡さない）
        this.sharedSites = [];
        this.deps.log(t('共通のログインを読めませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
      }
    }
    const keys = from ? readPasskeys(passkeysPath(from), passkeyCodec()) : [];
    this.passkeys = keys ?? [];
    this.passkeysLocked = keys === null;
    if (this.passkeysLocked) this.deps.log(t('保存してあるパスキーを開けませんでした（この間は新しいパスキーを保存しません）'));
    try {
      if (!args.common) pruneHistory(args.projectRoot, HISTORY_KEEP_DAYS);
    } catch {
      // 履歴の掃除に失敗しても開く
    }

    // persist: を付けない = メモリだけ。閉じれば消え、残るのは保存ファイルだけ
    const ses = session.fromPartition(
      args.common ? `echo-browser:common:${args.account}:${args.device}:${Date.now()}` : `echo-browser:${args.projectKey}:${args.fresh ? `new-${args.fresh}` : args.account}:${args.device}:${Date.now()}`,
    );
    this.ses = ses;
    if (relay) {
      // このセッションの通信を全部中継口へ（合言葉はプロキシの認証で返す。net-relays の installNetProxyLogin）
      await ses.setProxy({ mode: 'fixed_servers', proxyRules: relay.server });
      this.netPort = relay.port;
      this.netTimer = setInterval(() => void this.refreshNet(), NET_REFRESH_MS);
      this.netTimer.unref();
    }
    const device = isDeviceName(args.device) ? DEVICES[args.device] : null;
    // echo からだと名乗る（UA の末尾）。端末のふりのときはその UA に足す
    ses.setUserAgent(markUserAgent(device?.userAgent ?? ses.getUserAgent(), app.getVersion()));
    const failed: string[] = [];
    for (const c of cookiesToElectron(this.storage.cookies)) {
      try {
        await ses.cookies.set(c);
      } catch (e) {
        failed.push(c.name);
        this.deps.log(t('Cookie を入れられませんでした（{cookie}）: {error}', { cookie: `${c.name}@${c.url}`, error: e instanceof Error ? e.message : String(e) }));
      }
    }
    if (args.common && failed.length) this.cookieSyncFailed = true;
    if (shared && this.sharedSites.length > 0) {
      this.sharing = new SharedLogins({
        jar: ses.cookies,
        sites: this.sharedSites,
        send: (site, change) => shared.changed(this, site, change),
        log: this.deps.log,
      });
      await this.sharing.start();
    }
    if (this.cookieSyncFailed) this.deps.log(t('共通のセッションのログイン状態を反映できませんでした。ブラウザを閉じて開き直してください'));
    // 入れた Cookie が対象宛てに本当に入ったか（読み直して名前だけ記録する）
    const target = args.common ? null : args.baseUrl;
    const loaded = target ? [...new Set((await ses.cookies.get({ url: target }).catch(() => [])).map((c) => c.name))].sort() : [];
    sessionLog(
      `open ${logIdentity(args)} file=${from ? (fs.existsSync(from) ? logFile(from) : `${logFile(from)}(missing)`) : '-'} cookies=${this.storage.cookies.length}` +
        (target
          ? ` target=${logUrl(target)} saved=[${cookieNamesFor(this.storage, target).join(',')}] loaded=[${loaded.join(',')}] idb=[${indexedDbCounts(this.storage, originOf(target)).join(',')}]`
          : '') +
        (carried > 0 ? ` carried=${carried}` : '') +
        (failed.length > 0 ? ` failed=[${failed.join(',')}]` : ''),
    );
    return { ses, target };
  }

  private async closeNow(): Promise<void> {
    // 閉じる直前のログイン・ログアウトも、ほかのブラウザへ渡してから閉じる。渡す側も保存先のロックを取るので、
    // 共通のセッションのロックの中で待つと、自分が閉じ終わるのを自分で待って止まる
    await this.sharing?.flush();
    const file = this.args && statePath(this.args);
    const close = () => this.closeSessionNow();
    return this.args?.common && file ? withSessionState(file, close) : close();
  }

  /** 保存先のwithSessionState内だけで使う。全ペインを閉じてから保存を消す際、同じロックを取り直さない。 */
  closeForSessionSync(): Promise<void> {
    return this.closeSessionNow();
  }

  private async closeSessionNow(): Promise<void> {
    if (this.tabs.length === 0 && !this.ses) return;
    this.closing = true;
    // 書き戻しの間も消えるまで view は残る。もう枠の大きさも届かないので、先に隠す（古い大きさのまま画面に被らないように）
    for (const t of this.tabs) t.view.setVisible(false);
    this.cancelLogin();
    this.prompt?.abort.abort();
    this.pendingLogin = null;
    this.pendingUser = null;
    this.typedUser = null;
    this.borrowedUser = null;
    this.savePromptAt = null;
    this.setAutoLogin(null);
    this.savedLoginOffer = null;
    this.loginOffer = null;
    this.loggedInAt = 0;
    this.chosenNow = false;
    this.savedLoginHidden.clear();
    this.autoTriedAt = 0;
    this.autoBounces = 0;
    this.handedBounces = 0;
    this.flushHeld();
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    this.sharing?.stop();
    this.sharing = null;
    if (this.args) sessionLog(`close ${logIdentity(this.args)}`);
    try {
      // 共通のセッションは呼び出し側が保存先のロックを持つ。ほかは書き戻しの中でロックを取る
      await (this.args?.common ? this.writeBackNow() : this.writeBack());
    } catch (e) {
      this.deps.log(t('ログイン状態を書き戻せませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
    const tabs = this.tabs;
    this.tabs = [];
    this.activeId = null;
    if (this.speedTimer) {
      clearInterval(this.speedTimer);
      this.speedTimer = null;
    }
    this.meter = new RateMeter();
    this.speedKey = '';
    if (this.timingTimer) {
      clearInterval(this.timingTimer);
      this.timingTimer = null;
    }
    if (this.netTimer) {
      clearInterval(this.netTimer);
      this.netTimer = null;
    }
    this.netPort = 0;
    this.timingKey = '';
    this.netLog = [];
    this.netMeta.clear();
    this.responseCookies.clear();
    this.netByRequest.clear();
    this.netPendingRule.clear();
    this.netHeld.clear();
    this.cursor.close();
    for (const t of tabs) this.destroyView(t.view);
    this.ses = null;
    this.args = null;
    this.emit();
  }

  private destroyView(view: WebContentsView): void {
    const win = this.deps.win();
    try {
      win?.contentView.removeChildView(view);
    } catch {
      // 窓が先に閉じていることがある
    }
    // ページが自分で閉じたときは、destroyed の時点で webContents がもう無い
    const wc = view.webContents as WebContents | undefined;
    if (wc && !wc.isDestroyed()) wc.close();
  }

  // ---- タブ ----

  /** タブを足して見せる（url があれば開く）。対象が開く新しいタブ・⋯の「新しいタブ」・最後のタブを閉じたとき */
  private addTab(url?: string, ai?: AiTabLease, popup?: WebContents, group?: string): Tab {
    const win = this.deps.win();
    const ses = this.ses;
    const args = this.args;
    if (!win || !ses || !args) throw new Error(t('ブラウザが開いていません'));
    const device = isDeviceName(args.device) ? DEVICES[args.device] : null;
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        preload: this.deps.preload,
        // 埋め込みの画面（iframe）でも ⌘D を拾うため、preload をサブフレームでも動かす。
        // サブフレームで入るのは ⌘D の見張りだけ（記録・確認の道具などは最上位のフレームだけ。preload/browser.ts）
        nodeIntegrationInSubFrames: true,
        contextIsolation: true,
        nodeIntegration: false,
        // sandbox を外すと、Electron はページの window.close() を「持ち主の窓を閉じる」に差し替える。
        // タブの持ち主は echo の窓なので、ページが自分を閉じると echo ごと閉じてしまう（開いた瞬間に落ちる）
        sandbox: true,
      },
      // ページが開いた別窓は、Chromium が作った中身をそのまま使う（opener が残り、ログインのポップアップが親に結果を返せる）
      ...(popup ? { webContents: popup } : {}),
    });
    if (!ai) this.humanGone = false;
    const tab: Tab = { id: `t${++tabSeq}`, view, counts: { consoleErrors: 0, failedRequests: 0 }, pendingHow: null, ready: Promise.resolve(), skipNav: 0, conditioned: false, clockScriptId: null, favicon: null, favicons: [], icon: null, iconState: {}, iconOrigin: '', favorite: null, net: false, timer: new ActionTimer(), paused: 0, find: null, authenticatorId: null, presence: null, ai: ai ?? null, usedAt: Date.now(), human: new HumanInput(), loginScreen: false, passkeyOffer: null, popup: !!popup };
    const aiGroup = ai?.row ?? group;
    if (aiGroup) tab.aiGroup = aiGroup;
    const wc = view.webContents;
    // 別窓の移動は Chromium が始めるので、session・setUserAgent の名乗りが使われず `Electron/` 入りの UA で出る（getUserAgent() は正しい値を返す）。
    // Google はそれを見て古いログイン画面を出す。最初の要求に間に合うよう、createWindow を返す前にここで送る（待たない）
    if (popup) void this.overrideUserAgent(tab).catch((e) => this.deps.log(t('別窓の名乗りを付けられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })));
    // パスキーの認証器は最初の移動の前に付ける（ページが読み込みと同時に頼むことがある）
    tab.ready = this.attachAuthenticator(tab).catch((e) => this.deps.log(t('パスキーの認証器を付けられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })));
    if (device) {
      // 端末のふり: 名乗りは最初の要求から（session と webContents の UA）。画面の大きさ・密度・タッチは
      // CDP の Emulation で当てるが、ページを一度も読み込んでいない WebContentsView に当てると落ちる（SIGSEGV、
      // enableDeviceEmulation も同じ）ので、最初の読み込みが終わってから当てて読み直す。枠（renderer の置き場）も端末の大きさ
      wc.setUserAgent(markUserAgent(device.userAgent, app.getVersion()));
      wc.once('did-finish-load', () => {
        void this.emulateDevice(tab, device.viewport)
          .then(() => {
            if (wc.isDestroyed()) return;
            tab.skipNav += 1;
            wc.reload();
          })
          .catch((e) => this.deps.log(t('端末のふりができませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })));
      });
    }
    if (hasConditions({ ...this.conditions, network: undefined })) {
      // 条件のふりも端末のふりと同じく、最初の読み込みが終わってから当てて読み直す（回線は ensureNet が読み込みの始めに当てる）
      wc.once('did-finish-load', () => {
        void this.applyConditions(tab)
          .then(() => {
            if (wc.isDestroyed()) return;
            tab.skipNav += 1;
            wc.reload();
          })
          .catch((e) => this.deps.log(t('条件のふりができませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })));
      });
    }
    wc.setWindowOpenHandler(({ url: target, disposition }) => {
      // 止めた画面の「解除を問い合わせる」など。メールはふつうのメールアプリで（AI のタブからは開かない）
      if (/^mailto:/i.test(target)) {
        if (!tab.ai) void shell.openExternal(target);
        return { action: 'deny' };
      }
      if (blockedFileNavigation(target, wc.getURL(), true)) return { action: 'deny' };
      // 開かせないサイトは止めた画面のタブに（中身を Chromium に作らせない）
      if (blockedSite(target)) {
        const t = this.addTab(target, tab.ai ?? undefined, undefined, tab.aiGroup);
        if (tab.ai) tab.ai.onPopup(t.view.webContents);
        else if (disposition !== 'background-tab') this.activateTab(t.id);
        else this.emit();
        return { action: 'deny' };
      }
      // 別窓は同じ枠の新しいタブとして開く。中身は Chromium に作らせて opener を残す
      // （Google などのログインのポップアップは、終わると opener に結果を渡して自分を閉じる）
      return {
        action: 'allow',
        createWindow: (options) => {
          // options.webContents は型に無いが、Chromium が作った別窓の中身が入っている
          // AI のグループのタブが開いた別窓は同じグループに
          const t = this.addTab(undefined, tab.ai ?? undefined, (options as { webContents?: WebContents }).webContents, tab.aiGroup);
          t.pendingHow = 'open';
          t.openerId = tab.id;
          // AI のタブが開いた別窓は AI のタブのまま裏で開き、AI に渡す（人の前には出さない）
          if (tab.ai) tab.ai.onPopup(t.view.webContents);
          // ⌘ クリック・中クリック（background-tab）は裏で開く
          else if (disposition !== 'background-tab') this.activateTab(t.id);
          this.emit();
          return t.view.webContents;
        },
      };
    });
    // 開かせないサイトへの移動は、確定する前に止めて止めた画面へ（失敗した読み込みが履歴に残ると、戻るでまた止めた画面に戻る）
    wc.on('will-frame-navigate', (e) => {
      // 手元のファイルのページの中から、別のファイルへは移らせない・埋め込ませない（file-nav.ts）
      if (blockedFileNavigation(e.url, e.frame?.url ?? '', e.initiator != null)) {
        e.preventDefault();
        return;
      }
      if (e.isMainFrame && this.deps.onPageLink?.(wc.getURL(), e.url, tab.ai !== null)) {
        e.preventDefault();
        return;
      }
      const site = e.isMainFrame ? blockedSite(e.url) : null;
      if (!site) return;
      e.preventDefault();
      this.showBlocked(tab, site);
    });
    wc.on('will-redirect', (e) => {
      const site = e.isMainFrame ? blockedSite(e.url) : null;
      if (!site) return;
      e.preventDefault();
      this.showBlocked(tab, site);
    });
    // テストの入力（CDP）ではキーの通知は来ない。マウスは中継が通している間のものを除く（human-input.ts）
    wc.on('before-mouse-event', (_e, m) => {
      if (m.type !== 'mouseDown') return;
      this.reviewInteraction++;
      tab.usedAt = Date.now();
      // 人が触ったら、AI の操作位置の枠（ai-pointer.ts）を消す。テストが終わった後も最後の位置は人が触るまで残す
      if (tab.human.mouse()) {
        void clearPointer(wc);
        // 会話の AI・CLI の押下もここに来るので、場所で見分ける
        if (tab === this.shown) this.cursor.pressedAt(m.x, m.y);
      }
    });
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown') { this.reviewInteraction++; tab.usedAt = Date.now(); tab.human.key(input); void clearPointer(wc); if (tab === this.shown) this.cursor.hide(); }
      if (input.type === 'keyDown' && input.key === 'Escape' && tab.find) {
        e.preventDefault();
        this.stopFind();
        this.deps.onKey?.({ type: 'find-close' }, this);
        return;
      }
      const mac = process.platform === 'darwin';
      const uiZoom = input.type === 'keyDown' ? uiZoomKey(input, mac) : null;
      const key: PageKey | null = uiZoom === null ? pageKey(input, mac) : { type: 'ui-zoom', dir: uiZoom };
      if (!key || !this.deps.onKey) return;
      e.preventDefault();
      this.deps.onKey(key, this);
    });
    // ⌘ + ホイール（Windows は Ctrl）で拡大・縮小。トラックパッドのピンチは見た目だけ拡大（普通のブラウザと同じ）
    wc.on('zoom-changed', (_e, dir) => this.zoom(dir === 'in' ? 1 : -1, tab));
    wc.on('did-finish-load', () => void wc.setVisualZoomLevelLimits(1, 3).catch(() => undefined));
    // eval を禁じるページでは preload が道具を入れられないので、main から入れ直す
    wc.on('dom-ready', () => void ensurePageTools(wc));
    wc.on('dom-ready', () => this.deps.onPageReady?.(wc));
    wc.on('found-in-page', (_e, r) => {
      if (!r.finalUpdate && r.matches === 0) return;
      tab.find = { active: r.activeMatchOrdinal, matches: r.matches };
      this.emit();
    });
    const refresh = () => this.emit();
    wc.on('did-start-loading', refresh);
    wc.on('did-stop-loading', () => {
      // コードの入力待ちのタブが裏で別のサイトへ移った: 見えていなくても待ちをやめる
      this.dropHandedIfMoved();
      this.emit();
      // ログインを待っている・覚えている間は、描き終わるたびに見立てる（Cookie が変わらないログインもある）
      if (this.watchingLogin()) this.scheduleWriteBack();
      if (tab === this.active) void this.maybeAutoLogin();
      // 「要素を見る」の道具はページごとに消えるので出し直す
      if (this.verifyKind) void this.pushVerify(wc, this.verifyKind);
    });
    wc.on('page-title-updated', (_e, title) => {
      if (!blockedPageSource(wc.getURL())) this.deps.onTitle?.(wc.getURL(), title);
      refresh();
    });
    wc.on('page-favicon-updated', (_e, urls) => {
      tab.favicon = urls[0] ?? null;
      tab.favicons = urls;
      tab.iconOrigin = originOf(wc.getURL());
      if (this.args && tab.favicon) this.deps.onFavicon?.(this.args, wc.getURL(), tab.favicon);
      void this.loadTabIcon(tab);
    });
    wc.on('did-navigate', (_e, navUrl) => {
      tab.usedAt = Date.now();
      this.setLoadError(tab, null);
      tab.find = null;
      // 新しい文書: 別のサイトへ移ったら前のページのアイコンは出さない（新しいページが知らせ直す）。
      // 同じサイトの中は残す。Chromium はアイコンの候補が前と同じだと知らせ直さないので、消すと戻らない
      if (!keepTabIcon(tab.iconOrigin, navUrl)) {
        tab.favicon = null;
        tab.favicons = [];
        this.setTabIcon(tab, null);
        tab.iconOrigin = '';
      }
      // 新しい文書: パスワード欄の有無は preload が知らせ直す。前のページのパスキーの頼みはもう無い
      tab.loginScreen = false;
      this.dropPasskeyOffer(tab);
      if (blockedPageSource(navUrl)) {
        // 止めた画面は履歴・通信の区切り・開いたページに入れない
        tab.counts = { consoleErrors: 0, failedRequests: 0 };
        tab.pendingHow = null;
        this.emit();
        return;
      }
      this.netNav(tab, navUrl);
      tab.counts = { consoleErrors: 0, failedRequests: 0 };
      this.onMoved(tab, navUrl);
      this.deps.onVisit?.(navUrl);
      this.scheduleWriteBack();
      this.emit();
    });
    wc.on('did-navigate-in-page', (_e, navUrl, isMainFrame) => {
      if (!isMainFrame) return;
      tab.usedAt = Date.now();
      this.dropHandedIfMoved();
      // 区切りの行にはハッシュを入れない（トークンを # に載せるサイトがある）。ハッシュだけの移動は区切らない
      const page = navUrl.split('#')[0];
      if (page !== tab.netPage) this.netNav(tab, page);
      this.onMoved(tab, navUrl);
      this.deps.onVisit?.(navUrl);
      // SPA のログイン・ログアウトは読み込みが起きず URL だけ変わる。ここでも見立てて、ログイン画面なら流す
      if (this.watchingLogin()) this.scheduleWriteBack();
      if (tab === this.active) void this.maybeAutoLogin();
      this.emit();
    });
    wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
      // 上の移動の前の見張りをすり抜けたもの（戻る・進むで昔の項目へ など）
      const blocked = isMainFrame && code === ERR_BLOCKED_BY_CLIENT ? blockedSite(failedUrl) : null;
      if (blocked) {
        this.showBlocked(tab, blocked);
        return;
      }
      if (isMainFrame && code !== -3) {
        this.deps.log(t('ページを開けませんでした: {url}（{reason}）', { url: failedUrl, reason: desc }));
        this.setLoadError(tab, { url: failedUrl, code: desc });
      }
      this.emit();
    });
    wc.on('console-message', (details) => {
      if (details.level === 'error' || details.level === 'warning') {
        this.log({ kind: 'console', level: details.level, text: details.message.slice(0, 2000), url: wc.isDestroyed() ? undefined : wc.getURL(), tab: tab.id });
      }
      if (details.level === 'error') {
        tab.counts.consoleErrors += 1;
        this.emit();
      }
    });
    wc.on('context-menu', (_e, params) => this.showContextMenu(tab, params));
    // ページが自分で閉じた（window.close()）ときも、閉じるボタンと同じに片付ける
    wc.on('destroyed', () => this.closeTab(tab.id));

    // AI のグループのタブは同じグループの最後のタブの後ろに挿す（左の欄の並び = ⌘1〜・CLI の番号の並びを、グループで崩さない）
    let last = -1;
    if (aiGroup) this.tabs.forEach((x, i) => x.aiGroup === aiGroup && (last = i));
    if (last >= 0) this.tabs.splice(last + 1, 0, tab);
    else this.tabs.push(tab);
    this.tabs = reviewTabsLast(this.tabs);
    view.setVisible(false);
    view.setBounds(this.bounds.width > 0 && this.bounds.height > 0 ? this.bounds : FALLBACK_BOUNDS);
    addUnderOverViews(win, view);
    if (!this.activeId) this.activateTab(tab.id);
    if (url) void this.go(url, 'open', tab);
    this.emit();
    return tab;
  }

  private setLoadError(tab: Tab, error: { url: string; code: string } | null): void {
    if (!tab.loadError && !error) return;
    tab.loadError = error;
    if (tab === this.active) this.showActive();
  }

  /** 名乗り（UA）を CDP で当てる。端末・言語・別窓のどれも同じ命令で上書きされるので、いつもまとめて送る */
  private async overrideUserAgent(tab: Tab): Promise<void> {
    const wc = tab.view.webContents;
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    await wc.debugger.sendCommand(
      'Emulation.setUserAgentOverride',
      deviceUserAgent(wc.getUserAgent(), isDeviceName(this.args?.device) ? this.args.device : undefined, this.conditions.locale, tab.popup),
    );
  }

  /** CDP の Emulation で端末のふり（画面の大きさ・密度・タッチ）。一度読み込んだあとに当てる（上の注意） */
  private async emulateDevice(tab: Tab, viewport: { width: number; height: number }): Promise<void> {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return;
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    const dbg = wc.debugger;
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      // 人に見せる画面なので高密度（レイアウトは密度で変わらない）
      deviceScaleFactor: 2,
      mobile: true,
      screenWidth: viewport.width,
      screenHeight: viewport.height,
    });
    await emulateTouch(wc);
    await this.overrideUserAgent(tab);
  }

  /** 見えるタブを替える（ほかは隠す） */
  /** auto = タブを閉じた後の、隣のタブへの自動の切り替え（人が選んだのではない） */
  activateTab(id: string, auto = false): void {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    if (!auto) this.humanGone = false;
    this.activeId = id;
    this.showActive();
    this.emit();
    // 共通のセッション: 保存したログインの案内は見えているタブのもの。切り替えたら見立て直す
    if (this.args?.common) void this.maybeAutoLogin();
    // コードの入力待ちで渡したタブへ戻った: 裏でコードを入れ終えていても見立ては見えているタブでしかしないので、ここで見立て直す
    if (this.handed() && this.handedAt?.tab === tab) this.scheduleWriteBack();
  }

  /** タブを閉じる。最後の 1 つなら、対象の URL で開き直す（echo の窓が残っているときだけ） */
  closeTab(id: string): void {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    // 人の最後のタブを閉じた: 残る AI のタブは前に出さない
    if (!tab.ai && this.tabs.length > 1 && this.tabs.every((x) => x === tab || x.ai)) this.humanGone = true;
    this.dropTab(tab);
    this.destroyView(tab.view);
    this.dropHandedIfMoved();
    // echo の窓を閉じると、窓が消えたあとにタブの中身が壊れた知らせ（destroyed）が来る。
    // そこで開き直すと置き場の窓が無く、main の例外のダイアログが出る（#1102）。窓が無ければ開き直さない
    if (this.tabs.length === 0 && this.args && !this.closing && this.hasWindow()) {
      this.addTab(this.args.baseUrl);
    }
    this.emit();
  }

  /** タブを置ける echo の窓とセッションがあるか */
  private hasWindow(): boolean {
    const win = this.deps.win();
    return !!win && !win.isDestroyed?.() && !!this.ses;
  }

  /** 隣のタブへ（⌃Tab / ⌃⇧Tab。端まで来たら反対側へ） */
  nextTab(delta: 1 | -1): void {
    const active = this.active;
    if (!active || this.tabs.length < 2) return;
    const i = this.tabs.indexOf(active);
    this.activateTab(this.tabs[(i + delta + this.tabs.length) % this.tabs.length].id);
  }

  /** タブに PR の確認の印を付ける（同じ印のほかのタブからは外す。1 つの PR・実行先・アカウントにタブは 1 つ） */
  markReview(id: string, mark: ReviewTabMark): void {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    for (const other of this.tabs) if (other !== tab && other.review?.key === mark.key) delete other.review;
    tab.review = mark;
    this.tabs = reviewTabsLast(this.tabs);
    this.emit();
  }

  /** 自動の確認が裏で開いたタブだと覚える（人のタブに戻した後に呼ぶ。開くときに一瞬前に出たのは、人が見たうちに入れない） */
  beginAutoReview(id: string): void {
    const tab = this.tabs.find((t) => t.id === id);
    if (tab) tab.autoReview = { working: true, seen: tab === this.shown };
  }

  /** そのタブの自動の確認が終わった。人が一度も前に出していない（閉じてよい）なら true */
  endAutoReview(id: string): boolean {
    const mark = this.tabs.find((t) => t.id === id)?.autoReview;
    if (!mark) return false;
    mark.working = false;
    return !mark.seen;
  }

  /** 新しいタブ（url が無ければ対象の URL）。group = AI が立てたタブならそのグループ */
  newTab(url?: string, group?: string): void {
    if (!this.args) return;
    const t = this.addTab(url || this.args.baseUrl, undefined, undefined, group);
    this.activateTab(t.id);
  }

  /** タブを並べ替える（左の欄のドラッグ＆ドロップ。id を target の前、after なら後ろへ。target が null なら最後へ） */
  moveTab(id: string, target: string | null, after = false): boolean {
    if (!moveTabIn(this.tabs, id, target, after)) return false;
    this.emit();
    return true;
  }

  /** AI のタブグループを解く（タブは閉じずに人のタブとして残す。AI の行を閉じた・見出しの ×） */
  ungroup(group: string): void {
    let changed = false;
    for (const tab of this.tabs) {
      if (tab.aiGroup !== group) continue;
      delete tab.aiGroup;
      changed = true;
    }
    if (!changed) return;
    this.tabs = reviewTabsLast(this.tabs);
    this.emit();
  }

  /** 新しいタブを裏で開く（前に出さない。CLI のタブ）。開いたタブの id */
  backgroundTab(url: string | undefined, group?: string): string | null {
    if (!this.args) return null;
    const t = this.addTab(url || this.args.baseUrl, undefined, undefined, group);
    this.emit();
    return t.id;
  }

  /** 確認の AI が使っているタブと同じ扱い（AI が借りている・グループ）で、もう 1 枚を裏で開く。開いたタブの id */
  siblingTab(beside: string, url: string): string | null {
    const from = this.tabs.find((t) => t.id === beside);
    if (!from || !this.args) return null;
    const t = this.addTab(url, from.ai ?? undefined, undefined, from.aiGroup);
    this.emit();
    return t.id;
  }

  /** AI のタブを裏で開く（人の前には出さない。左の欄にはそのセッションのタブとして並ぶ） */
  openAiTab(url: string, ai: AiTabLease): { tabId: string; wc: WebContents } {
    const t = this.addTab(url, ai);
    this.emit();
    return { tabId: t.id, wc: t.view.webContents };
  }

  /** タブの中身（AI のタブを中継に渡す） */
  webContentsOf(tabId: string): WebContents | null {
    const wc = this.tabs.find((t) => t.id === tabId)?.view.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  /** AI の仕事が使っているタブがあるか（裏に回したテスト先のセッションを、上限で閉じる対象にしない） */
  get hasAiTabs(): boolean {
    return this.tabs.some((t) => t.ai);
  }

  /** この AI の仕事のタブ（別窓も） */
  aiTabs(id: string): string[] {
    return this.tabs.filter((t) => t.ai?.id === id).map((t) => t.id);
  }

  /**
   * AI の仕事が終わった: 人が前に出したタブ・残すと頼まれたタブ（keep）はふつうのタブとして残し、ほかは閉じる。
   * 残るタブが無くなるなら閉じずに 'last' を返す（セッションごと閉じるかはペインが決める）
   */
  endAi(id: string): 'done' | 'last' {
    const mine = this.tabs.filter((t) => t.ai?.id === id);
    const stays = (t: Tab) => Boolean(t.ai?.seen || t.ai?.keep);
    const drop = mine.filter((t) => !stays(t));
    for (const t of mine) {
      if (!stays(t)) continue;
      if (t.ai?.keep) t.keptByRun = true;
      t.ai = null;
      // 人のタブになった: ここからはページのファイル選択を files/ で開く
      void this.interceptFileChooser(t);
    }
    if (drop.length > 0 && drop.length === this.tabs.length) return 'last';
    for (const t of drop) {
      this.dropTab(t);
      this.destroyView(t.view);
    }
    // 人のタブが無い間に、残すタブ（テストの実行）が人のタブになった: それを前に出す
    if (this.humanGone && this.tabs.some((t) => !t.ai)) {
      this.humanGone = false;
      this.showActive();
    }
    this.emit();
    return 'done';
  }

  /** 中継がこのタブにテストの入力を通した（人の入力と見分ける） */
  aiInput(wc: WebContents, on: boolean, kind: 'pointer' | 'text'): void {
    this.tabOf(wc)?.human.aiInput(on, kind);
  }

  /** AI のタブを閉じる（AI が自分で閉じた別窓など） */
  closeAiTab(wc: WebContents): void {
    const t = this.tabOf(wc);
    if (!t?.ai) return;
    if (this.tabs.length === 1) return;
    this.dropTab(t);
    this.destroyView(t.view);
    this.emit();
  }

  // ---- お気に入りの常駐タブ ----

  private favoriteTab(id: string): Tab | null {
    return this.tabs.find((t) => t.favorite === id && !t.view.webContents.isDestroyed()) ?? null;
  }

  /** お気に入りのタブを見せる（無ければ元のページで作る）。読み直さない */
  showFavorite(id: string, url: string): void {
    let tab = this.favoriteTab(id);
    if (!tab) {
      tab = this.addTab(url);
      tab.favorite = id;
    }
    this.activateTab(tab.id);
  }

  /** お気に入りのタブのいまの URL（読み込んでいなければ null） */
  favoriteUrl(id: string): string | null {
    const tab = this.favoriteTab(id);
    return tab ? shownUrl(tab.view.webContents) : null;
  }

  /** お気に入りのタブを元のページへ戻す */
  resetFavorite(id: string, url: string): void {
    const tab = this.favoriteTab(id);
    if (tab) void this.go(url, 'typed', tab);
  }

  /** いまあるタブをお気に入りの常駐タブにする（＋ で、見えている共通のセッションのタブを足したとき） */
  markFavorite(tabId: string, id: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.favorite = id;
    this.emit();
  }

  /** タブの URL・題・favicon（お気に入りに足すときに使う） */
  tabInfo(tabId: string): { url: string; title: string; favicon: string | null } | null {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || tab.view.webContents.isDestroyed()) return null;
    return { url: shownUrl(tab.view.webContents), title: tab.view.webContents.getTitle(), favicon: tab.favicon };
  }

  /**
   * 取れた favicon（URL → data URL）。取れなかったものは覚えない（#1504）。
   * ログイン前に HTML が返った・サーバーが起動前だった URL も、次に知らせが来たら取り直す
   */
  private icons = new Map<string, string>();

  private setTabIcon(tab: Tab, icon: string | null): void {
    tab.icon = icon;
    tab.iconState = tabIconState(icon);
  }

  /** タブのアイコンの画像（大きくて状態に載せていないものを、画面が取りに来る） */
  tabIcon(tabId: string): string | null {
    return this.tabs.find((t) => t.id === tabId)?.icon ?? null;
  }

  /** favicon を取って data URL にし、覚える */
  private async fetchIconUrl(url: string): Promise<string | null> {
    const got = await this.fetchIcon(url);
    const icon = got && iconDataUrl(got.data, got.type);
    if (icon) this.icons.set(url, icon);
    return icon;
  }

  /** タブの favicon を data URL にして載せる（同じ URL は取り直さない。先頭の候補が取れなければ次の候補） */
  private async loadTabIcon(tab: Tab): Promise<void> {
    const urls = tab.favicons;
    const icon = await firstIcon(urls, async (url) => this.icons.get(url) ?? (await this.fetchIconUrl(url)));
    // 取っている間に別のページへ移っていたら載せない
    if (tab.favicons !== urls || tab.icon === icon) return;
    this.setTabIcon(tab, icon);
    this.emit();
  }

  /**
   * このセッションのタブが開いている origin のページの favicon を取り直す（テスト先のアイコンの「サイトから読み直す」#1504）。
   * 覚えた画像は使わず取り直し、タブのアイコンも新しくする。該当するタブが無い・取れなければ null
   */
  async siteIcon(origin: string): Promise<string | null> {
    const tabs = this.tabs.filter((t) => !t.view.webContents.isDestroyed() && t.favicon && originOf(t.view.webContents.getURL()) === origin);
    tabs.sort((a, b) => Number(b === this.active) - Number(a === this.active) || b.usedAt - a.usedAt);
    for (const tab of tabs) {
      const urls = tab.favicons;
      const icon = await firstIcon(urls, (url) => this.fetchIconUrl(url));
      if (!icon) continue;
      if (tab.favicons === urls && tab.icon !== icon) {
        this.setTabIcon(tab, icon);
        this.emit();
      }
      return icon;
    }
    return null;
  }

  /** このセッションの Cookie で画像（favicon）を取る。取れなければ null */
  async fetchIcon(url: string): Promise<{ data: Buffer; type: string } | null> {
    const ses = this.ses;
    if (!ses) return null;
    // ページに直に書いたアイコン（data:）は取りに行くものが無いので、そのまま開く。ほかの種類（file: など）は取らない
    const inline = /^data:image\//i.test(url);
    if (!inline && !/^https?:/.test(url)) return null;
    try {
      const res = await (inline ? fetch(url) : ses.fetch(url, { signal: AbortSignal.timeout(5000) }));
      if (!res.ok) return null;
      const type = res.headers.get('content-type') ?? '';
      const data = Buffer.from(await res.arrayBuffer());
      return data.length > 0 && data.length <= ICON_LIMIT ? { data, type } : null;
    } catch {
      return null;
    }
  }

  /** 一覧から外す（閉じた・落ちた）。見えていたタブなら隣へ */
  private dropTab(tab: Tab): void {
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    this.tabs.splice(i, 1);
    if (this.held?.tab === tab) this.flushHeld();
    if (this.prompt?.tab === tab) this.prompt.abort.abort();
    if (this.savedLoginOffer?.tab === tab) this.savedLoginOffer = null;
    if (this.loginOffer?.tab === tab) this.loginOffer = null;
    if (this.mailCodeAt?.tab === tab) this.mailCodeAt = null;
    if (this.savePromptAt?.tab === tab) this.savePromptAt = null;
    if (this.activeId === tab.id) {
      const next = this.tabs.find((t) => t.id === tab.openerId) ?? this.tabs[Math.min(i, this.tabs.length - 1)];
      this.activeId = null;
      if (next) this.activateTab(next.id, true);
    }
    this.emit();
  }

  // ---- 枠・見える／隠す・移動 ----

  /** 枠の位置と大きさ（窓の中の px = DIP。renderer が測った CSS px に echo の画面の拡大率を掛けたもの） */
  setBounds(rect: { x: number; y: number; width: number; height: number }): void {
    this.bounds = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(0, Math.round(rect.width)), height: Math.max(0, Math.round(rect.height)) };
    // 枠を畳んだ（大きさ 0）ときも、タブは大きさを保つ（隠れたまま AI が操作できるように）
    if (this.bounds.width > 0 && this.bounds.height > 0) {
      for (const t of this.tabs) if (!this.offscreen.has(t)) t.view.setBounds(this.bounds);
    }
    this.showActive();
  }

  /**
   * 裏で操作している間、窓の外に出して「見えている」ことにしているタブ。Chromium は隠したタブへのマウスの入力を捨てるので
   * （CDP の Input.dispatchMouseEvent も届かない）、操作の間だけ見せる。窓の外なので人には見えない
   */
  private offscreen = new Map<Tab, number>();

  private offscreenBounds(): { x: number; y: number; width: number; height: number } {
    const b = this.bounds.width > 0 && this.bounds.height > 0 ? this.bounds : FALLBACK_BOUNDS;
    return { ...b, x: -b.width - 10_000 };
  }

  /** 見えていないタブを、run の間だけ窓の外で見せる（重なって呼ばれたら最後が終わってから戻す） */
  private async whileOffscreen<T>(tab: Tab, run: () => Promise<T>): Promise<T> {
    const count = this.offscreen.get(tab) ?? 0;
    this.offscreen.set(tab, count + 1);
    if (count === 0) this.showActive();
    try {
      // 見せてから描かれるのを待つ（描かれる前の入力も捨てられる）。描かれなくても今までどおり試す
      const r = await whileDrawn(tab.view.webContents, run);
      return r.drawn ? r.value : await run();
    } finally {
      const left = (this.offscreen.get(tab) ?? 1) - 1;
      if (left > 0) this.offscreen.set(tab, left);
      else {
        this.offscreen.delete(tab);
        if (!tab.view.webContents.isDestroyed()) {
          tab.view.setBounds(this.bounds.width > 0 && this.bounds.height > 0 ? this.bounds : FALLBACK_BOUNDS);
          this.showActive();
        }
      }
    }
  }

  /** 見せる／隠す（時点の写しを renderer が出す間は隠す）。見えるのは選んでいるタブだけ */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.showActive();
  }

  /** 見えているタブだけ出す。スマホのパスキーの QR を出している間は、枠に QR を描くので全部隠す */
  private showActive(): void {
    const active = this.humanGone ? null : this.active;
    // パスキーの QR・パスワードの保存を聞くモーダルを出している間は、ページを隠して写しの上に重ねる（ページは DOM より上に描かれる）
    // 開けなかったページは真っ白なので隠し、枠に理由を出す
    const modal = Boolean(this.prompt) || (this.savePromptAt !== null && this.savePromptAt.tab === active) || (active !== null && this.loadErrorOf(active) !== null);
    // 未通知・畳まれた枠では、裏の操作用の大きさを保って隠す（代わりの枠で echo 全体を覆わない）。
    const visible = this.visible && this.bounds.width > 0 && this.bounds.height > 0;
    for (const t of this.tabs) {
      const onScreen = visible && !modal && t === active;
      // 裏で操作しているタブ: 人の前に出ていなければ窓の外で見せたまま、出たらふつうの場所へ
      if (this.offscreen.has(t)) t.view.setBounds(onScreen ? (this.bounds.width > 0 && this.bounds.height > 0 ? this.bounds : FALLBACK_BOUNDS) : this.offscreenBounds());
      t.view.setVisible(onScreen || this.offscreen.has(t));
    }
    // 人の前に出た AI のタブは、AI が終わってもふつうのタブとして残す
    if (visible && !modal && active?.ai) active.ai.seen = true;
    if (visible && !modal && active?.autoReview) active.autoReview.seen = true;
    const shown = visible && !modal ? active : null;
    if (shown !== this.shown) {
      if (this.shown) this.shown.usedAt = Date.now();
      this.shown = shown;
    }
    this.cursor.show(shown ? { tabId: shown.id, bounds: this.bounds } : null);
  }

  /**
   * 誰も使っていないタブ。AI・CLI が立てたタブ（左の欄で AI・CLI のグループに入っているもの）は aiBefore より前から、
   * ほか（人のタブ・テストの実行が残したタブ）は before より前から。
   * AI が使っている間・人の前に出ている間・お気に入りの常駐タブ・人が開いた PR の確認のタブと、人が最後に使った 1 枚は入れない（idleTabIds）
   */
  idleTabs(before: number, aiBefore: number): string[] {
    const views = this.tabs.map((t): IdleTabView => ({
      id: t.id,
      usedAt: t.usedAt,
      shown: t === this.shown,
      // 人が開いた確認のタブは残す。自動の確認が開いたタブは MR の数だけ増えるので、終わったらふつうのタブと同じに扱う
      pinned: Boolean(t.ai || t.favorite || (t.autoReview ? t.autoReview.working : t.review)),
      by: t.keptByRun ? 'run' : t.aiGroup ? 'ai' : 'human',
    }));
    return idleTabIds(views, before, aiBefore);
  }

  navigate(action: 'back' | 'forward' | 'reload' | 'stop', tab: Tab | null = this.active): void {
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return;
    if (action === 'back' && wc.navigationHistory.canGoBack()) {
      tab.pendingHow = 'back';
      wc.navigationHistory.goBack();
    } else if (action === 'forward' && wc.navigationHistory.canGoForward()) {
      tab.pendingHow = 'forward';
      wc.navigationHistory.goForward();
    } else if (action === 'reload') {
      tab.pendingHow = 'reload';
      wc.reload();
    } else if (action === 'stop') wc.stop();
  }

  /** 人が URL 欄に打って移った（このあとログイン画面へ戻されても、echo のログインが弾かれたとは数えない） */
  noteHumanNavigation(): void {
    this.humanAt = Date.now();
  }

  /** URL 欄から。スキームが無ければ補い、/ で始まれば対象の URL の中、URL に見えなければ検索 */
  async go(input: string, how: 'typed' | 'open' = 'typed', tab: Tab | null = this.active): Promise<void> {
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return;
    const url = resolveInput(input, this.args?.baseUrl ?? '');
    if (!url) return;
    const site = blockedSite(url);
    if (site) {
      this.showBlocked(tab, site);
      return;
    }
    tab.pendingHow = how;
    // 人だけが操作する画面（Google の同意と選択）の URL なら、読み込みを始める前からこのタブを守る
    noteNavigation(tab.id, url);
    try {
      await tab.ready;
      const loading = wc.loadURL(url);
      // 通信の一覧・細工の CDP は読み込みを始めてから付ける（一度も読み込んでいない view に命令を送ると返事が来ない）
      void this.ensureNet(tab);
      await loading;
    } catch (e) {
      // did-fail-load でも知らせるので、ここでは静かに
      void e;
    }
  }

  /** そのタブだけを移す（見えているタブ・並べたもう片方は動かさない） */
  goTab(tabId: string, input: string): Promise<void> {
    return this.go(input, 'open', this.tabs.find((x) => x.id === tabId) ?? null);
  }

  /** 開かせないサイト（blocked-sites-list）の代わりに、止めた画面を出す。URL 欄には止めた元の URL が出る（shownUrl） */
  private showBlocked(tab: Tab, site: BlockedSite): void {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return;
    this.deps.log(t('開かせないサイトなので止めました: {host}', { host: site.host }));
    tab.pendingHow = null;
    void tab.ready.then(() => wc.loadURL(blockedPageUrl(site, app.getVersion()))).catch(() => undefined);
  }

  /** 拡大・縮小（0 = 元の大きさ）。同じ origin のタブには Chromium が同じ倍率を当てる */
  zoom(dir: 1 | -1 | 0, tab: Tab | null = this.active): void {
    const wc = tab?.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    wc.setZoomFactor(dir === 0 ? 1 : nextZoom(wc.getZoomFactor(), dir));
    this.emit();
  }

  /** ページ内を検索する。next = 同じ言葉で次（forward=false で前）へ */
  find(text: string, opts: { forward?: boolean; next?: boolean } = {}): void {
    const tab = this.active;
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return;
    if (!text) {
      this.stopFind();
      return;
    }
    wc.findInPage(text, { forward: opts.forward !== false, findNext: !opts.next });
  }

  stopFind(focusPage = false): void {
    for (const t of this.tabs) {
      if (!t.find || t.view.webContents.isDestroyed()) continue;
      t.view.webContents.stopFindInPage('keepSelection');
      t.find = null;
    }
    const wc = this.active?.view.webContents;
    if (focusPage && wc && !wc.isDestroyed()) wc.focus();
    this.emit();
  }

  /** キャッシュを使わずに読み直す（⌘⇧R） */
  reloadHard(): void {
    const tab = this.active;
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return;
    tab.pendingHow = 'reload';
    wc.reloadIgnoringCache();
  }

  /**
   * 見えているページのサイトの Cookie・保存データ（localStorage・IndexedDB・Service Worker 等）とキャッシュを消して、キャッシュを使わずに読み直す（更新ボタンの右クリック #1246）。
   * Cookie はこのホストに送られる分（親ドメインの分も）、保存データはこの origin の分だけ。HTTP のキャッシュは分けて消せないのでこのブラウザの分を全部。
   * 保存してあるログインの扱いは、サイトでログアウトしたときと同じ（書き戻しの守りがそのまま効く）
   */
  async clearSiteAndReload(): Promise<void> {
    const tab = this.active;
    const wc = tab?.view.webContents;
    const ses = this.ses;
    if (!tab || !wc || wc.isDestroyed() || !ses) return;
    const url = wc.getURL();
    if (!/^https?:/.test(url)) return;
    const { origin, hostname } = new URL(url);
    const host = hostname.toLowerCase();
    try {
      for (const c of await ses.cookies.get({})) {
        const domain = (c.domain ?? '').replace(/^\./, '').toLowerCase();
        if (!cookieSentTo(domain, Boolean(c.hostOnly), host)) continue;
        await ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${domain}${c.path || '/'}`, c.name);
      }
      await ses.clearStorageData({ origin, storages: ['localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'filesystem', 'shadercache'] });
      await ses.clearCache();
    } catch (e) {
      throw new Error(t('このサイトのデータを消せませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
    if (wc.isDestroyed()) return;
    tab.pendingHow = 'reload';
    wc.reloadIgnoringCache();
  }

  print(): void {
    const wc = this.active?.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    wc.print({}, (ok, why) => {
      if (!ok && why !== 'cancelled') this.deps.log(t('印刷できませんでした: {error}', { error: why }));
    });
  }

  /** ページに焦点を移す（検索欄を閉じたあとなど） */
  focusPage(): void {
    const wc = this.active?.view.webContents;
    if (wc && !wc.isDestroyed()) wc.focus();
  }

  /** 開いたときの引数（閉じたタブを開き直すのに使う） */
  get openArgs(): BrowserOpenArgs | null {
    return this.args;
  }

  /** 人に見えているページの枠（CSS px）。見えていなければ null（Issue の写しで、窓の写しにページを重ねる場所） */
  shownBounds(): { x: number; y: number; width: number; height: number } | null {
    return this.shown && this.bounds.width > 0 && this.bounds.height > 0 ? { ...this.bounds } : null;
  }

  /** 見えているタブのページ（右の欄の開発者ツールが調べる先） */
  pageContents(): WebContents | null {
    const wc = this.active?.view.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  /** 見えているタブを AI・テストの実行が動かしているか */
  drivenByAi(): boolean {
    return Boolean(this.active?.ai);
  }

  /** 開発者ツール: 右の欄「開発者ツール」に出す（at はページの「検証」で選ぶ要素の場所） */
  openDevTools(at?: { x: number; y: number }): void {
    if (this.pageContents()) this.deps.onDevTools?.(this, at);
  }

  /**
   * いまの画面の写し（JPEG の data URL）。会話に添える・報告に使う。tabId を指せばそのタブ（見えていなくてもよい）。
   * 隠れたタブも capturePage で撮れるが、すぐ撮ると 1 つ前の描画が返る（Electron 44 で確かめた）。一度撮って描かせてから撮り直す
   */
  async screenshot(tabId?: string): Promise<string | null> {
    const tab = this.tabById(tabId);
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return null;
    if (!this.visible || tab !== this.active) {
      await wc.capturePage(undefined, { stayHidden: true });
      await new Promise((r) => setTimeout(r, HIDDEN_SHOT_SETTLE_MS));
      if (wc.isDestroyed()) return null;
    }
    const capture = () => wc.capturePage(undefined, { stayHidden: true });
    let img: NativeImage;
    if (!this.visible || tab !== this.active) img = await capture();
    else {
      // ウィンドウが隠れていると撮れない（UnknownVizError）。その間だけ描かせて撮り、だめなら理由を返す
      const r = await whileDrawn(wc, async (woke) => {
        if (woke) {
          await capture().catch(() => null);
          await new Promise((r) => setTimeout(r, HIDDEN_SHOT_SETTLE_MS));
          if (wc.isDestroyed()) return null;
        }
        return capture().catch(() => null);
      });
      if (!r.drawn || !r.value || r.value.isEmpty()) throw new Error(HIDDEN_WINDOW_REASON());
      img = r.value;
    }
    // 認証アプリの QR（鍵そのもの）が写っていたら渡さない（AI にも会話にも）
    if (await this.secretShown(wc, img, true)) throw new Error(t('画面に認証アプリの鍵が出ているので、写しを渡しません'));
    return `data:image/jpeg;base64,${img.toJPEG(80).toString('base64')}`;
  }

  // ---- ログイン待ち ----

  /** 見えているタブがログイン画面か（読み込み中・分からないときは違うとみなす） */
  async showsLogin(): Promise<boolean> {
    const wc = this.active?.view.webContents;
    if (!this.args || !wc || wc.isDestroyed() || wc.isLoading()) return false;
    return (await this.onLoginScreen(wc, this.args.baseUrl)) === true;
  }

  /**
   * 人がこのブラウザでログインするのを待つ。ログイン画面（URL の語・パスワード欄）でなくなり、
   * 対象宛ての Cookie が付いた時点で保存して saved=true。閉じた・やめたら saved=false。
   * 開いた時点で既にログイン済みなら、すぐ saved=true で戻る。
   */
  waitForLogin(): Promise<{ saved: boolean }> {
    if (this.loginWait) return this.loginWait.promise;
    if (this.tabs.length === 0) return Promise.resolve({ saved: false });
    let resolve!: (r: { saved: boolean }) => void;
    const promise = new Promise<{ saved: boolean }>((r) => (resolve = r));
    this.loginWait = { promise, resolve, loginUrl: null };
    this.scheduleWriteBack();
    // 頼まれたログインは、さっき試したばかりでも保存したログインをもう一度入れる（いまの画面がログイン画面なら）
    this.autoTriedAt = 0;
    this.autoBounces = 0;
    this.handedBounces = 0;
    void this.maybeAutoLogin();
    return promise;
  }

  /** 人が「ログインできた」を押した（見立てが外れたときの逃げ道）。いまの状態をそのまま保存して saved */
  async markLoginDone(): Promise<void> {
    const file = this.args && statePath(this.args);
    const save = () => this.markLoginDoneNow();
    return this.args?.common && file ? withSessionState(file, save) : save();
  }

  private async markLoginDoneNow(): Promise<void> {
    if (this.cookieSyncFailed) throw new Error(t('共通のセッションのログイン状態を反映できませんでした。ブラウザを閉じて開き直してください'));
    const w = this.loginWait;
    const args = this.args;
    if (!w || !args) return;
    // 人がログインできたと言った: コードの入力待ちも終わり
    this.clearHanded();
    const st = await this.exportState();
    if (st && !args.fresh) {
      writeStorageState(args.storagePath, st);
      this.storage = st;
      writeLoginMeta(args.storagePath, { ...(w.loginUrl ? { loginUrl: w.loginUrl } : {}), savedAt: new Date().toISOString() });
    }
    this.loginWait = null;
    w.resolve({ saved: Boolean(st) });
  }

  /**
   * CLI のログイン待ち（gnosis-echo login）: そのタブがログイン済みに見えるか。人がどのタブを見ていても、頼んだタブで見る。
   * ほかのサイト（ID プロバイダーなど）にいる間は、途中の画面なので待つ
   */
  async tabLoginLook(tabId: string): Promise<TabLoginSave> {
    const args = this.args;
    const tab = this.tabs.find((x) => x.id === tabId);
    const wc = tab?.view.webContents;
    if (!args || args.fresh || args.common || !wc || wc.isDestroyed()) return 'gone';
    const url = wc.getURL();
    if (wc.isLoading() || !onTargetSite(url, args.baseUrl) || outsideTryLogin(url) || this.handed()) return 'waiting';
    const onLogin = await collectBefore(Date.now() + EXPORT_STATE_MS, () => this.onLoginScreen(wc, args.baseUrl)).catch(() => null);
    if (onLogin === null) return 'waiting';
    if (onLogin) {
      this.tabLoginUrl = url;
      return 'login-screen';
    }
    return 'saved';
  }

  /** そのタブのログイン状態をアカウントの保存ファイルへ書く。sure（人が「ログインできた」と言った）なら見立てによらず保存する */
  async tabLoginSave(tabId: string, how: TabLoginHow): Promise<TabLoginSave> {
    const args = this.args;
    const wc = this.tabs.find((x) => x.id === tabId)?.view.webContents;
    if (!args || args.fresh || args.common || !wc || wc.isDestroyed()) return 'gone';
    if (how !== 'sure') {
      const seen = await this.tabLoginLook(tabId);
      if (seen !== 'saved') return seen;
    }
    return withSessionState(args.storagePath, async () => {
      const own = await this.exportState(wc);
      if (!own || this.args !== args) return 'waiting';
      // 自分で決めるときは、対象宛てのログインの状態があるときだけ（ログインの要らないページを見ただけで保存しない）
      if (how === 'auto' && !hasAuthStateFor(own, args.baseUrl)) return 'waiting';
      const prev = readStorageState(args.storagePath);
      // 同じ保存ファイルを使う別のブランチのブラウザの分を消さない（writeBackNow と同じ重ね方）
      const next = prev ? mergeStorageState(this.ownBase ?? this.storage, own, prev) : own;
      writeStorageState(args.storagePath, next);
      this.storage = next;
      this.ownBase = own;
      writeLoginMeta(args.storagePath, { ...(this.tabLoginUrl ? { loginUrl: this.tabLoginUrl } : {}), savedAt: new Date().toISOString() });
      return 'saved';
    });
  }
  /** CLI のログイン待ちで見たログイン画面 */
  private tabLoginUrl: string | null = null;

  /** 人が「やめる」を押した。ブラウザは開いたまま */
  cancelLogin(): void {
    const w = this.loginWait;
    // やめた: コードの入力待ちもやめる（残すと自動ログインが止まったままになる）
    this.clearHanded();
    if (!w) return;
    this.loginWait = null;
    w.resolve({ saved: false });
  }

  // ---- 履歴 ----

  history(day?: string): HistoryEntry[] {
    // テスト先を開いていない共通のセッションには履歴が無い
    if (!this.args?.projectRoot) return [];
    return readHistory(this.args.projectRoot, day);
  }

  /** 区切り（人が付ける見出し） */
  mark(title: string): HistoryEntry | null {
    if (!this.args || this.args.common) return null;
    this.flushHeld();
    const entry: HistoryEntry = { id: newHistoryId(), t: new Date().toISOString(), account: this.args.account, device: this.args.device, kind: 'mark', title };
    appendHistory(this.args.projectRoot, entry);
    this.deps.emitHistory(entry);
    return entry;
  }

  // ---- アクセシビリティの簡易監査 ----

  async audit(): Promise<AuditResult | null> {
    const wc = this.active?.view.webContents;
    if (!wc || wc.isDestroyed()) return null;
    try {
      const r = (await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: 'window.__echoAudit ? window.__echoAudit() : null' }])) as AuditResult | null;
      return r && Array.isArray(r.findings) ? r : null;
    } catch {
      return null;
    }
  }

  /** 指し方（target）の要素をページの中で光らせる */
  async flashTarget(target: Record<string, unknown>): Promise<boolean> {
    const wc = this.active?.view.webContents;
    if (!wc || wc.isDestroyed()) return false;
    try {
      return Boolean(await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: `window.__echoFlashTarget && window.__echoFlashTarget(${JSON.stringify(target)})` }]));
    } catch {
      return false;
    }
  }

  // ---- Cookie / ストレージ（見る・書き換える） ----

  /** いまのページから見える Cookie と、その origin の localStorage / sessionStorage */
  async storageView(): Promise<StorageView | null> {
    const ses = this.ses;
    const wc = this.active?.view.webContents;
    if (!ses || !wc || wc.isDestroyed()) return null;
    const url = wc.getURL();
    if (!/^https?:/.test(url)) return { url, origin: '', cookies: [], localStorage: [], sessionStorage: [], passkeys: [] };
    const origin = new URL(url).origin;
    const cookies = (await ses.cookies.get({ url })).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain ?? '',
      path: c.path ?? '/',
      expires: c.expirationDate ?? 0,
      httpOnly: Boolean(c.httpOnly),
      secure: Boolean(c.secure),
      sameSite: c.sameSite,
    }));
    const read = async (kind: 'localStorage' | 'sessionStorage') => {
      try {
        const r = (await wc.executeJavaScript(
          `(() => { const s = window.${kind}; const o = []; for (let i = 0; i < s.length; i++) { const k = s.key(i); o.push({ name: k, value: s.getItem(k) }); } return o; })()`,
          true,
        )) as Array<{ name: string; value: string }>;
        return Array.isArray(r) ? r : [];
      } catch {
        return [];
      }
    };
    const passkeys = passkeysForHost(this.passkeys, new URL(url).hostname).map((p) => ({ id: p.credentialId, rpId: p.rpId ?? '', userName: p.userName || p.userDisplayName || '' }));
    return { url, origin, cookies, localStorage: await read('localStorage'), sessionStorage: await read('sessionStorage'), passkeys };
  }

  /** Cookie を置く（同じ名前・ドメイン・パスなら上書き）。value が null なら消す。変更は保存ファイルにも書き戻る */
  async setCookie(input: { name: string; value: string | null; domain?: string; path?: string; expires?: number; httpOnly?: boolean; secure?: boolean }): Promise<void> {
    const ses = this.ses;
    const wc = this.active?.view.webContents;
    if (!ses || !wc || wc.isDestroyed()) return;
    const pageUrl = wc.getURL();
    if (!/^https?:/.test(pageUrl)) return;
    const u = new URL(pageUrl);
    const host = (input.domain ?? '').replace(/^\./, '') || u.hostname;
    const url = `${input.secure || u.protocol === 'https:' ? 'https' : 'http'}://${host}${input.path ?? '/'}`;
    if (input.value === null) {
      await ses.cookies.remove(url, input.name);
      return;
    }
    await ses.cookies.set({
      url,
      name: input.name,
      value: input.value,
      ...(input.domain ? { domain: input.domain } : {}),
      path: input.path ?? '/',
      httpOnly: Boolean(input.httpOnly),
      secure: Boolean(input.secure),
      ...(input.expires && input.expires > 0 ? { expirationDate: input.expires } : {}),
    });
  }

  /** localStorage / sessionStorage の 1 件を書く（value が null なら消す）。localStorage は保存ファイルにも書き戻る */
  async setStorage(kind: 'localStorage' | 'sessionStorage', name: string, value: string | null): Promise<void> {
    const wc = this.active?.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    const code = value === null
      ? `window.${kind}.removeItem(${JSON.stringify(name)})`
      : `window.${kind}.setItem(${JSON.stringify(name)}, ${JSON.stringify(value)})`;
    await wc.executeJavaScript(code, true);
    if (kind === 'localStorage') this.scheduleWriteBack();
  }

  // ---- パスキー ----

  /**
   * タブに仮想の認証器を付け、保存してあるパスキーを入れる。認証器は普段は「押されない」（頼みは返らずに待つ）。
   * 人の確認（beginPasskey）が済んだ間だけ押された状態にするので、ページが preload の包みを迂回しても勝手には署名しない。
   * 作られた・使われた鍵は CDP のイベントで受けて保存し、ほかのタブの認証器にも写す
   */
  private async attachAuthenticator(tab: Tab): Promise<void> {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return;
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    const dbg = wc.debugger;
    dbg.on('message', (_e, method, params) => this.onWebAuthn(tab, method, params));
    await dbg.sendCommand('WebAuthn.enable', { enableUI: false });
    const r = (await dbg.sendCommand('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: false },
    })) as { authenticatorId: string };
    tab.authenticatorId = r.authenticatorId;
    for (const p of this.passkeys) await this.putCredential(tab, p);
  }

  private async putCredential(tab: Tab, p: Passkey): Promise<void> {
    const wc = tab.view.webContents;
    if (!tab.authenticatorId || wc.isDestroyed()) return;
    // 同じ id は置き換え（署名の回数を揃える）
    await wc.debugger.sendCommand('WebAuthn.removeCredential', { authenticatorId: tab.authenticatorId, credentialId: p.credentialId }).catch(() => undefined);
    await wc.debugger.sendCommand('WebAuthn.addCredential', { authenticatorId: tab.authenticatorId, credential: p }).catch((e: unknown) => {
      this.deps.log(t('パスキーを入れられませんでした（{rpId}）: {error}', { rpId: p.rpId ?? '', error: e instanceof Error ? e.message : String(e) }));
    });
  }

  /**
   * credentialDeleted は受けない: ほかのタブへ写すときの removeCredential でも出て、区別できない。
   * 写したときの credentialAdded も来るので、中身が変わったときだけ保存・写す（タブの間で往復しない）
   */
  private onWebAuthn(tab: Tab, method: string, params: unknown): void {
    const p = params as { authenticatorId?: string; credential?: Passkey };
    if (!tab.authenticatorId || p.authenticatorId !== tab.authenticatorId) return;
    if (!['WebAuthn.credentialAdded', 'WebAuthn.credentialAsserted', 'WebAuthn.credentialUpdated'].includes(method) || !p.credential) return;
    // 確認 1 回で署名 1 回
    if (method !== 'WebAuthn.credentialUpdated') this.endPresence(tab);
    const cred = p.credential;
    if (this.passkeysRemoved.has(cred.credentialId)) return;
    const prev = this.passkeys.find((x) => x.credentialId === cred.credentialId);
    if (prev && prev.signCount >= cred.signCount && prev.privateKey === cred.privateKey && (cred.userName ?? prev.userName) === prev.userName) return;
    this.passkeys = mergePasskeys(this.passkeys, [cred]);
    this.persistPasskeys();
    const merged = this.passkeys.find((x) => x.credentialId === cred.credentialId);
    if (merged) for (const t of this.tabs) if (t !== tab) void this.putCredential(t, merged);
  }

  /**
   * ほかの端末から届いたパスキー（保存のファイルに当て終わったもの）を、開いているタブにも入れる。
   * removed = ほかの端末で消された鍵。手元のメモリとタブからも消す（残すと次に保存するときに生き返る）
   */
  async syncPasskeys(removed: string[]): Promise<void> {
    const args = this.args;
    const from = args && statePath(args);
    if (!from || this.passkeysLocked) return;
    const saved = readPasskeys(passkeysPath(from), passkeyCodec());
    if (saved === null) return;
    const before = new Map(this.passkeys.map((p) => [p.credentialId, p]));
    // タブから消しきれなくても、その鍵が使われた知らせで保存に戻さない
    for (const id of removed) this.passkeysRemoved.add(id);
    this.passkeys = mergePasskeys(saved, this.passkeys.filter((p) => !removed.includes(p.credentialId)));
    const changed = this.passkeys.filter((p) => {
      const b = before.get(p.credentialId);
      return !b || b.signCount !== p.signCount || b.privateKey !== p.privateKey;
    });
    for (const tab of this.tabs) {
      const wc = tab.view.webContents;
      if (!tab.authenticatorId || wc.isDestroyed()) continue;
      for (const id of removed) {
        if (before.has(id)) await wc.debugger.sendCommand('WebAuthn.removeCredential', { authenticatorId: tab.authenticatorId, credentialId: id }).catch(() => undefined);
      }
      for (const p of changed) await this.putCredential(tab, p);
    }
    // 手元にだけあった鍵（保存の前に作られたもの）も保存に戻す
    if (this.passkeys.length !== saved.length) this.persistPasskeys();
  }

  /** 保存に書く。同じアカウントをほかのペインでも開いていることがあるので、ファイルの方と合わせてから */
  private persistPasskeys(drop?: string): void {
    const args = this.args;
    if (!args) return;
    const from = statePath(args);
    if (!from) return;
    const file = passkeysPath(from);
    const codec = passkeyCodec();
    try {
      const saved = this.passkeysLocked ? null : readPasskeys(file, codec);
      if (saved === null) {
        this.passkeysLocked = true;
        this.deps.log(t('保存してあるパスキーを開けないので、パスキーを保存しませんでした'));
        return;
      }
      this.passkeys = mergePasskeys(saved.filter((p) => p.credentialId !== drop), this.passkeys);
      writePasskeys(file, this.passkeys, codec);
    } catch (e) {
      this.deps.log(t('パスキーを保存できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /**
   * ページがパスキーを作る・使う（preload の passkey-script から）。
   * - 使う: echo にそのサイトの鍵があれば、人に確認（Touch ID / Mac のパスワード）してからそのタブの認証器を押された状態にし、
   *   渡す鍵の id を返す（allowCredentials が空の頼みに補う。Electron には鍵を選ぶ画面が無く、空のままだと断られる）。
   *   無ければスマホ（QR）で
   * - 作る: スマホ（QR）で。QR の画面の「この PC に作る」なら echo の鍵（確認してから）
   * rpId は送り主のページのホストで確かめ、origin も送り主のページから決める（ページが言うものを使わない）
   */
  async beginPasskey(sender: WebContents, kind: 'create' | 'get' | 'offer', rpId: string, allow: string[], options: unknown): Promise<PasskeyBeginResult> {
    const refuse = (message: string): PasskeyBeginResult => ({ mode: 'error', error: 'NotAllowedError', message });
    const tab = this.tabOf(sender);
    if (!tab || sender.isDestroyed()) return refuse(t('ページが見つかりません'));
    let page: URL;
    try {
      page = new URL(sender.getURL());
    } catch {
      return refuse(t('ページの URL が読めません'));
    }
    if (!rpIdAllowed(rpId, page.hostname)) return { mode: 'error', error: 'SecurityError', message: t('このページの rpId ではありません') };
    if (kind === 'offer') return this.offerPasskey(tab, rpId, page.hostname, allow);
    if (this.prompt) return refuse(t('ほかのパスキーの頼みを待っています'));
    if (kind === 'get') {
      let ids = passkeyIdsFor(this.passkeys, rpId, page.hostname);
      if (allow.length > 0) ids = ids.filter((id) => allow.includes(id));
      if (ids.length > 0) return this.useEchoPasskey(tab, 'get', rpId, ids);
    }
    return this.usePhonePasskey(tab, kind, rpId, page.origin, options);
  }

  /**
   * 入力欄の候補にパスキーを頼まれた（conditional）。Electron に候補の画面は無いので、選ばれるまで待たせる。
   * echo にそのサイトの鍵があれば、保存したログインとして扱う（テスト先は自動ログイン、共通のセッションは「ログインする」）。
   * 鍵が無ければ黙って待たせたまま（ブラウザが候補を出さないのと同じ。ページが取り消すか移るまで）
   */
  private offerPasskey(tab: Tab, rpId: string, host: string, allow: string[]): Promise<PasskeyBeginResult> {
    this.dropPasskeyOffer(tab);
    let ids = passkeyIdsFor(this.passkeys, rpId, host);
    if (allow.length > 0) ids = ids.filter((id) => allow.includes(id));
    return new Promise((resolve) => {
      tab.passkeyOffer = { rpId, ids, resolve };
      if (ids.length > 0 && tab === this.active) void this.maybeAutoLogin();
    });
  }

  /** パスキーの頼みを取り下げる（ページが取り消した・移った・閉じた）。待たせていたページには断りを返す */
  private dropPasskeyOffer(tab: Tab): void {
    const offer = tab.passkeyOffer;
    if (!offer) return;
    tab.passkeyOffer = null;
    // 確認の途中・確認の後に取り消された: 認証器を押された状態にしない・戻す（取り消した頼みへの確認をほかの頼みに使わせない）
    if (offer.answering) this.endPresence(tab);
    offer.resolve({ mode: 'error', error: 'AbortError', message: t('パスキーの頼みは取り消されました') });
  }

  /** そのタブで、echo の鍵で返せるパスキーの頼みがあるか */
  private passkeyOffered(tab: Tab | null | undefined): boolean {
    return Boolean(tab?.passkeyOffer && tab.passkeyOffer.ids.length > 0);
  }

  /** 頼まれていたパスキーを echo の鍵で返す（人の確認つき）。確認できて返したら true */
  private async answerPasskeyOffer(tab: Tab): Promise<boolean> {
    const offer = tab.passkeyOffer;
    if (!offer || offer.ids.length === 0 || offer.answering) return false;
    // 確認が済むまで頼みを残す（その間にページが取り消した・移ったら dropPasskeyOffer が見つけて断る）
    offer.answering = true;
    const r = await this.useEchoPasskey(tab, 'get', offer.rpId, offer.ids, () => tab.passkeyOffer === offer);
    if (tab.passkeyOffer !== offer) return false;
    tab.passkeyOffer = null;
    offer.resolve(r);
    return r.mode === 'echo';
  }

  /** echo の鍵で: 人に確認してから、そのタブの認証器を押された状態にする（ページの包みが本物の create / get を呼ぶ） */
  private async useEchoPasskey(tab: Tab, kind: 'create' | 'get', rpId: string, ids: string[], still: () => boolean = () => true): Promise<PasskeyBeginResult> {
    const wc = tab.view.webContents;
    if (!tab.authenticatorId || wc.isDestroyed()) return { mode: 'error', error: 'NotAllowedError', message: t('パスキーの認証器がありません') };
    const ok = await confirmPasskey(kind === 'create' ? t('{rpId} に echo のパスキーを登録', { rpId }) : t('{rpId} に echo のパスキーでログイン', { rpId }));
    if (!ok || wc.isDestroyed()) return { mode: 'error', error: 'NotAllowedError', message: t('確認できませんでした') };
    // 確認を待つ間に頼みが取り消された・ページが移った: 押された状態にしない
    if (!still()) return { mode: 'error', error: 'AbortError', message: t('パスキーの頼みは取り消されました') };
    this.endPresence(tab);
    // 戻す印は押された状態にする前に置く（有効にしている間に取り消されても endPresence が戻せるように）
    tab.presence = setTimeout(() => this.endPresence(tab), PASSKEY_PRESENCE_MS);
    await wc.debugger.sendCommand('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: tab.authenticatorId, enabled: true });
    // 有効にし終えたあとにも見る: 待つ間に取り消された・戻されたら、確実に戻す
    if (!still() || !tab.presence) {
      tab.presence ??= setTimeout(() => undefined, 0);
      this.endPresence(tab);
      return { mode: 'error', error: 'AbortError', message: t('パスキーの頼みは取り消されました') };
    }
    return { mode: 'echo', ids };
  }

  /** スマホで: 枠に QR を出し、スマホが読んだら中継でつないで頼む。返事はブラウザが返す形（JSON）にしてページへ */
  private async usePhonePasskey(tab: Tab, kind: 'create' | 'get', rpId: string, origin: string, options: unknown): Promise<PasskeyBeginResult> {
    const o = (options ?? {}) as Partial<CreateOptionsJSON & GetOptionsJSON>;
    if (typeof o.challenge !== 'string' || (kind === 'create' && (!o.rp || !o.user || !Array.isArray(o.pubKeyCredParams)))) {
      return { mode: 'error', error: 'NotSupportedError', message: t('パスキーの頼みが読めません') };
    }
    const cdj = clientDataJson(kind, o.challenge, origin);
    const hash = crypto.createHash('sha256').update(cdj).digest();
    const request = kind === 'create' ? ctapMakeCredential(o as CreateOptionsJSON, rpId, hash) : ctapGetAssertion(o as GetOptionsJSON, rpId, hash);
    const abort = new AbortController();
    let chooseEcho = false;
    const backdrop = await this.backdropOf(tab);
    const prompt = {
      tab,
      state: { kind, rpId, step: 'scan' as HybridStep, qr: '', canUseEcho: kind === 'create' && Boolean(tab.authenticatorId), ...(backdrop ? { backdrop } : {}) },
      abort,
      useEcho: () => {
        chooseEcho = true;
        abort.abort();
      },
      byUser: false,
    };
    this.prompt = prompt;
    const finish = () => {
      if (this.prompt !== prompt) return;
      this.prompt = null;
      this.showActive();
      this.emit();
    };
    this.showActive();
    this.emit();
    try {
      const payload = await runHybrid(
        kind,
        request,
        (step, qr) => {
          if (this.prompt !== prompt) return;
          prompt.state = { ...prompt.state, step, qr };
          this.emit();
        },
        abort.signal,
      );
      const ctx = { clientDataJSON: cdj, rpId };
      const credential = kind === 'create' ? registrationFromCtap(payload, { ...ctx, options: o as CreateOptionsJSON }) : assertionFromCtap(payload, { ...ctx, options: o as GetOptionsJSON });
      return { mode: 'phone', credential };
    } catch (e) {
      finish();
      if (chooseEcho) return this.useEchoPasskey(tab, 'create', rpId, []);
      const err = e instanceof PasskeyRequestError ? e : new PasskeyRequestError('NotAllowedError', e instanceof Error ? e.message : String(e));
      if (err.domName !== 'AbortError') this.deps.log(t('スマホのパスキーを使えませんでした: {error}', { error: err.message }));
      // 人が「やめる」を押した = ブラウザの画面で断ったのと同じ（AbortError はページ自身が取り消したときだけ）
      return { mode: 'error', error: err.domName === 'AbortError' && prompt.byUser ? 'NotAllowedError' : err.domName, message: err.message };
    } finally {
      finish();
    }
  }

  /**
   * QR のモーダルの下に敷くページの写し（隠す前に撮る）。小さくして JPEG に。撮れない・認証アプリの鍵が写っているときは無し（無地の上に出す）
   */
  private async backdropOf(tab: Tab): Promise<string | undefined> {
    const wc = tab.view.webContents;
    if (wc.isDestroyed() || tab !== this.active) return undefined;
    try {
      const img = await wc.capturePage();
      if (img.isEmpty() || (await this.secretShown(wc, img))) return undefined;
      const small = img.getSize().width > SHOT_WIDTH ? img.resize({ width: SHOT_WIDTH }) : img;
      return `data:image/jpeg;base64,${small.toJPEG(60).toString('base64')}`;
    } catch {
      return undefined;
    }
  }

  /** QR の画面の「やめる」・ページが頼みを取り消した（AbortSignal）・タブやブラウザを閉じた */
  cancelPasskey(sender?: WebContents): void {
    const tab = sender ? this.tabOf(sender) : null;
    if (tab?.passkeyOffer) {
      this.dropPasskeyOffer(tab);
      if (tab === this.active) void this.maybeAutoLogin();
    }
    if (!this.prompt) return;
    if (sender && this.prompt.tab.view.webContents !== sender) return;
    this.prompt.byUser = !sender;
    this.prompt.abort.abort();
  }

  /** QR の画面の「この PC に作る」 */
  usePasskeyOnPc(): void {
    if (this.prompt?.state.canUseEcho) this.prompt.useEcho();
  }

  /** 頼みが終わった（成功・失敗とも）。認証器を押されない状態に戻す */
  endPasskey(sender: WebContents): void {
    const tab = this.tabOf(sender);
    if (tab) this.endPresence(tab);
  }

  private endPresence(tab: Tab): void {
    if (!tab.presence) return;
    clearTimeout(tab.presence);
    tab.presence = null;
    const wc = tab.view.webContents;
    if (!tab.authenticatorId || wc.isDestroyed()) return;
    void wc.debugger.sendCommand('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: tab.authenticatorId, enabled: false }).catch(() => undefined);
  }

  /** パスキーを消す（保存と全タブの認証器から） */
  async deletePasskey(id: string): Promise<void> {
    this.passkeys = this.passkeys.filter((p) => p.credentialId !== id);
    this.persistPasskeys(id);
    // 待たせているパスキーの頼みからも外す（消した鍵で「ログインする」を出さない。鍵が無くなればパスワードの案内に戻る）
    for (const t of this.tabs) if (t.passkeyOffer) t.passkeyOffer.ids = t.passkeyOffer.ids.filter((x) => x !== id);
    void this.maybeAutoLogin();
    for (const t of this.tabs) {
      const wc = t.view.webContents;
      if (!t.authenticatorId || wc.isDestroyed()) continue;
      await wc.debugger.sendCommand('WebAuthn.removeCredential', { authenticatorId: t.authenticatorId, credentialId: id }).catch(() => undefined);
    }
  }

  // ---- 条件のふり ----

  /** 位置・回線・時間帯・言語・時刻を替える（patch の undefined / 空は「戻す」）。全タブに当て、見えているタブは読み直す */
  async setConditions(patch: Partial<Conditions>): Promise<void> {
    const next: Conditions = { ...this.conditions };
    for (const k of Object.keys(patch) as Array<keyof Conditions>) {
      const v = patch[k];
      if (v === undefined || v === '' || v === 0 || v === null) delete next[k];
      else (next as Record<string, unknown>)[k] = v;
    }
    this.conditions = next;
    for (const tab of this.tabs) {
      try {
        await this.applyConditions(tab);
      } catch (e) {
        this.deps.log(t('条件のふりができませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
      }
    }
    // 回線だけなら読み直さない（操作の途中で遅くできるように。CDP の回線は次の要求から効く）
    const onlyNetwork = Object.keys(patch).every((k) => k === 'network');
    const active = this.active;
    if (!onlyNetwork && active && !active.view.webContents.isDestroyed()) {
      active.skipNav += 1;
      active.view.webContents.reload();
    }
    this.emit();
  }

  private async applyConditions(tab: Tab): Promise<void> {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return;
    const c = this.conditions;
    if (!hasConditions(c) && !tab.conditioned) return;
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    const dbg = wc.debugger;
    const geo = geoPreset(c.geo);
    if (geo) await dbg.sendCommand('Emulation.setGeolocationOverride', { latitude: geo.latitude, longitude: geo.longitude, accuracy: 10 });
    else await dbg.sendCommand('Emulation.clearGeolocationOverride');
    await dbg.sendCommand('Network.enable');
    await dbg.sendCommand('Network.emulateNetworkConditions', networkParams(c.network));
    await dbg.sendCommand('Emulation.setTimezoneOverride', { timezoneId: c.timezone ?? '' });
    await dbg.sendCommand('Emulation.setLocaleOverride', c.locale ? { locale: c.locale } : {});
    // 言語と端末は同じ命令で上書きされるため、変更・解除のどちらも一緒に送る。
    await this.overrideUserAgent(tab);
    await dbg.sendCommand('Page.enable');
    if (tab.clockScriptId) {
      await dbg.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: tab.clockScriptId }).catch(() => undefined);
      tab.clockScriptId = null;
    }
    if (c.clockShiftMs) {
      const r = (await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: clockShiftScript(c.clockShiftMs), runImmediately: true })) as { identifier: string };
      tab.clockScriptId = r.identifier;
    }
    tab.conditioned = hasConditions(c);
  }

  // ---- 通信の一覧と細工 ----

  /** 計測・広告の送信の扱い（無ければ止める） */
  private trackers(): TrackerSettings {
    return this.args?.trackers ?? { mode: 'block', hosts: [] };
  }

  /** ユーザー設定・プロジェクトの設定が変わった: 開いたままのブラウザにもその場で効かせる */
  updateTrackers(resolve: (args: BrowserOpenArgs) => TrackerSettings): void {
    if (this.args) this.args.trackers = resolve(this.args);
  }

  /** このセッションに当てる細工（echo 共通のセッションには当てない） */
  private netRules(): NetRule[] {
    const args = this.args;
    if (!args || args.common || !this.deps.net) return [];
    return this.deps.net.rules(args.projectRoot);
  }

  /** タブに CDP の Network（一覧）と Fetch（細工）を付ける。タブごとに 1 回 */
  private async ensureNet(tab: Tab): Promise<void> {
    const wc = tab.view.webContents;
    if (tab.net || wc.isDestroyed()) return;
    tab.net = true;
    this.startSpeed();
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      wc.debugger.on('message', (_e, method: string, params: Record<string, unknown>, sessionId?: string) => {
        // ページのファイル選択は持ち主のセッションの分だけ（Playwright のセッションの知らせは Playwright が受ける）
        if (method === 'Page.fileChooserOpened') {
          if (!sessionId) void this.onFileChooser(tab, params);
          return;
        }
        this.onCdp(tab, method, params);
      });
      await wc.debugger.sendCommand('Network.enable', { maxPostDataSize: NET_POST_MAX });
      // 一番上の枠を見分ける（受動の確認で iframe の通信を親の画面に付ける）。以後は Page.frameNavigated で追う
      await wc.debugger.sendCommand('Page.enable');
      await this.interceptFileChooser(tab);
      const tree = (await wc.debugger.sendCommand('Page.getFrameTree')) as { frameTree?: { frame?: { id?: string } } };
      tab.netFrameId ??= tree.frameTree?.frame?.id;
      if (this.conditions.network) {
        await wc.debugger.sendCommand('Network.emulateNetworkConditions', networkParams(this.conditions.network));
        tab.conditioned = true;
      }
      await this.applyFetch(tab);
    } catch (e) {
      this.deps.log(t('通信の一覧を取れませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /**
   * 人のタブでは、ページのファイル選択（<input type=file>）を echo が受け、files/ で開く OS の選択画面を出す（#1119）。
   * テスト・AI のタブと、echo が外から CDP で動かされているときは横取りしない（Playwright も同じ仕組みで受けるので、両方が受けると二重になる）
   */
  private async interceptFileChooser(tab: Tab): Promise<void> {
    const wc = tab.view.webContents;
    if (tab.ai || isDrivenFromOutside() || !tab.net || wc.isDestroyed() || !wc.debugger.isAttached()) return;
    try {
      await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
    } catch (e) {
      this.deps.log(t('ファイルの選択を files/ で開けるようにできませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /** ページがファイルを選ばせようとした: 欄の条件（複数・種類）を引き継いで files/ から選ばせ、選んだものをその欄に入れる。フォルダの欄はいつもの選択画面 */
  private async onFileChooser(tab: Tab, p: Record<string, unknown>): Promise<void> {
    const wc = tab.view.webContents;
    const backendNodeId = Number(p.backendNodeId);
    if (wc.isDestroyed() || !backendNodeId) return;
    let objectId: string | undefined;
    const onInput = async (functionDeclaration: string) =>
      objectId ? ((await wc.debugger.sendCommand('Runtime.callFunctionOn', { objectId, functionDeclaration, returnByValue: true })) as { result?: { value?: unknown } }).result?.value : undefined;
    try {
      objectId = ((await wc.debugger.sendCommand('DOM.resolveNode', { backendNodeId })) as { object: { objectId?: string } }).object.objectId;
      const read = (await onInput(CHOOSER_INPUT_JS)) as Partial<ChooserInput> | undefined;
      const input: ChooserInput = { multiple: read?.multiple ?? p.mode === 'selectMultiple', directory: Boolean(read?.directory), accept: String(read?.accept ?? '') };
      if (input.directory) {
        // フォルダの欄は CDP でフォルダを渡しても欄に入らない（アプリの中のタブで確かめた）。横取りを外して欄を押し直し、いつもの選択画面に任せる。
        // 横取りは、その選択画面が閉じる（欄に change か cancel が来る）まで外したまま（先に戻すと押し直しがまた echo に来る）
        await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false });
        try {
          await wc.debugger.sendCommand('Runtime.callFunctionOn', { objectId, functionDeclaration: CHOOSER_REOPEN_JS, userGesture: true, awaitPromise: true });
        } finally {
          if (!wc.isDestroyed()) await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => undefined);
        }
        return;
      }
      const root = this.args?.projectRoot;
      let defaultPath: string | undefined;
      if (root) {
        defaultPath = new Project(root).filesDir;
        fs.mkdirSync(defaultPath, { recursive: true });
      }
      const opts = { defaultPath, ...chooserDialog(input, { all: t('すべてのファイル'), accept: t('この欄で選べるファイル') }) };
      const win = this.deps.win();
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (wc.isDestroyed()) return;
      if (r.canceled || r.filePaths.length === 0) {
        await onInput(CHOOSER_CANCEL_JS);
        return;
      }
      await wc.debugger.sendCommand('DOM.setFileInputFiles', { files: r.filePaths, backendNodeId });
    } catch (e) {
      this.deps.log(t('選んだファイルをページに入れられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      if (objectId && !wc.isDestroyed()) void wc.debugger.sendCommand('Runtime.releaseObject', { objectId }).catch(() => undefined);
    }
  }

  /** on の細工のパターンだけ Fetch で止める（細工が無ければ止めない = 速さは今まで通り） */
  private async applyFetch(tab: Tab): Promise<void> {
    const wc = tab.view.webContents;
    if (!tab.net || wc.isDestroyed() || !wc.debugger.isAttached()) return;
    const patterns = fetchPatterns(this.netRules());
    if (patterns.length === 0) {
      // 止めている要求があるうちは Fetch を止めない（合う細工が無ければ onPaused がそのまま流す）
      if (tab.paused === 0) await wc.debugger.sendCommand('Fetch.disable');
    }
    else await wc.debugger.sendCommand('Fetch.enable', { patterns: patterns.map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  }

  /** 細工が変わった: 全タブの Fetch を当て直す */
  async refreshNetRules(): Promise<void> {
    for (const tab of this.tabs) {
      try {
        await this.applyFetch(tab);
      } catch (e) {
        this.deps.log(t('通信の細工を当てられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
      }
    }
    this.emit();
  }

  /** いまの下りの速さ（renderer が見え始めに読む） */
  speed(): NetSpeed {
    return this.meter.read(Date.now());
  }

  /** 1 秒ごとに速さを測り、変わったときだけ知らせる（開いている間） */
  private startSpeed(): void {
    if (this.speedTimer || !this.deps.net?.speed) return;
    this.speedTimer = setInterval(() => {
      const s = this.meter.read(Date.now());
      const key = `${s.bps}:${s.last}`;
      if (key === this.speedKey) return;
      this.speedKey = key;
      this.deps.net?.speed?.(this, s);
    }, 1000);
  }

  // ---- 操作の時間計測 ----

  /** 見えているタブの計測（新しい順） */
  timings(): ActionTiming[] {
    return this.active?.timer.list() ?? [];
  }

  /** 測っているのを止める（終わらない通信を待っているとき） */
  stopTiming(): void {
    this.active?.timer.stop(Date.now());
    this.emitTimings();
  }

  clearTimings(): void {
    this.active?.timer.clear();
    this.emitTimings();
  }

  private beginTiming(tab: Tab, label: string): void {
    tab.timer.begin(label, Date.now());
    this.emitTimings();
    if (this.timingTimer) return;
    this.timingTimer = setInterval(() => {
      const now = Date.now();
      for (const t of this.tabs) t.timer.tick(now);
      this.emitTimings();
      if (!this.tabs.some((t) => t.timer.running) && this.timingTimer) {
        clearInterval(this.timingTimer);
        this.timingTimer = null;
      }
    }, 250);
  }

  /** CDP の通信の知らせを計測へ（送信の合図の ping は数えない） */
  private feedTiming(tab: Tab, method: string, key: string, p: Record<string, unknown>): void {
    const now = Date.now();
    if (method === 'Network.requestWillBeSent') {
      if (p.type !== 'Ping') tab.timer.requestStart(key, now);
    } else if (method === 'Network.responseReceived') tab.timer.requestFirstByte(key, now);
    else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') tab.timer.requestEnd(key, now);
  }

  /** 見えているタブの計測が変わったときだけ知らせる（測っている最中の秒の進みは renderer が描く） */
  private emitTimings(): void {
    const key = JSON.stringify(this.timings().map((t) => [t.id, t.running, t.end, t.firstByte, t.requests]));
    if (key === this.timingKey) return;
    this.timingKey = key;
    this.deps.net?.timings?.(this);
  }

  // ---- タブのメモリ ----

  /**
   * 見えているタブのメモリ: プロセスの使用量（app.getAppMetrics）と、CDP の JS ヒープ・DOM の数。
   * CDP は通信の一覧で付けたものを使う（まだ付いていないタブでは送らない。読み込む前の命令は返ってこない）
   */
  async memory(): Promise<TabMemory | null> {
    const tab = this.active;
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return null;
    const out: TabMemory = {};
    const pid = wc.getOSProcessId();
    const kb = app.getAppMetrics().find((m) => m.pid === pid)?.memory.workingSetSize;
    if (kb) out.process = kb * 1024;
    if (tab.net && wc.debugger.isAttached()) {
      const within = <T,>(p: Promise<T>) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), 1000))]).catch(() => null);
      const [heap, dom] = await Promise.all([
        within(wc.debugger.sendCommand('Runtime.getHeapUsage') as Promise<{ usedSize: number; totalSize: number }>),
        within(wc.debugger.sendCommand('Memory.getDOMCounters') as Promise<{ documents: number; nodes: number; jsEventListeners: number }>),
      ]);
      if (heap) Object.assign(out, { heapUsed: heap.usedSize, heapTotal: heap.totalSize });
      if (dom) Object.assign(out, { nodes: dom.nodes, documents: dom.documents, listeners: dom.jsEventListeners });
    }
    return out;
  }

  /** 通信の一覧（古い順） */
  network(): NetEntry[] {
    return this.netLog.map((e) => ({ ...e }));
  }

  /**
   * 受動の確認（#572）に渡す通信の一覧: 行と、その応答が設定した Cookie の名前・属性だけ（値はここで落とす。
   * 気づきは生の値から作らない）。echo 共通のセッションは対象ではないので空
   */
  networkSeen(): NetSeen[] {
    if (!this.args || this.args.common) return [];
    return this.netLog.map((entry) => {
      const meta = this.netMeta.get(entry.id);
      const fallback = meta && Object.entries(meta.responseHeaders).find(([name]) => name.toLowerCase() === 'set-cookie')?.[1];
      const cookies = meta?.cookies ?? (fallback ? cookieAttrsOf(fallback) : []);
      return { entry: { ...entry }, ...(cookies.length > 0 ? { cookies } : {}), ...(meta?.pageUrl !== undefined ? { pageUrl: meta.pageUrl } : {}), disturbed: meta?.disturbed };
    });
  }

  /** 回線の条件（オフライン・遅い回線）をかけている（失敗は作ったものなので受動の確認で数えない） */
  get networkDisturbed(): boolean {
    return Boolean(this.conditions.network);
  }

  clearNetwork(): void {
    // 止めている要求は残す（消すと永遠に止まったままになる）
    const keep = new Set(this.netHeld.keys());
    this.netLog = this.netLog.filter((e) => keep.has(e.id));
    for (const id of [...this.netMeta.keys()]) if (!keep.has(id)) this.netMeta.delete(id);
    for (const [k, id] of [...this.netByRequest]) if (!keep.has(id)) this.netByRequest.delete(k);
    this.netChanged();
  }

  /** 行を開いたときの中身（ヘッダー・本文）。本文は CDP から取りに行く（移動のあとは取れないことがある） */
  async networkDetail(id: string): Promise<NetDetail | null> {
    const entry = this.netLog.find((e) => e.id === id);
    const meta = this.netMeta.get(id);
    if (!entry || !meta) return null;
    const wc = meta.tab.view.webContents;
    const live = !wc.isDestroyed() && wc.debugger.isAttached();
    const toList = (h: Record<string, string>) => Object.entries(h).map(([name, value]) => ({ name, value: String(value) }));
    let requestBody = meta.postData;
    if (requestBody === undefined && meta.hasPostData && live) {
      try {
        requestBody = ((await wc.debugger.sendCommand('Network.getRequestPostData', { requestId: meta.requestId })) as { postData: string }).postData;
      } catch {
        // 取れなければ出さない
      }
    }
    let responseBody: string | undefined;
    let bodyNote: string | undefined;
    if (entry.held) bodyNote = t('止めています');
    else if (entry.error) bodyNote = undefined;
    else if (!live) bodyNote = t('タブが閉じているので本文は取れません');
    else {
      try {
        const r = (await wc.debugger.sendCommand('Network.getResponseBody', { requestId: meta.requestId })) as { body: string; base64Encoded: boolean };
        const textual = !entry.mimeType || /^(text\/|application\/(json|javascript|xml|x-www-form-urlencoded|.*\+json|.*\+xml))/.test(entry.mimeType);
        if (r.base64Encoded && !textual) bodyNote = `${entry.mimeType ?? t('中身')} (${r.body.length * 0.75 > 1024 ? `${Math.round((r.body.length * 0.75) / 1024)} KB` : `${Math.round(r.body.length * 0.75)} B`})`;
        else {
          const text = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
          responseBody = text.length > NET_BODY_LIMIT ? text.slice(0, NET_BODY_LIMIT) : text;
          if (text.length > NET_BODY_LIMIT) bodyNote = t('先頭 {n} K 文字だけ', { n: Math.round(NET_BODY_LIMIT / 1000) });
        }
      } catch {
        bodyNote = t('本文は取れません（移動したあと・本文の無い応答）');
      }
    }
    return {
      entry: { ...entry },
      requestHeaders: toList(meta.requestHeaders),
      ...(requestBody !== undefined ? { requestBody } : {}),
      responseHeaders: toList(meta.responseHeaders),
      ...(responseBody !== undefined ? { responseBody } : {}),
      ...(bodyNote ? { bodyNote } : {}),
    };
  }

  /** 止めている要求を通す・失敗させる */
  async releaseHeld(id: string, how: 'continue' | 'fail'): Promise<void> {
    const h = this.netHeld.get(id);
    if (!h) return;
    this.netHeld.delete(id);
    const entry = this.netLog.find((e) => e.id === id);
    if (entry) entry.held = false;
    const wc = h.tab.view.webContents;
    if (!wc.isDestroyed() && wc.debugger.isAttached()) {
      await wc.debugger
        .sendCommand(how === 'continue' ? 'Fetch.continueRequest' : 'Fetch.failRequest', how === 'continue' ? { requestId: h.fetchId } : { requestId: h.fetchId, errorReason: 'ConnectionReset' })
        .catch(() => undefined);
    }
    this.unpause(h.tab);
    this.netChanged();
  }

  /**
   * 止めていた・遅らせていた要求が流れた。その間に細工が無くなっていれば Fetch を止める
   * （かけ直しはしない。流した直後に Fetch.enable をかけ直すと、流した要求が取り消される）
   */
  private unpause(tab: Tab): void {
    tab.paused = Math.max(0, tab.paused - 1);
    const wc = tab.view.webContents;
    if (tab.paused > 0 || fetchPatterns(this.netRules()).length > 0 || wc.isDestroyed() || !wc.debugger.isAttached()) return;
    void wc.debugger.sendCommand('Fetch.disable').catch(() => undefined);
  }

  private netChanged(): void {
    if (this.netEmitTimer) return;
    this.netEmitTimer = setTimeout(() => {
      this.netEmitTimer = null;
      this.deps.net?.changed();
    }, NET_EMIT_MS);
  }

  private netPush(entry: NetEntry, meta?: NetMeta): void {
    // 人だけが操作するタブ（Google の同意と選択）の通信は一覧に残さない（戻りの URL に使い捨てのコードが付く）
    if (isHumanOnlyTab(meta?.tab?.id ?? entry.tabId)) return;
    this.netLog.push(entry);
    if (meta) this.netMeta.set(entry.id, meta);
    if (this.netLog.length > NET_KEEP) {
      // 止めている行は捨てない
      const drop: NetEntry[] = [];
      while (this.netLog.length - drop.length > NET_KEEP) {
        const old = this.netLog.find((e) => !drop.includes(e) && !this.netHeld.has(e.id));
        if (!old) break;
        drop.push(old);
      }
      this.netLog = this.netLog.filter((e) => !drop.includes(e));
      for (const d of drop) this.netMeta.delete(d.id);
    }
    this.netChanged();
  }

  /** 画面の移動の区切り（一覧は移動をまたいで残す） */
  private netNav(tab: Tab, url: string): void {
    tab.netPage = url.split('#')[0];
    if (!this.args) return;
    this.netPush({ id: `n${++netSeq}`, tabId: tab.id, t: new Date().toISOString(), method: '', url, type: 'Document', nav: true });
  }

  private onCdp(tab: Tab, method: string, p: Record<string, unknown>): void {
    if (method === 'Page.frameNavigated') {
      const frame = p.frame as { id?: string; parentId?: string } | undefined;
      if (frame?.id && !frame.parentId) tab.netFrameId = frame.id;
      return;
    }
    if (method === 'Fetch.requestPaused') {
      void this.onPaused(tab, p).catch((e) => this.deps.log(t('通信の細工ができませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })));
      return;
    }
    if (method === 'Network.dataReceived') {
      this.meter.add(Number(p.encodedDataLength) || Number(p.dataLength) || 0, Date.now());
      return;
    }
    if (!method.startsWith('Network.')) return;
    const requestId = String(p.requestId ?? '');
    const key = `${tab.id}:${requestId}`;
    const entryOf = () => {
      const id = this.netByRequest.get(key);
      return id ? (this.netLog.find((e) => e.id === id) ?? null) : null;
    };
    if (method === 'Network.responseReceivedExtraInfo') {
      this.responseCookies.receive(key, (p.headers ?? {}) as Record<string, string>);
      return;
    }
    const expectCookies = (meta: NetMeta) => this.responseCookies.expect(key, (cookies) => {
      meta.cookies = cookies;
      this.netChanged();
    });
    const ts = Number(p.timestamp) || 0;
    this.feedTiming(tab, method, key, p);
    if (method === 'Network.requestWillBeSent') {
      const req = (p.request ?? {}) as { url?: string; method?: string; headers?: Record<string, string>; postData?: string; hasPostData?: boolean };
      const redirect = p.redirectResponse as { status?: number; headers?: Record<string, string> } | undefined;
      const prev = entryOf();
      if (prev && !redirect) {
        // 止めた要求の行を Fetch の知らせから先に作っていた: その行に足す
        const m = this.netMeta.get(prev.id);
        if (m) Object.assign(m, { start: ts, requestHeaders: req.headers ?? m.requestHeaders, postData: req.postData, hasPostData: Boolean(req.hasPostData) });
        prev.type = String(p.type ?? prev.type);
        this.netChanged();
        return;
      }
      if (prev && redirect && req.url && gaInternalUrl(prev.url) === req.url) {
        // 印を付けて送る GA の送信（webRequest で付け替えた）: 転送の行を分けず、同じ行を印付きの送信にする
        prev.url = req.url;
        prev.marked = t('Google アナリティクス');
        this.netChanged();
        return;
      }
      if (prev && redirect) {
        // 転送: 前の行を転送の状態で閉じ、同じ requestId で次の行
        prev.status = redirect.status;
        const m = this.netMeta.get(prev.id);
        if (m) {
          m.responseHeaders = redirect.headers ?? {};
          if (p.redirectHasExtraInfo) expectCookies(m);
          prev.ms = Math.round((ts - m.start) * 1000);
        }
      }
      const wall = Number(p.wallTime);
      const entry: NetEntry = {
        id: `n${++netSeq}`,
        tabId: tab.id,
        t: (Number.isFinite(wall) && wall > 0 ? new Date(wall * 1000) : new Date()).toISOString(),
        method: req.method ?? 'GET',
        url: req.url ?? '',
        type: String(p.type ?? 'Other'),
      };
      const pending = this.netPendingRule.get(requestId);
      if (pending) {
        entry.rule = pending;
        this.netPendingRule.delete(requestId);
      }
      this.netByRequest.set(key, entry.id);
      const mainFrame = !tab.netFrameId || p.frameId === tab.netFrameId;
      const pageUrl = entry.type === 'Document' && mainFrame ? entry.url : mainFrame ? String(p.documentURL ?? tab.view.webContents.getURL()) : tab.view.webContents.getURL();
      this.netPush(entry, { tab, requestId, start: ts, requestHeaders: req.headers ?? {}, postData: req.postData, hasPostData: Boolean(req.hasPostData), responseHeaders: {}, pageUrl, disturbed: this.networkDisturbed });
      return;
    }
    const entry = entryOf();
    if (!entry) return;
    const meta = this.netMeta.get(entry.id);
    if (method === 'Network.responseReceived') {
      const res = (p.response ?? {}) as { status?: number; mimeType?: string; headers?: Record<string, string> };
      entry.status = res.status;
      entry.mimeType = res.mimeType;
      if (meta) {
        meta.responseHeaders = res.headers ?? {};
        if (p.hasExtraInfo) expectCookies(meta);
      }
      if (p.type) entry.type = String(p.type);
    } else if (method === 'Network.loadingFinished') {
      if (meta) entry.ms = Math.round((ts - meta.start) * 1000);
      entry.size = Number(p.encodedDataLength) || 0;
      this.netByRequest.delete(key);
    } else if (method === 'Network.loadingFailed') {
      if (meta) entry.ms = Math.round((ts - meta.start) * 1000);
      // 止めた計測・広告の送信は、送り先の名前で見せる（失敗ではない）
      const trackers = this.trackers();
      const tracker = !entry.rule && /ERR_BLOCKED_BY_CLIENT/.test(String(p.errorText ?? '')) && trackers.mode === 'block' ? trackerOf(entry.url, 'beacon', trackers.hosts) : null;
      if (tracker) entry.tracker = tracker;
      // 応答が届いたあとの取り消し（ページが本文を読まずに捨てた）は失敗ではない
      else if (!(p.canceled && entry.status !== undefined)) entry.error = String(p.blockedReason ? `${p.errorText} (${p.blockedReason})` : (p.errorText ?? t('失敗')));
      this.netByRequest.delete(key);
    } else return;
    this.netChanged();
  }

  /** Fetch で止まった要求に細工を当てる（合う細工が無ければそのまま流す） */
  private async onPaused(tab: Tab, p: Record<string, unknown>): Promise<void> {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return;
    const dbg = wc.debugger;
    const fetchId = String(p.requestId);
    const req = (p.request ?? {}) as { url?: string; method?: string; headers?: Record<string, string> };
    const headers = req.headers ?? {};
    const header = (name: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
    // CORS の事前確認はそのまま流す（本物の要求のほうに当てる）
    const preflight = req.method === 'OPTIONS' && header('access-control-request-method') !== undefined;
    // 人だけが操作するタブの通信には細工を当てない（一覧に出ないので、止めると戻せない）
    const rule = preflight || isHumanOnlyTab(tab.id) ? null : matchRule(this.netRules(), req.method ?? 'GET', req.url ?? '');
    if (!rule) {
      await dbg.sendCommand('Fetch.continueRequest', { requestId: fetchId });
      return;
    }
    // 一覧の行に印（行がまだ無ければ、来たときに付ける）
    const networkId = String(p.networkId ?? '');
    const entryId = networkId ? this.netByRequest.get(`${tab.id}:${networkId}`) : undefined;
    const entry = entryId ? this.netLog.find((e) => e.id === entryId) : undefined;
    if (entry) entry.rule = rule.id;
    else if (networkId) this.netPendingRule.set(networkId, rule.id);
    // 差し替えた応答も、別 origin からの呼び出しで読めるように（CORS）
    const origin = header('origin');
    const cors = origin ? [{ name: 'Access-Control-Allow-Origin', value: origin }, { name: 'Access-Control-Allow-Credentials', value: 'true' }] : [];
    const fulfill = (status: number, body: string, contentType: string) =>
      dbg.sendCommand('Fetch.fulfillRequest', {
        requestId: fetchId,
        responseCode: status,
        responseHeaders: [{ name: 'Content-Type', value: contentType }, ...cors],
        body: Buffer.from(body, 'utf8').toString('base64'),
      });
    const a = rule.action;
    switch (a.kind) {
      case 'fail':
        await fulfill(a.status, a.body ?? '', a.body && /^\s*[[{]/.test(a.body) ? 'application/json' : 'text/plain; charset=utf-8');
        break;
      case 'replace':
        await fulfill(a.status, a.body, a.contentType);
        break;
      case 'error':
        await dbg.sendCommand('Fetch.failRequest', { requestId: fetchId, errorReason: a.reason });
        break;
      case 'delay':
        tab.paused += 1;
        setTimeout(() => {
          if (!wc.isDestroyed() && dbg.isAttached()) void dbg.sendCommand('Fetch.continueRequest', { requestId: fetchId }).catch(() => undefined);
          this.unpause(tab);
        }, a.ms);
        break;
      case 'hold': {
        tab.paused += 1;
        const id = entry?.id ?? null;
        if (id && entry) {
          entry.held = true;
          this.netHeld.set(id, { tab, fetchId });
        } else {
          // 行がまだ無い: 行を先に作って止める（Network の知らせは後から同じ requestId で来る）
          const e: NetEntry = { id: `n${++netSeq}`, tabId: tab.id, t: new Date().toISOString(), method: req.method ?? 'GET', url: req.url ?? '', type: String(p.resourceType ?? 'Other'), rule: rule.id, held: true };
          if (networkId) {
            this.netByRequest.set(`${tab.id}:${networkId}`, e.id);
            this.netPendingRule.delete(networkId);
          }
          this.netHeld.set(e.id, { tab, fetchId });
          this.netPush(e, { tab, requestId: networkId, start: 0, requestHeaders: headers, hasPostData: false, responseHeaders: {} });
        }
        break;
      }
    }
    // 数えるのは応答を返したあと（「次の N 回」が尽きると Fetch を当て直すので、先に数えると返す前に流れてしまう）
    const args = this.args;
    if (args) this.deps.net?.hit(args.projectRoot, rule.id);
    this.netChanged();
    this.emit();
  }

  // ---- テストデータ投入 ----

  /**
   * 見えているページの入力欄に、正常 / 境界 / 壊れた値を一発で入れる。空の欄だけ（onlyEmpty）か全部か。
   * 入れた数を返す。値は core の testdata が決め、入れるのは preload の data-script（記録スクリプトにも捕まる）
   */
  async fillForm(flavor: DataFlavor, onlyEmpty = true): Promise<number> {
    const wc = this.active?.view.webContents;
    if (!wc || wc.isDestroyed()) return 0;
    const fields = (await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: 'window.__echoCollectFields ? window.__echoCollectFields() : []' }])) as Array<FieldInfo & { i: number; empty: boolean }>;
    if (!Array.isArray(fields) || fields.length === 0) return 0;
    const seqByKind = new Map<string, number>();
    const list: Array<{ i: number; value: string }> = [];
    for (const f of fields) {
      if (onlyEmpty && !f.empty) continue;
      const key = `${f.tag}:${f.type}:${f.label ?? f.name ?? ''}`;
      const seq = seqByKind.get(key) ?? 0;
      seqByKind.set(key, seq + 1);
      const value = valueFor(f, flavor, seq);
      if (value === '' && f.tag !== 'select') continue;
      list.push({ i: f.i, value });
    }
    if (list.length === 0) return 0;
    const n = (await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: `window.__echoApplyValues(${JSON.stringify(list)})` }], true)) as number;
    return typeof n === 'number' ? n : 0;
  }

  // ---- 認証アプリ（2 段階認証）----

  /** 写しを残す・渡す前に: 認証アプリの鍵（QR・文字）が画面に出ていないか。文字が読めなければ QR だけで見る */
  private async secretShown(wc: WebContents, img: NativeImage, full = false): Promise<boolean> {
    let text = '';
    try {
      if (!wc.isDestroyed()) text = String((await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: PAGE_TEXT_JS }])) ?? '');
    } catch {
      // 読めないページは QR だけで見る
    }
    return secretOnShot(img, text, full);
  }

  /**
   * 見えているタブで認証アプリを使う先。鍵は中央の置き場（authenticators.ts、サイト × ログイン ID）にあり、どのブラウザからでも使える。
   * bind = 選んだ鍵を覚えるブラウザ（名前付きアカウントと共通のセッション。新しいセッションは毎回選ぶ）
   */
  private totpTarget(): { wc: WebContents; origin: string; args: BrowserOpenArgs; bind: string | null } | null {
    const args = this.args;
    const wc = this.active?.view.webContents;
    if (!args || !wc || wc.isDestroyed()) return null;
    const origin = originOf(wc.getURL());
    if (!/^https?:/.test(origin)) return null;
    return { wc, origin, args, bind: totpBindPath(args) };
  }

  /**
   * 前の版で保存したログインの中に置いた鍵を中央の置き場へ移す（そのブラウザ・サイトの分）。
   * always = 人が押したとき（印の無い鍵も探す。キーチェーンを読む）。自動ログインは印のあるときだけ。読めなければそのまま
   */
  private migrateTotp(args: BrowserOpenArgs, origin: string, always: boolean): void {
    const sp = args.common ? commonLoginPath(commonLoginsDir(args.storagePath), origin) : loginStorageOf(args);
    if (!sp || (!always && !readSavedLogin(sp)?.totp)) return;
    try {
      migrateLoginTotp(authenticatorsDir(), sp, !args.common && totpBindPath(args) !== null);
    } catch {
      // キーチェーンを読めない（拒否・ロック）: 前の置き場に残したまま
    }
  }

  /** 見えているタブで認証アプリを使えるか（枠の下の「入力」に出す） */
  get canUseTotp(): boolean {
    return this.totpTarget() !== null;
  }

  /**
   * 見えているタブのサイトで使える鍵（メニュー・AI・CLI が選ぶ。値は返さない）と、このブラウザで選んである鍵。
   * migrate = 前の版の置き場から移すか（always = 印の無い鍵も探す: AI・CLI の頼み、marked = 印のあるものだけ: メニュー、never = 読むだけ: status）
   */
  totpChoices(migrate: 'always' | 'marked' | 'never' = 'marked'): { entries: Array<{ id: string; name: string }>; chosen?: string } {
    const at = this.totpTarget();
    if (!at) return { entries: [] };
    if (migrate !== 'never') this.migrateTotp(at.args, at.origin, migrate === 'always');
    const entries = authenticatorsFor(authenticatorsDir(), at.origin).map((a) => ({ id: a.id, name: authenticatorName(a) }));
    const chosen = at.bind ? chosenAuthenticator(at.bind, at.origin) : undefined;
    return { entries, ...(chosen && entries.some((e) => e.id === chosen) ? { chosen } : {}) };
  }

  /**
   * 右の「認証」タブに出す、見えているタブのサイトの鍵と今のコード（人の画面だけ。AI・CLI には渡さない）。
   * 鍵はキーチェーンから読んで少しの間だけ覚える（毎秒キーチェーンを読まない）。wait / fresh は authenticatorCodes と同じ
   */
  totpHere(): { origin: string; keys: Array<{ id: string; name: string; code: string | null; left: number; period: number; wait: number; fresh: number; chosen: boolean }> } | null {
    const at = this.totpTarget();
    if (!at) return null;
    const { entries, chosen } = this.totpChoices('marked');
    const codes = authenticatorCodes(authenticatorsDir(), authenticatorsFor(authenticatorsDir(), at.origin));
    const keys = entries.map((e) => ({ ...e, ...codes.find((c) => c.id === e.id)!, chosen: e.id === chosen }));
    return { origin: at.origin, keys };
  }

  /**
   * 2 段階認証の設定画面の QR を写しから読み、認証アプリの鍵として登録する（#470）。鍵が文字で出ないサイト用。
   * 写しは読むだけで残さない。同じサイト・同じ ID に違う鍵があれば confirmReplace で確かめる（前の鍵は戻せない）。
   * 返すのは画面に出す名前と付け先のサイト（鍵は返さない）。やめたら null
   */
  async registerTotpFromScreen(confirmReplace: (prevName: string) => Promise<boolean>): Promise<{ label?: string; site: string } | null> {
    const at = this.totpTarget();
    if (!at) throw new Error(t('このタブでは認証アプリを登録できません'));
    const img = await at.wc.capturePage();
    if (img.isEmpty()) throw new Error(t('画面を写せませんでした'));
    // 写す間に別のページへ移っていたら、移った先のサイトに付けない
    if (at.wc.isDestroyed() || originOf(at.wc.getURL()) !== at.origin) throw new Error(t('画面が変わりました。もう一度押してください'));
    const read = readQrFromImage(img);
    if (read.kind === 'none') throw new Error(t('画面に QR コードが見つかりません。2 段階認証の設定で QR を出してから押してください'));
    if (read.kind === 'other') throw new Error(t('画面の QR は認証アプリの鍵ではありません'));
    this.migrateTotp(at.args, at.origin, true);
    const dir = authenticatorsDir();
    const prev = sameAuthenticator(dir, at.origin, totpUserOf(read.uri));
    const prevKey = prev ? readAuthenticator(dir, prev.id) : null;
    const same = prevKey !== null && sameTotpKey(prevKey.totp, read.uri);
    if (prev && !same && !(await confirmReplace(authenticatorName(prev)))) return null;
    const entry = same && prev ? prev : addAuthenticator(dir, { origin: at.origin, totp: read.uri, replace: Boolean(prev) });
    clearTotpCache();
    if (at.bind) chooseAuthenticator(at.bind, at.origin, entry.id);
    return { label: read.label, site: new URL(at.origin).host };
  }

  /**
   * 登録した鍵で今のコードを作り、見えているタブのコードの欄に打つ（設定の確認・ログインの手入力用）。
   * 人がメニューから押したとき・AI と CLI が頼んだとき（by）。id = メニュー・頼みで選んだ鍵（無ければ、このブラウザで選んである鍵か、サイトに 1 つだけの鍵）。
   * 鍵を登録したサイトのページにだけ打ち、コードは返さない
   */
  async typeTotpCode(id?: string, by?: string, stopped: () => boolean = () => false, next = false): Promise<void> {
    const at = this.totpTarget();
    if (!at) throw new Error(t('このタブでは認証アプリを使えません'));
    this.migrateTotp(at.args, at.origin, true);
    const dir = authenticatorsDir();
    let entryId: string;
    if (id) {
      if (!authenticatorsFor(dir, at.origin).some((a) => a.id === id)) throw new Error(t('この鍵はこのサイトのものではありません'));
      entryId = id;
    } else {
      const pick = pickAuthenticator(dir, at.origin, at.bind ? chosenAuthenticator(at.bind, at.origin) : undefined);
      if (pick.kind === 'none') throw new Error(t('このサイトの認証アプリの鍵がありません。先に「画面の QR から認証アプリを登録」を'));
      if (pick.kind === 'choose') throw new Error(t('このサイトの鍵が複数あります。どれを使うか選んでください'));
      // AI・CLI が鍵を選ばずに頼んだとき: いまログインしている人とは別の人の鍵なら打たない（人は画面で名前を見て押している）
      if (by && isOthersKey(pick.entry, this.codeUserOf(at.args, this.active, at.origin).user))
        throw new Error(t('このサイトの鍵は {name} のもので、いまログインしている ID と違います。使うなら鍵を選んでください', { name: authenticatorName(pick.entry) }));
      entryId = pick.entry.id;
    }
    // 打ってよい先はキーチェーンに鍵と一緒に置いた origin だけ（一覧のファイルやプロジェクトの設定を書き換えても増えない）
    const key = readAuthenticator(dir, entryId);
    if (!key) throw new Error(t('認証アプリの鍵を読めません'));
    if (key.entry.origin !== at.origin) throw new Error(t('この鍵は {site} 用です。そのサイトのページで押してください', { site: new URL(key.entry.origin).host }));
    const p = key.params;
    // next = 人が「次のコードを入れる」を押した: 今のコードと前に入れたコードを避け、1 つ先の区切りのコードまでは待たずに入れる
    let moved = false;
    const onNavigate = (_event: unknown, _url: string, _inPlace: boolean, main: boolean) => { if (main) moved = true; };
    at.wc.on('did-start-navigation', onNavigate);
    const still = () => !moved && this.active?.view.webContents === at.wc && !at.wc.isDestroyed() && originOf(at.wc.getURL()) === at.origin;
    const check = () => {
      if (stopped()) throw new Error(t('止めました'));
      if (!still()) throw new Error(t('画面が変わりました。もう一度押してください'));
    };
    try {
      await waitForTotp(next ? () => freshTotpWaitMs(p) : () => totpWaitMs(p), check);
      at.wc.focus();
      const ok = (await at.wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: focusCodeField(next) }], true)) as boolean;
      if (!ok) throw new Error(t('コードの欄が見つかりません。欄を押してから、もう一度選んでください'));
      check();
      const tab = this.active!;
      const made = next ? takeFreshTotpCode(p) : takeTotpCode(p);
      const code = made.code;
      this.typedCode = { tab, code, until: Date.now() + p.period * 1000 * 3 };
      // 1 文字ごとに、焦点がまだ印を付けた欄にあるかを確かめる（ページが別の枠へ焦点を移したら、残りは打たない。そのコードは使っていないことに戻す）
      try {
        for (const ch of code) {
          if (stopped()) throw new Error(t('止めました'));
          if (!still() || !(await at.wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: CODE_FOCUS_OK }]))) throw new Error(t('コードを打つ途中で欄から焦点が外れたので、やめました'));
          await typeKeys(at.wc, ch);
        }
      } catch (e) {
        made.release();
        throw e;
      }
      if (this.codeNeed?.tab === tab) this.codeNeed = null;
      this.emit();
      // 選んだ鍵を覚えるのは、人がメニューで選んで打てたときだけ（AI・CLI の選び方・打てなかった鍵は後の自動ログインに残さない）
      if (at.bind && !by) chooseAuthenticator(at.bind, at.origin, entryId);
      // 値は書かない。誰が・どのサイトで・どの鍵か（名前）だけ
      if (by) this.deps.log(t('{by} が認証アプリのコードを入れました（{host}・{name}）', { by, host: hostOf(at.origin), name: authenticatorName(key.entry) }));
    } finally {
      at.wc.removeListener('did-start-navigation', onNavigate);
    }
  }

  // ---- 要素を見る ----

  /** 道具を出す（種類）／しまう（null）。見えているタブのページに伝える */
  setVerify(kind: VerifyKind | null): void {
    this.verifyKind = kind;
    const wc = this.active?.view.webContents;
    if (wc && !wc.isDestroyed()) void this.pushVerify(wc, kind);
    this.emit();
  }

  /** ページの中で種類を替えた・閉じた */
  /**
   * ページの中で、ログインの欄（パスワード・ユーザー名だけの画面・2 段階認証のコード）が出た・消えた（preload が DOM の変化から知らせる）。
   * 出たら保存したログインを入れ、消えたらログインできたかを見立てる。URL も読み込みも変わらないログイン画面のため
   */
  loginScreenFromPage(sender: WebContents, shown: unknown): void {
    const tab = this.tabOf(sender);
    if (!tab) return;
    // 欄の種類（'pw' | 'user' | 'code'）か false。種類が替わったとき（ユーザー名の画面 → パスワードの画面）も入れ直しを見る
    tab.loginScreen = shown === true || shown === 'pw' || shown === 'user' || shown === 'code';
    if (tab === this.active && outsideTryLogin(sender.getURL())) this.pendingLogin = null;
    if (tab !== this.active) return;
    if (this.watchingLogin()) this.scheduleWriteBack();
    // 共通のセッションは、ログイン欄が消えたときも保存したログインの案内を見立て直す（URL の変わらないログインのダイアログ）
    if (tab.loginScreen || this.args?.common || this.loginOffer) void this.maybeAutoLogin();
  }

  /**
   * 人がログインのフォームを送った（preload の login-form-script が本物の操作だけを渡す）。ユーザー名とパスワードはメモリにだけ持ち、
   * ログインできたと見えたときに保存する（checkLogin）。ユーザー名だけの画面のユーザー名は、次のパスワードの画面と組にする。
   * echo が入れている最中・お試しのログインの節の外は拾わない。AI やテストのタブは ID を照らし合わせに覚えるだけで、保存しない
   */
  loginSubmitFromPage(sender: WebContents, raw: unknown, frameUrl?: string): void {
    const args = this.args;
    const tab = this.tabOf(sender);
    if (!args || !tab || this.autoRunning || !raw || typeof raw !== 'object') return;
    const r = raw as { kind?: unknown; username?: unknown; password?: unknown };
    // origin は送ってきたフレームの URL で見る（ページが書いた URL は使わない）
    const url = frameUrl || sender.getURL();
    const origin = originOf(url);
    if (!/^https?:/.test(origin) || outsideTryLogin(url)) return;
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : '');
    const username = text(r.username, 512).trim();
    if (r.kind === 'user') {
      if (username) this.typedUser = { tab, username, at: Date.now(), idOnly: true };
      if (username && !tab.ai) this.pendingUser = { origin, username, at: Date.now() };
      return;
    }
    const password = text(r.password, 4096);
    if (r.kind !== 'login' || !password) return;
    const before = this.pendingUser && this.pendingUser.origin === origin && Date.now() - this.pendingUser.at < PENDING_LOGIN_MS ? this.pendingUser.username : '';
    const name = username || before;
    // 照らし合わせの ID: 同じ画面で読めた ID、無ければ直前のユーザー名だけの画面の ID
    const step = this.typedLogin(tab);
    const typed = username || (step?.idOnly ? step.username : undefined);
    // idOnly は残す（パスワードを打ち直しても、前の画面の ID を忘れない）
    this.typedUser = { tab, ...(typed ? { username: typed } : {}), at: Date.now(), idOnly: !username && Boolean(typed) };
    // AI のタブで送ったログインは保存しない（ID を照らし合わせに覚えるだけ）
    if (tab.ai) return;
    this.pendingLogin = { cred: { origin, loginUrl: url, ...(name ? { username: name } : {}), password }, tab, at: Date.now() };
    this.scheduleWriteBack();
  }

  verifyFromPage(kind: unknown): void {
    const k = VERIFY_KINDS.find((v) => v === kind) ?? null;
    if (k === this.verifyKind) return;
    this.verifyKind = k;
    this.emit();
  }

  private async pushVerify(wc: WebContents, kind: VerifyKind | null): Promise<void> {
    try {
      await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: `window.__echoSetVerify && window.__echoSetVerify(${JSON.stringify(kind)})` }]);
    } catch {
      // 読み込み中は次の did-stop-loading で
    }
  }

  /** preload からの手（記録スクリプトの生の出力）。sender はどのタブからか。meta.ok は確認を置いたときのその場の結果 */
  async recordStep(raw: unknown, sender: WebContents, meta?: { ok?: boolean; filePath?: string; secretValue?: string; otp?: boolean; typed?: boolean; box?: { index: number; total: number }; loginScreen?: boolean; rect?: { x: number; y: number; width: number; height: number } } | null): Promise<void> {
    const args = this.args;
    const tab = this.tabOf(sender);
    const wc = tab?.view.webContents;
    // AI のタブの手は人の手ではない（履歴にも入力の同期にも渡さない）。テストが借りたタブだけは、人が挟んだ手を見分けて残す
    if (!args || !tab || !wc || wc.isDestroyed() || (tab.ai && !tab.ai.onHumanStep)) return;
    // 保存したログインを入れている間の手は echo が起こしたもの
    if (this.autoRunning) return;
    let step: Step;
    try {
      step = Step.parse(raw);
    } catch {
      if (!args.common && !tab.ai) this.deps.log(t('記録できない操作を飛ばしました: {step}', { step: JSON.stringify(raw) }));
      return;
    }
    if (tab.ai && !tab.human.step(step.action, Date.now(), step.action === 'press' ? step.key : undefined)) return;
    this.humanAt = Date.now();
    if (step.action === 'click' || step.action === 'press') this.beginTiming(tab, step.describe);
    const value = step.action === 'fill' ? (meta?.secretValue || step.value || '') : undefined;
    // echo がメニューから打ったコードは履歴に残さない
    const tc = this.typedCode && this.typedCode.until > Date.now() && this.typedCode.tab === tab ? this.typedCode : null;
    // ページが「123 456」のように区切っても見分ける
    const typedCode = Boolean(meta?.typed || (tc && value && (value.replace(/[\s-]/g, '') === tc.code || (meta?.box && value.length === 1 && tc.code.includes(value)))));
    // テストのタブで人が挟んだ手は、履歴とテストの記録にだけ渡す（キーチェーン・files/・looks/ に書かない。
    // 見分けを取り違えたときに、テストの入れた値で本人のものを書き換えない）
    // パスワード欄の手はもともと値が空（値は meta.secretValue だけにあり、ここでは使わない）。
    // 認証コード・パスワードの手は履歴に書かない（値が残る）。テストの記録には文だけ渡す
    if (tab.ai) {
      if (meta?.otp || meta?.box || typedCode || meta?.secretValue) tab.ai.onHumanStep?.(step);
      else await this.writeStep(tab, wc, args, step);
      return;
    }
    // 共通のセッションの操作は残さない（入力の同期にも渡さない。ログインは login-form-script が別に渡す）
    if (args.common || typedCode) return;
    // 人が選んだファイルは files/ に写し、手はその写しを上げる（そのまま再生できる）
    // 会話の AI が作ったファイル（code-runs/、期限つき・大きいことがある）は黙って files/ に写さない。手は code-runs/… を指す
    // （テストで使い続けるなら run_code の keep で写す）
    const madeRef = typeof meta?.filePath === 'string' ? codeRefOfPath(app.getPath('userData'), meta.filePath) : null;
    if (step.action === 'upload' && madeRef) step = { ...step, file: madeRef };
    else if (step.action === 'upload' && typeof meta?.filePath === 'string' && meta.filePath) {
      try {
        step = { ...step, file: importFileInto(new Project(args.projectRoot).filesDir, meta.filePath) };
        this.deps.onFilesChanged?.();
      } catch (e) {
        this.deps.log(t('選んだファイルを files/ に写せませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
      }
    }
    // 見た目の確認を置いた: 要素の今の写しを looks/ に基準として置き、手はその名前を指す。
    // 大きさは CSS の px にそろえる（ランナーも scale: 'css' で撮る。端末の倍率に依らない）
    if (step.action === 'expectLooks' && meta?.rect && meta.rect.width >= 1 && meta.rect.height >= 1) {
      try {
        const r = meta.rect;
        // 縮めるとぼやけて比べられないので、Chromium に等倍で描き直させる（Playwright の scale: 'css' と同じ CDP の clip.scale）
        if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
        // clip は文書の座標（要素の位置は見えている範囲の座標なので、スクロールした分を足す）
        const [sx, sy, dpr] = (await wc.executeJavaScript('[window.scrollX, window.scrollY, window.devicePixelRatio]')) as number[];
        const shot = (await deviceCommand(wc, 'Page.captureScreenshot', {
          format: 'png',
          clip: { x: r.x + sx, y: r.y + sy, width: r.width, height: r.height, scale: 1 / (dpr || 1) },
        })) as { data: string };
        // 認証アプリの QR（鍵そのもの）を基準の写しとしてフォルダに残さない
        if (await this.secretShown(wc, nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')), true)) throw new Error(t('認証アプリの鍵が写っています'));
        const project = new Project(args.projectRoot);
        // 名前は要素の呼び名（手の文の「」の中）から
        const base = looksBaseName((step as { name?: string }).name ?? /[「"](.+?)[」"]/.exec(step.describe)?.[1] ?? 'looks');
        let name = `${base}.png`;
        for (let i = 2; fs.existsSync(path.join(project.looksDir, name)); i++) name = `${base}-${i}.png`;
        fs.mkdirSync(project.looksDir, { recursive: true });
        fs.writeFileSync(path.join(project.looksDir, name), Buffer.from(shot.data, 'base64'));
        step = { ...step, baseline: name };
        this.deps.onFilesChanged?.();
      } catch (e) {
        this.deps.log(t('見た目の基準を撮れませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
        return;
      }
    }
    // パスワード欄に打った値はキーチェーンに入れ、手は参照名にする（値は履歴・遷移図・証跡に入らない）。
    // ログインの画面・ログインを待っている間は空のまま（ログインはアカウントの仕事。値は保存したログインの側）
    if (step.action === 'fill' && typeof meta?.secretValue === 'string' && meta.secretValue) {
      const url = wc.getURL();
      if (!this.loginWait && !(meta.loginScreen ?? tab.loginScreen) && !urlLooksLikeLogin(url, args.baseUrl)) {
        try {
          const { value: _empty, ...rest } = step;
          step = { ...rest, valueFrom: captureSecret(new Project(args.projectRoot), `${hostOf(url)}-password`, meta.secretValue, url) };
          this.deps.onFilesChanged?.();
        } catch (e) {
          this.deps.log(t('入力した秘密をキーチェーンに入れられませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
        }
      }
    }
    await this.writeStep(tab, wc, args, step, meta);
  }

  /** 人の手を履歴に書く（写しつき）。テストのタブの手はテストの記録へ、ほかはほかのペインの入力の同期へ */
  private async writeStep(tab: Tab, wc: WebContents, args: BrowserOpenArgs, step: Step, meta?: { ok?: boolean } | null): Promise<void> {
    this.flushHeld();
    const now = new Date();
    const id = newHistoryId(now);
    const entry: Extract<HistoryEntry, { kind: 'step' }> = {
      id,
      t: now.toISOString(),
      account: args.account,
      device: args.device,
      kind: 'step',
      url: wc.getURL(),
      title: wc.getTitle(),
      step,
      ...(meta && typeof meta.ok === 'boolean' ? { ok: meta.ok } : {}),
    };
    // 続けて移動・ダウンロード・通信の失敗が来たら同じ手に付けるので、少し持ってから書く。
    // 写し（押した直後の画面）を撮り終わる前に移動が来ることがあるので、先に「持っている手」にしておく
    const shot = this.shoot(tab, id, now);
    this.held = { entry, timer: setTimeout(() => this.flushHeld(), STEP_HOLD_MS), shot, tab };
    // テストのタブで人が挟んだ手はテストの記録へ（ほかのペインに同じ手を起こさない）
    if (tab.ai?.onHumanStep) tab.ai.onHumanStep(step);
    else this.deps.onStep?.(step, this, tab.id);
    entry.shot = await shot;
  }

  /**
   * 別のペインで人がした手を、見えているタブのページの中で起こす（入力の同期）。'ok' / 'not-found' / 'skip'。
   * 要素を探す __echoFind は preload（contextIsolation の隔離された世界 = 999）が置くので、そちらの世界で動かす
   */
  async mirror(step: Step): Promise<string> {
    const wc = this.active?.view.webContents;
    if (!wc || wc.isDestroyed()) return 'not-found';
    try {
      const r = await wc.executeJavaScriptInIsolatedWorld(PRELOAD_WORLD_ID, [{ code: mirrorScript(step) }], true);
      return typeof r === 'string' ? r : 'not-found';
    } catch {
      return 'not-found';
    }
  }

  /** 会話の AI が、見えているタブ（tabId を指せばそのタブ。見えていなくてもよい）を読む（page-driver）。無ければ null */
  async aiRead(tabId?: string): Promise<PageView | null> {
    const tab = this.tabById(tabId);
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return null;
    if (isHumanOnlyTab(tab.id)) throw new Error(t('このタブは Google ドライブのファイルを選ぶ画面なので、読んだり操作したりできません。人が選び終えるまで待つ'));
    await ensurePageTools(wc);
    return readPage(wc);
  }

  async reviewHighlightPage(): Promise<HighlightPage | null> {
    const tab = this.active, wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return null;
    const origin = new URL(wc.getURL()).origin;
    const current = () => tab === this.active && !isHumanOnlyTab(tab.id) && !wc.isDestroyed() && new URL(wc.getURL()).origin === origin;
    if (!current()) return null;
    await ensurePageTools(wc);
    if (!current() || wc.isLoading()) return null;
    const page = await readHighlightPage(wc, current);
    if (!current() || wc.isLoading()) { await page.clear(); return null; }
    return page;
  }

  /**
   * 会話の AI が、見えているタブで手を 1 つ起こす。起きた操作は記録スクリプトに人の操作と同じく捕まり、履歴に残る。
   * 共通のセッションは履歴に残らないので、そのまま操作だけする
   */
  async aiAct(step: DriveStep, cancelled: () => boolean, guard?: import('./page-driver').ActionGuard, tabId?: string): Promise<DriveResult> {
    const tab = this.tabById(tabId);
    const wc = tab?.view.webContents;
    const args = this.args;
    if (!tab || !wc || wc.isDestroyed() || !args) return { ok: false, reason: t('ブラウザが開いていません') };
    if (isHumanOnlyTab(tab.id)) return { ok: false, reason: t('このタブは Google ドライブのファイルを選ぶ画面なので、読んだり操作したりできません。人が選び終えるまで待つ') };
    // 保存を聞いている間はページを隠して写しを見せている。その裏で操作しない（手ごとに見る。途中で出ても止まる）
    if (this.savePromptAt?.tab === tab) return { ok: false, reason: t('パスワードを保存するかを聞いています。browser save-login yes か no で答えてから頼む') };
    await ensurePageTools(wc);
    // 開く・戻る・送るは触る点が無い。前の手の点にカーソルを残さず、吹き出しだけ出す
    if (['goto', 'back', 'forward', 'reload', 'scroll'].includes(step.action)) this.cursor.leave(tab.id);
    this.cursor.say(tab.id, step.describe, true);
    const drive = () =>
      drivePage(
        wc,
        step,
        {
          baseUrl: args.baseUrl,
          go: (url) => this.go(url, 'typed', tab),
          navigate: (action) => this.navigate(action, tab),
          // 上げてよいのは会話の AI が作ったファイルと、開いているテスト先の files/ の中だけ
          uploadPath: (ref) => resolveUploadRef(ref, { codeBase: app.getPath('userData'), projectRoot: args.projectRoot || null }),
        },
        cancelled,
        guard,
      );
    // 見えていないタブ（PR の確認・CLI のタブ）は、操作の間だけ窓の外で見せて押す。見えているタブは、ウィンドウが隠れていても描かせて押す
    if (!this.visible || tab !== this.active) return this.whileOffscreen(tab, drive);
    const r = await whileDrawn(wc, drive);
    return r.drawn ? r.value : { ok: false, reason: HIDDEN_WINDOW_REASON() };
  }

  /** 画面が移った。直前の手（同じタブ）があればその手の「着いた先」、無ければ移動として残す */
  private onMoved(tab: Tab, url: string): void {
    const args = this.args;
    const wc = tab.view.webContents;
    if (!args || args.common || wc.isDestroyed() || tab.ai) return;
    if (tab.skipNav > 0) {
      tab.skipNav -= 1;
      return;
    }
    const h = this.held;
    if (h && h.tab === tab && !tab.pendingHow) {
      h.entry.moved = { url, title: wc.getTitle() || undefined };
      return;
    }
    const by: Extract<HistoryEntry, { kind: 'nav' }>['how'] = tab.pendingHow ?? 'link';
    tab.pendingHow = null;
    const now = new Date();
    const id = newHistoryId(now);
    const entry: Extract<HistoryEntry, { kind: 'nav' }> = { id, t: now.toISOString(), account: args.account, device: args.device, kind: 'nav', url, title: wc.getTitle() || undefined, how: by };
    // 移動の写しは描き終わってから
    setTimeout(() => {
      void this.shoot(tab, id, now).then((shot) => {
        if (shot) entry.shot = shot;
        if (!entry.title && !wc.isDestroyed()) entry.title = wc.getTitle() || undefined;
        this.commit(entry);
      });
    }, 600);
  }

  /** 持っていた手を履歴に書く順番（押した順） */
  private commitChain: Promise<unknown> = Promise.resolve();

  private flushHeld(): void {
    const h = this.held;
    if (!h) return;
    clearTimeout(h.timer);
    this.held = null;
    // 写しを撮り終えた順ではなく、押した順に書く（続けて押すと後の手の写しが先に撮り終わることがある）
    this.commitChain = this.commitChain.then(() => h.shot.catch(() => undefined)).then((shot) => {
      if (shot && !h.entry.shot) h.entry.shot = shot;
      // 移った先の題は、移動の直後だと URL のまま（<title> がまだ）。書く直前に読み直す
      const wc = h.tab.view.webContents as WebContents | undefined;
      if (h.entry.moved && wc && !wc.isDestroyed() && wc.getURL() === h.entry.moved.url) h.entry.moved.title = wc.getTitle() || h.entry.moved.title;
      this.commit(h.entry);
    });
  }

  private commit(entry: HistoryEntry): void {
    if (!this.args || this.args.common) return;
    try {
      appendHistory(this.args.projectRoot, entry);
    } catch (e) {
      this.deps.log(t('履歴を書けませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
      return;
    }
    this.deps.emitHistory(entry);
  }

  /** 写しを撮る（見えているタブだけ。隠れたタブは描かれていない） */
  private async shoot(tab: Tab, id: string, at: Date): Promise<string | undefined> {
    const wc = tab.view.webContents as WebContents | undefined;
    const args = this.args;
    // 待つ間にタブが閉じると webContents が無くなる
    if (!wc || wc.isDestroyed() || !args || !this.visible || tab !== this.active) return undefined;
    try {
      const img = await wc.capturePage();
      // 認証アプリの QR（鍵そのもの）が写った写しはフォルダに残さない
      if (img.isEmpty() || (await this.secretShown(wc, img))) return undefined;
      const size = img.getSize();
      const small = size.width > SHOT_WIDTH ? img.resize({ width: SHOT_WIDTH }) : img;
      const file = historyShotPath(args.projectRoot, localDay(at), id);
      fs.writeFileSync(file, small.toJPEG(72));
      return file;
    } catch {
      return undefined;
    }
  }

  private log(entry: Omit<BrowserLog, 't' | 'account' | 'device'>): void {
    const args = this.args;
    if (!args) return;
    this.logbook.push({ t: new Date().toISOString(), account: args.account, device: args.device, ...entry });
    if (this.logbook.length > LOG_KEEP) this.logbook.splice(0, this.logbook.length - LOG_KEEP);
  }

  /** 時刻の範囲（ISO）に入る console・通信の失敗 */
  logs(from: string, to: string): BrowserLog[] {
    return this.logbook.filter((l) => l.t >= from && l.t <= to);
  }

  /** 要求を出したタブの id（webContents から。分からなければ undefined。今のタブに寄せない） */
  private tabIdOfContents(webContentsId: number | undefined): string | undefined {
    return webContentsId === undefined ? undefined : this.tabs.find((t) => !t.view.webContents.isDestroyed() && t.view.webContents.id === webContentsId)?.id;
  }

  private bumpFailed(webContentsId: number | undefined): void {
    const tab = this.tabs.find((t) => t.view.webContents.id === webContentsId) ?? this.active;
    if (!tab) return;
    tab.counts.failedRequests += 1;
    const h = this.held;
    if (h && h.tab === tab) h.entry.fails = (h.entry.fails ?? 0) + 1;
    this.emit();
  }

  // ---- ログイン状態の保存との同期 ----

  /** preload が origin ごとに 1 回だけ取りに来る: 保存してあった localStorage と IndexedDB */
  seedFor(origin: string): { localStorage: Array<{ name: string; value: string }>; indexedDB: StorageIndexedDB[] } | null {
    if (this.seeded.has(origin)) return null;
    this.seeded.add(origin);
    const o = this.storage.origins.find((x) => x.origin === origin);
    return o ? { localStorage: o.localStorage, indexedDB: o.indexedDB ?? [] } : null;
  }

  /**
   * 共通のセッションに、同じアカウントの別の端末から届いた Cookie を当てる（届いたホストの Cookie を入れ替える）。
   * 開いている間はメモリのセッションが正なので、ここで入れないと書き戻しで届いた分が消える
   */
  private cookieSyncFailed = false;

  // 呼び出し側が保存先のwithSessionStateを持つ。ここでは同じロックを取り直さない。
  async replaceCookies(byHost: Map<string, StorageCookie[]>): Promise<() => Promise<void>> {
    const ses = this.ses;
    if (!ses || !this.args?.common || this.args.fresh) return async () => {};
    if (this.cookieSyncFailed) throw new Error(t('共通のセッションのログイン状態を反映できませんでした。ブラウザを閉じて開き直してください'));
    const before = cookiesFromElectron(await ses.cookies.get({})).filter((c) => byHost.has(c.domain.replace(/^\./, '').toLowerCase()));
    const stored = this.storage;
    // Cookie の変更から保存までの待ち時間にも、人のログイン・ログアウトを受信で消さない。
    const saved = stored.cookies.filter((c) => byHost.has(c.domain.replace(/^\./, '').toLowerCase()));
    if (!sameStorageState({ cookies: before, origins: [] }, { cookies: saved, origins: [] })) {
      throw new Error(t('ログイン状態が変わったため、次の同期で共有し直します'));
    }
    const set = async (cookies: StorageCookie[]) => {
      for (const c of await ses.cookies.get({})) {
        const host = (c.domain ?? '').replace(/^\./, '').toLowerCase();
        if (byHost.has(host)) await ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`, c.name);
      }
      for (const c of cookiesToElectron(cookies)) await ses.cookies.set(c);
    };
    const restore = async () => {
      try { await set(before); this.storage = stored; }
      catch { this.cookieSyncFailed = true; throw new Error(t('共通のセッションのログイン状態を反映できませんでした。ブラウザを閉じて開き直してください')); }
    };
    try { await set([...byHost.values()].flat()); }
    catch { await restore(); throw new Error(t('共通のセッションのログイン状態を反映できませんでした。ブラウザを閉じて開き直してください')); }
    this.storage = replaceHostCookies(this.storage, byHost);
    return restore;
  }

  /** ほかのブラウザで変わった共通のログインを、このブラウザに入れる */
  async applySharedLogin(site: string, change: SharedLoginChange): Promise<void> {
    if (this.closing) return;
    await this.sharing?.receive(site, change);
  }

  private scheduleWriteBack(): void {
    if (this.closing) return;
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      void this.writeBack().catch((e) => this.deps.log(t('ログイン状態を書き戻せませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })));
    }, WRITE_BACK_DEBOUNCE_MS);
  }

  /**
   * いまのブラウザの状態（Cookie 全部と、見えているタブ・AI のタブの origin の localStorage・IndexedDB）を保存の形で。
   * AI のタブ（テストの実行など）は裏で動くので、人が別のサイトを見ていてもその分を取りこぼさない。同じ origin は見えているタブが先
   */
  private async exportState(also?: WebContents): Promise<StorageState | null> {
    const ses = this.ses;
    const active = this.active?.view.webContents;
    if (!ses || !active || active.isDestroyed()) return null;
    const deadline = Date.now() + EXPORT_STATE_MS;
    let cookies: StorageState['cookies'];
    try {
      cookies = cookiesFromElectron(await collectBefore(deadline, () => ses.cookies.get({})));
    } catch {
      // Cookie 全体を読めなかったときは、空のログアウトで保存を上書きしない。
      return null;
    }
    let origins = this.storage.origins;
    const read = [active, ...(also && also !== active ? [also] : []), ...this.tabs.filter((t) => t.ai && t !== this.active).map((t) => t.view.webContents)];
    const done = new Set<string>();
    for (const wc of read) {
      if (wc.isDestroyed()) continue;
      const url = wc.getURL();
      if (!/^https?:/.test(url)) continue;
      const origin = new URL(url).origin;
      if (done.has(origin)) continue;
      done.add(origin);
      try {
        const ls = (await collectBefore(deadline, () =>
          wc.executeJavaScript(
            '(() => { const o = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o.push({ name: k, value: localStorage.getItem(k) }); } return o; })()',
            true,
          ),
        )) as Array<{ name: string; value: string }>;
        // IndexedDB（Firebase Auth のトークン等）。読めなければ前に保存した分を持ち回す
        let idb: { databases: StorageIndexedDB[]; skipped: string[] } | undefined;
        try {
          idb = ((await collectBefore(deadline, () => wc.executeJavaScript(indexedDbCollectScript, true))) as typeof idb | null) ?? undefined;
        } catch {
          idb = undefined;
        }
        if (Array.isArray(ls)) origins = replaceOriginStorage(origins, origin, ls, idb);
      } catch {
        // ページが読み込み中・遷移中なら次の機会に
      }
    }
    return { cookies, origins };
  }

  /** いまの状態をすぐ保存へ（AI のタブを閉じる前に。裏のタブで変わった分を取りこぼさない） */
  async flushState(): Promise<void> {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    await this.writeBack().catch((e) => this.deps.log(t('ログイン状態を書き戻せませんでした: {error}', { error: e instanceof Error ? e.message : String(e) })));
  }

  /**
   * いまのブラウザの状態を保存ファイルへ（変わっていなければ書かない。ログアウト状態で上書きしない）。
   * 新しいセッションは一時の置き場へ（ログアウトもそのまま書く）
   */
  private async writeBack(): Promise<void> {
    const file = this.args && statePath(this.args);
    const write = () => this.writeBackNow();
    // 同じ保存ファイルを同じリポジトリのブランチ同士も使う（#1346）。読んで混ぜて書く間に、ほかのブラウザが割り込まないように
    return file ? withSessionState(file, write) : write();
  }

  private async writeBackNow(): Promise<void> {
    if (this.cookieSyncFailed) throw new Error(t('共通のセッションのログイン状態を反映できませんでした。ブラウザを閉じて開き直してください'));
    const args = this.args;
    const file = args && statePath(args);
    if (!args || !file) return;
    let exported = await this.exportState();
    if (!exported) return;
    const seen = readStorageStateForCompare(file);
    const prev = seen?.state ?? null;
    // 同じリポジトリの別のブランチのブラウザも同じファイルへ書く。このブラウザが前回から変えた Cookie・localStorage のキー・
    // IndexedDB のデータベースだけをファイルの今に重ねる（ほかで入れ直したログインを古いもので上書きしない #1346）
    const own = exported;
    if (!args.common && !args.fresh && prev) exported = mergeStorageState(this.ownBase ?? this.storage, exported, prev);
    // ログインの Cookie が残っているのに、前の保存で中身のあった IndexedDB（ログインのトークン等）が空になった分は前のまま残す
    const { state: next, kept } =
      !args.common && prev && hasCookiesFor(exported, args.baseUrl) ? keepEmptiedDatabases(prev, exported) : { state: exported, kept: [] as string[] };
    if (kept.length > 0) sessionLog(`keep-idb ${logIdentity(args)} file=${logFile(file)} emptied=[${kept.join(',')}]`);
    // 対象宛ての Cookie が無い（ログアウト・未ログイン）状態で、ログイン済みの保存を消さない。
    // 共通のセッションは対象が 1 つでない（既定のページは検索）ので、Cookie が 1 つも無い状態で消さない
    const loggedOut =
      !args.fresh &&
      prev !== null &&
      (args.common ? !this.deps.syncSessionLogout?.() && prev.cookies.length > 0 && next.cookies.length === 0 : hasCookiesFor(prev, args.baseUrl) && !hasCookiesFor(next, args.baseUrl));
    // 対象宛ての Cookie の一部（セッションの Cookie 等）が消えて、タブがログイン画面へ送られた = 追い出された。
    // 別の Cookie（表示の設定等）が残っていても、ログイン済みの保存をこの状態で上書きしない
    const lost = !args.common && prev ? lostCookiesFor(prev, next, args.baseUrl) : [];
    const bounced = lost.length > 0 && this.tabs.some((t) => !t.view.webContents.isDestroyed() && urlLooksLikeLogin(t.view.webContents.getURL(), args.baseUrl));
    const who = logIdentity(args);
    if (loggedOut || bounced) {
      sessionLog(`keep ${who} file=${logFile(file)} ${loggedOut ? 'reason=no-target-cookies' : `reason=cleared-on-login-screen lost=[${lost.join(',')}]`}`);
    } else if (seen && seen.text === storageStateText(next)) {
      this.storage = next;
      this.ownBase = own;
    } else if (prev || next.cookies.length > 0 || next.origins.length > 0) {
      writeStorageState(file, next);
      this.storage = next;
      this.ownBase = own;
      sessionLog(`write ${who} file=${logFile(file)} cookies=${next.cookies.length}${args.common ? '' : ` target=[${cookieNamesFor(next, args.baseUrl).join(',')}]`}${lost.length > 0 ? ` lost=[${lost.join(',')}]` : ''}${args.common ? '' : ` idb=[${indexedDbCounts(next, originOf(args.baseUrl)).join(',')}]`}`);
    }
    if (this.watchingLogin()) await this.checkLogin(next);
  }

  /** ログインできたかを見立てる間（ログイン待ち・人が送ったログインを持っている間・保存したログインを入れたあと。できなかった印もログインできたら消す） */
  private watchingLogin(): boolean {
    return Boolean(this.loginWait || this.pendingLogin || this.autoLogin);
  }

  /** 見えているタブがログイン画面か（URL の語か、見えるログインの欄 = パスワード・ユーザー名だけの画面・2 段階認証のコード）。読めなければ null */
  private async onLoginScreen(wc: WebContents, baseUrl: string): Promise<boolean | null> {
    const url = wc.getURL();
    if (!/^https?:/.test(url)) return null;
    if (urlLooksLikeLogin(url, baseUrl)) return true;
    const scan = await scanLogin(wc);
    if (scan) return scan.pw || scan.user || scan.code;
    // フォームの見立てが入らなかったページ・読み込み中はパスワード欄だけで見る
    try {
      return Boolean(
        await wc.executeJavaScript(
          "Array.from(document.querySelectorAll('input[type=password]')).some((e) => e.getClientRects().length > 0)",
          true,
        ),
      );
    } catch {
      return null;
    }
  }

  /**
   * ログイン待ち・人が送ったログインを持っている間: ログイン画面でなく、対象宛ての Cookie があれば「ログインできた」。
   * 人が送ったログインがあれば保存し（共通のセッションは「保存しますか」を出す）、待っていれば保存して saved
   */
  private async checkLogin(state: StorageState): Promise<void> {
    const deadline = Date.now() + EXPORT_STATE_MS;
    const w = this.loginWait;
    const args = this.args;
    const wc = this.active?.view.webContents;
    if (!args || !wc || wc.isDestroyed() || wc.isLoading()) return;
    // お試しの別の節へ移っただけでは成功扱いにせず、残っている Cookie でもログインを保存しない。
    if (outsideTryLogin(wc.getURL())) {
      this.pendingLogin = null;
      return;
    }
    // コードの入力待ち: 渡したタブで見る。コードの欄があるうち・探せないうちは待つ（ログイン画面に見えないコードの画面もある）
    const at = this.autoLogin === 'handed' ? this.handedAt : null;
    if (at) {
      if (this.active !== at.tab) return;
      const field = await collectBefore(deadline, () => scanLogin(wc)).then((x) => (x ? x.code : null)).catch(() => null);
      if (this.handedAt !== at || field !== false) {
        if (field && this.handedAt === at) at.seen = true;
        return;
      }
    }
    const onLogin = await collectBefore(deadline, () => this.onLoginScreen(wc, args.baseUrl)).catch(() => null);
    if (onLogin === null || this.args !== args || this.active?.view.webContents !== wc) return;
    if (onLogin) {
      if (w) w.loginUrl = wc.getURL();
      if (at) await this.dropHandedIfBounced(at, wc, args, deadline);
      return;
    }
    const pending = this.pendingLogin && Date.now() - this.pendingLogin.at < PENDING_LOGIN_MS ? this.pendingLogin : null;
    // 共通のセッションは対象が 1 つでないので、ログインを送ったサイト（入れたあとはいまのページ）宛ての Cookie を見る
    const authed = args.common
      ? hasAuthStateFor(state, pending?.cred.loginUrl ?? wc.getURL())
      : hasAuthStateFor(state, args.baseUrl) || (!w && this.loggedInElsewhere(args, state, wc.getURL(), pending?.cred.loginUrl));
    if (!authed) return;
    // コードの入力待ち: コードの欄を見てから消えた、または渡したときからログインの印が変わったときだけ「できた」と見る
    // （パスワードを送った直後の途中の画面で、途中の Cookie があるだけでは待ちを消さない）
    if (at) {
      const mark = at.seen ? null : await collectBefore(deadline, () => this.authMarkOf(wc)).catch(() => null);
      if (!at.seen && !mark) return;
      const now = mark?.mark ?? null;
      if (this.handedAt !== at || !handedLoginDone({ field: false, seen: at.seen, before: at.mark, now })) return;
    }
    this.pendingLogin = null;
    this.pendingUser = null;
    this.typedUser = null;
    // echo が入れたログインが通ったのか（自動ログインの見立ての途中）。開き直したタブが古い Cookie で「ログイン済み」に見えただけのときは違う
    this.loggedInByEcho = this.autoLogin === 'running';
    // コードの入力待ちを消す前に（消すと任せる案内も消える）
    this.mailCodeLoggedIn();
    this.setAutoLogin(null);
    this.savedLoginOffer = null;
    this.loginOffer = null;
    // 閉じた案内は、ログインできたサイトのものだけ戻す（ほかのサイトは閉じたまま）
    try {
      const done = new URL(pending?.cred.loginUrl ?? wc.getURL()).origin;
      this.savedLoginHidden.delete(done);
      // AI・CLI の失敗の回数を消すのは、人が打ってログインしたときだけ（ログインと関係の無い Cookie が残っているだけの
      // エラーの画面で消さない）。AI・CLI の頼みでログインできたときは fillSavedLoginFor が消す
      if (pending && !this.autoRunning && !this.savedLoginBusy) this.savedLoginFails.delete(done);
    } catch {
      // URL でなければ何も戻さない
    }
    // ログインできたので、次にログイン画面へ戻されたらすぐ入れてよい
    this.autoTriedAt = 0;
    this.handedBounces = 0;
    this.loggedInAt = Date.now();
    this.chosenNow = false;
    // 人が送った・人がコードを入れて通した: 人の手でログインしたので、弾かれた回数を数え直す
    if ((pending || at) && !this.autoRunning) this.autoBounces = 0;
    // echo がコードだけ入れている間（codeOnlyRun）の候補は人が打った ID・パスワードなので、保存してよい
    if (pending && (!this.autoRunning || this.codeOnlyRun)) this.rememberLogin(args, pending);
    else if (this.borrowedUser && !args.common) this.rememberBorrowedUser(args, this.borrowedUser);
    this.borrowedUser = null;
    this.emit();
    if (!w || this.loginWait !== w || args.fresh) return;
    const prev = readStorageState(args.storagePath);
    if (!prev || !sameStorageState(prev, state)) {
      writeStorageState(args.storagePath, state);
      this.storage = state;
    }
    writeLoginMeta(args.storagePath, { ...(w.loginUrl ? { loginUrl: w.loginUrl } : {}), savedAt: new Date().toISOString() });
    this.loginWait = null;
    w.resolve({ saved: true });
  }

  /** テスト先の URL と違うホストで、人が送った・echo が入れたログインが通ったか（otherHostLoginUrl） */
  private loggedInElsewhere(args: BrowserOpenArgs, state: StorageState, pageUrl: string, sentUrl: string | undefined): boolean {
    const sp = loginStorageOf(args);
    const saved = sp ? readSavedLogin(sp) : null;
    const loginUrl = sentUrl ?? (this.autoLogin === 'running' ? saved?.loginUrl : undefined);
    const site = otherHostLoginUrl({ loginUrl, pageUrl, savedOrigin: saved?.origin });
    return site !== null && hasAuthStateFor(state, site);
  }

  /**
   * 人が送ってログインできたログインを保存する。テスト先のアカウント（新しいアカウントは一時の置き場の隣）はそのまま保存し、
   * 共通のセッションは保存しているものと違うときだけ「保存しますか」を出す（Chrome と同じ）。置き場の無いセッションは保存しない
   */
  private rememberLogin(args: BrowserOpenArgs, pending: { cred: LoginCredential; tab: Tab }): void {
    try {
      if (args.common) {
        const sp = commonLoginPath(commonLoginsDir(args.storagePath), pending.cred.origin);
        if (!sp || sameAsSaved(sp, pending.cred)) return;
        void this.askToSave(args, pending);
        return;
      }
      if (args.login) {
        // 選んだログイン情報と別の人・別のサイトのログインで、そのアカウントの保存を上書きしない
        const to = typedLoginGoesTo(pending.cred, { origin: readSavedLogin(args.login.storagePath)?.origin, username: readLoginSecrets(args.login.storagePath)?.username });
        if (to === 'none') return;
        if (to === 'own' || to === 'unknown') args = this.dropLogin(args);
        if (to === 'unknown') return;
      }
      const sp = loginStorageOf(args);
      if (sp && saveLogin(sp, pending.cred)) {
        this.deps.log(t('ログインを保存しました（{host}。次から自動でログインします）', { host: hostOf(pending.cred.origin) }));
        this.deps.onAccountsChanged?.();
      }
    } catch (e) {
      this.deps.log(t('ログインを保存できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /** 人が送ったユーザー名と保存したパスワードでログインできた: ユーザー名を保存に足す（同じアカウントの保存のときだけ） */
  private rememberBorrowedUser(args: BrowserOpenArgs, b: { sp: string; origin: string; username: string }): void {
    if (loginStorageOf(args) !== b.sp) return;
    try {
      if (addLoginUsername(b.sp, b.origin, b.username)) this.deps.log(t('ログインを保存しました（{host}。次から自動でログインします）', { host: hostOf(b.origin) }));
    } catch (e) {
      this.deps.log(t('ログインを保存できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  /** 共通のセッション: ログインできたページの写しを撮ってから、その上のモーダルで「保存しますか」を聞く */
  private async askToSave(args: BrowserOpenArgs, pending: { cred: LoginCredential; tab: Tab }): Promise<void> {
    const backdrop = await this.backdropOf(pending.tab);
    if (this.args !== args || !this.tabs.includes(pending.tab)) return;
    this.savePromptAt = { cred: pending.cred, tab: pending.tab, ...(backdrop ? { backdrop } : {}) };
    this.showActive();
    this.emit();
  }

  /** 見えているタブで「パスワードを保存しますか」を聞いていればそのサイトの表示名（CLI・AI の status と、操作を止める判断に） */
  get savePromptHere(): string | null {
    return this.savePromptAt && this.savePromptAt.tab === this.active ? hostOf(this.savePromptAt.cred.origin) : null;
  }

  /** 共通のセッション: 「保存しますか」に答えた（save = 保存する、false = 保存しない）。聞いたタブが見えているときだけ */
  answerSavePrompt(save: boolean): { ok: true } | { ok: false; error: string } {
    const at = this.savePromptAt;
    const args = this.args;
    if (!at || !args?.common || at.tab !== this.active) return { ok: false, error: t('見えているタブでは、パスワードを保存するかを聞いていません') };
    let result: { ok: true } | { ok: false; error: string } = { ok: true };
    this.savePromptAt = null;
    this.showActive();
    // 答えたらページに焦点を戻す（モーダルを出す前と同じく、そのままキーで操作を続けられる）
    if (!at.tab.view.webContents.isDestroyed()) at.tab.view.webContents.focus();
    if (save) {
      try {
        const origin = saveCommonLogin(commonLoginsDir(args.storagePath), at.cred);
        if (!origin) throw new Error(t('サイトが読めません'));
        this.deps.log(t('ログインを保存しました（{host}）', { host: hostOf(origin) }));
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        this.deps.log(t('ログインを保存できませんでした: {error}', { error }));
        result = { ok: false, error: t('ログインを保存できませんでした: {error}', { error }) };
      }
    }
    this.emit();
    return result;
  }

  /**
   * 保存したログインがあって自動が入っていれば、そのサイトのログイン画面に当たったところで入れて送る（テスト先のアカウント）。
   * 2 段階認証のコードだけの画面（URL がログインらしいとき）も、認証アプリの鍵があればコードを入れる。
   * 同じ画面で続けて入れない（できなかったら人に渡したまま、人がログインすれば保存し直す）
   */
  private async maybeAutoLogin(): Promise<void> {
    const args = this.args;
    const wc = this.active?.view.webContents;
    if (!args || !wc || wc.isDestroyed() || wc.isLoading() || this.autoRunning) return;
    this.dropHandedIfMoved();
    // 2 段階認証のコードの画面: 人が ID とパスワードを打ったブラウザでも（保存したログインが無くても）、その人の鍵が決まれば
    // コードを入れて送る。鍵はサイト × ログイン ID で 1 か所なので、同じ人ならどのブラウザでも同じ鍵で通れる
    if (await this.maybeFillCode(args, wc)) return;
    // 共通のセッションは勝手に入れない。保存したログインがあれば案内だけ出し、人が押したら入れる（fillSavedLogin）
    if (args.common) return this.offerSavedLogin(args, wc);
    if (args.login && humanLoggedOut({ loggedInAt: this.loggedInAt, humanAt: this.humanAt }) && (await this.onLoginScreen(wc, args.baseUrl))) {
      if (this.args !== args) return;
      this.dropLogin(args);
      return this.maybeAutoLogin();
    }
    if (args.fresh) await this.offerLogins(args, wc);
    if (this.args !== args || this.autoRunning) return;
    // コードの欄を人に渡したあとは入れ直さない（最初からやり直すと、人が打っているコードの欄が消える）
    if (this.autoLogin === 'handed') return;
    if (Date.now() - this.autoTriedAt < AUTO_RETRY_MS || this.autoBounces >= AUTO_BOUNCE_MAX || this.handedBounces > HANDED_BOUNCE_MAX) return;
    const url = wc.getURL();
    const origin = originOf(url);
    // アカウントは保存ファイル、新しいアカウントは一時の置き場の隣（置き場の無いものは保存していない）
    const sp = loginStorageOf(args);
    if (!sp || !/^https?:/.test(origin)) return;
    const login = readSavedLogin(sp);
    // 入切はパスワードの保存とは別に持つ（パスキーだけのアカウントでも切れる）
    if (!loginAutoOf(sp) && !this.chosenNow) return;
    // パスワードを保存していないサイトでも、ページが入力欄の候補にパスキーを頼んでいて echo に鍵があれば、それでログインする
    const tab = this.active;
    if (!login || (origin !== login.origin && this.passkeyOffered(tab))) {
      if (!tab || !this.passkeyOffered(tab) || !(await this.onLoginScreen(wc, args.baseUrl))) return;
      if (args.quiet || !this.mayAutoLoginNow()) return;
      await this.runPasskeyLogin(args, tab);
      return;
    }
    const scan = await scanLogin(wc);
    const codeScreen = Boolean(scan?.code && !scan.pw);
    if (origin !== login.origin) return;
    if (!(await this.onLoginScreen(wc, args.baseUrl))) return;
    const secrets = readLoginSecrets(sp);
    // 保存した人とは別の人が手でログインしている途中のコードの画面: 保存した人のコードを入れない
    const typed = codeScreen && tab ? this.typedLogin(tab) : null;
    if (typed && !sameLoginUser(typed.username, secrets?.username)) return;
    // 鍵のあるコードの画面は maybeFillCode だけが入れる（コードを打つ間隔と、ログインする人の ID と違う鍵を断るのはそちらで見る）。
    // そこで入れなかったのに、ここでコードだけ入れ直さない
    if (codeScreen && urlLooksLikeLogin(url, args.baseUrl) && this.codeKeyFor(args, origin, secrets?.username)) return;
    if (!secrets?.password && tab && this.passkeyOffered(tab)) {
      if (!args.quiet && this.mayAutoLoginNow()) await this.runPasskeyLogin(args, tab);
      return;
    }
    if (!secrets?.password) {
      // 確認で拒否された・キーチェーンから消えた。黙って止まると自動ログインが効いているように見える
      this.autoLogin = 'failed';
      this.loginLost = loginValueLost(sp);
      this.deps.log(t('自動でログインできませんでした: 保存した値を読めません。ログインし直してください'));
      this.emit();
      return;
    }
    // ユーザー名を保存していないログイン（ユーザー名とパスワードが別の画面のサイトで、ユーザー名を拾えなかった前の版の保存など）:
    // ユーザー名の画面では始めない（人が入れる）。次のパスワードの画面で、人がこのサイトで送ったユーザー名と組にして続ける
    const human = secrets?.password && !secrets.username ? this.humanUserFor(origin) : '';
    const fill = human ? { ...secrets, username: human } : (secrets ?? {});
    // 見えるパスワード欄・コードの欄がまだ無い画面では始めない（欄が出たらページから知らせが来て、見立て直す）
    if (waitsForHumanUser(scan, fill)) return;
    if (this.autoRunning || this.args !== args) return;
    if (!this.mayAutoLoginNow()) return;
    // ログインできたら、人が送ったユーザー名を保存に足す（次からはユーザー名の画面から入れる）
    this.borrowedUser = human ? { sp, origin, username: human } : null;
    const result = await this.runSavedLogin(args, sp, login, fill);
    if (result?.kind === 'failed') this.borrowedUser = null;
  }

  /** 人がこのサイトのユーザー名だけの画面で送ったユーザー名（PENDING_LOGIN_MS 以内）。無ければ '' */
  private humanUserFor(origin: string): string {
    const u = this.pendingUser;
    return u && u.origin === origin && Date.now() - u.at < PENDING_LOGIN_MS ? u.username : '';
  }

  /**
   * コードの画面（コードの欄があってパスワードの欄が無い）に着いたら、このサイトの鍵でコードを入れて送る。
   * 鍵が決まらない（無い・誰のものか分からない）ときは何もしない（人が枠の下の「入力」から打つ・選ぶ）。
   * 同じタブの同じサイトでは CODE_RETRY_MS に 1 回だけ（失敗のたびに URL が変わるページでも打ち続けない）。
   * 自動ログインを切ったアカウントでは入れない。ログインする人（codeUserOf）の鍵だと分からなければ使わない。入れ始めたら true
   */
  private async maybeFillCode(args: BrowserOpenArgs, wc: WebContents): Promise<boolean> {
    const tab = this.active;
    if (!tab || this.autoRunning || this.autoLogin === 'handed') return false;
    const url = wc.getURL();
    const origin = originOf(url);
    if (!/^https?:/.test(origin)) return false;
    const sp = args.common ? null : loginStorageOf(args);
    if (sp && !loginAutoOf(sp) && !this.chosenNow) return false;
    const k = `${tab.id} ${origin}`;
    if (Date.now() - (this.codeTried.get(k) ?? 0) < CODE_RETRY_MS) return false;
    const scan = await scanLogin(wc);
    if (!scan?.code || scan.pw || this.autoRunning || this.args !== args || this.active !== tab) return false;
    this.codeTried.set(k, Date.now());
    // コードだけ入れるのは「ID とパスワードを入れた」に数えない（間隔は codeTried で別に取る）。切れたセッションでコードの画面が
    // 一瞬出てログイン画面に戻されたとき（開き直したタブがコードの画面のまま戻った等）、ログイン画面で 1 分待たずに入れるように
    if (!this.mayAutoLoginNow(false)) return false;
    const { user, ignoreChosen } = this.codeUserOf(args, tab, origin);
    if (!this.codeKeyFor(args, origin, user, ignoreChosen)) {
      // 鍵が無い・誰のものか決まらない: 右の「認証」タブで人が選ぶ・登録する。
      // 登録してあるのが別の人の鍵だけなら開かない（使わない鍵を勧めない。メールのコードの人かもしれない）。
      // このブラウザで人が選んだことのある鍵なら開く（鍵の名前とログインの ID の書き方が違うだけの人）
      const entries = authenticatorsFor(authenticatorsDir(), origin);
      const bind = ignoreChosen ? null : totpBindPath(args);
      const chosen = bind ? chosenAuthenticator(bind, origin) : undefined;
      const others = entries.length > 0 && entries.every((a) => a.id !== chosen && isOthersKey(a, user));
      this.codeNeed = others ? null : { tab, origin };
      this.emit();
      return false;
    }
    this.codeNeed = null;
    // コードだけ入れる（ユーザー名・パスワードは渡さない。ID は鍵の照らし合わせだけに使う）。鍵のサイトのページにだけ打つ
    this.codeOnlyRun = true;
    try {
      const r = await this.runSavedLogin(args, sp ?? '', { origin }, user ? { username: user } : {}, () => (wc.isDestroyed() ? null : wc));
      if (r?.kind === 'back-to-login') {
        // コードの画面でなくなった（切れたセッションのコードの画面など）: この試しはコードを打った数に入れない。
        // ID・パスワードのあとに出るコードの画面で、間隔に断られて止まらないように
        this.codeTried.delete(k);
        queueMicrotask(() => void this.maybeAutoLogin());
      }
    } finally {
      this.codeOnlyRun = false;
    }
    return true;
  }

  /** このタブで今送ったログイン（typedUser）。送っていなければ null */
  private typedLogin(tab: Tab): { username?: string; idOnly?: boolean } | null {
    const t = this.typedUser;
    return t && t.tab === tab && Date.now() - t.at < PENDING_LOGIN_MS ? t : null;
  }

  /** コードの画面でログインしている人の ID（決め方は core の codeLoginUser）。保存したログインは同じサイトのものだけ見る（キーチェーンは保存があるときだけ読む） */
  private codeUserOf(args: BrowserOpenArgs, tab: Tab | null, origin: string): { user?: string; ignoreChosen: boolean } {
    const sp = args.common ? commonLoginPath(commonLoginsDir(args.storagePath), origin) : loginStorageOf(args);
    const saved = sp && readSavedLogin(sp) ? readLoginSecrets(sp)?.username : undefined;
    return codeLoginUser(tab ? this.typedLogin(tab) : null, saved);
  }

  /**
   * 自動ログインで使う認証アプリの鍵（決め方は core の autoAuthenticator: ログインする人 = user の鍵か、このブラウザで人が選んだ鍵）。
   * 決まらなければ使わず、コードの欄で人に渡す。ignoreChosen = このブラウザで選んだ鍵を見ない（codeLoginUser）
   */
  private codeKeyFor(args: BrowserOpenArgs, origin: string, user?: string, ignoreChosen = false): { params: TotpParams; origins: string[] } | null {
    if (!/^https?:/.test(origin)) return null;
    this.migrateTotp(args, origin, false);
    return totpKeyFor(authenticatorsDir(), origin, { bind: ignoreChosen ? null : totpBindPath(args), user });
  }

  /**
   * 自動ログインを始めてよいか（stamp なら始めた時刻を残す）。ログインできた直後に人の操作なしで戻された: 対象側で弾かれている。
   * 続くなら入れるのをやめて人に渡す（人がログインするか、頼まれたら解く）
   */
  private mayAutoLoginNow(stamp = true): boolean {
    if (this.autoRunning) return false;
    this.loginLost = false;
    const now = Date.now();
    if (stamp) this.autoTriedAt = now;
    // 弾かれたと数えるのは、echo が入れたログインが通った直後に戻されたときだけ（開き直しで残っていた切れた Cookie は数えない）
    if (!this.loggedInByEcho || now - this.loggedInAt >= AUTO_BOUNCE_MS || this.humanAt > this.loggedInAt) this.autoBounces = 0;
    else if (++this.autoBounces >= AUTO_BOUNCE_MAX) {
      this.autoLogin = 'failed';
      this.deps.log(t('自動でログインできませんでした: ログインしてもすぐログイン画面に戻されます'));
      this.emit();
      return false;
    }
    return true;
  }

  /**
   * ページが入力欄の候補に頼んだパスキーを、echo の鍵で返してログインする（テスト先の自動ログイン・共通のセッションの「ログインする」）。
   * パスキーは使うたびに人の確認（Touch ID / Mac のパスワード）を挟む。できたかは Cookie と画面で見立てる（checkLogin）
   */
  private async runPasskeyLogin(args: BrowserOpenArgs, tab: Tab): Promise<AutofillResult> {
    this.autoRunning = true;
    this.autoLogin = 'running';
    this.pendingLogin = null;
    this.emit();
    let ok = false;
    try {
      ok = await this.answerPasskeyOffer(tab);
    } finally {
      this.autoRunning = false;
    }
    if (this.args !== args) return { kind: 'failed', reason: t('ブラウザが閉じました') };
    if (!ok) {
      const reason = t('パスキーを使う確認ができませんでした');
      this.autoLogin = 'failed';
      this.deps.log(t('自動でログインできませんでした: {reason}', { reason }));
      this.emit();
      return { kind: 'failed', reason };
    }
    this.settleAfterFill(args);
    this.scheduleWriteBack();
    this.emit();
    return { kind: 'done' };
  }

  /** 入れ終えた: できたかは Cookie と画面で見立てる（checkLogin）。決まらないまま時間が過ぎたら、できなかったことにする */
  private settleAfterFill(args: BrowserOpenArgs): void {
    this.autoLogin = 'running';
    const seq = ++this.settleSeq;
    setTimeout(() => {
      // 後から始めた入力（コードの画面のあとのログイン画面など）の途中で、前の入力の見立てを失敗にしない
      if (this.args !== args || this.autoLogin !== 'running' || seq !== this.settleSeq) return;
      // 確かめられなかったので、借りたユーザー名は保存に足さない（あとで別の方法で入っても、確かめていない組を覚えない）
      this.borrowedUser = null;
      this.setAutoLogin('failed');
      this.deps.log(t('自動でログインできませんでした: 入れて送ってもログインできたことを確かめられませんでした'));
      this.emit();
    }, AUTO_SETTLE_MS);
  }

  /**
   * コードの入力待ち（handed）のまま、渡したタブが閉じた・渡したサイトでなくなったら待ちをやめる。
   * 同じサイトのうちは、コードの画面がログイン画面に見えなくても待ち続ける（できたら checkLogin で消える）
   */
  private dropHandedIfMoved(): void {
    if (this.autoLogin !== 'handed') return;
    const at = this.handedAt;
    const wc = at && this.tabs.includes(at.tab) ? at.tab.view.webContents : null;
    if (at && wc && !wc.isDestroyed() && originOf(wc.getURL()) === at.origin) return;
    this.setAutoLogin(null);
    this.emit();
  }

  /**
   * コードの入力待ち: コードの欄を見てから消えて、同じサイトの最初のログイン画面（パスワード・ユーザー名の欄が見える）に戻された
   * （コードが通らなかった・時間切れ）。待ちをやめて、自動ログイン（共通のセッションは「ログインする」の案内）がまた出るようにする。
   * 欄を隠してコードを確かめている途中の画面では入れ直さない（ログインの欄が見えない）。入れ直しは HANDED_BOUNCE_MAX 回まで
   */
  private async dropHandedIfBounced(at: HandedAt, wc: WebContents, args: BrowserOpenArgs, deadline: number): Promise<void> {
    if (!at.seen || this.active !== at.tab) return;
    const start = await collectBefore(deadline, () => scanLogin(wc)).then((x) => (x ? x.pw || x.user : null)).catch(() => null);
    if (start === null) return;
    if (this.handedAt !== at || this.active !== at.tab || this.args !== args) return;
    if (!handedBounced({ field: false, seen: at.seen, onLogin: true, start })) return;
    if (!args.common && ++this.handedBounces > HANDED_BOUNCE_MAX) {
      this.setAutoLogin('failed');
      this.deps.log(t('自動でログインできませんでした: コードを入れてもログイン画面に戻されます'));
      this.emit();
      return;
    }
    this.setAutoLogin(null);
    this.autoTriedAt = 0;
    this.emit();
    void this.maybeAutoLogin();
  }

  /** コードの入力待ちか（await のあとに読み直す用。型の絞り込みを効かせない） */
  private handed(): boolean {
    return this.autoLogin === 'handed';
  }

  /** コードの入力待ちなら、待ちをやめる */
  private clearHanded(): void {
    if (this.autoLogin !== 'handed') return;
    this.setAutoLogin(null);
    this.emit();
  }

  /** autoLogin を変える（handed 以外にしたら渡した先の印も消す） */
  private setAutoLogin(v: 'running' | 'handed' | 'failed' | null, at: HandedAt | null = null): void {
    this.autoLogin = v;
    this.handedAt = v === 'handed' ? at : null;
    // 任せる案内・入れられなかったわけは、コードの入力待ちの間だけ出す
    if (v === 'failed' || (v !== 'handed' && (this.mailCodeAt?.phase === 'offer' || this.mailCodeAt?.phase === 'handed'))) this.mailCodeAt = null;
  }

  /** 共通のセッション: 見えているタブがログイン画面で、そのサイトに保存したログインがあれば案内を出す（無ければ消す） */
  private async offerSavedLogin(args: BrowserOpenArgs, wc: WebContents): Promise<void> {
    const tab = this.active;
    if (!tab || tab.view.webContents !== wc) return;
    const origin = await this.savedLoginOriginFor(args, wc);
    // 見立てている間にタブを切り替えた・閉じた: 切り替えた先で見立て直すので、古い結果は使わない
    if (this.args !== args || this.active !== tab) return;
    const prev = this.savedLoginOffer;
    const next = origin && !this.savedLoginHidden.has(origin) ? { origin, tab } : null;
    if (prev?.origin === next?.origin && prev?.tab === next?.tab) return;
    this.savedLoginOffer = next;
    // 別のページ・タブに移った: 前のログインの失敗の印は消す（同じログイン画面のままなら残し、押し直せるようにする）
    if (this.autoLogin === 'failed' && !this.autoRunning) this.autoLogin = null;
    this.emit();
  }

  /** このブラウザを、選んだログイン情報から切り離す（人がログアウトした・別の人として手でログインした） */
  private dropLogin(args: BrowserOpenArgs): BrowserOpenArgs {
    const { login: _login, ...rest } = args;
    this.args = { ...rest, account: DEFAULT_ACCOUNT };
    this.chosenNow = false;
    this.autoTriedAt = 0;
    this.loggedInAt = 0;
    this.emit();
    return this.args;
  }

  /** 名前の無いブラウザのログイン画面: このサイトのログインを保存してあるアカウントを、選べるように出す（無ければ消す） */
  private async offerLogins(args: BrowserOpenArgs, wc: WebContents): Promise<void> {
    const tab = this.active;
    if (!tab || tab.view.webContents !== wc || wc.isDestroyed()) return;
    const origin = originOf(wc.getURL());
    // 選んだ情報で入れている間・このブラウザ自身が保存したログインを持っているときは聞かない
    const settled = args.login ? this.autoLogin !== 'failed' && (this.chosenNow || (loginAutoOf(args.login.storagePath) && readSavedLogin(args.login.storagePath) !== null)) : Boolean(args.stash && readSavedLogin(args.stash)?.origin === origin);
    const refs = settled || !/^https?:/.test(origin) ? [] : (this.deps.loginsFor?.(args.projectRoot, origin) ?? []);
    const shown = refs.length > 0 && (await this.onLoginScreen(wc, args.baseUrl)) === true;
    if (this.args !== args || this.active !== tab || (!shown && !this.loginOffer)) return;
    this.loginOffer = shown ? { tab, refs } : null;
    this.emit();
  }

  /** 人がログイン情報を選んだ: このブラウザで使うものとして覚え、そのままログインする */
  async chooseLogin(account: string): Promise<void> {
    const at = this.loginOffer;
    const ref = at?.refs.find((x) => x.account === account);
    if (!this.args?.fresh || !at || !ref || at.tab !== this.active || this.autoRunning) return;
    this.args = { ...this.args, account: ref.account, login: ref };
    this.chosenNow = true;
    this.loginOffer = null;
    this.setAutoLogin(null);
    this.autoTriedAt = 0;
    this.autoBounces = 0;
    this.loggedInAt = 0;
    this.emit();
    await this.maybeAutoLogin();
  }

  /** このブラウザで（開いてから・選んでから）ログインできたか */
  get loggedIn(): boolean {
    return this.loggedInAt > 0;
  }

  /** そのタブのページがログイン画面で、そのサイトに保存したログインがあればその origin */
  private async savedLoginOriginFor(args: BrowserOpenArgs, wc: WebContents): Promise<string | null> {
    if (wc.isDestroyed()) return null;
    let origin: string;
    try {
      origin = new URL(wc.getURL()).origin;
    } catch {
      return null;
    }
    const sp = commonLoginPath(commonLoginsDir(args.storagePath), origin);
    const login = sp ? readSavedLogin(sp) : null;
    // パスワードを保存したサイト、またはページが入力欄の候補にパスキーを頼んでいて echo に鍵があるサイト
    const passkey = this.passkeyOffered(this.tabs.find((x) => x.view.webContents === wc));
    if ((!login || login.origin !== origin) && !passkey) return null;
    return (await this.onLoginScreen(wc, args.baseUrl)) ? origin : null;
  }

  /**
   * 共通のセッション: 人が押した保存したログインを入れる。案内を出したタブが見えていて、
   * そのタブがまだ同じサイトのログイン画面のときだけ（ほかのタブ・ページには流さない）
   */
  async fillSavedLogin(): Promise<void> {
    const offer = this.savedLoginOffer;
    if (!offer || offer.tab !== this.active || this.savedLoginBusy) return;
    await this.fillSavedOn(offer.tab, offer.origin);
  }

  /**
   * 共通のセッション: AI・CLI が頼んだ保存したログインを入れる（人が「ログインする」を押すのと同じ明示的な操作）。
   * 見えているタブがログイン画面で、そのサイトに保存したログインがあるときだけ。人が案内を閉じていても入れる
   * （頼んだのは AI・CLI の側）。入れた後、そのタブでログインできたか・できなかったかまで待ち、結果とそのタブの画面を返す。
   * stopped が立ったら次の手の前でやめる。同じサイトで続けて SAVED_FAIL_MAX 回できなければ、人がログインするまで流さない
   */
  async fillSavedLoginFor(by: string, stopped: () => boolean): Promise<{ result: ControlLoginResult; page: PageView | null }> {
    const args = this.args;
    const tab = this.active;
    if (!args?.common || !tab) return { result: { kind: 'none', reason: t('見えているタブが共通のセッションではありません（テスト先のアカウントは保存したログインで自動でログインします）') }, page: null };
    if (this.autoRunning || this.savedLoginBusy) return { result: { kind: 'failed', reason: t('いまログインを入れている最中です') }, page: null };
    if (this.handed()) return { result: { kind: 'handed', reason: t('コードの入力待ちです。人がコードを入れ終えるまで流し直しません') }, page: null };
    if (isHumanOnlyTab(tab.id)) return { result: { kind: 'none', reason: t('このタブは Google ドライブのファイルを選ぶ画面なので、読んだり操作したりできません。人が選び終えるまで待つ') }, page: null };
    const wc = tab.view.webContents;
    this.savedLoginBusy = true;
    let origin: string | null = null;
    let result: ControlLoginResult;
    try {
      origin = await this.savedLoginOriginFor(args, wc);
      if (!origin || this.args !== args || this.active !== tab) result = { kind: 'none', reason: t('見えているタブのページは、保存したログインのあるサイトのログイン画面ではありません') };
      else if (this.passkeyOffered(tab) && !readSavedLogin(commonLoginPath(commonLoginsDir(args.storagePath), origin) ?? ''))
        // パスキーは人の確認（Touch ID）が要るので、AI・CLI からは使わない（待ち続けない）
        result = { kind: 'none', reason: t('このサイトはパスキーだけを保存しています。パスキーは人の確認が要るので、人が枠の上の「ログインする」を押す') };
      else if ((this.savedLoginFails.get(origin) ?? 0) >= SAVED_FAIL_MAX)
        result = { kind: 'failed', reason: t('このサイトでは続けて {n} 回ログインできませんでした。人がログインしてください（保存した値が古いかもしれません）', { n: SAVED_FAIL_MAX }) };
      else result = await this.fillSavedAndSettle(args, tab, origin, stopped);
    } finally {
      this.savedLoginBusy = false;
    }
    if (origin && result.kind !== 'none') {
      // 数えるのは、ログインまで届かなかった試し全部（人の手に渡した handed も。コードの欄が出る前にパスワードで弾かれていても
      // handed になるので）。人が止めたものは数えない。ログインできたら（人が続きを済ませても checkLogin で）消す
      if (result.kind === 'logged-in') this.savedLoginFails.delete(origin);
      else if (!stopped()) this.savedLoginFails.set(origin, (this.savedLoginFails.get(origin) ?? 0) + 1);
      // 値は書かない。誰が・どのサイトで・どう終わったかだけ
      this.deps.log(
        t('{by} が保存したログインを使いました（{host}）: {result}', {
          by,
          host: hostOf(origin),
          result: result.kind === 'logged-in' ? t('ログインできました') : result.reason,
        }),
      );
    }
    // 返す画面は頼んだタブのもの（途中で人が別のタブに切り替えていても）
    let page: PageView | null = null;
    if (!wc.isDestroyed()) {
      try {
        await ensurePageTools(wc);
        page = await readPage(wc);
      } catch {
        page = null;
      }
    }
    if (page && tab !== this.active) page = { ...page, outline: `${t('（このタブは見えていません。人が別のタブに切り替えました）')}\n${page.outline}` };
    return { result, page };
  }

  /** 流して、そのタブでログインできたかを見立てるまで待つ */
  private async fillSavedAndSettle(args: BrowserOpenArgs, tab: Tab, origin: string, stopped: () => boolean): Promise<ControlLoginResult> {
    const wc = tab.view.webContents;
    // 流す前のログインの印（そのタブのページ宛ての Cookie と、そのタブの localStorage・IndexedDB）。
    // ログインできたかは、頼んだタブでこれが変わったかで見る（見えているかどうか・ほかのタブのログインに左右されない）
    const before = await this.authMarkOf(wc);
    const ran = await this.fillSavedOn(tab, origin, stopped, false);
    if (!ran) return { kind: 'failed', reason: t('保存したログインを入れられませんでした') };
    if (ran.kind === 'failed') return ran;
    if (ran.kind === 'back-to-login') return { kind: 'failed', reason: t('ログイン画面に戻されました（入れるパスワードを保存していません）') };
    if (ran.kind === 'handed') return { kind: 'handed', reason: t('コードの欄は人が入れます（認証アプリの鍵を保存していない・コードの区切りが過ぎた）') };
    // 流し終えた: できたかは頼んだタブで見る。見えているならアプリの見立て（Cookie と画面、checkLogin）も待つ
    for (const until = Date.now() + AUTO_SETTLE_MS + 2_000; Date.now() < until; ) {
      if (this.args !== args || this.closing) return { kind: 'failed', reason: t('ブラウザが閉じました') };
      if (wc.isDestroyed() || !this.tabs.includes(tab)) return { kind: 'failed', reason: t('ログインしていたタブが閉じられました') };
      if (stopped()) return { kind: 'failed', reason: t('やめました（送信までは済んでいます。browser read で画面を確かめる）') };
      if (!wc.isLoading() && (await this.onLoginScreen(wc, args.baseUrl)) === false) {
        // パスワード欄の無いエラーの画面に移っただけでは、ログインできたことにしない（印が増えた・変わったときだけ）
        const now = await this.authMarkOf(wc);
        if (now && now.any && now.mark !== before?.mark) return { kind: 'logged-in' };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { kind: 'failed', reason: t('手順を流しましたが、ログインできたことを確かめられませんでした（browser read で画面を確かめる）') };
  }

  /** 見えているタブが共通のセッションのログイン画面で、そのサイトの保存したログインがあればサイトの表示名（案内を閉じていても） */
  async savedLoginHere(): Promise<string | null> {
    const args = this.args;
    const wc = this.active?.view.webContents;
    if (!args?.common || !wc) return null;
    const origin = await this.savedLoginOriginFor(args, wc);
    return origin ? hostOf(origin) : null;
  }

  /**
   * そのタブのページのログインの印（ページ宛ての Cookie と、そのタブの localStorage・IndexedDB の中身）の要約。
   * 比べるだけに使い、外には出さない。any = 何か 1 つでもある。読めなければ null
   */
  private async authMarkOf(wc: WebContents): Promise<{ mark: string; any: boolean } | null> {
    const ses = this.ses;
    if (!ses || wc.isDestroyed()) return null;
    const url = wc.getURL();
    if (!/^https?:/.test(url)) return null;
    try {
      const cookies = (await ses.cookies.get({ url })).map((c) => `${c.domain ?? ''}|${c.name}=${c.value}`).sort();
      const ls = (await wc.executeJavaScript(
        '(() => { const o = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o.push(k + "=" + localStorage.getItem(k)); } return o.sort(); })()',
        true,
      )) as string[];
      let idb: unknown = null;
      try {
        idb = await wc.executeJavaScript(indexedDbCollectScript, true);
      } catch {
        idb = null;
      }
      const idbCount = (idb as { databases?: unknown[] } | null)?.databases?.length ?? 0;
      const mark = crypto.createHash('sha256').update(JSON.stringify([new URL(url).origin, cookies, ls, idb])).digest('hex');
      return { mark, any: cookies.length > 0 || ls.length > 0 || idbCount > 0 };
    } catch {
      return null;
    }
  }

  /**
   * そのタブに、そのサイトの保存したログインを流す。流せなかったら null。
   * コードの入力待ちの間は流し直さない（最初からやり直すと、人が打っているコードの欄が消える。× で待ちをやめてから）
   */
  private async fillSavedOn(tab: Tab, origin: string, stopped: () => boolean = () => false, byHuman = true): Promise<AutofillResult | null> {
    const args = this.args;
    if (!args?.common || this.autoRunning || this.handed()) return null;
    const wc = tab.view.webContents;
    if ((await this.savedLoginOriginFor(args, wc)) !== origin || this.args !== args || this.active !== tab || this.autoRunning || this.handed()) {
      // ページが変わっていた: 案内を見立て直す
      void this.maybeAutoLogin();
      return null;
    }
    const sp = commonLoginPath(commonLoginsDir(args.storagePath), origin);
    const login = sp ? readSavedLogin(sp) : null;
    // パスキーを頼まれていれば、人が押したときはそれを使う（打たずに済み、偽のサイトには渡らない）。
    // AI・CLI の頼みは人の確認（Touch ID）を待てないので、パスワードがあればパスワード、無ければ人に任せる
    if (this.passkeyOffered(tab) && byHuman) return this.runPasskeyLogin(args, tab);
    if (!sp || !login) return null;
    const secrets = readLoginSecrets(sp);
    if (!secrets?.password) {
      const reason = t('保存した値を読めません。ログインし直してください');
      this.autoLogin = 'failed';
      this.loginLost = loginValueLost(sp);
      this.deps.log(t('保存したログインを入れられませんでした: {reason}', { reason }));
      this.emit();
      return { kind: 'failed', reason };
    }
    // 入れるのは案内を出したタブだけ（途中で人がタブを切り替えても、そのタブに入れ続ける）
    return this.runSavedLogin(args, sp, login, secrets, () => (wc.isDestroyed() ? null : wc), stopped);
  }

  /**
   * 保存したログインの案内を閉じる（このサイトはログインできるまで出さない）。失敗の印も消す。
   * コードの入力待ちを閉じたときは待ちだけやめる（案内は戻り、押し直せる）
   */
  hideSavedLogin(): void {
    if (this.handed() && !this.autoRunning) return this.clearHanded();
    const offer = this.savedLoginOffer;
    if (!offer || offer.tab !== this.active) return;
    this.savedLoginHidden.add(offer.origin);
    this.savedLoginOffer = null;
    if (this.autoLogin === 'failed') this.autoLogin = null;
    this.emit();
  }

  /**
   * 保存したログインを入れる（自動ログインと、共通のセッションで人・AI・CLI が頼んだとき）。
   * 画面を見て、そのとき出ている欄（ユーザー名・パスワード・2 段階認証のコード）に入れて送る（login-autofill の runLoginFlow）
   */
  private async runSavedLogin(
    args: BrowserOpenArgs,
    sp: string,
    login: Pick<SavedLogin, 'origin'>,
    secrets: LoginSecrets,
    target: () => WebContents | null = () => this.active?.view.webContents ?? null,
    stopped: () => boolean = () => false,
    resumeFrom?: number,
  ): Promise<AutofillResult | null> {
    // コードの鍵: ログイン画面のサイトの鍵、無ければ今のページ（コードの画面）のサイトの鍵。決まらなければコードの欄で人に渡す
    const now = target();
    const code = this.codeKeyFor(args, login.origin, secrets.username) ?? (now && !now.isDestroyed() ? this.codeKeyFor(args, originOf(now.getURL()), secrets.username) : null);
    const startedAt = Date.now();
    this.autoRunning = true;
    this.autoLogin = 'running';
    this.loginLost = false;
    this.settleSeq++;
    // 人が途中まで送っていたものは捨てる（入れた値で上書きされる）。コードだけ入れるとき（パスワードを入れない）は残し、
    // 通ったあとに人が打った ID・パスワードを保存できるようにする
    if (secrets.password) this.pendingLogin = this.typedUser = null;
    this.emit();
    let result: AutofillResult;
    let mail: Awaited<ReturnType<typeof mailCodeSourceFor>> = null;
    const run = async (): Promise<AutofillResult> => {
      // 鍵が無いテスト先のアカウントは、結びつけた受信口からメールのコードを取る（流し始める前に受信口を読んで控える）
      mail = code || args.common || (args.fresh && !args.login) ? null : await this.mailSourceFor(args, login.origin, secrets.username, resumeFrom);
      const source: MailCodeSource | null = mail && 'source' in mail ? mail.source : null;
      return runLoginFlow(
        target,
        {
          origin: login.origin,
          codeOrigins: code ? code.origins : [],
          // パスワードが無い（コードだけ入れる）ときは ID も入れない（ID は鍵の照らし合わせだけ）
          fill: loginFillOf(secrets.password ? secrets : {}, code?.params),
          weakUser: (url) => urlLooksLikeLogin(url, args.baseUrl),
          onLogin: (w) => this.onLoginScreen(w, args.baseUrl),
          mailCode: source,
          onMail: (phase) => {
            const wc = target();
            const tab = wc ? this.tabs.find((x) => x.view.webContents === wc) : undefined;
            if (!tab || !source || !secrets.username) return;
            this.mailCodeAt = { phase, tab, origin: login.origin, host: hostOf(login.origin), user: secrets.username, inbox: source.inbox, startedAt, sp };
            this.emit();
          },
        },
        () => this.closing || this.args !== args || stopped(),
      );
    };
    try {
      // 同じサイト × ID のログインは、パスワードを送ってからコードを入れるまで順番に（並べたログインでコードを取り合わない）
      const user = secrets.username;
      // 結びつけたサイト × ID だけ（結びつけていないログインは今までどおり並べて流す）
      result =
        !code && !args.common && !(args.fresh && !args.login) && user && mailCodeAllowed(login.origin, user) && mailCodeLinkFor(authenticatorsDir(), login.origin, user)
          ? await withMailCodeLock(login.origin, user, run)
          : await run();
    } finally {
      this.autoRunning = false;
    }
    if (this.args !== args) return null;
    if (result.kind === 'back-to-login') {
      // コードだけ入れていたらログイン画面に戻された: 失敗にせず、保存したログインで入れ直せるようにする（maybeFillCode が流し直す）
      this.setAutoLogin(null);
    } else if (result.kind === 'failed') {
      this.autoLogin = 'failed';
      this.mailCodeAt = null;
      this.deps.log(t('自動でログインできませんでした: {reason}', { reason: result.reason }));
    } else if (result.kind === 'handed') {
      // コードの欄で人に渡した: 「コードの入力待ち」を出し、その間は「ログインする」を出さない（押すと最初からやり直してしまう）。
      // 印は先に handed にしてから読む（読んでいる間に別の状態に変わっていたら使わない）
      const wc = target();
      const tab = wc ? this.tabs.find((x) => x.view.webContents === wc) : undefined;
      const at: HandedAt | null = tab ? { tab, origin: result.origin, mark: null, seen: false } : null;
      this.setAutoLogin(at ? 'handed' : null, at);
      // メールのコード: 入れられなかったわけを出す。結びつけが無ければ「任せる」を出す（テスト先のアカウント・そのサイトのコードの画面だけ）
      const m = mail as Awaited<ReturnType<typeof mailCodeSourceFor>>;
      const user = secrets.username;
      const why = result.why ?? (m && 'reason' in m ? mailCodeWhy(m.reason) : undefined);
      this.mailCodeAt =
        tab && user && !args.common && !(args.fresh && !args.login) && result.origin === login.origin && mailCodeAllowed(login.origin, user) && (why || !m)
          ? { phase: why ? 'handed' : 'offer', tab, origin: login.origin, host: hostOf(login.origin), user, ...(m ? { inbox: m.link.inbox } : {}), ...(why ? { why } : {}), startedAt, sp }
          : null;
      if (at && wc)
        void this.authMarkOf(wc).then((m) => {
          if (this.handedAt === at) at.mark = m?.mark ?? null;
        });
    } else this.settleAfterFill(args);
    // 弾かれたら、別のログイン情報を選べるようにする
    if (result.kind === 'failed' && args.login && this.active) await this.offerLogins(args, this.active.view.webContents);
    this.scheduleWriteBack();
    this.emit();
    return result;
  }

  /** そのサイト × ID に結びつけた受信口からコードを取る道（無ければ null。使えなければわけ） */
  private async mailSourceFor(args: BrowserOpenArgs, origin: string, user: string | undefined, resumeFrom?: number): Promise<Awaited<ReturnType<typeof mailCodeSourceFor>>> {
    return mailCodeSourceFor({ dir: authenticatorsDir(), root: args.projectRoot, inboxes: projectInboxes(args.projectRoot), origin, user, resumeFrom });
  }

  /** ログインできた: メールのコードで入れていたら「ログインできました」を少し出す */
  private mailCodeLoggedIn(): void {
    const at = this.mailCodeAt;
    if (!at) return;
    clearMailCodeHold(authenticatorsDir(), at.origin, at.user);
    if (at.phase !== 'typed' && at.phase !== 'waiting') return;
    this.mailCodeAt = { ...at, phase: 'done' };
    setTimeout(() => {
      if (this.mailCodeAt?.phase === 'done' && this.mailCodeAt.tab === at.tab) {
        this.mailCodeAt = null;
        this.emit();
      }
    }, 8_000);
  }

  /**
   * 「メールのコードを任せる」で選べる受信口（見えているタブがコードの入力待ちで、任せられるときだけ）。
   * 有料の受信口は、接続してこのサイトを許可したものだけ選べる（そうでなければ why）
   */
  mailCodeChoices(): { host: string; user: string; inboxes: Array<{ id: string; kind: string; ok: boolean }> } | null {
    const at = this.mailCodeAt;
    const args = this.args;
    if (!at || !args || at.tab !== this.active || (at.phase !== 'offer' && at.phase !== 'handed')) return null;
    const inboxes = projectInboxes(args.projectRoot);
    return {
      host: at.host,
      user: at.user,
      inboxes: inboxes.filter((b) => b.kind !== 'slack').map((b) => ({ id: b.id, kind: b.kind === 'imap' && b.oauth ? 'microsoft' : b.kind, ok: inboxUsableFor(b, at.origin, args.projectRoot) === 'ok' })),
    };
  }

  /**
   * 受信口を結びつけ、止まったコードの画面からそのまま続ける（人が画面で選んだときだけ。AI・CLI からは呼ばない）。
   * 既に届いているコードを拾うため、止まった流れを始めた時刻から見る。入れるのは 1 回だけ
   */
  async tryMailCode(inboxId: string): Promise<void> {
    const at = this.mailCodeAt;
    const args = this.args;
    if (!at || !args || args.common || (args.fresh && !args.login) || at.tab !== this.active || this.autoRunning || (at.phase !== 'offer' && at.phase !== 'handed')) return;
    const wc = at.tab.view.webContents;
    if (wc.isDestroyed() || originOf(wc.getURL()) !== at.origin || !mailCodeAllowed(at.origin, at.user)) return;
    const inbox = projectInboxes(args.projectRoot).find((b) => b.id === inboxId);
    const login = readSavedLogin(at.sp);
    if (!inbox || !login || login.origin !== at.origin || inboxUsableFor(inbox, at.origin, args.projectRoot) !== 'ok') return;
    // 結び直すと前の印（通らなかった）は消える
    setMailCodeLink(authenticatorsDir(), { origin: at.origin, user: at.user, inbox, account: args.account });
    this.deps.log(t('メールのコードを受信口「{inbox}」に任せました（{host}）', { inbox: inbox.id, host: at.host }));
    this.setAutoLogin(null);
    this.mailCodeAt = { ...at, phase: 'waiting', inbox: inbox.id, why: undefined };
    // コードの画面から続ける: パスワードは送り直さない（ログイン ID だけ渡す）
    await this.runSavedLogin(args, at.sp, login, { username: at.user }, () => (wc.isDestroyed() ? null : wc), () => false, at.startedAt);
  }

  /**
   * 新しいセッション（fresh）を、そのアカウントのセッションにする。いまの Cookie・ストレージをそのアカウントの
   * 保存ファイルへ書き（ログイン済みの保存も上書きする）、以後はふつうのセッションと同じく書き戻す
   */
  async saveAs(account: string, storagePath: string): Promise<boolean> {
    return this.serial(async () => {
      const args = this.args;
      if (!args?.fresh) return false;
      const st = await this.exportState();
      if (!st || this.args !== args) return false;
      writeStorageState(storagePath, st);
      writeLoginMeta(storagePath, { savedAt: new Date().toISOString() });
      this.storage = st;
      const { fresh: _fresh, stash, login, ...rest } = args;
      if (stash) {
        // 保存したログインもそのアカウントへ移す（移せなければ次に人がログインしたときに保存し直す）
        // 置き換えたアカウントの前のログインは別の人のものなので、先に必ず使えなくする（キーチェーンを消せなくてもファイルは消す）
        if (login?.storagePath !== storagePath) dropSavedLogin(storagePath);
        try {
          const chosen = login && login.storagePath !== storagePath ? readSavedLogin(login.storagePath) : null;
          const secrets = chosen && login ? readLoginSecrets(login.storagePath) : null;
          // ログイン情報を選んで使っていた: 選んだアカウントのものは残し、写して持たせる
          if (chosen && secrets) copySavedLogin(storagePath, chosen, secrets);
          else if (!login) moveSavedLogin(stash, storagePath);
        } catch {
          // 移せない（キーチェーンを読めない等）: 次に人がログインしたときに保存し直す。前のログインは上で消してある
        }
        fs.rmSync(stash, { force: true });
      }
      this.args = { ...rest, account, storagePath };
      this.emit();
      return true;
    });
  }

  private showContextMenu(tab: Tab, params: Electron.ContextMenuParams): void {
    const wc = tab.view.webContents;
    const win = this.deps.win();
    if (wc.isDestroyed() || !win) return;
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (params.linkURL) {
      items.push(
        { label: t('リンクを開く'), click: () => void this.go(params.linkURL, 'typed', tab) },
        {
          label: t('新しいタブで開く'),
          click: () => {
            const nt = this.addTab(params.linkURL);
            this.activateTab(nt.id);
          },
        },
        { label: t('リンクの URL をコピー'), click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' },
      );
    }
    if (params.mediaType === 'image' && params.srcURL) {
      items.push(
        {
          label: t('画像を新しいタブで開く'),
          click: () => {
            const nt = this.addTab(params.srcURL);
            this.activateTab(nt.id);
          },
        },
        { label: t('画像を保存'), click: () => wc.downloadURL(params.srcURL) },
        { label: t('画像をコピー'), click: () => wc.copyImageAt(params.x, params.y) },
        { label: t('画像の URL をコピー'), click: () => clipboard.writeText(params.srcURL) },
        { type: 'separator' },
      );
    }
    items.push(
      { label: t('戻る'), enabled: wc.navigationHistory.canGoBack(), click: () => this.navigate('back') },
      { label: t('進む'), enabled: wc.navigationHistory.canGoForward(), click: () => this.navigate('forward') },
      { label: t('再読み込み'), click: () => this.navigate('reload') },
      { type: 'separator' },
    );
    if (params.isEditable || params.selectionText) {
      items.push(
        { label: t('切り取り'), role: 'cut', enabled: params.editFlags.canCut },
        { label: t('コピー'), role: 'copy', enabled: params.editFlags.canCopy },
        { label: t('貼り付け'), role: 'paste', enabled: params.editFlags.canPaste },
        { label: t('すべて選択'), role: 'selectAll' },
        { type: 'separator' },
      );
    }
    const picked = params.selectionText.trim().replace(/\s+/g, ' ');
    if (picked) {
      items.push(
        {
          label: t('「{text}」を検索', { text: picked.length > 20 ? `${picked.slice(0, 20)}…` : picked }),
          click: () => {
            const nt = this.addTab(searchUrl(picked));
            this.activateTab(nt.id);
          },
        },
        { type: 'separator' },
      );
    }
    items.push({ label: t('検証'), click: () => this.openDevTools({ x: params.x, y: params.y }) });
    Menu.buildFromTemplate(items).popup({ window: win });
  }
}

/**
 * ログインを保存する・読む置き場（アカウントは保存ファイル、新しいアカウントは選んだログイン情報、無ければ一時の置き場）。
 * 共通のセッションはサイトごとに別の置き場（commonLoginPath）なのでここでは保存ファイルを返す。置き場の無いものは null
 */
function loginStorageOf(args: BrowserOpenArgs): string | null {
  return args.login?.storagePath ?? statePath(args);
}

/** 「認証」タブに今のコードを出すために覚えておく鍵（id → 鍵・期限）。メモリだけ */
const totpCache = new Map<string, { params: TotpParams | null; until: number }>();
const TOTP_CACHE_MS = 5 * 60_000;
/** 鍵を足した・置き換えた・消したら呼ぶ（置き換えた鍵の古いコードを出さない） */
export function clearTotpCache(): void {
  totpCache.clear();
}

/**
 * 人の「認証」欄だけに返すコード。鍵そのものは main のメモリに保ち、AI・CLI・同期には渡さない。
 * wait = 「コードを入れる」で待つ秒、fresh = 「次のコードを入れる」で待つ秒（0 なら今すぐ入る）
 */
export function authenticatorCodes(dir: string, entries: Authenticator[] = listAuthenticators(dir)) {
  const now = Date.now();
  return entries.map((entry) => {
    let hit = totpCache.get(entry.id);
    if (!hit || hit.until < now) {
      const r = readAuthenticator(dir, entry.id);
      hit = { params: r && r.entry.origin === entry.origin ? r.params : null, until: now + TOTP_CACHE_MS };
      totpCache.set(entry.id, hit);
    }
    const period = hit.params?.period ?? 30;
    const expiresAt = now + period * 1000 - (now % (period * 1000));
    const secs = (ms: number) => Math.ceil(ms / 1000);
    const wait = hit.params ? secs(totpWaitMs(hit.params, now)) : 0;
    const fresh = hit.params ? secs(freshTotpWaitMs(hit.params, now)) : 0;
    return { ...entry, code: hit.params ? totpCode(hit.params, now) : null, left: secs(expiresAt - now), period, expiresAt, wait, fresh };
  });
}

/** 認証アプリの鍵の置き場（どのブラウザからでも同じ 1 か所） */
function authenticatorsDir(): string {
  return app.getPath('userData');
}

/**
 * 選んだ認証アプリの鍵を覚えるブラウザ（保存ファイル）。人が echo の認証でコードを打って選んだ鍵は、次の自動ログインでも使う。
 * 共通のセッションも覚える（覚えるのはサイトごとで、ログインの ID が鍵の ID と違えば使わない）。新しいセッションは一時の置き場なので覚えない
 */
function totpBindPath(args: BrowserOpenArgs): string | null {
  if (args.login) return args.login.storagePath;
  return args.fresh ? null : args.storagePath || null;
}

/** 記録に書くセッションの名前（共通・新しいセッション n・アカウント ＋ 端末） */
function logIdentity(args: BrowserOpenArgs): string {
  return `${args.common ? 'common' : args.fresh ? `new-${args.fresh}` : args.account}@${args.device}`;
}

/** 記録に書く保存ファイル（フォルダ 1 つとファイル名だけ） */
function logFile(file: string): string {
  return `${path.basename(path.dirname(file))}/${path.basename(file)}`;
}

/** 記録用の origin（読めなければ空） */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function sameIdentity(a: BrowserOpenArgs, b: BrowserOpenArgs): boolean {
  // 共通のセッションはプロジェクトに属さない（どのプロジェクトから開いても同じセッション）
  // 名前の無いブラウザは番号で決まる（途中で選んだログイン情報 = アカウントは、同じブラウザのまま替わる）
  if (a.fresh && !a.common) return a.projectRoot === b.projectRoot && a.device === b.device && a.fresh === b.fresh && !b.common;
  return (a.projectRoot === b.projectRoot || (a.common === true && b.common === true)) && a.account === b.account && a.device === b.device && a.storagePath === b.storagePath && a.fresh === b.fresh && a.common === b.common;
}

/** Chromium の net::ERR_BLOCKED_BY_CLIENT（webRequest で止めた） */
const ERR_BLOCKED_BY_CLIENT = -20;

/** URL 欄に出す URL（止めた画面なら、止めた元の URL） */
function shownUrl(wc: WebContents): string {
  const url = wc.getURL();
  return blockedPageSource(url) ?? url;
}

/** 通信の失敗として数える種類（画像・フォントの 404 までは数えない） */
function isPageRequest(resourceType: string): boolean {
  return resourceType === 'mainFrame' || resourceType === 'subFrame' || resourceType === 'xhr' || resourceType === 'fetch';
}

/** 帯に出すメールのコードの状態（続きに要る中身は渡さない） */
function mailCodeView(at: MailCodeAt): MailCodeState {
  return { phase: at.phase, host: at.host, user: at.user, ...(at.inbox ? { inbox: at.inbox } : {}), ...(at.why ? { why: at.why } : {}) };
}

/** テスト先の受信口（project.yaml を読めなければ無し） */
function projectInboxes(root: string) {
  try {
    return new Project(root).readConfig().inboxes ?? [];
  } catch {
    return [];
  }
}

