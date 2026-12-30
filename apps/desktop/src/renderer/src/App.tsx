import { resultScreen } from './lib/storyboard-screen';
import { PrivacySettings, type TelemetryView } from './PrivacySettings';
import './onboarding.css';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AccountMark } from './AccountMark';
import { AppMenu } from './AppMenu';
import { Storyboard } from './Storyboard';
import { ResultPlayer } from './ResultPlayer';
import { RunBar } from './RunBar';
import { DownloadViewer, type DownloadView } from './DownloadViewer';
import { ZoomableImage } from './Lightbox';
import { Highlight, Palette } from './Palette';
import type { PaletteItem } from './Palette';
import { ShortcutTable, ShortcutsModal } from './ShortcutTable';
import { CreateTestButton } from './CreateTestButton';
import { BrowserFrame, type FrameCommand, type UrlSuggestSource } from './BrowserFrame';
import { aiViewsHere } from './lib/ai-here';
import { BrowserSide, freshBrowserName, sessionKeyOf, type AiRow, type PaneId } from './BrowserSide';
import { aiAtWork, PAGE_AI_ROW, type AiWorkRow } from './lib/ai-at-work';
import { BookmarkBar, type BookmarkFolderRow, type BookmarkRow } from './BookmarkBar';
import { UpdateNotice } from './UpdateNotice';
import { ReportPanel } from './ReportPanel';
import { EMPTY_ISSUE_DRAFT, IssueScreen, type IssueDraft } from './IssueScreen';
import type { IssueCapture } from '../../preload/index.ts';
import { StoragePanel } from './StoragePanel';
import { NetworkPanel } from './NetworkPanel';
import { DevToolsPanel } from './DevToolsPanel';
import { focusAnyWindow, focusedWindow, PopoutWindow } from './PopoutWindow';
import type { NetRule } from '@gnosis-echo/core/net-rules';
import type { NetSpeed } from '@gnosis-echo/core/net-speed';
import type { ActionTiming } from '@gnosis-echo/core/action-timing';
import { clock, currentSection, pathnameWithin, seenPaths, type HistoryItem } from './lib/history-rows.js';
import type { BrowserState } from '../../main/browser/browser-host';
import { useAiAttachments } from './AiAttachments';
import { AiConnections } from './AiConnections';
import { ServiceConnections, type ConnectionStatus } from './ServiceConnections';
import { SignInPanel } from './SignInPanel';
import { PlanPanel } from './PlanPanel';
import { OPEN_SETTINGS_EVENT, openSettings, type OpenSettingsDetail } from './lib/open-settings.js';
import { PromptsPanel } from './PromptsPanel';
import { AuthPanel } from './AuthPanel';
import { CarrySitesPanel } from './CarrySitesPanel';
import { NetPanel, NetSelectRow } from './NetPanel';
import { CiHostPanel } from './CiHostPanel';
import { MobilePanel } from './MobilePanel';
import { ChatPanel, openConsultations, openQuestionMessage } from './Chat';
import { EchoPet, type ChatMood } from './Pet';
import { ToolGrip, ToolWindow } from './ToolWindow';
import { showTool } from './lib/tool-open.js';
import { PipLayer } from './PipLayer';
import { leaveFor, showsUpdate } from './lib/chat-rest';
import { ConsultFrame } from './ConsultFrame';
import { AiBrowserPane, AI_KIND_LABEL } from './AiBrowserPane';
import { RunOpsLayer } from './RunOpsLayer';
import { LoginScreen } from './LoginScreen';
import { NotesPanel } from './NotesPanel';
import { FilesPanel, type FileArea } from './FilesPanel';
import { FailureReview } from './FailureReview';
import type { FailureDiagnosis } from '@gnosis-echo/core';
import { MapPanel } from './MapPanel';
import { TestsPanel } from './TestsPanel';
import { ReviewTabPanel, ReviewWorkspace } from './ReviewWorkspace';
import { TasksView } from './TasksView';
import { ChangeList } from './ChangeList';
import { APPROVAL_SHOWN, ApprovalBox, ApprovalOverview } from './Approvals';
import type { ApprovalBoardView } from '../../main/review/approval-board';
import { ChangeOverview } from './ChangeOverview';
import { RangeOverview, RangeRow } from './RangeOverview';
/** 本文に比較範囲を出しているときの changeShown */
const RANGE_SHOWN = 'range';
import type { ReleaseFlow } from '@gnosis-echo/core';
import { SchedulePanel } from './SchedulePanel';
import { sideFoot } from './lib/side-foot.js';
import { ElsewhereWork, TargetFavorites, TargetHead, TargetMenu, TargetsPanel } from './TargetTree';
import { TargetLookEditor } from './TargetLookEditor';
import { AppWindowPanel } from './AppWindowPanel';
import { GitPanel, useGitStatus, type GitTestInfo, type GitView } from './GitPanel';
import { CatchUpNotice } from './CatchUpNotice';
import { GitDiffView } from './GitDiffView';
import type { TestRoute, TestSummary } from '../../main/index';
import type { ChatSummary, ChatView, SessionTreeTarget } from '../../main/chat/chat-types';
import { isActive, type JobView } from '../../main/jobs/job-types';
import { titlebarView } from './lib/titlebar';
import type { MapProgress } from '../../main/map/map-controller';
import type { AiBrowserView } from '../../main/browser/ai-browsers';
import { browserTabKey, detectOs, formatShortcut, isTextInputTarget, matchShortcut, type BrowserTabKey } from './lib/shortcuts.js';
import type { ShortcutId } from './lib/shortcuts.js';
import { asTheme, type ThemeSetting } from './lib/theme';
import { SECTION_LABEL, SETTINGS_ITEMS, SETTINGS_SECTIONS, SETTINGS_TABS, searchSettings, tabLabel } from './lib/settings-search.js';
import { bodyAt, onBrowserSignal, openDetailFrom, shownMode, type BodyMode, type BodyState } from './lib/body-mode.js';
import type { SettingsItem, SettingsTab } from './lib/settings-search.js';
import { INBOX_KIND, kindOf } from './lib/inbox-form.js';
import type { InboxRow } from './lib/inbox-form.js';
import { RUN_STATE_LABEL, RUN_STATE_MARK } from './lib/run-state.js';
import type { RowState, RunState } from './lib/run-state.js';
import { ipcErrorMessage } from './lib/attachments.js';
import { type MapPick, pickKey } from './lib/map-picks.js';
import { tidyUrlInput } from './lib/url-input.js';
import { TRY_SECTIONS, trySectionOf } from './lib/tutorial.js';
import { readPrivacyNotice } from './lib/privacy-notice.js';
import { sharedFailure } from './lib/shared-fail.js';
import { OriginCheck, useOriginConfirmed } from './OriginCheck';
import { NewTargetScreen, RepoImportScreen } from './AddTarget';
import { DEVICES, DEVICE_IDS, deviceLabel, isDeviceName, parseRunItemKey, type Device } from '@gnosis-echo/core/device';
import { t, tc } from './lib/i18n.js';
import { Notice, NoticeHost, NoticeLayer } from './NoticeLayer';

/** 表示用の OS（キーの表記と判定に使う）。 */
const OS = detectOs(navigator.userAgent);

// core と同形。描画側は Node を触れないので型だけ写す。

/** 平坦化されたステップ。core の FlatStep と同形（step は action ごとの追加フィールドを持つ）。 */
type FlatStep = {
  step: {
    action: string;
    describe: string;
    /** goto の行き先、draw のなぞる点（要素の中の割合） */
    path?: string | Array<{ x: number; y: number }>;
    /** expectNumber */
    sum?: boolean;
    equals?: string | number;
    lessThan?: string | number;
    lessOrEqual?: string | number;
    greaterThan?: string | number;
    greaterOrEqual?: string | number;
    selector?: string;
    role?: string;
    name?: string;
    text?: string;
    value?: string;
    contains?: string;
    message?: string;
    key?: string;
    file?: string;
    uploadAs?: string;
    notContains?: string;
    /** expectAttribute: 見る属性 */
    attribute?: string;
    /** expectCount: ちょうど・以上・以下 */
    count?: number;
    min?: number;
    max?: number;
    fileName?: string;
    /** drag の落とす先と、落とす先の端。scroll では端（end）・先頭（start） */
    to?: { selector?: string; role?: string; name?: string; text?: string; exact?: boolean } | 'end' | 'start';
    edge?: string;
    /** click / hover の要素の中の位置（割合） */
    at?: { x: number; y: number };
    /** scroll の送る量（px） */
    by?: number;
    /** expectLooks の基準の写し（looks/ の中） */
    baseline?: string;
    /** expectDownload: PDF のページの見た目を比べる基準の写し・AI に見てもらうこと */
    looks?: string;
    points?: string[];
    /** expectHidden: 出てから消えるのを待つ */
    appearFirst?: boolean;
    timeoutMs?: number;
  };
  sourceNode: string;
  sourceTitle: string;
};

/** アカウント（誰として動くか）と、そのログイン状態の有無（main の AccountInfo と同形）。 */
type AccountInfo = {
  id: string;
  label: string;
  note?: string;
  /** project.yaml に無い暗黙の既定アカウント。 */
  implicit?: boolean;
  saved: boolean;
  savedAt?: string;
  /** 保存したログイン（自動ログイン）。saved = 保存がある、user = ユーザー名もある、totp = 前の版の認証アプリの鍵が残っている（中央の置き場へ移す前） */
  autoLogin: { saved: boolean; auto: boolean; user: boolean; totp: boolean; savedAt?: string };
  /** このアカウントのブラウザに入っている echo のパスキー（秘密鍵は来ない） */
  passkeys: Array<{ id: string; rpId: string; userName: string }>;
  /** ログインのメールのコードを任せた受信口（サイトの表示名と受信口 id） */
  mailCode?: { id: string; host: string; inbox: string };
};
const DEFAULT_ACCOUNT = 'default';

/**
 * 参照 = 対象サービスのソース・ドキュメントへの読み取り専用ポインタ（main の refs:list と同形）。
 * テスト設計の根拠は、たまたま見える場所を覗くのではなく、ここに宣言した範囲だけを読む。
 */
type RefEntry = {
  id: string;
  /** ローカル参照の場所。url 参照では無い。 */
  path?: string;
  /** リモート参照（GitHub / GitLab / Notion 等）の URL。 */
  url?: string;
  kind?: 'git' | 'web';
  note?: string;
  /** main が判定した種類（表示・挙動を決める）。 */
  service: 'local' | 'github' | 'gitlab' | 'git' | 'notion' | 'gdrive' | 'web';
  /** 読みに行けるローカルの実体。web 参照は null。 */
  resolved: string | null;
  available: boolean;
  /** 自動で付いた参照（プロジェクトを含む git リポジトリ）。project.yaml には無く、消せない */
  implicit?: boolean;
  /** 実体はあるのに読ませない理由。needs-allow はリポジトリの外で、人が「許可」を押せば読める */
  blocked?: 'needs-allow' | 'too-broad' | 'secret';
};

const REF_SERVICE_LABEL: Record<RefEntry['service'], string> = {
  local: t('ローカル'),
  github: 'GitHub',
  gitlab: 'GitLab',
  git: 'Git',
  notion: 'Notion',
  gdrive: 'Google Drive',
  web: 'Web',
};

/** 同梱 CLI の PATH 登録状況（main の cli-install.ts と同形）。 */
/** 設定「あなたの名前」: 実行記録の「誰が・どこで」（core の LocalIdentity と同形）。 */
type IdentityView = { actorId: string; name?: string; hostId: string; hostLabel?: string };

/** 設定「保存容量」: 実行記録（runs/）の上限と、開いているプロジェクトの実測（main の storageView と同形）。 */
type StorageView = {
  quotaMB: number;
  defaultMB: number;
  usage: { bytes: number; runs: number } | null;
};

/** 人が読む容量表記（core の formatMB と同じ見え方。renderer は core を import しない）。 */
const formatMB = (bytes: number): string =>
  `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

type CliInstallStatus = {
  supported: boolean;
  reason?: string;
  installed: boolean;
  location?: string;
  note?: string;
};

/** シークレットの登録状況。値は含まれない（main が返さない）。 */
type SecretsStatus = {
  keyring: boolean;
  secrets: Array<{ name: string; source: string | null }>;
};

/** project.yaml の中身のうち設定パネルが表示・編集するもの（core の ProjectConfig と同形の一部）。 */
type ProjectConfigView = {
  name: string;
  baseUrl: string;
  /** このブランチだけの対象 URL（手元の上書き）。無ければ null */
  localBaseUrl?: string | null;
  browser: string;
  stepTimeoutMs: number;
  viewport: { width: number; height: number };
  devices: Device[];
  /** 計測・広告の送信（block = echo のアクセスでは送らない・send = 送る・無し = ユーザー設定に従う） */
  trackers?: { mode?: 'block' | 'mark' | 'send'; hosts: string[] };
  /** IP 制限のあるテスト先へ通す接続の名前（#1141）。無ければ通常の接続 */
  net?: string;
  /** echo が追うブランチ。無ければリモートの既定ブランチ */
  trackBranch?: string;
  accounts: unknown[];
  references: Array<{ id: string; path: string; note?: string }>;
};

type FlatTest = {
  id: string;
  title: string;
  target: string;
  baseUrl?: string;
  /** 経路で解決された実行アカウント（無ければ既定）。 */
  account?: string;
  steps: FlatStep[];
  /** 必ず実行されるルート。本編の成否に問わず最後に実行される（葉→根の順）。 */
  finally?: FlatStep[];
};

type StepRecord = {
  index: number;
  action: string;
  describe: string;
  status: 'passed' | 'failed' | 'skipped';
  tStartMs: number;
  tEndMs: number;
  sourceNode?: string;
  sourceTitle?: string;
  /** 手を書いた元（遷移図の手・古い形の操作の id。節にその場で書いた手は節の key と同じ） */
  handId?: string;
  screenshot?: string;
  /** download で受け取ったファイル（ケースのフォルダからの相対パス）。 */
  file?: string;
  error?: string;
  /** finally = 必ず実行ルートのステップ（'cleanup' は旧名の実行結果）。 */
  phase?: 'finally' | 'cleanup';
  /** テストの途中で人が echo のタブで挟んだ手 */
  by?: 'human' | 'ai';
  /** 誰として走らせたか（アカウントごとのブラウザ。録画もブラウザごと） */
  account?: string;
  /** 対象要素の位置（ビューポート%）。マーカー描画用。 */
  target?: { x: number; y: number; w: number; h: number };
};

type CaseResult = {
  caseId: string;
  title: string;
  /** 走らせた端末（端末ごとに走るテストで、PC 以外） */
  device?: Device;
  status: 'passed' | 'failed';
  startedAt: string;
  finishedAt: string;
  video?: string;
  /** ブラウザ（アカウント、端末が違えば「アカウント@端末」）ごとの録画。video は最初の分 */
  videos?: Record<string, string>;
  /** video の録画が始まった時刻（テストの始まりからの ms）。無ければ 0 */
  videoStartMs?: number;
  /** video の枠の中で絵が占める大きさ（左上から）。無ければ枠いっぱい */
  videoFrame?: { width: number; height: number };
  trace?: string;
  steps: StepRecord[];
  diagnosis?: FailureDiagnosis;
  diagnosisError?: string;
  /** 必ず実行ルートで失敗があった（本編成功時はテスト自体も失敗になる）。 */
  finallyFailed?: boolean;
};

/** 実行 1 回分（main の runs:list = core の RunView）。誰が・どこで・どの定義で を持つ。 */
type RunManifest = {
  runId: string;
  startedAt: string;
  finishedAt?: string;
  baseUrl: string;
  trigger?: string;
  label?: string;
  /** 誰が（名前。無ければ PC の名前。取り込んだ古いものは「不明」） */
  by?: string;
  /** どこで（PC の名前） */
  where?: string;
  hostKind?: string;
  commit?: string;
  branch?: string;
  dirty?: boolean;
  cases: Array<{ caseId: string; status: 'passed' | 'failed'; cancelled?: boolean; as?: string; hasEvidence?: boolean }>;
};

type ProjectSummary = { path: string; name: string; baseUrl: string; baseUrlLocal?: boolean; appTarget?: boolean; electronApp?: boolean };

/** 最近のプロジェクト。path は開くときに使う絶対パス、shown は画面に出す表記（ホーム配下は ~/）。 */
type RecentEntry =
  | { ok: true; path: string; shown: string; name: string; baseUrl: string }
  | { ok: false; path: string; shown: string; error: string };

/** リポジトリの echo-test/ の下で見つかったプロジェクト（core の RepoProject と同形）。 */
type RepoProjectEntry = { dir: string; relative: string } & (
  | { ok: true; name: string; baseUrl: string }
  | { ok: false; error: string }
);

/** リポジトリを開いた・取り込んだ結果。開けた（echo-test/ が無ければその場で作って開く）/ 選ばせる。 */
type OpenDialogResult =
  | { opened: ProjectSummary }
  | { choose: { root: string; projects: RepoProjectEntry[] } };

/** 記録で取れる素のステップ（core の Step と同形）。 */
type RecStep = FlatStep['step'];

type RunnerEvent =
  | { type: 'run:start'; caseId: string; title: string; totalSteps: number }
  | { type: 'step:start'; index: number; describe: string; action: string }
  | { type: 'step:end'; record: StepRecord }
  | { type: 'step:human'; record: StepRecord }
  | { type: 'await:user'; index: number; message: string }
  | { type: 'await:input'; index: number; prompt: string; timeoutMs: number }
  | { type: 'run:end'; caseId: string; status: 'passed' | 'failed'; dir: string }
  | { type: 'frame'; caseId: string; data: string; tMs: number; width?: number; height?: number }
  /** ログイン用ブラウザ（裏で動いている）の画面の 1 コマ。 */
  /** 保存した状態で開き直したら、まだログイン画面だった。ログインを待ち続ける。 */
  | { type: 'log'; message: string }
  | { type: 'queue:start'; runId: string; caseIds: string[] }
  /** 実行中のログインの依頼（保存が無い・切れている）。ログイン用のブラウザが開く。 */
  | { type: 'await:login'; caseId: string; account: string; label: string; reason: 'missing' | 'expired' }
  | { type: 'await:login:end'; caseId: string; saved: boolean }
  /** ログインされなかったので走らせなかったテスト。 */
  | { type: 'run:skipped'; caseId: string; reason: string }
  | {
      type: 'queue:end';
      runId: string;
      passed: number;
      failed: number;
      /** ログインされなかったので走らせなかった件数。 */
      skipped: number;
      cancelled: boolean;
      /** 前回成功 → 今回失敗のテスト（一覧で太字にする「未確認の失敗」）。 */
      newlyFailed: string[];
    };

/** OS 通知の設定（main の presence.ts と同形）。この PC の設定で、プロジェクトには入らない。 */
type NotificationSettings = { waiting: boolean; finished: boolean; sound: boolean };

/**
 * 設定画面「通知」の項目。名前・説明・言いかえ語を持たせるのは、設定検索（設計書 4）で
 * 「MFA」「音」「バッジ」のような言葉からこの項目に辿り着けるようにするため。
 */
const NOTIFICATION_SETTING_ITEMS: Array<{
  key: keyof NotificationSettings;
  name: string;
  description: string;
  keywords: string[];
}> = [
  {
    key: 'waiting',
    name: t('対応待ちを知らせる'),
    description:
      t('2段階認証コードの入力や手での操作が必要になったとき、OS の通知で知らせます。Dock のバッジにも件数が出ます。'),
    keywords: ['通知', '対応待ち', 'MFA', '2段階認証', 'ワンタイムコード', '手動', '手で操作', 'バッジ', 'notification'],
  },
  {
    key: 'finished',
    name: t('終了を知らせる'),
    description:
      t('「ぜんぶ実行」が終わったとき、成功・失敗の件数と新しく失敗したテストを OS の通知で知らせます。1 件だけの実行は知らせません。'),
    keywords: ['通知', '終了', '完了', '結果', '失敗', 'ぜんぶ実行', 'notification'],
  },
  {
    key: 'sound',
    name: t('通知に音を付ける'),
    description: t('OS の通知に音を付けます。切ると表示だけになります。'),
    keywords: ['通知', '音', 'サウンド', 'ミュート', '消音', 'sound'],
  },
];

/** 経過時間を m:ss で。 */
function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const UNREAD_KEY = 'echo.unreadFailures';
function readUnread(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(UNREAD_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}
function writeUnread(set: Set<string>): void {
  try {
    localStorage.setItem(UNREAD_KEY, JSON.stringify([...set].slice(-200)));
  } catch {
    /* 保存できなくても動作に影響なし */
  }
}

/** 実行中のログインの依頼。ready はログイン用のブラウザが開いて操作できるようになったか。 */
type AwaitingLogin = {
  caseId: string;
  account: string;
  label: string;
  reason: 'missing' | 'expired';
  ready: boolean;
  /** ボタンを押してから、ログイン用ブラウザが閉じるまで。 */
  closing?: 'save' | 'skip';
  /** 「ログインできた」を押したが、開き直したらまだログイン画面だった。 */
  rejected?: boolean;
};

/**
 * 対応待ちの案内と入力欄。実況（ライブ画面・小窓）の真下に置き、画面を見ながら入れられるようにする。
 * compact は小窓用（説明を省く）。入力欄・ボタンの id は OS 通知を押したときのフォーカス先。
 */
function AwaitBox({
  user,
  input,
  login,
  value,
  remainingMs,
  compact,
  onChange,
  onContinue,
  onSend,
  onLoginDone,
  onLoginSkip,
  onShowBrowser,
}: {
  user: string | null;
  input: { prompt: string; timeoutMs: number } | null;
  login: AwaitingLogin | null;
  value: string;
  remainingMs: number | null;
  compact: boolean;
  onChange: (v: string) => void;
  onContinue: () => void;
  onSend: () => void;
  onLoginDone: () => void;
  onLoginSkip: () => void;
  /** 本文の「ブラウザ」に切り替えるボタン（ログインはそこでする） */
  onShowBrowser?: () => void;
}) {
  if (!user && !input && !login) return null;
  const remain =
    remainingMs !== null ? t('あと {n} 分で失敗扱いになります。', { n: Math.max(1, Math.ceil(remainingMs / 60000)) }) : '';
  return (
    <div className={`await ${compact ? 'compact' : ''}`} role="alert">
      {login ? (
        <>
          <strong>
            {login.reason === 'expired'
              ? t('「{label}」のログインが切れています', { label: login.label })
              : t('「{label}」としてログインしてください', { label: login.label })}
          </strong>
          <p className={login.rejected && !login.closing ? 'login-rejected' : undefined}>
            {login.closing
              ? login.closing === 'save'
                ? t('ログインした状態を確かめています…')
                : t('ログインせずに進めます…')
              : login.rejected
                ? t('まだログイン画面が出ます')
                : !login.ready
                  ? t('ログイン画面を開いています…')
                  : t('「ブラウザ」の画面で、普段どおりログインしてください（2 段階認証も）。ログイン後の画面が出れば自動で続きます。出ない時は「ログインできた」を押してください。')}
          </p>
          <div className="await-input">
            <button
              id="await-input"
              className="primary warn"
              disabled={!login.ready || Boolean(login.closing)}
              onClick={onLoginDone}
            >
              {t('ログインできた')}
            </button>
            <button className="link" disabled={Boolean(login.closing)} onClick={onLoginSkip}>
              {t('ログインしない')}
            </button>
            <span className="sp" />
            {onShowBrowser && (
              <button className="link" disabled={Boolean(login.closing)} onClick={onShowBrowser}>
                {t('ブラウザを見る')}
              </button>
            )}
          </div>
        </>
      ) : user ? (
        <>
          <strong>{t('操作をお願いします')}</strong>
          <p>{user}</p>
          <div className="await-input">
            <button id="await-input" className="primary warn" onClick={onContinue}>
              {t('続行')}
            </button>
          </div>
        </>
      ) : input ? (
        <>
          <strong>{input.prompt}</strong>
          <div className="await-input">
            <input
              id="await-input"
              autoFocus
              type="password"
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && value.trim()) onSend();
              }}
              placeholder={t('例: 123456')}
              aria-label={input.prompt}
            />
            <button className="primary warn" disabled={!value.trim()} onClick={onSend}>
              {t('送信して続行')}
            </button>
          </div>
          {remain && <p className="hint">{remain}</p>}
        </>
      ) : null}
    </div>
  );
}

const ROLES = [
  'button', 'link', 'heading', 'textbox', 'checkbox', 'radio', 'combobox',
  'option', 'tab', 'listitem', 'row', 'cell', 'img', 'alert', 'dialog',
  'menuitem', 'menu', 'switch', 'searchbox', 'tablist', 'tabpanel', 'table',
  'columnheader', 'gridcell', 'list', 'navigation', 'main', 'region', 'group',
  'tooltip', 'status', 'progressbar', 'treeitem', 'spinbutton', 'article', 'paragraph',
] as const;

/** 要素指定（role / name / selector / text）を持つアクション。 */
const TARGETED = ['click', 'fill', 'press', 'select', 'upload', 'hover', 'drag', 'draw', 'scroll', 'download', 'expectVisible', 'expectHidden', 'expectText', 'expectNumber', 'expectEnabled', 'expectDisabled', 'expectValue', 'expectAttribute', 'expectCount', 'expectLooks', 'expectAi'];

/** アクション種別の見せ方。期待(expect系)は「確認」として操作と区別する。 */
const ACTION_LABEL: Record<string, { label: string; kind: 'op' | 'expect' | 'human' }> = {
  goto: { label: t('移動'), kind: 'op' },
  click: { label: t('クリック'), kind: 'op' },
  fill: { label: t('入力'), kind: 'op' },
  press: { label: t('キー'), kind: 'op' },
  select: { label: t('選択'), kind: 'op' },
  upload: { label: t('ファイル'), kind: 'op' },
  hover: { label: t('ホバー'), kind: 'op' },
  drag: { label: t('ドラッグ'), kind: 'op' },
  draw: { label: t('なぞる'), kind: 'op' },
  scroll: { label: t('スクロール'), kind: 'op' },
  download: { label: t('ダウンロード'), kind: 'op' },
  // back / forward はタスクの節の AI だけの手（テストに書くのは goBack / goForward、reload は両方）
  back: { label: t('戻る'), kind: 'op' },
  forward: { label: t('進む'), kind: 'op' },
  goBack: { label: t('戻る'), kind: 'op' },
  goForward: { label: t('進む'), kind: 'op' },
  reload: { label: t('再読み込み'), kind: 'op' },
  closeTab: { label: t('タブを閉じる'), kind: 'op' },
  expectVisible: { label: t('確認'), kind: 'expect' },
  expectHidden: { label: t('確認'), kind: 'expect' },
  expectNoOverlap: { label: t('確認'), kind: 'expect' },
  expectText: { label: t('確認'), kind: 'expect' },
  expectEnabled: { label: t('確認'), kind: 'expect' },
  expectDisabled: { label: t('確認'), kind: 'expect' },
  expectValue: { label: t('確認'), kind: 'expect' },
  expectAttribute: { label: t('確認'), kind: 'expect' },
  expectCount: { label: t('確認'), kind: 'expect' },
  expectNumber: { label: t('確認'), kind: 'expect' },
  expectUrl: { label: t('確認'), kind: 'expect' },
  expectDownload: { label: t('確認'), kind: 'expect' },
  expectLooks: { label: t('確認'), kind: 'expect' },
  expectMessage: { label: t('確認'), kind: 'expect' },
  request: { label: t('API'), kind: 'op' },
  expectAi: { label: t('AI で確認'), kind: 'expect' },
  awaitUser: { label: t('手動'), kind: 'human' },
};

const EDGE_LABEL: Record<string, string> = { top: t('上の端'), bottom: t('下の端'), left: t('左の端'), right: t('右の端') };

/** 要素指定（role+name / selector / text）を短い文字列にする。 */
function targetLabel(s: { role?: string; name?: string; selector?: string; text?: string }): string {
  if (s.role && s.name) return t('{role}「{name}」', { role: s.role, name: s.name });
  if (s.role) return s.role;
  if (s.selector) return s.selector;
  if (s.text) return t('「{text}」', { text: s.text });
  return '';
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** ステップの対象を人が読める短い文字列にする。 */
function targetOf(s: FlatStep['step']): string {
  if (s.action === 'goto') return typeof s.path === 'string' ? s.path : '';
  if (s.action === 'expectUrl') {
    const take = (s as FlatStep['step'] & { take?: { name?: string } }).take;
    return [s.contains && t('URL に「{text}」', { text: s.contains }), take?.name && t('URL から {{{name}}} を取る', { name: take.name })].filter(Boolean).join(t('・'));
  }
  if (s.action === 'expectDownload') return s.fileName ? t('ファイル名に「{name}」', { name: s.fileName }) : t('ダウンロードしたファイル');
  if (s.action === 'request') {
    const r = s as FlatStep['step'] & { url?: string; method?: string };
    return `${r.method ?? 'GET'} ${typeof r.url === 'string' ? r.url.split('?')[0] : ''}`;
  }
  if (s.action === 'expectMessage') {
    const m = s as FlatStep['step'] & { inbox?: string; from?: string; subject?: string };
    return [t('受信口「{inbox}」', { inbox: m.inbox ?? '' }), typeof m.to === 'string' && t('宛先に「{to}」', { to: m.to }), m.subject && t('件名に「{subject}」', { subject: m.subject }), m.contains && t('本文に「{text}」', { text: m.contains })].filter(Boolean).join(t('・'));
  }
  let out = targetLabel(s);
  if (s.action === 'drag') {
    const to = targetLabel(typeof s.to === 'object' ? s.to : {});
    out = s.edge ? t('{from} → {to}（{edge}）', { from: out, to, edge: EDGE_LABEL[s.edge] ?? s.edge }) : `${out} → ${to}`;
  }
  if (s.action === 'press') out = out ? t('{target} で {key} キー', { target: out, key: s.key ?? '' }) : t('{key} キー', { key: s.key ?? '' });
  if (s.action === 'upload') {
    const file = out ? t('{target} に files/{file}', { target: out, file: s.file ?? '' }) : `files/${s.file ?? ''}`;
    out = s.uploadAs ? t('{file}（「{name}」として）', { file, name: s.uploadAs }) : file;
  }
  if (s.action === 'expectHidden') out = s.appearFirst ? t('{target}（出てから消える）', { target: out }) : t('{target}（消えている）', { target: out });
  if ((s.action === 'click' || s.action === 'hover') && s.at) out = t('{target}（{x}・{y} の位置）', { target: out, x: pct(s.at.x), y: pct(s.at.y) });
  if (s.action === 'draw') out = t('{target} の上（{n} 点）', { target: out, n: Array.isArray(s.path) ? s.path.length : 0 });
  if (s.action === 'scroll') {
    const target = out || t('ページ');
    out = s.by !== undefined ? t('{target}を{by}px', { target, by: s.by }) : s.to === 'start' ? t('{target}を先頭へ', { target }) : t('{target}を端まで', { target });
  }
  if (s.action === 'expectNoOverlap') out = t('ページ全体で押せないボタン・文字の重なりがない');
  if (s.action === 'expectLooks') out = t('{target}が looks/{baseline} と同じ見た目', { target: out, baseline: s.baseline ?? '' });
  if (s.action === 'expectAi') {
    const points = (s as FlatStep['step'] & { points?: unknown }).points;
    out = t('{target}: {points}', { target: out || t('ページ'), points: Array.isArray(points) ? points.join(t('・')) : '' });
  }
  return out;
}

/** ステップの付加情報（入力値・期待文字列・タイムアウト）を1行にする。 */
function extraOf(s: FlatStep['step']): string {
  const parts: string[] = [];
  if (s.action === 'fill' && s.value !== undefined) parts.push(`← "${s.value}"`);
  if (s.action === 'select' && s.value !== undefined) parts.push(t('→「{value}」', { value: s.value }));
  if (s.action === 'expectText' && s.contains !== undefined) parts.push(t('に「{text}」', { text: s.contains }));
  if (s.action === 'expectEnabled') parts.push(t('が押せる'));
  if (s.action === 'expectDisabled') parts.push(t('が押せない'));
  if (s.action === 'expectValue') parts.push(s.value !== undefined ? t('の値が「{text}」', { text: s.value }) : t('の値に「{text}」', { text: s.contains ?? '' }));
  if (s.action === 'expectAttribute') parts.push(s.value !== undefined ? t('の {attr} が「{text}」', { attr: s.attribute ?? '', text: s.value }) : t('に {attr} がある', { attr: s.attribute ?? '' }));
  if (s.action === 'expectCount') {
    if (s.count !== undefined) parts.push(t('が {n} 件', { n: s.count }));
    else parts.push([s.min !== undefined && t('{n} 件以上', { n: s.min }), s.max !== undefined && t('{n} 件以下', { n: s.max })].filter(Boolean).join(t('・')));
  }
  if (s.action === 'expectNumber') {
    const to = (k: 'equals' | 'lessThan' | 'lessOrEqual' | 'greaterThan' | 'greaterOrEqual') => s[k] ?? '';
    const cond =
      s.equals !== undefined ? t('{to} と等しい', { to: to('equals') })
      : s.lessThan !== undefined ? t('{to} より小さい', { to: to('lessThan') })
      : s.lessOrEqual !== undefined ? t('{to} 以下', { to: to('lessOrEqual') })
      : s.greaterThan !== undefined ? t('{to} より大きい', { to: to('greaterThan') })
      : s.greaterOrEqual !== undefined ? t('{to} 以上', { to: to('greaterOrEqual') })
      : '';
    if (cond) parts.push(s.sum ? t('の和が {cond}', { cond }) : t('が {cond}', { cond }));
  }
  if (s.action === 'expectDownload' && s.contains !== undefined) parts.push(t('の中身に「{text}」', { text: s.contains }));
  if (s.action === 'expectDownload' && s.notContains !== undefined) parts.push(t('の中身に「{text}」が無い', { text: s.notContains }));
  if (s.action === 'expectDownload' && s.looks !== undefined) parts.push(t('の見た目が looks/{name} と同じ', { name: s.looks }));
  if (s.action === 'expectDownload' && s.points) parts.push(t('を AI が見る: {points}', { points: s.points.join(' / ') }));
  if (s.timeoutMs) parts.push(t('（最大 {n} 秒待つ）', { n: Math.round(s.timeoutMs / 1000) }));
  return parts.join(' ');
}

function fmtMs(ms: number): string {
  const s = ms / 1000;
  return `${s.toFixed(1)}s`;
}

// ---- 実況（ピクチャーインピクチャー）とペット ----

type PetMood = 'working' | 'thinking' | 'happy' | 'sad' | 'waiting' | 'idle';

/** 実行中に画面の隅で見せる状態。ブラウザの最新コマと、いま何をしているか。 */
type Live = {
  caseTitle: string;
  caseId: string;
  totalSteps: number;
  doneSteps: number;
  /** 直近の step:start の説明。 */
  stepDescribe: string;
  stepAction: string;
  /** 最新コマ（data URL）。 */
  frame: string | null;
  /** 最新コマのページの大きさ（CSS px）。手動のステップで、映した画面の上で操作してもらうのに使う */
  frameSize?: { width: number; height: number };
  /** echo のタブで走っているならそのタブ（写しは流れてこない。人はそのタブを見て触る） */
  tabId?: string;
  mood: PetMood;
  /** 最後に起きた出来事の一言（○/×）。 */
  lastMark: string;
  failed: number;
  finished: boolean;
};

/**
 * ペット「echo」。ブラウザの横で作業しているように見せる。
 * 見た目は CSS アニメーションだけで、状態は mood で切り替える。
 */
/**
 * echo のペット。アプリのアイコン（design/echo-icon）の輪郭をそのままなぞった姿で、中身は黄衣の王ハスター。
 * 藍のフードの裏地が黄色く、折り返しの縁に覗く・胸に黄の印・裾はほつれている。
 * 顔は目だけなので、様子は目・傾き・残像の揺れで見せる。形はアイコンの座標（1254 四方）で描いて 120 四方に縮める。
 */
function Pet({ mood, say }: { mood: PetMood; say?: string }) {
  return (
    <div className={`pet pet-${mood}`} aria-hidden>
      {say && <div className="pet-say">{say}</div>}
      <svg className="pet-svg" viewBox="0 0 120 120" width="96" height="96">
        <defs>
          <linearGradient id="pet-flap" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#6c6b9e" />
            <stop offset="1" stopColor="#47477a" />
          </linearGradient>
          <linearGradient id="pet-hood" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#4f4f80" />
            <stop offset="1" stopColor="#5a5a8c" />
          </linearGradient>
        </defs>
        <ellipse className="pet-shadow" cx="60" cy="115" rx="30" ry="3.5" />
        <g className="pet-magic">
          <ellipse className="pet-magic-glow" cx="58" cy="110" rx="56" ry="10" />
          <ellipse cx="58" cy="110" rx="54" ry="9.5" />
          <ellipse className="pet-magic-runes" cx="58" cy="110" rx="47" ry="8.2" />
          <ellipse cx="58" cy="110" rx="39" ry="6.8" />
          <path d="M19 110 L58 103.2 L97 110 L58 116.8 Z M30 105.4 L86 114.6 M30 114.6 L86 105.4" />
        </g>
        <g transform="translate(-24 -16) scale(0.125)">
          <path className="pet-echo" d={PET_ECHO} />
          <g className="pet-body-g">
            <path className="pet-body" d={PET_ROBE} />
            <path className="pet-face" d="M252 470 C250 436 276 424 318 430 C410 444 520 500 612 546 L318 706 C284 664 256 600 252 470 Z" />
            <g className="pet-eyes">
              <ellipse className="pet-eye" cx="330" cy="546" rx="27" ry="45" />
              <ellipse className="pet-eye" cx="428" cy="546" rx="27" ry="45" />
              <path className="pet-eye-happy" d="M302 566 Q330 506 358 566" />
              <path className="pet-eye-happy" d="M400 566 Q428 506 456 566" />
            </g>
            <path className="pet-flap" d={PET_FLAP} />
            <path className="pet-lining" d="M300 728 L612 546 L830 680" />
            <g className="pet-sign" transform="translate(585 720)">
              <circle r="13" />
              <path d="M0 -13 C-4 -40 22 -58 42 -44" />
              <path d="M0 -13 C-4 -40 22 -58 42 -44" transform="rotate(120)" />
              <path d="M0 -13 C-4 -40 22 -58 42 -44" transform="rotate(240)" />
            </g>
          </g>
        </g>
        <path className="pet-sweat" d="M62 30 q5 7 0 10 q-5 -3 0 -10z" />
        <text className="pet-q" x="2" y="22">?</text>
        <g className="pet-zzz">
          <text x="3" y="20">z</text>
          <text x="12" y="10">z</text>
        </g>
        <g className="pet-sparks">
          <path d="M22 104 l2 -4 l2 4 l-2 4 z" />
          <path d="M92 104 l2 -4 l2 4 l-2 4 z" />
          <path d="M56 108 l1.6 -3.2 l1.6 3.2 l-1.6 3.2 z" />
        </g>
      </svg>
    </div>
  );
}

/** フードから裾までの輪郭（アイコンの座標）。裾の先は黄衣の王らしくほつれている */
const PET_ROBE =
  'M215 490 C215 420 250 390 330 330 C420 265 500 210 560 210 C612 210 642 242 670 292 L830 580 C852 622 850 660 820 690 L712 788 C690 806 686 826 694 848 L716 910 L700 922 L732 960 L722 976 L756 1024 C760 1036 750 1039 738 1033 C600 975 450 900 320 820 C284 796 280 760 308 732 L316 722 L288 662 C240 600 215 550 215 490 Z';
/** 顔の下を斜めに横切る折り返し（明るい面） */
const PET_FLAP =
  'M300 728 L612 546 L830 680 C808 716 766 748 712 788 C690 806 686 826 694 848 L716 910 L700 922 L732 960 L722 976 L756 1024 C760 1036 750 1039 738 1033 C600 975 450 900 320 820 C284 796 280 760 300 728 Z';
/** 右後ろの顔のない残像 */
const PET_ECHO =
  'M690 312 C760 272 822 254 872 300 L1030 440 C1055 465 1062 492 1060 522 L1060 620 C1058 656 1040 672 1010 696 L930 760 L1046 966 C930 906 840 860 776 826 C746 806 748 776 776 752 L832 702 Z';

/** 会話の様子 → ペットの顔（#1436） */
const PET_FACE: Record<ChatMood, PetMood> = { idle: 'idle', busy: 'working', ask: 'waiting', reply: 'happy' };

const emptyLive = (): Live => ({
  caseTitle: '',
  caseId: '',
  totalSteps: 0,
  doneSteps: 0,
  stepDescribe: '',
  stepAction: '',
  frame: null,
  mood: 'idle',
  lastMark: '',
  failed: 0,
  finished: false,
});

export function App({ privacyUpdated = false, onPrivacySeen, tutorial = false }: { privacyUpdated?: boolean; onPrivacySeen?: () => void; tutorial?: boolean } = {}) {
  /** 開いているプロジェクト（VS Code の「開いているフォルダ」に相当）。null ならウェルカム画面。 */
  const [project, setProject] = useState<ProjectSummary | null>(null);
  /** 開いているテスト先を main から読み終えたか（読む前の null は「テスト先なし」ではない） */
  const [projectLoaded, setProjectLoaded] = useState(false);
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  const [runs, setRuns] = useState<RunManifest[]>([]);
  /** ブランチ（git worktree）の一覧。git 管理外のプロジェクトでは null。2 つ以上あるときだけタブを出す。 */

  /**
   * 開いたプロジェクトに対象 URL がまだ無いとき（リポジトリやフォルダを開いた直後）に出す「新規リポジトリ」の
   * 画面の下書き。プロジェクトはまず開き、URL はその画面で入れる（作成時にモーダルで聞かない）。
   */
  const [baseUrlDraft, setBaseUrlDraft] = useState('https://');
  // 対象の URL ごとの「検証する権限があります」（オリジンを初めて入れるときだけ聞く）
  const [originChecked, setOriginChecked] = useState(false);
  /** リポジトリを開いた・取り込んだら echo-test/ の下にテスト先が複数あったとき、選ばせる。 */
  const [choosing, setChoosing] = useState<{ root: string; projects: RepoProjectEntry[] } | null>(null);
  /** テスト先を足す画面（URL から / リポジトリから）。出している間は本文をこの画面にする */
  const [adding, setAdding] = useState<'url' | 'repo' | 'attach' | null>(null);
  /** 取り込む画面で最初に開くサービス（設定 → 接続 から来たとき） */
  const [repoService, setRepoService] = useState<'github' | 'gitlab'>('github');

  const [running, setRunning] = useState(false);
  /** 「中止」を押してから queue:end が来るまで（録画・trace を閉じるのに数秒かかる）。 */
  const [cancelling, setCancelling] = useState(false);
  /** 「ぜんぶ実行」の進捗（何件目/全何件）。直列実行が固まって見えないように出す。 */
  const [queueProgress, setQueueProgress] = useState<{ done: number; total: number } | null>(null);
  const [liveLog, setLiveLog] = useState<string[]>([]);
  const [awaitingUser, setAwaitingUser] = useState<string | null>(null);
  /** awaitUserInput で止まっている間の依頼文と、入力中の値（送ったら即消す）。 */
  const [awaitingInput, setAwaitingInput] = useState<{ prompt: string; timeoutMs: number } | null>(null);
  /** 実行中にログインを頼んで止まっている間。 */
  const [awaitingLogin, setAwaitingLogin] = useState<AwaitingLogin | null>(null);
  const [inputValue, setInputValue] = useState('');
  /** 実況パネル。実行中は常に出し、終わっても閉じるまで最後の様子を残す。 */
  const [live, setLive] = useState<Live | null>(null);
  const [liveBig, setLiveBig] = useState(false);
  /**
   * 人が echo の中で始めた実行か（始めるときに立て、queue:start で今の実行に移す）。そのテストのタブを中央に出す（#1420）。
   * CLI・会話の AI・きっかけ・再開の実行は、人の見ているタブを切り替えない（左の欄「AI」の行から見る）
   */
  const humanStartRef = useRef(false);
  const followRunRef = useRef(false);
  /** 追っている実行のタブを一度でも中央に出したか。出した後で人がほかのタブへ移ったら、もう追わない */
  const sawRunTabRef = useRef(false);
  /** 追っている実行の ID（その実行のタブの aiGroup は run:<id>:<ケース>。前の実行の残ったタブと見分ける） */
  const followRunIdRef = useRef('');
  const followTabRef = useRef<(tabId: string) => void>(() => undefined);
  /** 実況の小窓を人が隠した（実行は止めない）。次の実行が始まるまで出さない。対応待ちのときだけは出す */
  const [pipHidden, setPipHidden] = useState(false);
  useEffect(() => {
    if (!live) setPipHidden(false);
  }, [live]);
  /** 元の窓を最小化しているか。畳んでいる間だけ、実況を echo の外の小窓に出す */
  const [folded, setFolded] = useState(false);
  useEffect(() => {
    void window.echo.windowFolded().then(setFolded, () => undefined);
    return window.echo.onWindowFolded(setFolded);
  }, []);
  /** 外の小窓を人が閉じた（echo を戻すまで出し直さない） */
  const [pipOutClosed, setPipOutClosed] = useState(false);
  useEffect(() => {
    if (!folded) setPipOutClosed(false);
  }, [folded]);
  /** 実況を描く置き場。ふだんはページの上（PipLayer）、畳んだら外の小窓へ動かす（右の欄の別窓と同じ作り） */
  const pipHost = useMemo(() => {
    const d = document.createElement('div');
    d.className = 'pip-host';
    return d;
  }, []);
  /** 外の小窓（開いている間だけ）。写しを撮り直すタイマーはこの窓のものを使う（畳んだ元の窓のタイマーは間引かれる） */
  const [pipWin, setPipWin] = useState<Window | null>(null);
  /** 外の小窓に映す echo のタブの写し（テストが echo のタブで走っていると、写しは流れてこない） */
  const [pipShot, setPipShot] = useState<string | null>(null);
  const pipShotTab = pipWin && live && !live.finished && !live.frame ? (live.tabId ?? null) : null;
  useEffect(() => {
    setPipShot(null);
    if (!pipWin || !pipShotTab) return;
    let stop = false;
    let timer = 0;
    const tick = () => {
      void window.echo
        .browserTabShot(pipShotTab)
        .then((shot) => !stop && shot && setPipShot(shot), () => undefined)
        .finally(() => {
          if (!stop) timer = pipWin.setTimeout(tick, 1500);
        });
    };
    tick();
    return () => {
      stop = true;
      pipWin.clearTimeout(timer);
    };
  }, [pipWin, pipShotTab]);
  /** いまの実行の順番。行の「実行中／順番待ち」を出すため（終わると null）。 */
  const [queue, setQueue] = useState<{ runId: string; caseIds: string[] } | null>(null);
  /** いまの実行で終わった分の結果と所要時間。次の実行が始まるまで残す（小窓の「失敗した N 件を見る」用）。 */
  const [queueResults, setQueueResults] = useState<Record<string, { state: 'ok' | 'ng' | 'stop'; ms: number }>>({});
  const queueIdsRef = useRef<string[]>([]);
  /** 隅の実況に映しているケース（人の手を待っている 1 件か、最後に始まった 1 件）。並列実行なので走っているのは 1 件ではない */
  const currentCaseRef = useRef<string | null>(null);
  const caseStartRef = useRef<number>(0);
  /** いま走っているケースごとの開始時刻・名前・進み具合（一覧の行に「実行中 3/12」を出す） */
  const caseStartsRef = useRef(new Map<string, number>());
  const caseTitlesRef = useRef(new Map<string, string>());
  const [runningCases, setRunningCases] = useState<Record<string, { done: number; total: number }>>({});
  /** 対応待ちが始まった時刻（行と小窓に経過時間を出す）。 */
  const [awaitSince, setAwaitSince] = useState<number | null>(null);
  /** 1 秒ごとに進む時計。実行中だけ動かす。 */
  const [now, setNow] = useState(() => Date.now());
  /** 直近の実行の結果（小窓の見出しと「失敗した N 件を見る」用）。 */
  const [lastRun, setLastRun] = useState<{
    runId: string;
    caseIds: string[];
    passed: number;
    failed: number;
    skipped: number;
    cancelled: boolean;
    newlyFailed: string[];
  } | null>(null);
  /** まだ結果を開いていない「新しく失敗」（runId/caseId）。行を太字にし、結果を開いたら戻す。 */
  const [unread, setUnread] = useState<Set<string>>(readUnread);
  /** OS 通知の設定（設定画面「通知」）。 */
  const [notif, setNotif] = useState<NotificationSettings | null>(null);
  /**
   * 道具の窓のタブ（認証・データ・通信・開発者ツール・note・テストの材料・git・PR）。'chat' は道具の窓でなくペットの会話の窓を開く（#1436）。
   * 右の欄は廃止し、道具も会話と同じくページの上に浮かせた窓に出す（ToolWindow。#1580）
   */
  type SideTab = 'notes' | 'files' | 'git' | 'chat' | 'auth' | 'data' | 'net' | 'devtools' | 'report' | 'review';
  const [sideTab, setSideTabOnly] = useState<SideTab>('auth');
  /** 今の右のタブ（一度だけ付ける受け手から読む） */
  const sideTabRef = useRef(sideTab);
  sideTabRef.current = sideTab;
  /** 道具の窓を出しているか */
  const [sideOpen, setSideOpen] = useState(false);
  /** ペットの会話の窓を開いているか（覚えておく） */
  const [petOpen, setPetOpenState] = useState(() => {
    try {
      return localStorage.getItem('echo.petOpen') === '1';
    } catch {
      return false;
    }
  });
  const setPetOpen = (o: boolean) => {
    setPetOpenState(o);
    try {
      localStorage.setItem('echo.petOpen', o ? '1' : '0');
    } catch {
      // 覚えられなくても開け閉めはできる
    }
  };
  /** テスト先を開いていない画面で、道具の窓に開発者ツールを出しているか（その画面の道具は開発者ツールと認証だけ） */
  const [bareDevtools, setBareDevtools] = useState(false);
  /** テスト先を開いていない画面で、道具の窓に「認証」を出しているか */
  const [bareAuth, setBareAuth] = useState(false);
  /** 右の欄の開発者ツールが調べているページ（頭に出す） */
  const [devtoolsTarget, setDevtoolsTarget] = useState<{ title: string; url: string } | null>(null);
  useEffect(() => window.echo.onDevtoolsTarget(setDevtoolsTarget), []);
  /** 開発者ツールを出す前に見ていた右のタブ（⌥⌘I でもう一度押すと戻す） */
  const sideTabBeforeDevtools = useRef<SideTab>('chat');
  /** 道具を別窓に出しているか（出している間は元の窓に道具の窓を置かない） */
  const [sidePopped, setSidePopped] = useState(false);
  /** 道具を描く置き場。元の窓では道具の窓の中（sideSlot）、別窓に出したらその窓へ動かす */
  const sideHost = useMemo(() => {
    const d = document.createElement('div');
    d.className = 'side-host';
    return d;
  }, []);
  const sideSlot = useRef<HTMLDivElement>(null);
  /** 開いている別窓（道具の入口を押したら前に出す） */
  const sidePopup = useRef<Window | null>(null);
  // テスト先を替えた・閉じたら元の窓に戻す（開き直したときに頼んでいない別窓を出さない）
  useEffect(() => setSidePopped(false), [project?.path]);
  useLayoutEffect(() => {
    const slot = sideSlot.current;
    if (!sidePopped && slot && sideHost.parentNode !== slot) slot.append(sideHost);
  });
  /** 右のタブを前に出す。閉じていれば開く。会話（'chat'）はペットの会話の窓を開く */
  const setSideTab = (t: SideTab) => {
    if (t === 'chat') return setPetOpen(true);
    // 開発者ツールへ移るときは、どこから来たかを覚える（⌥⌘I でもう一度押すと戻す）
    if (t === 'devtools' && sideTab !== 'devtools') sideTabBeforeDevtools.current = sideOpen ? sideTab : 'chat';
    // 開発者ツールは元の窓のページに重ねて出すものなので、別窓に出していたら元の窓へ戻す
    if (t === 'devtools') setSidePopped(false);
    setSideTabOnly(t);
    setSideOpen(true);
  };
  /** 道具のタブを離れる。行き先が会話なら道具の窓を閉じる（会話は道具の窓に無い） */
  const leaveSideTab = (to: SideTab) => {
    if (to === 'chat') setSideOpen(false);
    else setSideTabOnly(to);
  };
  /** 下の列・左の欄の入口から道具を出す（閉じるのは道具の窓の ×。自動で出たものを押して閉じてしまわないよう、押しても閉じない） */
  const openTool = (id: SideTab) => {
    showTool(id, { popped: sidePopped, popup: sidePopup.current, setTab: setSideTab });
  };
  /**
   * 受信口の欄（道具の窓の「テストの材料」の中）を出してそこまで送る。設定・⌘K・メールのコードの帯から使う（#1256。
   * 受信口は設定にも検索にも無く、右のタブの中にしかなかったので見つけられなかった）。右の欄を別窓に出していても届くよう sideHost から探す
   */
  const openInboxes = () => {
    setSideTab('files');
    let tries = 0;
    const reveal = () => {
      const el = sideHost.querySelector('[data-inboxes]');
      if (el) el.scrollIntoView({ block: 'start' });
      else if (++tries < 20) requestAnimationFrame(reveal);
    };
    requestAnimationFrame(reveal);
  };
  /**
   * ページの開発者ツールを右の欄に出す（枠の下の console・⋯・ページの「検証」・⌥⌘I）。toggle（⌥⌘I）は出していれば前のタブに戻す。
   * テスト先を開いていない画面には右の欄が無いので、その画面だけの欄を出し入れする。メニューの知らせから呼ぶので毎回作り直して ref に置く
   */
  const devtoolsActionRef = useRef<(toggle: boolean) => void>(() => undefined);
  devtoolsActionRef.current = (toggle) => {
    if (!project) {
      setBareDevtools(!(toggle && bareDevtools));
      return;
    }
    if (toggle && sideOpen && sideTab === 'devtools') {
      leaveSideTab(sideTabBeforeDevtools.current);
      return;
    }
    setSideTab('devtools');
  };
  // テスト先を開いた・閉じたら、右の欄が無い画面の開発者ツールは閉じておく（あとで頼んでいないのに出さない）
  useEffect(() => setBareDevtools(false), [project?.path]);
  /** 会話の窓と道具の窓のうち、前にある方（押した方・後から開いた方） */
  const [frontWindow, setFrontWindow] = useState<'chat' | 'tools'>('chat');
  const bringFront = (w: 'chat' | 'tools') => {
    setFrontWindow(w);
    window.echo.overFront(w);
  };
  const toolsOpen = sideOpen || bareDevtools || bareAuth;
  useEffect(() => {
    if (toolsOpen) bringFront('tools');
  }, [toolsOpen, sideTab]);
  useEffect(() => {
    if (petOpen) bringFront('chat');
  }, [petOpen]);
  /** 本文にテストの画面を開いているか */
  const [stage, setStage] = useState<'tests' | null>(null);
  const stageTests = stage === 'tests';
  const setStageTests = (on: boolean) => setStage(on ? 'tests' : null);
  /** 本文に開いている git の差分（右の「git」タブの行・履歴から開く） */
  const [gitView, setGitView] = useState<GitView | null>(null);
  /** 右のテスト一覧で、今回走らせるテストとして選んでいるもの */
  const [runSet, setRunSet] = useState<Set<string>>(new Set());
  /** 一覧で一度でも見たテスト（新しく増えたテストだけ選んだ状態で足す） */
  const seenTestsRef = useRef<Set<string>>(new Set());
  /** 遷移図に道を重ねるテスト（テストの画面で開いたもの） */
  const [pinnedTest, setPinnedTest] = useState<string | null>(null);
  /** 遷移図の上に浮かぶ会話のカードを開いているか（閉じていると下の入力欄だけ） */
  /** 遷移図で選んでいる画面・操作（会話の入力欄に添える）。外したものは選び直すまで添えない */
  const [mapPicks, setMapPicks] = useState<MapPick[]>([]);
  const [mapPickOff, setMapPickOff] = useState<Set<string>>(new Set());

  // ---- ⌘K パレット・⌘/ ショートカット一覧（定義は lib/shortcuts.ts の 1 か所） ----
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const listSearchRef = useRef<HTMLInputElement>(null);

  // ---- プロジェクト設定（メニューバーの「設定… ⌘,」から開く。左ナビ + 右内容） ----
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyAiSetup, setHistoryAiSetup] = useState(false);
  const historyTestChecking = useRef(false);
  /** いま開いているテスト先のパス（イベントの中から最新を読むため。履歴からのテスト作りとメニューの「設定…」が見る） */
  const historyProject = useRef(project?.path);
  historyProject.current = project?.path;
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('service');
  /** 「VPN 接続」の「取り込む」で VPN の画面に渡す名前（共有の設定にあり、この PC に無い接続） */
  const [netImportName, setNetImportName] = useState<string | undefined>(undefined);
  const historyAiActive = useRef(false);
  historyAiActive.current = historyAiSetup && settingsOpen && settingsTab === 'connections';
  useEffect(() => { setHistoryAiSetup(false); }, [project?.path]);
  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'connections') setHistoryAiSetup(false);
  }, [settingsOpen, settingsTab]);
  const [language, setLanguage] = useState<'system' | 'ja' | 'en'>('system');
  const [theme, setTheme] = useState<ThemeSetting>(() => asTheme(window.echo.theme));
  useEffect(() => window.echo.onThemeChanged(setTheme), []);
  /** 設定の検索欄。一致する項目を選ぶと該当タブへ移動し、その行を光らせる（lib/settings-search.ts） */
  const [settingsQuery, setSettingsQuery] = useState('');
  const [settingsFlash, setSettingsFlash] = useState<string | null>(null);
  const settingsSearchRef = useRef<HTMLInputElement>(null);
  /** 設定項目へ移動して光らせる。パレットの「設定」グループと検索欄の両方から使う */
  const gotoSetting = (item: SettingsItem) => {
    setPlanWorkspace(undefined);
    setSettingsOpen(true);
    setSettingsTab(item.tab);
    setSettingsQuery('');
    setSettingsFlash(item.id);
  };
  // ほかの部品から設定の欄へ移る（例: 有料の機能が使えないときの「プランを変える」。そのワークスペースのプランを開く）
  const [planWorkspace, setPlanWorkspace] = useState<string | undefined>(undefined);
  useEffect(() => {
    const open = (e: Event) => {
      const d = (e as CustomEvent<OpenSettingsDetail>).detail;
      if (!d || !SETTINGS_TABS.some((x) => x.key === d.tab)) return;
      setSettingsOpen(true);
      setSettingsTab(d.tab);
      setSettingsQuery('');
      setSettingsFlash(d.item ?? null);
      setPlanWorkspace(d.workspace);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
  }, []);
  // サイトの「echo を開く」（招待を受け入れたあとの /joined/、#1405）: 設定 → アカウントのワークスペースの行を開く
  useEffect(() => {
    const go = (link: 'workspaces' | null) => {
      if (link === 'workspaces') openSettings('account', 'signin.workspace');
    };
    void window.echo.takeAppLink().then(go, () => {});
    return window.echo.onAppLink(go);
  }, []);
  // メールから渡したワークスペースはその一度だけ。設定を閉じたら今のワークスペースに戻す
  useEffect(() => {
    if (!settingsOpen) setPlanWorkspace(undefined);
  }, [settingsOpen]);
  /** 検索で選ばれた行に付ける属性（data-setting でスクロール先を探し、flash で光らせる） */
  const flashProps = (id: string, base: string) => ({
    'data-setting': id,
    className: `${base} ${settingsFlash === id ? 'flash' : ''}`.trim(),
  });
  // ---- コマンドラインタブ（同梱 CLI の PATH 登録。プロジェクトではなくこの PC の設定） ----
  const [cliInfo, setCliInfo] = useState<CliInstallStatus | null>(null);
  const [identity, setIdentity] = useState<IdentityView | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const [hostDraft, setHostDraft] = useState('');
  const [storage, setStorage] = useState<StorageView | null>(null);
  /** 「実行記録の保存上限」の入力中の値（MB）。保存で確定する。 */
  const [quotaDraft, setQuotaDraft] = useState('');
  /** 同時に走らせるテストの数（設定の「実行」） */
  const [concDraft, setConcDraft] = useState('1');
  /** 使われていないタブを閉じるまでの時間（時間、0 = 閉じない） */
  const [testBrowser, setTestBrowser] = useState<'account' | 'fresh'>('account');
  const [tabIdleHours, setTabIdleHours] = useState(4);
  const [concSaved, setConcSaved] = useState('1');
  /** ユーザー設定の計測・広告の送信（プロジェクトに指定が無いときの扱い） */
  const [userTrackers, setUserTrackers] = useState<'block' | 'mark' | 'send'>('block');
  const [pruning, setPruning] = useState(false);
  const [cliBusy, setCliBusy] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryView | null>(null);
  // ---- 接続タブ ----
  const [connections, setConnections] = useState<ConnectionStatus[]>([]);
  const [config, setConfig] = useState<ProjectConfigView | null>(null);
  const [refs, setRefs] = useState<RefEntry[]>([]);
  const [secretsInfo, setSecretsInfo] = useState<SecretsStatus | null>(null);
  /** 設定の「受信口」に並べる一覧（足す・直すは道具の窓の「テストの材料」） */
  const [inboxesInfo, setInboxesInfo] = useState<InboxRow[] | null>(null);
  /** プロジェクト名の編集中の値（null = 未編集） */
  const [projectNameDraft, setProjectNameDraft] = useState<string | null>(null);
  const [trackBranchDraft, setTrackBranchDraft] = useState<string | null>(null);
  /** baseUrl の編集中の値（null = 未編集）。 */
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [urlOriginChecked, setUrlOriginChecked] = useState(false);
  const [localOriginChecked, setLocalOriginChecked] = useState(false);
  /** このブランチだけの URL の編集中の値（null = 未編集） */
  const [localUrlDraft, setLocalUrlDraft] = useState<string | null>(null);
  const [originBump, setOriginBump] = useState(0);
  const newUrlConfirmed = useOriginConfirmed(baseUrlDraft.trim(), originBump);
  const projectOriginConfirmed = useOriginConfirmed(project?.baseUrl ?? '', originBump);
  const urlDraftConfirmed = useOriginConfirmed((urlDraft ?? '').trim(), originBump);
  const localDraftConfirmed = useOriginConfirmed((localUrlDraft ?? '').trim(), originBump);
  /** 参照の追加フォーム。mode は追加メニューでの選択（保存時は git / web の kind に落ちる）。 */
  const [refDraft, setRefDraft] = useState<{
    mode: 'local' | 'git' | 'notion' | 'gdrive' | 'web';
    id: string;
    path?: string;
    url: string;
    note: string;
  } | null>(null);
  /** 「＋ 追加」で開く種類選択メニュー。 */
  const [refMenuOpen, setRefMenuOpen] = useState(false);
  /** clone / pull 実行中の参照 id。 */
  const [syncingRefs, setSyncingRefs] = useState<Set<string>>(new Set());

  const loadSettingsPanel = useCallback(async () => {
    setConfig((await window.echo.getConfig()) as ProjectConfigView | null);
    setRefs((await window.echo.listRefs()) as RefEntry[]);
    setSecretsInfo((await window.echo.secretsStatus()) as SecretsStatus);
    const inboxes: unknown = await window.echo.inboxesList().catch(() => []);
    setInboxesInfo(Array.isArray(inboxes) ? (inboxes as InboxRow[]) : []);
    setConnections((await window.echo.connectionsStatus()) as ConnectionStatus[]);
    setNotif((await window.echo.getNotifications()) as NotificationSettings);
    setCliInfo((await window.echo.cliStatus()) as CliInstallStatus);
    setTelemetry((await window.echo.getTelemetry()) as TelemetryView);
    const st = (await window.echo.getStorage()) as StorageView;
    setStorage(st);
    setQuotaDraft(String(st.quotaMB));
    const me = (await window.echo.getIdentity()) as IdentityView;
    setIdentity(me);
    setNameDraft(me.name ?? '');
    setHostDraft(me.hostLabel ?? '');
  }, []);
  /** このテスト先に通す VPN の接続（project.yaml の net）を変える。対象サービスの「VPN 接続」と設定の「VPN」の両方から使う */
  const setProjectNet = async (net: string | undefined) => {
    if (!config) return;
    try {
      const { net: _old, ...rest } = config;
      await window.echo.setConfig(net ? { ...rest, net } : rest);
      await loadSettingsPanel();
      setUiError(null);
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err));
    }
  };

  // 別の端末で変えたあなたの名前が共有で届いたら、出している名前も替える
  useEffect(
    () =>
      window.echo.onIdentityChanged(() =>
        void window.echo.getIdentity().then((v) => {
          const me = v as IdentityView;
          // 保存していない入力があれば残す（保存済みのままのときだけ届いた名前にする）
          const saved = identityRef.current?.name ?? '';
          setNameDraft((d) => (d.trim() === saved ? (me.name ?? '') : d));
          setIdentity(me);
        }),
      ),
    [],
  );

  const [selected, setSelected] = useState<{ runId: string; caseId: string } | null>(null);
  /** 開いているファイルの中身（実行で受け取ったもの、または右タブ「ファイル」のもの）。 */
  const [downloadView, setDownloadView] = useState<{
    at: { runId: string; caseId: string; rel: string } | { area: FileArea; rel: string };
    view: DownloadView | null;
    error: string | null;
  } | null>(null);
  const [result, setResult] = useState<CaseResult | null>(null);
  /** 結果ビューのストーリーボード用: 全ステップのスクショ（index → dataURL）。 */
  const [resultShots, setResultShots] = useState<Record<number, string>>({});
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [shotZoomed, setShotZoomed] = useState(false);
  const [activeStep, setActiveStep] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [uiError, setUiError] = useState<string | null>(null);
  // 右上の「Issue」: 押したときの画面の写し（開いている間は書く画面を出す）・書きかけの題と本文（閉じたら捨てる）・作ったあとの一言
  const [issueShot, setIssueShot] = useState<{ capture: IssueCapture; top: number } | null>(null);
  const [issueDraft, setIssueDraft] = useState<IssueDraft>(EMPTY_ISSUE_DRAFT);
  const [issueBusy, setIssueBusy] = useState(false);
  const [issueDone, setIssueDone] = useState<string | null>(null);
  useEffect(() => {
    if (!issueDone) return;
    const id = setTimeout(() => setIssueDone(null), 8000);
    return () => clearTimeout(id);
  }, [issueDone]);
  /** 書く画面を閉じる。書き込みと同じく題・本文・担当者なども捨て、次は空から始める（#1591） */
  const closeIssue = () => {
    setIssueShot(null);
    setIssueDraft(EMPTY_ISSUE_DRAFT);
  };
  const openIssue = async () => {
    if (issueBusy || issueShot) return;
    setIssueBusy(true);
    try {
      const capture = await window.echo.issueCapture();
      const top = document.querySelector('.app > header')?.getBoundingClientRect().bottom ?? 0;
      setIssueShot({ capture, top });
    } catch (e) {
      setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
    } finally {
      window.echo.issueHold(false);
      setIssueBusy(false);
    }
  };
  /** メニュー・ショートカットから。ボタンが出ていない・ダイアログの下にあるときは開かない */
  const openIssueRef = useRef(() => {});
  openIssueRef.current = () => {
    if (document.querySelector('[data-testid=issue-open]') && !document.querySelector('.modal-back')) void openIssue();
  };
  /** テスト画面の「タスクで作る」の入力を出しているか */
  const [taskForm, setTaskForm] = useState(false);

  // ---- 記録モード ----
  /** キャンセル時は record:end が来ても保存モーダルを出さない。 */

  // ---- ステップ編集 ----
  const [editing, setEditing] = useState<{
    nodeId: string;
    localIndex: number;
    /** 保存後に再実行するテストのid（結果画面/テストの詳細から開いた場合）。 */
    rerunId: string | null;
  } | null>(null);
  const [editAction, setEditAction] = useState('');
  const [editVals, setEditVals] = useState<Record<string, string>>({});
  const [editErr, setEditErr] = useState<string | null>(null);
  const [confirmStepDelete, setConfirmStepDelete] = useState(false);

  // ---- AI修正 ----
  const [aiFixBusy, setAiFixBusy] = useState(false);
  /** 修正依頼のモーダル（依頼文の入力）。 */
  const [aiFixOpen, setAiFixOpen] = useState(false);
  const [aiFixNote, setAiFixNote] = useState('');
  const [aiFixProp, setAiFixProp] = useState<{
    /** 直す遷移図の手（テストの実行から）。古い形の操作なら nodeId */
    handId?: string;
    nodeId?: string;
    nodeTitle: string;
    oldSteps: RecStep[];
    steps: RecStep[];
    /** 直した案の必ず実行（AI が後始末を足したら、それも一緒に採る） */
    finallySteps?: RecStep[];
    reason: string;
  } | null>(null);

  // ---- アカウントとログイン状態 ----
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  /** ログイン用ブラウザを開いている間。ready はページが開いて操作待ちになったか。 */
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  /** ログインを待っている操作（記録・AI で作成）。保存できたら続ける。 */
  const loginNextRef = useRef<(() => void) | null>(null);
  const loginSavedRef = useRef(false);
  /** ログイン用ブラウザ（裏で動いている）の画面。ここに映して、その上で操作してもらう。 */
  /** 画面に映すのをやめて、ブラウザのウィンドウで開いている。 */
  /** 本文に「ブラウザ」（映した画面）を出している。ログインを頼まれたら自動で開き、終わったら閉じる。 */
  /**
   * 本文のモード。右タブの中身ごと入れ替わる。開いた直後はブラウザ。遷移図は設定・⌘K・⌘5 から開いたときだけ（#1544）。
   * at が detail の間は結果・git の差分・テストを本文に出していて、どれも閉じたら開く前（back）に戻る
   */
  const [modeState, setModeState] = useState<BodyState>(() => bodyAt('browser'));
  const setMode = (m: BodyMode) => setModeState(bodyAt(m));
  const openDetail = () => setModeState(openDetailFrom);
  const mode = shownMode(modeState, stage !== null || Boolean(gitView) || Boolean(selected));
  /** 本文に開いている変更（変更を開く画面 ①）の id */
  const [changeShown, setChangeShown] = useState<string | null>(null);
  /** CI の手動承認（#1332）: 承認待ちの一覧。左の「変更」の件数と、「変更」の一覧の上の枠 */
  const [approvals, setApprovals] = useState<ApprovalBoardView | null>(null);
  // 左の欄の上段「変更の流れ」: リリース候補と変更。選ぶと本文のブラウザの上に帯。選んでいなければ今のまま
  const [flow, setFlow] = useState<ReleaseFlow | null>(null);
  // 「PR の確認」を比較範囲（リリース候補を読む所）から開く
  const [reviewRange, setReviewRange] = useState<{ on: boolean; id?: string }>({ on: false });
  useEffect(() => {
    setFlow(null); setReviewRange({ on: false });
    if (!project || project.appTarget) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => void window.echo.reviewFlow().then((f) => alive && setFlow(f)).catch(() => alive && setFlow(null));
    load();
    // 保存のたびに来る知らせ（確認の結果・自動確認の進み・版の更新・比較範囲）は、続けて来ても 1 回にまとめて読み直す
    const off = window.echo.onReviewFlowChanged(() => { if (timer) return; timer = setTimeout(() => { timer = null; load(); }, 400); });
    // 会話の AI が期間の変更を比較範囲にした: 読み直してから「変更」の画面にその範囲を開く（読み直す前の候補を見せない）
    const offShow = window.echo.onChangeShowRange(() => void window.echo.reviewFlow().then((f) => {
      if (!alive) return;
      setFlow(f); setChangeShown(RANGE_SHOWN); setGitView(null); setStageTests(false); setSelected(null); setMode('change');
    }).catch(() => undefined));
    return () => { alive = false; off(); offShow(); if (timer) clearTimeout(timer); };
  }, [project?.path, project?.appTarget]);
  const openReviewRange = (id?: string) => { setReviewRange({ on: true, id }); switchMode('review'); };
  /** アプリの中のブラウザの状態（main が持つ本体の写し） */
  const [bState, setBState] = useState<BrowserState | null>(null);
  const [tutorialOn, setTutorialOn] = useState(tutorial);
  /** メニュー・ページのキーから枠への頼みごと（URL 欄へ・ページ内の検索）。ペインごと */
  const [frameCmd, setFrameCmd] = useState<{ a: FrameCommand | null; b: FrameCommand | null }>({ a: null, b: null });
  const sendFrame = (pane: 'a' | 'b', type: FrameCommand['type']) => setFrameCmd((c) => ({ ...c, [pane]: { type, n: (c[pane]?.n ?? 0) + 1 } }));
  useEffect(() => window.echo.onBrowserCommand((c) => sendFrame(c.pane === 'b' ? 'b' : 'a', c.type)), []);
  /** 前回の写しと見比べている（view は隠す） */
  /** AI が裏で動かしているブラウザ（左の欄の「AI」）と、本文に出している行 */
  const [aiViews, setAiViews] = useState<AiBrowserView[]>([]);
  const [aiShown, setAiShown] = useState<string | null>(null);
  /** 左の欄に出す AI の行（今のテスト先のものと、タブが並んでいる別のテスト先の実行） */
  const aiHere = useMemo(() => aiViewsHere(aiViews, project?.path, bState?.tabs ?? []), [aiViews, project?.path, bState]);
  const aiShownView = aiHere.find((v) => v.id === aiShown) ?? null;
  const aiViewsRef = useRef<AiBrowserView[]>([]);
  aiViewsRef.current = aiViews;
  /** 会話の AI か CLI のエージェントが見えているタブを操作している（左の欄のそのタブの節に今の手）。終われば null */
  const [pageAi, setPageAi] = useState<{ now: string; running: boolean; by: string; tabId?: string; doing?: 'act' | 'read' } | null>(null);
  /** 右のペイン（B。「並べる」で開く）と入力の同期。無ければ null */
  const [paneB, setPaneB] = useState<{ state: BrowserState | null; sync: boolean }>({ state: null, sync: false });
  /**
   * テストの実行の行が、まだ開いている echo のタブを持っていればそのタブ（無ければ null）。
   * 実行は echo のタブで走り、終わってもタブは残るので、行を押したら写しでなく本物のタブを出す
   */
  const runTabOf = (id: string): { id: string; pane: PaneId } | null => {
    const view = aiHere.find((v) => v.id === id && v.kind === 'run');
    if (!view) return null;
    const panes: Array<[PaneId, BrowserState | null]> = [['a', bState], ['b', paneB.state]];
    for (const [pane, st] of panes) {
      const tabs = st?.tabs.filter((tab) => tab.aiGroup === id || tab.id === view.tabId) ?? [];
      const tab = tabs.find((x) => x.id === view.tabId) ?? tabs[0];
      if (tab) return { id: tab.id, pane };
    }
    return null;
  };
  /** 見えているタブ（A）がテストの実行のタブなら、その実行の行（操作の一覧をボタンで開ける） */
  const runOfActiveTab = useMemo(() => {
    const active = bState?.tabs.find((tab) => tab.active);
    return (active?.aiGroup && aiHere.find((v) => v.kind === 'run' && v.id === active.aiGroup)) || null;
  }, [bState, aiHere]);
  /** テストの実行のタブで、操作の一覧を開いているか（ふだんは閉じておく） */
  const [runOpsOpen, setRunOpsOpen] = useState(false);
  /** 今日の操作の履歴（古い順） */
  const [history, setHistory] = useState<HistoryItem[]>([]);
  /** アプリの中のブラウザで人のログインを待っている（設定・会話・実行中の依頼） */
  const [loginWait, setLoginWait] = useState<{ accountId: string; label: string; then?: string; chat?: boolean; reason?: string } | null>(null);
  /** アカウント追加/編集モーダル。 */
  const [accEdit, setAccEdit] = useState<{ mode: 'add' | 'edit' } | null>(null);
  const [accForm, setAccForm] = useState({ id: '', label: '', note: '' });
  const [accErr, setAccErr] = useState<string | null>(null);
  /** ルート追加・ルートからの記録/AI で「誰として始めるか」。 */
  const [pickAs, setPickAs] = useState<string>('');
  /** まだ作っていない会話で使う AI の接続（空 = 既定） */
  const [pickAi, setPickAi] = useState<{ connection: string; model: string }>({ connection: '', model: '' });
  /** ルートからの記録の前にアカウントを選ぶモーダル。 */

  /** 明示的に定義されたアカウント（暗黙の既定を除く）。 */
  const namedAccounts = accounts.filter((a) => !a.implicit);
  const accountLabel = (id?: string) =>
    !id || id === DEFAULT_ACCOUNT
      ? accounts.find((a) => a.id === DEFAULT_ACCOUNT)?.label ?? t('既定')
      : accounts.find((a) => a.id === id)?.label ?? id;
  /** 選択肢の初期値: 名前付きがあれば先頭、なければ既定。 */
  const defaultPick = () => namedAccounts[0]?.id ?? DEFAULT_ACCOUNT;
  /** 会話を誰として始めるか。選んでいない・今のテスト先に無いときは初期値（選択欄に出すものと、始めるときに渡すものをそろえる #1674） */
  const chatAs = accounts.some((a) => a.id === pickAs) ? pickAs : defaultPick();

  // ---- AI（会話。一度きりの「AI で作成」はここに置き換わった）----
  /** 会話に添える資料（仕様書・画面キャプチャなど）。 */
  const aiAttach = useAiAttachments();
  /** いま開いている会話の写し（main が持つ本体の写し。onChatUpdate で更新される） */
  const [chatView, setChatView] = useState<ChatView | null>(null);
  const [chatList, setChatList] = useState<ChatSummary[]>([]);
  const [sessionTree, setSessionTree] = useState<SessionTreeTarget[]>([]);
  /** いま開いているテスト先の行（設定 ▸ 対象サービス のアイコンの見本に使う） */
  const currentTarget = sessionTree.find((x) => x.current);
  // 設定の「リポジトリ」の行は、紐付けられるテスト先にだけある。行が無いときは検索と ⌘K にも出さない
  const canAttachRepo = Boolean(currentTarget?.canAttachRepo);
  const settingsItems = useMemo(() => (canAttachRepo ? SETTINGS_ITEMS : SETTINGS_ITEMS.filter((x) => x.id !== 'service.repo')), [canAttachRepo]);
  const settingsHits = useMemo(() => searchSettings(settingsQuery, settingsItems), [settingsQuery, settingsItems]);
  useEffect(() => window.echo.onTargetIcons(() => {
    void window.echo.sessionTree().then(setSessionTree);
  }), []);
  /** まだ main に作っていない会話の下書き（起点のノード。null ならルート） */
  const [chatDraft, setChatDraft] = useState<{ from: string | null } | null>(null);
  /** 外から会話の入力欄に入れる文（バグ報告の「会話に」） */
  const [chatSeed, setChatSeed] = useState<{ key: number; text: string; append?: boolean } | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);
  /** 対象の探検（遷移図作り）の進み具合。main から map:progress で届く */
  const [mapProgress, setMapProgress] = useState<MapProgress | null>(null);
  /** 探検の知らせ（どのテスト先の探検か。今のテスト先の分だけ出し、切り替えたら隠れる） */
  const [mapNotice, setMapNotice] = useState<{ root: string; text: string; error: boolean } | null>(null);
  /** 今のテスト先の探検だけ（別のテスト先で始めた探検は裏で続け、ここには出さない） */
  const mapHere = mapProgress && mapProgress.projectRoot === project?.path ? mapProgress : null;
  /** テストのパネルを開いたときに選ぶテスト（会話の「テストを見る」から） */
  const [testsInitial, setTestsInitial] = useState<string | null>(null);
  /** テストの一覧（ぜんぶ実行の件数と、下部バーの印に使う） */
  const [graphTests, setGraphTests] = useState<TestSummary[]>([]);
  const git = useGitStatus(project?.path ?? null);
  const gitPrefix = git.status?.prefix ?? null;
  /** リポジトリのパスがテストのファイル（<プロジェクト>/tests/<id>.yaml）なら、そのテスト */
  const gitTestOf = useCallback(
    (file: string): GitTestInfo | null => {
      if (gitPrefix === null) return null;
      const dir = `${gitPrefix}tests/`;
      if (!file.startsWith(dir) || !file.endsWith('.yaml')) return null;
      const id = file.slice(dir.length, -'.yaml'.length);
      const t = graphTests.find((x) => x.id === id);
      return t ? { id, title: t.title, problems: t.problems, last: t.last?.status } : null;
    },
    [gitPrefix, graphTests],
  );
  useEffect(
    () =>
      window.echo.onMapProgress((p) => {
        setMapProgress(p.status === 'running' ? p : null);
        // 知らせはその探検のテスト先に結びつけ、今のテスト先の分だけ出す
        // （初回の試すページの探検が、開いた別のテスト先の画面に「終わりました: 16 画面」と出ていた）
        const root = p.projectRoot;
        if (p.status === 'done') {
          setMapNotice({
            root,
            error: false,
            text:
              t('対象の探検が終わりました: {states} 画面・{edges} 移動を遷移図に書きました。AI はこの遷移図を見て作ります（{sec} 秒）', { states: p.states, edges: p.edges, sec: Math.round(p.elapsedMs / 1000) }) +
              (p.message ? t('。{message}', { message: p.message }) : ''),
          });
        } else if (p.status === 'error') setMapNotice({ root, error: true, text: p.message ?? t('探検に失敗しました') });
        else if (p.status === 'login' && p.message) setMapNotice({ root, error: false, text: p.message });
      }),
    [],
  );
  useEffect(() => window.echo.onAiChanged(setAiViews), []);
  useEffect(() => {
    void window.echo.aiList().then(setAiViews);
  }, [project?.path]);
  useEffect(() => {
    if (aiShown && !aiShownView) setAiShown(null);
  }, [aiShown, aiShownView]);
  useEffect(() => {
    void window.echo.mapStatus().then((r) => {
      const running = r as { projectRoot: string; accountId: string } | null;
      if (running) setMapProgress({ projectRoot: running.projectRoot, accountId: running.accountId, status: 'running', states: 0, edges: 0, elapsedMs: 0 });
    });
  }, []);
  const chatViewRef = useRef<ChatView | null>(null);
  chatViewRef.current = chatView;
  /** 新しい会話へ移って離れた会話（id。最後が直前のもの）。裏で返事や相談が来ても、書き始めた新しい会話から引き戻さない */
  const leftChats = useRef<string[]>([]);
  /** 離れたあとに返事が来た会話（新しい会話の戻るボタンで知らせる。開いたら消す） */
  const [leftNews, setLeftNews] = useState<string | null>(null);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const loadChatList = useCallback(async () => {
    try {
      setChatList((await window.echo.chatList()) as ChatSummary[]);
    } catch {
      setChatList([]);
    }
    try {
      setSessionTree((await window.echo.sessionTree()) ?? []);
    } catch {
      setSessionTree([]);
    }
  }, []);
  useEffect(
    () =>
      window.echo.onChatUpdate((v) => {
        const cur = chatViewRef.current;
        if (!showsUpdate(leftChats.current, cur?.id, v.id)) {
          // 別の会話でも、AI の番が終われば答え待ちの印を更新する
          if (v.phase === 'idle') void loadChatList();
          if (v.phase === 'idle' && leftChats.current.includes(v.id) && v.messages[v.messages.length - 1]?.role === 'ai') setLeftNews(v.id);
          return;
        }
        const was = cur?.phase;
        setChatView(v);
        if (v.phase === 'idle' || was !== v.phase) void loadChatList();
      }),
    [loadChatList],
  );
  /** 払い出した仕事（項目ごとの設計）の一覧。main が持ち、onJobsUpdate で写しが届く。相談（会話のカード）もここから描く */
  const [jobs, setJobs] = useState<JobView[]>([]);
  const jobsRef = useRef<JobView[]>([]);
  jobsRef.current = jobs;
  /** 本文に映している相談（仕事のブラウザ）。相談が来たら自動で出し、返事が済んだら消える */
  const [consultView, setConsultView] = useState<{ jobId: string; consultationId: string } | null>(null);
  const consultShown = (() => {
    if (!consultView) return null;
    const job = jobs.find((j) => j.id === consultView.jobId);
    const c = job?.consultations.find((x) => x.id === consultView.consultationId && !x.answered);
    return job && c && job.status === 'consulting' ? { job, c } : null;
  })();
  useEffect(() => {
    if (consultView && !consultShown) setConsultView(null);
  }, [consultView, consultShown]);
  useEffect(
    () =>
      window.echo.onJobsUpdate((list) => {
        const before = jobsRef.current;
        setJobs(list);
        // 作れたものが増えたら一覧を読み直す
        const saved = (xs: JobView[]) => xs.filter((j) => j.nodeId).length;
        if (saved(list) !== saved(before)) void refreshRef.current();
        // 動いている仕事の数が変わったら、左の欄の「AI が作業中」の印を読み直す（裏に回したテスト先の分も）
        const active = (xs: JobView[]) => xs.filter((j) => j.status === 'queued' || j.status === 'designing' || j.status === 'consulting').length;
        if (active(list) !== active(before)) void window.echo.sessionTree().then((tree) => setSessionTree(tree ?? []));
      }),
    [],
  );
  const refresh = useCallback(async () => {
    const settings = await window.echo.getSettings();
    setProject(settings.project ?? null);
    setProjectLoaded(true);
    if (typeof settings.runConcurrency === 'number') {
      setConcDraft(String(settings.runConcurrency));
      setConcSaved(String(settings.runConcurrency));
    }
    setTestBrowser(settings.testBrowser === 'fresh' ? 'fresh' : 'account');
    if (typeof settings.tabIdleHours === 'number') setTabIdleHours(settings.tabIdleHours);
    setUserTrackers(settings.trackers === 'send' || settings.trackers === 'mark' ? settings.trackers : 'block');
    if (settings.language === 'ja' || settings.language === 'en' || settings.language === 'system') setLanguage(settings.language);
    setRecents(await window.echo.listRecents());
    setSessionTree((await window.echo.sessionTree()) ?? []);
    setRuns(await window.echo.listRuns());
    setAccounts((await window.echo.getSession()) as AccountInfo[]);
    setTelemetry((await window.echo.getTelemetry()) as TelemetryView);
    try {
      setJobs(await window.echo.jobList());
    } catch {
      setJobs([]);
    }
    try {
      setGraphTests(await window.echo.testsList());
    } catch {
      setGraphTests([]);
    }
  }, []);
  refreshRef.current = refresh;

  // CLI（gnosis-echo app telemetry）で答えたときも、開いている設定の表示を替える
  useEffect(() => window.echo.onTelemetryChanged((v) => setTelemetry(v as TelemetryView)), []);

  const chooseTelemetry = async (optedIn: boolean) => {
    setTelemetry((await window.echo.setTelemetry(optedIn, 'settings')) as TelemetryView);
  };
  const chooseCrashReports = async (on: boolean) => {
    setTelemetry((await window.echo.setCrashReports(on)) as TelemetryView);
  };

  const chooseNotif = async (key: keyof NotificationSettings, value: boolean) => {
    setNotif((await window.echo.setNotifications({ [key]: value })) as NotificationSettings);
  };

  // 実行中だけ 1 秒の時計を回す（対応待ちの経過時間・残り時間の表示用）。
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  // OS 通知が押された。main がウィンドウを前に出した後、対応待ちなら入力欄へ、終了なら結果へ。
  useEffect(() => {
    return window.echo.onNotifyAction((a) => {
      if (a.type === 'focus-input') {
        setTimeout(() => focusAnyWindow('#await-input'), 50);
      } else {
        if (a.caseId) setSelected({ runId: a.runId, caseId: a.caseId });
        else {
          setStageTests(false);
          setSelected(null);
        }
      }
    });
  }, []);

  // 「新しく失敗」の結果を開いたら未確認（太字）を戻す。
  useEffect(() => {
    if (!selected) return;
    const key = `${selected.runId}/${selected.caseId}`;
    setUnread((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      writeUnread(next);
      return next;
    });
  }, [selected]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 設定を開いたとき・開いたままテスト先が替わったとき（設定の「テスト先」の「設定」など）に読み直す
  // （CLI や手編集での project.yaml 変更も拾う。替わったのに読み直さないと、前のテスト先の値が新しいテスト先の名前の下に残る）
  useEffect(() => {
    if (!settingsOpen) return;
    setProjectNameDraft(null);
    setTrackBranchDraft(null);
    setUrlDraft(null);
    setRefDraft(null);
    void loadSettingsPanel();
  }, [settingsOpen, loadSettingsPanel, project?.path]);

  /** 参照一覧を保存する。main 側で zod 検証され、不正なら例外がそのまま返る。 */
  const saveRefs = async (
    next: Array<{ id: string; path?: string; url?: string; kind?: 'git' | 'web'; note?: string }>,
  ) => {
    try {
      setRefs((await window.echo.saveRefs(next)) as RefEntry[]);
      setUiError(null);
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e));
    }
  };

  /** リポジトリの外のフォルダの参照を、この PC で読めるようにする */
  const allowRef = async (refId: string) => {
    try {
      setRefs((await window.echo.allowRef(refId)) as RefEntry[]);
      setUiError(null);
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e));
    }
  };

  /** 文字列から参照 id の候補を作る（英数・._- 以外は - に落とす）。人が上書きできる。 */
  const suggestRefId = (s: string) =>
    s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'ref';

  const addRefFromDialog = async () => {
    const picked = (await window.echo.pickRefDir()) as string | null;
    if (!picked) return;
    const base = picked.split('/').pop() ?? picked;
    setRefDraft({ mode: 'local', id: suggestRefId(base), path: picked, url: '', note: '' });
  };

  /** URL から id を仮置きする（リポジトリ名 or ホスト名）。 */
  const suggestIdFromUrl = (url: string): string => {
    try {
      const u = new URL(url);
      const last = u.pathname.split('/').filter(Boolean).pop();
      return suggestRefId(last?.replace(/\.git$/, '') || u.hostname);
    } catch {
      return 'ref';
    }
  };

  /** git 参照を clone / pull する。実行中はカードにスピナー相当の表示を出す。 */
  // 開けない参照（http / https 以外の URL など）は main が理由つきで断るので、それを出す（#1367）
  const openRef = async (refId: string) => {
    try {
      await window.echo.openRef(refId);
      setUiError(null);
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e));
    }
  };

  const syncRef = async (refId: string) => {
    setSyncingRefs((prev) => new Set(prev).add(refId));
    try {
      setRefs((await window.echo.syncRef(refId)) as RefEntry[]);
      setUiError(null);
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncingRefs((prev) => {
        const next = new Set(prev);
        next.delete(refId);
        return next;
      });
    }
  };

  // キー操作は lib/shortcuts.ts の定義 1 か所で判定し、ここで既存フローに流す。
  // 入力中は ⌘K・⌘/ 以外は効かせない（Esc は各入力欄の処理に任せる）。
  // 最新の state を見るために処理本体は ref に置き、リスナーは 1 回だけ登録する。
  const keyHandlerRef = useRef<(id: ShortcutId, e: KeyboardEvent) => void>(() => {});
  // ブラウザのタブを動かすキー（焦点が左の欄・URL 欄・右の欄など echo 側にあるとき。ページにあるときは main が拾う）。
  // 本文にブラウザが見えている間は、焦点がどこでも ⌘1〜9 はタブ（遷移図・会話などのパネルを開かない #1410）。
  // 動かせないとき（ブラウザが見えていない・上に何か開いている）は false を返して、ふだんのショートカットに回す
  const tabKeyRef = useRef<(key: BrowserTabKey, pane: 'a' | 'b') => boolean>(() => false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target instanceof Element ? e.target : null;
      const tabKey = browserTabKey(e, OS);
      if (tabKey) {
        const pane = target?.closest('[data-pane]')?.getAttribute('data-pane') === 'b' ? 'b' : 'a';
        if (tabKeyRef.current(tabKey, pane)) {
          e.preventDefault();
          return;
        }
      }
      const id = matchShortcut(e, OS, isTextInputTarget(e.target as HTMLElement | null));
      if (id) keyHandlerRef.current(id, e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 設定の検索で選ばれた行へスクロールし、しばらく光らせる
  useEffect(() => {
    if (!settingsFlash || !settingsOpen) return;
    const raf = requestAnimationFrame(() => {
      document
        .querySelector(`[data-setting="${settingsFlash}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    const t = setTimeout(() => setSettingsFlash(null), 1800);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [settingsFlash, settingsOpen, settingsTab]);

  // ファイルが真実なので、アプリの外（CLI・エディタ・git pull）での変更を拾って読み直す。
  // ウィンドウに戻ってきた時も念のため読み直す（監視が効かない環境の保険）。
  useEffect(() => {
    const off = window.echo.onProjectChanged(() => {
      void refresh();
    });
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      off();
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  // ランナーからのイベントを受けて進捗を出す。
  /** 並列実行の知らせは、どのケースのものかを caseId で持つ（main の RunController が付ける） */
  const caseOf = (raw: unknown): string | null => {
    const id = (raw as { caseId?: unknown }).caseId;
    return typeof id === 'string' ? id : null;
  };
  /** 人の手を待っている間は、実況を別のケースに切り替えない */
  const awaitingRef = useRef(false);
  /** 実行の 1 件が走っている echo のタブ（並列のとき、実況を切り替えたらそのケースのタブを指す） */
  const caseTabsRef = useRef(new Map<string, string>());
  /** 実況に映すケースを切り替える（名前と進み具合はそのケースのものに） */
  const focusCase = (id: string | null) => {
    if (!id || currentCaseRef.current === id) return;
    currentCaseRef.current = id;
    caseStartRef.current = caseStartsRef.current.get(id) ?? Date.now();
    setLive((v) => ({
      ...(v ?? emptyLive()),
      caseId: id,
      caseTitle: caseTitlesRef.current.get(id) ?? id,
      frame: null,
      tabId: caseTabsRef.current.get(id),
      mood: 'working',
      stepDescribe: '',
      lastMark: '',
      finished: false,
    }));
  };
  useEffect(() => {
    return window.echo.onRunEvent((raw) => {
      const tab = raw as { type: string; caseId?: string; tabId?: string };
      if (tab.type === 'run:tab') {
        if (tab.caseId && tab.tabId) caseTabsRef.current.set(tab.caseId, tab.tabId);
        // 自前のブラウザの節から echo のタブの節へ移った: 前の写しを消して「ブラウザで見る」を出す
        if (tab.caseId === currentCaseRef.current) {
          setLive((v) => (v ? { ...v, tabId: tab.tabId, frame: null } : v));
          if (tab.tabId && followRunRef.current) followTabRef.current(tab.tabId);
        }
        return;
      }
      const e = raw as RunnerEvent;
      switch (e.type) {
        case 'queue:start':
          setRunning(true);
          setCancelling(false);
          setQueueProgress({ done: 0, total: e.caseIds.length });
          setQueue({ runId: e.runId, caseIds: e.caseIds });
          queueIdsRef.current = e.caseIds;
          currentCaseRef.current = null;
          caseTabsRef.current = new Map();
          caseStartsRef.current = new Map();
          caseTitlesRef.current = new Map();
          setRunningCases({});
          setQueueResults({});
          setLastRun(null);
          setAwaitSince(null);
          setLiveBig(false);
          setSelected(null);
          followRunRef.current = humanStartRef.current;
          followRunIdRef.current = e.runId;
          humanStartRef.current = false;
          sawRunTabRef.current = false;
          setLiveLog([t('実行開始 ({n}件) — {runId}', { n: e.caseIds.length, runId: e.runId })]);
          setLive({ ...emptyLive(), mood: 'thinking', stepDescribe: t('ブラウザを起動しています…') });
          break;
        case 'run:start': {
          caseStartsRef.current.set(e.caseId, Date.now());
          caseTitlesRef.current.set(e.caseId, e.title);
          setRunningCases((m) => ({ ...m, [e.caseId]: { done: 0, total: e.totalSteps } }));
          setLiveLog((l) => [...l, `▶ ${e.title}`]);
          // 人の手を待っているケースを映している間は切り替えない
          if (awaitingRef.current && currentCaseRef.current && currentCaseRef.current !== e.caseId) break;
          currentCaseRef.current = e.caseId;
          caseStartRef.current = Date.now();
          setAwaitSince(null);
          setLive((v) => ({
            ...(v ?? emptyLive()),
            caseTitle: e.title,
            caseId: e.caseId,
            totalSteps: e.totalSteps,
            doneSteps: 0,
            frame: null,
            tabId: caseTabsRef.current.get(e.caseId),
            mood: 'working',
            stepDescribe: '',
            lastMark: '',
            finished: false,
          }));
          break;
        }
        case 'frame':
          if (e.caseId !== currentCaseRef.current) break;
          setLive((v) =>
            v
              ? {
                  ...v,
                  frame: `data:image/jpeg;base64,${e.data}`,
                  frameSize: e.width && e.height ? { width: e.width, height: e.height } : v.frameSize,
                }
              : v,
          );
          break;
        case 'step:human': {
          // テストの途中で人が echo のタブで操作した手（進み具合には数えない）
          const sc = caseOf(raw);
          if (sc && sc !== currentCaseRef.current) break;
          setLiveLog((l) => [...l, `   ${t('人: {describe}', { describe: e.record.describe })}`]);
          break;
        }
        case 'step:end': {
          const mark = e.record.status === 'passed' ? '○' : e.record.status === 'failed' ? '×' : '—';
          const sc = caseOf(raw);
          if (sc) setRunningCases((m) => (m[sc] ? { ...m, [sc]: { ...m[sc], done: e.record.index + 1 } } : m));
          if (sc && sc !== currentCaseRef.current) break;
          setLiveLog((l) => [...l, `   ${mark} ${e.record.describe}`]);
          setLive((v) =>
            v
              ? {
                  ...v,
                  doneSteps: e.record.index + 1,
                  lastMark: `${mark} ${e.record.describe}`,
                  mood: e.record.status === 'failed' ? 'sad' : v.mood === 'sad' ? 'sad' : 'working',
                }
              : v,
          );
          break;
        }
        case 'await:user':
          // 人の手を待っているケースを実況に映す（並列でほかが走っていても、待っているのはこの 1 件）
          focusCase(caseOf(raw));
          setAwaitingUser(e.message);
          setAwaitSince(Date.now());
          setLive((v) => (v ? { ...v, mood: 'waiting', stepDescribe: e.message } : v));
          break;
        case 'await:input':
          focusCase(caseOf(raw));
          setInputValue('');
          setAwaitingInput({ prompt: e.prompt, timeoutMs: e.timeoutMs });
          setAwaitSince(Date.now());
          setLive((v) => (v ? { ...v, mood: 'waiting', stepDescribe: e.prompt } : v));
          break;
        case 'await:login':
          // ログインはアプリの中のブラウザで（main が browser:login で知らせ、ブラウザモードに切り替わる）
          setAwaitingLogin({
            caseId: e.caseId,
            account: e.account,
            label: e.label,
            reason: e.reason,
            ready: false,
          });
          setAwaitSince(Date.now());
          setLiveLog((l) => [
            ...l,
            e.reason === 'expired'
              ? '   ' + t('「{label}」のログインが切れています。ログインを待っています', { label: e.label })
              : '   ' + t('「{label}」としてのログインを待っています', { label: e.label }),
          ]);
          setLive((v) =>
            v
              ? {
                  ...v,
                  frame: null,
                  mood: 'waiting',
                  stepDescribe: t('「{label}」としてログインしてください', { label: e.label }),
                }
              : v,
          );
          break;
        case 'await:login:end':
          setAwaitingLogin(null);
          setAwaitSince(null);
          if (e.saved) setLive((v) => (v ? { ...v, mood: 'working', stepDescribe: t('ログインできました') } : v));
          break;
        case 'run:skipped':
          setQueueResults((r) => ({ ...r, [e.caseId]: { state: 'stop', ms: 0 } }));
          setQueueProgress((p) => (p ? { ...p, done: p.done + 1 } : p));
          break;
        case 'step:start': {
          const sc = caseOf(raw);
          if (sc && sc !== currentCaseRef.current) break;
          // 対応待ちの次のステップが始まった = 人の手は終わった。依頼パネルを閉じる
          setAwaitingInput(null);
          setAwaitingUser(null);
          setAwaitSince(null);
          setLive((v) =>
            v ? { ...v, stepDescribe: e.describe, stepAction: e.action, mood: e.action.startsWith('expect') ? 'thinking' : 'working' } : v,
          );
          break;
        }
        case 'run:end': {
          const started = caseStartsRef.current.get(e.caseId) ?? caseStartRef.current;
          caseStartsRef.current.delete(e.caseId);
          setRunningCases((m) => {
            const { [e.caseId]: _done, ...rest } = m;
            return rest;
          });
          setQueueResults((r) => ({
            ...r,
            [e.caseId]: { state: e.status === 'passed' ? 'ok' : 'ng', ms: Date.now() - started },
          }));
          setQueueProgress((p) => (p ? { ...p, done: p.done + 1 } : p));
          setLiveLog((l) => [...l, `   ${caseTitlesRef.current.get(e.caseId) ?? e.caseId} → ${e.status === 'passed' ? t('成功') : t('失敗')}`]);
          if (e.caseId !== currentCaseRef.current) break;
          setAwaitingUser(null);
          setAwaitingInput(null);
          setAwaitSince(null);
          // 映していたケースが終わった。まだ走っているケースがあれば、そちらに映し替える
          {
            const others = [...caseStartsRef.current.keys()];
            if (others.length > 0) {
              focusCase(others[others.length - 1]);
              break;
            }
          }
          setLive((v) =>
            v
              ? {
                  ...v,
                  mood: e.status === 'passed' ? 'happy' : 'sad',
                  failed: v.failed + (e.status === 'failed' ? 1 : 0),
                  stepDescribe: e.status === 'passed' ? t('このテストは成功') : t('このテストは失敗'),
                }
              : v,
          );
          break;
        }
        case 'queue:end': {
          setRunning(false);
          setCancelling(false);
          setQueueProgress(null);
          setAwaitingUser(null);
          setAwaitingInput(null);
          setAwaitingLogin(null);
          setAwaitSince(null);
          setQueue(null);
          const noneRan = e.passed + e.failed === 0 && e.skipped > 0;
          // 中止で殺されたテストには run:end が来ないので、ここで「中止」を付ける
          if (e.cancelled) {
            const stopped = [...caseStartsRef.current.entries()];
            setQueueResults((r) => {
              const next = { ...r };
              for (const [id, at] of stopped) if (!next[id]) next[id] = { state: 'stop', ms: Date.now() - at };
              return next;
            });
          }
          caseStartsRef.current = new Map();
          setRunningCases({});
          // テストの結果（機能ごと）を読み直す
          void window.echo.testsList().then(setGraphTests).catch(() => undefined);
          setLastRun({
            runId: e.runId,
            caseIds: queueIdsRef.current,
            passed: e.passed,
            failed: e.failed,
            skipped: e.skipped,
            cancelled: e.cancelled,
            newlyFailed: e.newlyFailed,
          });
          if (e.newlyFailed.length > 0) {
            setUnread((prev) => {
              const next = new Set(prev);
              for (const id of e.newlyFailed) next.add(`${e.runId}/${id}`);
              writeUnread(next);
              return next;
            });
          }
          setLiveLog((l) => [
            ...l,
            e.cancelled
              ? t('中止しました（成功 {passed}・失敗 {failed}）', { passed: e.passed, failed: e.failed })
              : e.failed > 0
                ? t('完了：{n}件が失敗しました', { n: e.failed })
                : e.passed === 0 && e.skipped > 0
                  ? t('完了：ログインしなかったため実行しませんでした')
                  : t('完了：すべて成功'),
          ]);
          setLive((v) =>
            v
              ? {
                  ...v,
                  finished: true,
                  mood: e.cancelled || noneRan ? 'idle' : e.failed > 0 ? 'sad' : 'happy',
                  stepDescribe: e.cancelled
                    ? t('中止しました')
                    : e.failed > 0
                      ? t('{n} 件が失敗しました', { n: e.failed })
                      : noneRan
                        ? t('ログインしなかったため実行しませんでした')
                        : t('すべて成功！'),
                }
              : v,
          );
          void refresh();
          break;
        }
        case 'log':
          setLiveLog((l) => [...l, `   ${e.message}`]);
          break;
      }
    });
  }, [refresh]);

  // 選択された実行結果を読み込む。動画は Blob URL にして再生・シークできるようにする。
  useEffect(() => {
    let revoked: string | null = null;
    setShot(null);
    setActiveStep(null);
    if (!selected) {
      setResult(null);
      setVideoUrl(null);
      return;
    }
    void (async () => {
      setResultShots({});
      const payload = await window.echo.loadResult(selected.runId, selected.caseId);
      setResult(payload.result);
      if (payload.video) {
        const url = URL.createObjectURL(new Blob([payload.video], { type: 'video/webm' }));
        revoked = url;
        setVideoUrl(url);
      } else {
        setVideoUrl(null);
      }
      // ストーリーボード用に全ステップのスクショを読み込む（コマの画像）
      const shots: Record<number, string> = {};
      for (const rec of payload.result?.steps ?? []) {
        if (!rec.screenshot) continue;
        const u = await window.echo.loadScreenshot(selected.runId, selected.caseId, rec.screenshot);
        if (u) shots[rec.index] = u;
      }
      setResultShots(shots);
    })();
    return () => {
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [selected]);

  /** download で受け取ったファイルの中身を echo の中で見る。 */
  const openDownload = async (runId: string, caseId: string, rel: string) => {
    setDownloadView({ at: { runId, caseId, rel }, view: null, error: null });
    try {
      const view = (await window.echo.viewResultFile(runId, caseId, rel)) as DownloadView;
      setDownloadView((cur) => (cur?.at.rel === rel ? { ...cur, view } : cur));
    } catch (e) {
      setDownloadView((cur) => (cur?.at.rel === rel ? { ...cur, error: stripIpcError(e) } : cur));
    }
  };
  /** 右タブ「ファイル」のファイルの中身を見る */
  const openProjectFile = async (area: FileArea, rel: string) => {
    setDownloadView({ at: { area, rel }, view: null, error: null });
    try {
      const view = (await window.echo.filesView(area, rel)) as DownloadView;
      setDownloadView((cur) => (cur?.at.rel === rel ? { ...cur, view } : cur));
    } catch (e) {
      setDownloadView((cur) => (cur?.at.rel === rel ? { ...cur, error: stripIpcError(e) } : cur));
    }
  };

  /** ステップをクリックしたら、そのステップが起きた瞬間まで動画を送って止める（録画が無ければその時点のスクショを出す）。 */
  const seekTo = async (record: StepRecord) => {
    setActiveStep(record.index);
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.currentTime = Math.max(0, record.tStartMs - (result?.videoStartMs ?? 0)) / 1000;
      return;
    }
    if (selected && record.screenshot) {
      setShot(await window.echo.loadScreenshot(selected.runId, selected.caseId, record.screenshot));
    } else {
      setShot(null);
    }
  };

  const start = async (mode: 'all' | 'one' | 'test' | 'set' | 'tag', caseId?: string | string[]) => {
    humanStartRef.current = true;
    try {
      await window.echo.startRun(mode, caseId);
    } catch (e) {
      humanStartRef.current = false;
      setLiveLog((l) => [...l, t('エラー: {message}', { message: e instanceof Error ? e.message : String(e) })]);
      setRunning(false);
    }
  };

  /** ぜんぶ実行の件数。テスト（tests/）のうち走らせられて、タスクの節の無いものの、実行の件数（テスト × 端末。#981） */
  const runAllCount = graphTests.filter((t) => t.problems.length === 0 && !t.hasTask).reduce((n, t) => n + t.items.length, 0);
  /** 実行・記録・ログインのどれかが走っている間は他の操作を止める。 */
  const busy = running || loginWait !== null;
  /** 人の手が要る（MFA コードの入力か、手での操作）。 */
  const awaiting = awaitingUser !== null || awaitingInput !== null || awaitingLogin !== null;
  awaitingRef.current = awaiting;
  /** awaitUserInput の残り時間（時間切れで失敗扱いになるまで）。 */
  const awaitRemainingMs =
    awaitingInput && awaitSince !== null ? awaitSince + awaitingInput.timeoutMs - now : null;
  const continueUser = () => {
    void window.echo.continueUser();
    setAwaitingUser(null);
    setAwaitSince(null);
  };
  const sendInput = () => {
    const v = inputValue.trim();
    if (!v) return;
    void window.echo.sendInput(v);
    setInputValue('');
    setAwaitingInput(null);
    setAwaitSince(null);
  };
  /** いま本文に相談している画面（仕事のブラウザの写し）が見えているか。会話はその上に浮く */
  const showingConsult = consultShown !== null && !selected;
  /**
   * いま本文にアプリの中のブラウザ（echo-browser）が見えているか。
   * アプリが対象のプロジェクトにブラウザの本文は無い（テストの一覧を見せる）。
   * 下の awaitBox が描くときに読むので、その前で決める（後ろに置くと、実行がログイン画面で止まったときに描けずに真っ白になる）
   */
  const showingBrowser = mode === 'browser' && !selected && !showingConsult && !project?.appTarget;
  /** 対応待ちの案内と入力欄。実行中パネル（大）と小窓（compact）の両方から同じものを出す。 */
  const awaitBox = (compact: boolean) => (
    <AwaitBox
      user={awaitingUser}
      input={awaitingInput}
      login={awaitingLogin}
      value={inputValue}
      remainingMs={awaitRemainingMs}
      compact={compact}
      onChange={setInputValue}
      onContinue={continueUser}
      onSend={sendInput}
      onLoginDone={() => {
        setAwaitingLogin((v) => (v ? { ...v, closing: 'save', rejected: false } : v));
        void window.echo.saveLogin();
      }}
      onLoginSkip={() => {
        setAwaitingLogin((v) => (v ? { ...v, closing: 'skip' } : v));
        void window.echo.cancelLogin();
      }}
      onShowBrowser={showingBrowser && !aiShown ? undefined : () => (setAiShown(null), switchMode('browser'))}
    />
  );
  /** 小窓の見出し（状態の色と言葉）。 */
  const pipState: RunState = live?.finished
    ? lastRun?.cancelled
      ? 'stop'
      : (lastRun?.failed ?? live.failed) > 0
        ? 'ng'
        : 'ok'
    : awaiting
      ? 'wait'
      : 'run';
  const queueText = queueProgress
    ? ` ${Math.min(queueProgress.done + 1, queueProgress.total)}/${queueProgress.total}`
    : '';
  const pipHeadText = live?.finished
    ? lastRun
      ? lastRun.cancelled
        ? t('中止：成功 {passed}・失敗 {failed}', { passed: lastRun.passed, failed: lastRun.failed })
        : t('終了：成功 {passed}・失敗 {failed}', { passed: lastRun.passed, failed: lastRun.failed })
      : live.stepDescribe
    : `${awaiting ? t('対応待ち') : t('実行中')}${queueText}`;
  /** mac のタイトルバーに出す、どこにいるか・何が動いているか */
  const titlebar = titlebarView({
    projectName: project?.name ?? null,
    git: git.status,
    run: running && !live?.finished ? { awaiting, done: queueProgress?.done, total: queueProgress?.total } : null,
    activeJobs: jobs.filter((j) => isActive(j.status)).length,
  });
  // 窓の名前（Window メニュー・Mission Control）にもテスト先を出す。開発起動では main が名前を固定する
  useEffect(() => {
    document.title = titlebar.windowTitle;
  }, [titlebar.windowTitle]);
  /** 「失敗した N 件を見る」の行き先。新しく失敗したものを優先する。 */
  const firstFailedOfLastRun = lastRun
    ? (lastRun.newlyFailed[0] ?? lastRun.caseIds.find((id) => queueResults[id]?.state === 'ng') ?? null)
    : null;

  /** 実況を外の小窓に出すか（echo を畳んでいて、人がその小窓を閉じていない間） */
  const pipOut = folded && !pipOutClosed && Boolean(live && project);
  const unfold = () => void window.echo.windowUnfold();
  /**
   * echo の中の小窓は、自前のブラウザの写し（frame）が流れている間だけ。echo のタブで走るテストは本物のタブを中央に見せ、
   * 進み具合・対応待ち・結果は上の帯（RunBar）に出す（#1420）。外の小窓（畳んでいる間）はどちらでも出す
   */
  const pipCopy = Boolean(live && live.frame && !live.finished);
  // 描くときに作る（対応待ちの入力欄が、後で決まる showingBrowser を読むため。先に作ると画面ごと落ちる）
  const pipView = (keepOut: boolean) =>
    live && project && (pipOut || pipCopy) && !(pipHidden && !awaiting) ? (

    <div className={`pip ${!pipOut && (liveBig || awaiting) ? 'big' : ''} ${pipOut ? 'out' : ''} ${live.finished ? 'done' : ''} ${awaiting ? 'wait' : ''}`} data-keep-out={keepOut ? '' : undefined}>
      {/* 見出し: 一覧・下部バーと同じ状態の色と言葉 */}
      <div className={`pip-head ${pipState}`}>
        <i className={`sdot ${pipState}`} />
        <span className="pip-head-text">{pipHeadText}</span>
        <span className="sp" />
        {live.finished ? (
          <button className="link" onClick={() => setLive(null)}>
            {t('閉じる')}
          </button>
        ) : pipOut ? (
          <button className="link" onClick={unfold}>
            {t('echo を開く')}
          </button>
        ) : (
          <button className="link" title={liveBig ? t('縮小') : t('拡大')} onClick={() => setLiveBig((b) => !b)}>
            {liveBig ? '⤡' : '⤢'}
          </button>
        )}
        {!live.finished && !awaiting && (
          <button className="link" title={t('実況を隠す')} aria-label={t('実況を隠す')} onClick={() => setPipHidden(true)}>
            ×
          </button>
        )}
      </div>
      <div
        className="pip-screen"
        onClick={pipOut ? unfold : awaitingUser !== null ? undefined : () => setLiveBig((b) => !b)}
        title={pipOut ? t('echo を開く') : awaitingUser !== null ? undefined : t('クリックで拡大/縮小')}
      >
        {/* 手動のステップで止まっている間は、映した画面の上でそのまま操作する（ブラウザの窓は開かない） */}
        {/* 外の小窓では操作も入力も受けない。echo に戻って対応する */}
        {pipOut && awaiting ? (
          <div className="live-blank">
            <button className="link" onClick={unfold}>
              {t('echo で対応する')}
            </button>
          </div>
        ) : pipOut && (live.frame ?? pipShot) ? (
          <img src={(live.frame ?? pipShot)!} alt={t('実行中のブラウザ画面')} />
        ) : pipOut ? (
          <div className="live-blank">{live.finished ? '' : t('起動中…')}</div>
        ) : live.frame && awaitingUser !== null && live.frameSize ? (
          <LoginScreen
            frame={{ src: live.frame, ...live.frameSize }}
            aspect={live.frameSize.width / live.frameSize.height}
            label={t('実行中のブラウザ画面')}
            onInput={(input) => window.echo.runScreen(input)}
          />
        ) : live.frame ? (
          <img src={live.frame} alt={t('実行中のブラウザ画面')} />
        ) : live.tabId && !live.finished && !awaitingLogin ? (
          <div className="live-blank">
            <button
              className="link"
              onClick={(e) => {
                e.stopPropagation();
                setAiShown(null);
                switchMode('browser');
                void window.echo.browserTab(live.tabId!, 'a');
              }}
            >
              {t('ブラウザで見る')}
            </button>
          </div>
        ) : (
          <div className="live-blank">
            {live.finished ? (
              ''
            ) : awaitingLogin ? (
              <button
                className="link"
                onClick={(e) => {
                  e.stopPropagation();
                  setAiShown(null);
                  switchMode('browser');
                }}
              >
                {t('ブラウザでログインする')}
              </button>
            ) : (
              t('起動中…')
            )}
          </div>
        )}
        <div className="pip-pet">
          <Pet mood={live.mood} />
        </div>
      </div>
      <div className="pip-bar">
        {live.finished ? (
          lastRun && lastRun.failed > 0 && firstFailedOfLastRun ? (
            <button
              className="link"
              onClick={() => {
                if (pipOut) unfold();
                setSelected({ runId: lastRun.runId, caseId: firstFailedOfLastRun });
              }}
            >
              {t('失敗した {n} 件を見る →', { n: lastRun.failed })}
            </button>
          ) : (
            <span className="pip-text">{live.stepDescribe}</span>
          )
        ) : (
          <>
            <span className="pip-text" title={live.stepDescribe}>
              {`${live.caseTitle ? live.caseTitle + ' — ' : ''}${live.stepDescribe}`}
            </span>
            {live.totalSteps > 0 && (
              <span className="live-prog">
                {live.doneSteps}/{live.totalSteps}
              </span>
            )}
          </>
        )}
      </div>
      {/* 対応待ちの入力欄は実況の真下（画面を見ながら入れられる） */}
      {awaiting && !pipOut && awaitBox(true)}
    </div>
    ) : null;

  /** 実行の帯。小窓を出していない間（echo のタブで走る・終わった）に、本物のタブの上へ */
  const runBarView = () => {
    if (!live || !project || pipOut || pipCopy) return null;
    const runTabShown = Boolean(live.tabId && showingBrowser && !aiShown && bState?.tabs.some((tab) => tab.active && tab.id === live.tabId));
    return (
      <RunBar
        state={pipState}
        head={pipHeadText}
        text={live.finished ? '' : `${live.caseTitle ? live.caseTitle + ' — ' : ''}${live.stepDescribe}`}
        progress={live.finished ? null : { done: live.doneSteps, total: live.totalSteps }}
        onShowTab={
          live.tabId && !runTabShown
            ? () => {
                setAiShown(null);
                switchMode('browser');
                void window.echo.browserTab(live.tabId!, 'a');
              }
            : null
        }
        result={(() => {
          const caseId = lastRun ? (lastRun.failed > 0 ? firstFailedOfLastRun : lastRun.caseIds[0]) : null;
          if (!live.finished || !lastRun || !caseId) return null;
          return {
            label: lastRun.failed > 0 ? t('失敗した {n} 件を見る →', { n: lastRun.failed }) : t('結果を見る →'),
            open: () => setSelected({ runId: lastRun.runId, caseId }),
          };
        })()}
        onClose={live.finished ? () => setLive(null) : null}
        awaitBox={awaiting ? awaitBox(true) : null}
      />
    );
  };

  // OS メニューバーとテスト先のメニューで操作を共用する。
  const menuAction = useCallback<Parameters<typeof window.echo.onMenuAction>[0]>(
    (action) => {
      void (async () => {
        try {
          switch (action.type) {
            case 'side-popout':
              // CLI の app side（画面の「別窓で開く」「元の窓に戻す」と同じ）
              if (action.on) {
                if (sideTabRef.current === 'devtools') setSideTabOnly(sideTabBeforeDevtools.current === 'chat' ? 'auth' : sideTabBeforeDevtools.current);
                setSideOpen(true);
              }
              setSidePopped(!!action.on);
              return;
            case 'new-project':
              await startNewProject();
              return;
            case 'open-dialog':
              setAdding('repo');
              return;
            case 'open-recent':
              if (action.dir) {
                // テスト先のメニューの「テスト先を切り替える」は設定の「テスト先」からも押せる。替えたら設定は閉じる
                setSettingsOpen(false);
                await window.echo.openProject(action.dir);
                backToTree();
                await refresh();
                setOpenCount((c) => c + 1);
              }
              return;
            // ページの開発者ツール（枠の下の console・⋯・メニュー・ページの「検証」）は右の欄に出す
            case 'side-devtools':
            case 'side-devtools-toggle':
              devtoolsActionRef.current(action.type === 'side-devtools-toggle');
              return;
            case 'reveal':
              await window.echo.revealWorkspace();
              return;
            case 'write-issue':
              openIssueRef.current();
              return;
            case 'open-auth':
              // ブラウザの ⋯ の「認証」（テスト先を開いていないときの入口にもなる）
              openAuthRef.current();
              return;
            case 'open-settings':
              // テスト先のメニューの「設定…」は dir 付き: そのテスト先の設定を「対象サービス」から（別のテスト先なら開いてから）。
              // メニューバーの「設定…」（dir なし）は前に見ていたタブのまま
              if (action.dir) {
                if (action.dir !== historyProject.current) {
                  await window.echo.openProject(action.dir);
                  backToTree();
                  await refresh();
                }
                setSettingsQuery('');
                setSettingsTab('service');
              }
              setSettingsOpen(true);
              return;
            // ヘルプ → echo を試す: 試すページを共通のセッションの新しいタブで
            // テスト先「gnosis-echo」（試すページ）を開く。main が終えたチュートリアルも出し直している
            case 'open-try':
              if (!action.dir) return;
              setTutorialOn(true);
              await window.echo.openProject(action.dir);
              backToTree();
              await refresh();
              setOpenCount((c) => c + 1);
              return;
            case 'new-target-tab':
              if (action.dir !== historyProject.current) return;
              setBState(await window.echo.browserOpenTargetTab());
              backToTree();
              setSettingsOpen(false);
              switchMode('browser');
              return;
            case 'target-external':
              if (action.dir) await window.echo.sessionOpenExternal(action.dir);
              return;
            // テスト先を選んで新しいタブ（まとまりの下の ＋ タブ・⋯）: そのテスト先に切り替え、新しいタブを 1 枚だけ開く
            // （前のタブの並びは戻さない #1346。main が決める）。画面の開き直しより先に頼み、二重に開かない
            case 'open-target-tab': {
              if (!action.dir) return;
              // ブラウザを選ぶ行（#1540）は、いま開いているテスト先の ⋯ にも出る。そのときは開き直さない
              const here = action.dir === historyProject.current;
              // 選んだブラウザが開くまで、画面の開き直し（既定のアカウントのタブを開く）を待たせる。途中で画面が読み直されると割り込む
              if (action.browser) pickingBrowser.current = true;
              try {
                const opened = here ? null : await window.echo.openProject(action.dir);
                backToTree();
                setSettingsOpen(false);
                switchMode('browser');
                // URL が無い・権限を確かめていないテスト先は開くだけ（その画面を本文に出す）
                if (here || opened?.baseUrl) {
                  try {
                    setBState(await window.echo.browserOpenTargetTab(action.browser));
                  } catch (e) {
                    // ブラウザは開けるテスト先でだけ選べる。それでも開けなければ理由を出す
                    if (action.browser) setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
                    // 確かめていない対象は main が断る。本文の確かめる画面で続ける
                  }
                }
              } finally {
                if (action.browser) {
                  pickingBrowser.current = false;
                  setBrowserPicked((n) => n + 1);
                }
              }
              await refresh();
              return;
            }
            case 'remove-target':
              if (!action.dir) return;
              if (await window.echo.sessionRemoveTarget(action.dir)) {
                setSettingsOpen(false);
                backToTree();
              }
              await refresh();
              return;
            case 'close-project':
              if (busy) return; // 実行・記録中は閉じない（ボタン時代の disabled と同じ扱い）
              await window.echo.closeProject();
              backToTree();
              await refresh();
              return;
          }
        } catch (e) {
          setUiError(e instanceof Error ? e.message : String(e));
        }
      })();
    }, [busy, refresh],
  );
  useEffect(() => window.echo.onMenuAction(menuAction), [menuAction]);

  const [targetMenu, setTargetMenu] = useState<{ dir: string; x: number; y: number; rows: Awaited<ReturnType<typeof window.echo.sessionTargetMenu>> } | null>(null);
  const showTargetMenu = (dir: string, at: { x: number; y: number }) => {
    void window.echo.sessionTargetMenu(dir).then((rows) => {
      if (rows?.length) setTargetMenu({ dir, ...at, rows });
    }).catch((e) => setUiError(stripIpcError(e)));
  };

  /** テスト先のまとまりの下の「＋ タブ」: そのテスト先のブラウザを選んで開く。選ぶものが無ければそのまま開く（#1540） */
  const openNewTab = (dir: string | null, at: { x: number; y: number }) => {
    const failed = (e: unknown) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
    if (!dir) return void window.echo.browserOpenTargetTab().then(setBState, failed);
    void window.echo.sessionNewTabMenu(dir).then((rows) => (rows.length ? setTargetMenu({ dir, ...at, rows }) : menuAction({ type: 'open-target-tab', dir })), failed);
  };

  // ---- ログイン状態の操作 ----

  /** アプリの中のブラウザをそのアカウントで開いてログインしてもらう。終わりは onBrowserLogin で届く */
  const startLogin = async (accountId: string, next?: { then: string; run: () => void; chat?: boolean }) => {
    try {
      setLoginNotice(null);
      loginSavedRef.current = false;
      loginNextRef.current = next?.run ?? null;
      setLoginWait({ accountId, label: accountLabel(accountId), then: next?.then, chat: next?.chat });
      switchMode('browser');
      await window.echo.startLogin(accountId);
    } catch (e) {
      setLoginWait(null);
      setUiError(stripIpcError(e));
    }
  };
  const loginWaitRef = useRef(loginWait);
  loginWaitRef.current = loginWait;
  // 相談が来たら、本文をその仕事の画面にして会話を開く（人がログイン中・実行中なら切り替えず、カードの「画面を見る」で出す）。
  // 会話を開いていなければその会話を開く。別の会話を見ているなら切り替えず、会話の頭の印で知らせる
  const seenConsults = useRef(new Set<string>());
  // echo のタブで動いている仕事はそのタブを前に。そうでなければ、ブラウザモードなら左の欄のその仕事の行に出す。遷移図モードなら本文いっぱいに
  const modeRef = useRef<BodyMode | 'detail'>('browser');
  modeRef.current = mode;
  /** AI のブラウザを本文に出す。出せなければ false */
  const showAiBrowser = (view: AiBrowserView | undefined, jobId: string): boolean => {
    // echo のタブで動いている仕事は、そのタブを前に出す（人はそのまま操作できる）
    if (view?.tabId) {
      setSelected(null);
      setAiShown(null);
      switchMode('browser');
      void window.echo.browserTab(view.tabId, 'a');
      return true;
    }
    if (modeRef.current === 'browser' && view) {
      setSelected(null);
      setAiShown(`job:${jobId}`);
      return true;
    }
    return false;
  };
  const showConsult = (jobId: string, consultationId: string) => {
    const view = aiViewsRef.current.find((v) => v.id === `job:${jobId}`);
    if (!showAiBrowser(view, jobId)) setConsultView({ jobId, consultationId });
  };
  /** 仕事が今動かしているブラウザ（作ったテストの確かめ中はそちら） */
  const jobBrowserOf = (jobId: string): AiBrowserView | undefined => {
    const mine = aiViewsRef.current.filter((v) => v.jobId === jobId && v.running);
    return mine.find((v) => v.kind === 'check') ?? mine[0];
  };
  const showJobBrowser = (jobId: string) => {
    const view = jobBrowserOf(jobId);
    if (!view) return;
    setConsultView(null);
    if (view.tabId) {
      showAiBrowser(view, jobId);
      return;
    }
    setSelected(null);
    switchMode('browser');
    setAiShown(view.id);
  };
  useEffect(() => {
    const open = openConsultations(jobs);
    const fresh = open.filter((x) => !seenConsults.current.has(x.c.id));
    for (const x of open) seenConsults.current.add(x.c.id);
    if (fresh.length === 0) return;
    setSideTab('chat');
    const latest = fresh[fresh.length - 1];
    const cur = chatViewRef.current;
    if (cur && cur.id !== latest.job.chatId) return;
    if (!cur && leftChats.current.includes(latest.job.chatId)) return;
    if (!cur) chatOpenId(latest.job.chatId);
    if (loginWaitRef.current || running) return;
    showConsult(latest.job.id, latest.c.id);
  }, [jobs]);
  // 会話の AI・CLI のエージェントがブラウザを操作し始めた: 操作されているタブを見せる（ブラウザモードへ。探検の画面は外す）
  const pageAiRef = useRef(false);
  useEffect(
    () =>
      window.echo.onBrowserAi((view) => {
        setPageAi(view);
        const was = pageAiRef.current;
        pageAiRef.current = view !== null;
        if (view && !was && view.by !== 'PR review') {
          setAiShown(null);
          switchMode('browser');
        }
      }),
    [],
  );
  // 会話の AI が login の道具で頼んだ（main がもうブラウザを開いている。終わったら AI が続ける）
  useEffect(
    () =>
      window.echo.onChatLogin(({ accountId, reason }) => {
        loginSavedRef.current = false;
        loginNextRef.current = null;
        setLoginWait({ accountId, label: accountLabel(accountId), then: t('会話を続ける'), chat: true, reason });
        setAiShown(null);
        switchMode('browser');
      }),
    [],
  );
  // ログインを待ち始めた / 終わった（実行中の依頼など、renderer から頼んでいないものもここで知る）
  useEffect(
    () =>
      window.echo.onBrowserLogin((e) => {
        if (e.kind === 'start') {
          if (!loginWaitRef.current || loginWaitRef.current.accountId !== e.accountId) {
            setLoginWait({ accountId: e.accountId, label: e.label, then: e.then });
          }
          // 実行中の依頼なら、ログイン用のブラウザが開いた（実況の案内と「ログインできた」を使えるように）
          setAwaitingLogin((v) => (v && v.account === e.accountId ? { ...v, ready: true } : v));
          // 左の欄「AI」の行（実行の画面など）を出していると、ログイン用のタブが隠れる
          setAiShown(null);
          switchMode('browser');
          return;
        }
        setLoginWait(null);
        loginSavedRef.current = Boolean(e.saved);
        const cur = loginWaitRef.current;
        if (e.saved && cur && !loginNextRef.current && !cur.chat) {
          setLoginNotice(t('「{label}」としてログインしました。しばらくの間、このアカウントのテストはログイン済みから始まります。', { label: e.label }));
        }
        // ログインを待っていた操作（記録・AI で作成）があれば、保存できた時だけ続ける
        const next = loginNextRef.current;
        loginNextRef.current = null;
        void refresh().then(() => {
          if (next && e.saved) next();
        });
      }),
    [],
  );


  /** まだログインしていない名前付きアカウントか（記録・AI で作成の前にログインを頼む）。 */
  const needsLogin = (accountId: string) =>
    accountId !== DEFAULT_ACCOUNT && accounts.some((a) => a.id === accountId && !a.saved);

  const clearSession = async (accountId: string) => {
    try {
      await window.echo.clearSession(accountId);
      setLoginNotice(null);
      await refresh();
    } catch (e) {
      setUiError(stripIpcError(e));
    }
  };

  /** コードの入力待ちで、メールのコードを受信口に任せる（#845）。結びつけたらアカウントの行を読み直す */
  const mailCodeActions = (pane: 'a' | 'b') => ({
    choices: () => window.echo.browserMailCodeChoices(pane),
    onTry: async (id: string) => {
      await window.echo.browserMailCodeTry(id, pane);
      setAccounts((await window.echo.getSession()) as AccountInfo[]);
    },
    onAddInbox: () => setSideTab('files'),
  });

  /** 認証アプリの鍵の入力（アカウントごと。入れたら消す） */
  const autoLoginDo = async (fn: () => Promise<unknown>) => {
    try {
      setAccounts((await fn()) as AccountInfo[]);
    } catch (e) {
      setUiError(stripIpcError(e));
    }
  };

  const openAccountEditor = (a?: AccountInfo) => {
    setAccErr(null);
    if (a) {
      setAccForm({ id: a.id, label: a.label, note: a.note ?? '' });
      setAccEdit({ mode: 'edit' });
    } else {
      setAccForm({ id: '', label: '', note: '' });
      setAccEdit({ mode: 'add' });
    }
  };

  /** ラベルから id を推測する（英数字なら slug、日本語なら acct-N）。 */
  const suggestAccountId = (label: string) => {
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (slug && !accounts.some((a) => a.id === slug) && slug !== DEFAULT_ACCOUNT) return slug;
    let n = accounts.length + 1;
    while (accounts.some((a) => a.id === `acct-${n}`)) n++;
    return `acct-${n}`;
  };

  const submitAccount = async () => {
    if (!accEdit) return;
    const label = accForm.label.trim();
    if (!label) return;
    const id = (accForm.id.trim() || suggestAccountId(label)).trim();
    try {
      const list = (await (accEdit.mode === 'add'
        ? window.echo.addAccount({ id, label, note: accForm.note })
        : window.echo.updateAccount({ id, label, note: accForm.note }))) as AccountInfo[];
      setAccounts(list);
      setAccEdit(null);
    } catch (e) {
      setAccErr(stripIpcError(e));
    }
  };

  const removeAccount = async (id: string) => {
    try {
      setAccounts((await window.echo.removeAccount(id)) as AccountInfo[]);
      setAccEdit(null);
    } catch (e) {
      setAccErr(stripIpcError(e));
    }
  };

  /** 実行の 1 件（テスト × 端末）の画面の名前。PC 以外の端末は後ろに端末の名前を付ける */
  const titleOfItem = (key: string) => {
    const { test, device } = parseRunItemKey(key);
    const title = graphTests.find((t) => t.id === test)?.title ?? test;
    return device ? `${title} · ${deviceLabel(device)}` : title;
  };

  // ---- キャンバスの配置 ----
  /** テストごとの最新結果（実行履歴は新しい順なので最初に見つかったもの）。 */
  const latestOf = useMemo(() => {
    const m = new Map<string, { status: 'passed' | 'failed'; runId: string; cancelled?: boolean }>();
    for (const r of runs) {
      for (const c of r.cases) {
        if (!m.has(c.caseId)) m.set(c.caseId, { status: c.status, runId: r.runId, cancelled: c.cancelled });
      }
    }
    return m;
  }, [runs]);

  /**
   * 録画の帯に目盛りを打つ手（人が挟んだ手は除く）。録画はブラウザごとなので、ほかのアカウントの手は除く
   * （video の持ち主は videos の鍵。「アカウント@端末」なら同じアカウントの手）
   */
  const playerMarks = useMemo(() => {
    if (!result) return [];
    const owner = Object.entries(result.videos ?? {}).find(([, file]) => file === result.video)?.[0];
    const mine = (r: StepRecord) => !owner || !r.account || owner === r.account || owner.startsWith(`${r.account}@`);
    return result.steps.filter((r) => !r.by && mine(r)).map((r) => ({ ...r, failed: r.status === 'failed' }));
  }, [result]);

  /** 開いている結果のテストの、過去の結果（新しい順）。結果画面で回を切り替える。 */
  const resultHistory = useMemo(() => {
    if (!selected) return [];
    const out: Array<{ run: RunManifest; status: 'passed' | 'failed'; cancelled?: boolean }> = [];
    for (const r of runs) {
      const c = r.cases.find((x) => x.caseId === selected.caseId);
      if (c) out.push({ run: r, status: c.status, cancelled: c.cancelled });
    }
    return out;
  }, [runs, selected?.caseId]);

  const fmtRunId = (runId: string) => {
    // 2026-08-31T11-13-21-211Z → 8/31 11:13
    const m = /^\d{4}-(\d{2})-(\d{2})T(\d{2})-(\d{2})/.exec(runId);
    return m ? `${Number(m[1])}/${Number(m[2])} ${m[3]}:${m[4]}` : runId;
  };

  /**
   * テスト 1 件のいまの状態（7 つの語彙）と、行の右端に出す文。
   * 実行中は今回の順番と結果を、そうでなければ実行履歴の最新結果を見る。
   */
  const stateOf = (id: string): RowState => {
    if (running && queue?.caseIds.includes(id)) {
      const r = queueResults[id];
      if (r) return { state: r.state, text: `${RUN_STATE_LABEL[r.state]} · ${fmtElapsed(r.ms)}`, unread: false };
      const rc = runningCases[id];
      if (rc) {
        if (awaiting && live?.caseId === id) {
          return { state: 'wait', text: `${t('対応待ち')} · ${fmtElapsed(now - (awaitSince ?? now))}`, unread: false };
        }
        const prog = rc.total > 0 ? ` ${Math.min(rc.done + 1, rc.total)}/${rc.total}` : '';
        return { state: 'run', text: `${t('実行中')}${prog}`, unread: false };
      }
      return { state: 'queue', text: RUN_STATE_LABEL.queue, unread: false };
    }
    const latest = latestOf.get(id);
    if (!latest) return { state: 'no', text: RUN_STATE_LABEL.no, unread: false };
    if (latest.cancelled) return { state: 'stop', text: `${tc('status', '中止')} · ${fmtRunId(latest.runId)}`, unread: false };
    const isUnread = latest.status === 'failed' && unread.has(`${latest.runId}/${id}`);
    return {
      state: latest.status === 'passed' ? 'ok' : 'ng',
      text: isUnread ? t('新しく失敗') : fmtRunId(latest.runId),
      unread: isUnread,
    };
  };

  // ---- 記録モードの操作 ----

  /** 記録を始める。記録した手は、開始画面から始まる遷移図の操作になる */
  /**
   * 「⏺ 記録で作成」: アプリの中のブラウザ（ブラウザモード）で操作してもらう。操作は全部履歴に残るので、
   * 区切りを打ってから始め、終わったら履歴の下の列の「テストに」「手に」で切り出す。別の記録モードは無い
   */
  const startRecording = async (account?: string, loggedIn = false) => {
    const as = account ?? defaultPick();
    if (!loggedIn && needsLogin(as)) {
      await startLogin(as, { then: t('記録を始める'), run: () => void startRecording(as, true) });
      return;
    }
    try {
      setSelected(null);
      switchMode('browser');
      await window.echo.browserOpen({ account: as });
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      await window.echo.browserMark(t('記録 {time}', { time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }));
      setSideTab('chat');
    } catch (e) {
      setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
    }
  };

  /**
   * 「＋ 新しいプロジェクト」（リポジトリを使わないお試し）。OS のダイアログでフォルダを選ぶ（作る）と、
   * そのフォルダがプロジェクトになって開く。名前はフォルダ名、URL は開いてから本文の先頭で入れる。
   */
  /** 「＋ 新しいテスト先」。本文を URL を入れる画面に替える（見ていたタブの URL を最初から入れておく） */
  const startNewProject = () => setAdding('url');
  /** テスト先を足す画面で開けた。最初はブラウザ（遷移図は裏の探検が作る） */
  const afterAdd = async (r?: OpenDialogResult) => {
    setAdding(null);
    if (r && 'choose' in r) {
      setChoosing(r.choose);
      return;
    }
    backToTree();
    await refresh();
    setOpenCount((c) => c + 1);
    setMode('browser');
  };
  /** いまのテスト先をリポジトリに紐付ける。リポジトリに既にテスト先があればそれを開く（複数なら選ぶ）。url 無しはこの PC のフォルダを選ぶ */
  const attachRepo = async (url?: string) => {
    const r = (await window.echo.attachRepo(url)) as OpenDialogResult | null;
    if (r) await afterAdd(r);
  };
  /** 「この PC のフォルダから…」。Electron のアプリのリポジトリなら、開いた画面で URL の代わりに「Electron のアプリとして試す」を選べる */
  const pickTargetFolder = () =>
    void (async () => {
      const r = (await window.echo.openProjectDialog()) as OpenDialogResult | null;
      if (r) await afterAdd(r);
    })().catch((e: unknown) => setUiError(e instanceof Error ? e.message : String(e)));


  /** 新規リポジトリの画面から対象 URL を保存する。入ると通常の画面になり、地図の探検も始まる（main 側）。 */
  const saveBaseUrl = async () => {
    const url = baseUrlDraft.trim();
    if (!/^https?:\/\/.+/.test(url)) return;
    if (!newUrlConfirmed && !originChecked) return;
    try {
      const current = (await window.echo.getConfig()) as ProjectConfigView | null;
      if (!current) return;
      if (originChecked) await window.echo.confirmOrigin(url);
      await window.echo.setConfig({ ...current, baseUrl: url });
      setOriginChecked(false);
      setUiError(null);
      await refresh();
      setMode('browser');
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e));
    }
  };

  const stripIpcError = (e: unknown): string =>
    (e instanceof Error ? e.message : String(e)).replace(
      /^Error invoking remote method '[^']+': (Error: )?/,
      '',
    );

  /** ステップ編集モーダルを開く。定義の現在値をノードファイルから読む。 */
  const openStepEditor = async (nodeId: string, localIndex: number, rerunId: string | null) => {
    try {
      const node = (await window.echo.getNode(nodeId)) as { steps: RecStep[] } | null;
      const step = node?.steps?.[localIndex];
      if (!step) {
        setUiError(t('対応するステップが見つかりません（定義が実行時から変わった可能性があります）'));
        return;
      }
      setEditAction(step.action);
      setEditVals({
        describe: step.describe ?? '',
        path: typeof step.path === 'string' ? step.path : '',
        role: step.role ?? '',
        name: step.name ?? '',
        selector: step.selector ?? '',
        text: step.text ?? '',
        toRole: (typeof step.to === 'object' && step.to.role) || '',
        toName: (typeof step.to === 'object' && step.to.name) || '',
        toSelector: (typeof step.to === 'object' && step.to.selector) || '',
        toText: (typeof step.to === 'object' && step.to.text) || '',
        edge: step.edge ?? '',
        value: step.value ?? '',
        contains: step.contains ?? '',
        message: step.message ?? '',
        key: step.key ?? '',
        file: step.file ?? '',
        notContains: step.notContains ?? '',
        fileName: step.fileName ?? '',
        attribute: step.attribute ?? '',
        // 比べ方（expectValue: value=完全一致 / contains=含む、expectAttribute: value=値を比べる / exists=あるだけ）。空文字も指定として残す
        mode: step.value !== undefined ? 'value' : step.action === 'expectAttribute' ? 'exists' : 'contains',
        exact: step.value ?? step.contains ?? '',
        count: step.count === undefined ? '' : String(step.count),
        min: step.min === undefined ? '' : String(step.min),
        max: step.max === undefined ? '' : String(step.max),
        timeoutSec: step.timeoutMs ? String(Math.round(step.timeoutMs / 1000)) : '',
      });
      setEditErr(null);
      setConfirmStepDelete(false);
      setEditing({ nodeId, localIndex, rerunId });
    } catch (e) {
      setUiError(stripIpcError(e));
    }
  };

  const saveStepEdit = async (opts: { remove?: boolean; rerun?: boolean }) => {
    if (!editing) return;
    try {
      const node = (await window.echo.getNode(editing.nodeId)) as { steps: RecStep[] };
      const steps: RecStep[] = [...node.steps];
      if (opts.remove) {
        steps.splice(editing.localIndex, 1);
      } else {
        // 同じ種類の手のままなら、この画面に出していない項目（at・なぞる点・基準の写し・valueFrom・uploadAs 等）は残す
        const orig = steps[editing.localIndex] as unknown as Record<string, unknown>;
        const s: Record<string, unknown> = orig.action === editAction ? { ...orig } : {};
        for (const k of ['role', 'name', 'selector', 'text', 'value', 'key', 'file', 'contains', 'notContains', 'fileName', 'message', 'timeoutMs', 'attribute', 'count', 'min', 'max']) delete s[k];
        if (editAction === 'goto') delete s.path;
        if (editAction === 'drag') delete s.to, delete s.edge;
        s.action = editAction;
        s.describe = editVals.describe;
        const put = (k: string) => {
          if (editVals[k] && editVals[k].trim()) s[k] = editVals[k].trim();
        };
        if (editAction === 'goto') put('path');
        if (TARGETED.includes(editAction)) {
          put('role');
          put('name');
          put('selector');
          put('text');
        }
        if (editAction === 'drag') {
          const to: Record<string, string> = {};
          for (const [k, v] of [['role', editVals.toRole], ['name', editVals.toName], ['selector', editVals.toSelector], ['text', editVals.toText]]) {
            if (v && v.trim()) to[k] = v.trim();
          }
          s.to = to;
          put('edge');
        }
        if (editAction === 'select' || (editAction === 'fill' && s.valueFrom === undefined)) s.value = editVals.value ?? '';
        if (editAction === 'press') put('key');
        if (editAction === 'upload') put('file');
        if (editAction === 'expectText' || editAction === 'expectUrl' || editAction === 'expectDownload') put('contains');
        // 比べる文字は前後の空白も空文字もそのまま残す（空の完全一致と「指定なし」は比べ方の選択で区別する）
        if (editAction === 'expectValue') s[editVals.mode === 'value' ? 'value' : 'contains'] = editVals.exact ?? '';
        if (editAction === 'expectAttribute') {
          put('attribute');
          if (editVals.mode !== 'exists') s.value = editVals.exact ?? '';
        }
        if (editAction === 'expectCount') {
          for (const k of ['count', 'min', 'max']) {
            if (!editVals[k]?.trim()) continue;
            const n = Number(editVals[k]);
            if (!Number.isInteger(n) || n < 0) throw new Error(t('件数は 0 以上の整数で入れてください'));
            s[k] = n;
          }
        }
        if (editAction === 'expectDownload') { put('notContains'); put('fileName'); }
        if (editAction === 'awaitUser') put('message');
        const sec = Number(editVals.timeoutSec);
        if (editVals.timeoutSec?.trim() && Number.isFinite(sec) && sec > 0) s.timeoutMs = Math.round(sec * 1000);
        steps[editing.localIndex] = s as unknown as RecStep;
      }
      await window.echo.updateNode(editing.nodeId, { steps });
      const rerunId = editing.rerunId;
      setEditing(null);
      await refresh();
      if (opts.rerun && rerunId) void start('one', rerunId);
    } catch (e) {
      setEditErr(stripIpcError(e));
    }
  };

  /** 失敗したランからAIに修正案を出させる（note = 利用者からの依頼文）。 */
  const runAiFix = async (note: string) => {
    if (!selected || aiFixBusy) return;
    setAiFixBusy(true);
    setAiFixOpen(false);
    try {
      const prop = (await window.echo.aiFix({
        runId: selected.runId,
        caseId: selected.caseId,
        note: note.trim() || undefined,
      })) as typeof aiFixProp;
      setAiFixProp(prop);
    } catch (e) {
      setUiError(stripIpcError(e));
    } finally {
      setAiFixBusy(false);
    }
  };

  const applyAiFix = async (rerun: boolean) => {
    if (!aiFixProp || !selected) return;
    try {
      // 手順の列ごと置き換える（待ちの挿入・分割を許すため）。案は新しいブラウザで通し再生して通ったもの
      if (aiFixProp.handId) {
        await window.echo.updateHand(aiFixProp.handId, {
          steps: aiFixProp.steps,
          ...(aiFixProp.finallySteps ? { cleanup: aiFixProp.finallySteps } : {}),
        });
      } else if (aiFixProp.nodeId) {
        await window.echo.updateNode(aiFixProp.nodeId, {
          steps: aiFixProp.steps,
          ...(aiFixProp.finallySteps ? { finally: aiFixProp.finallySteps } : {}),
        });
      }
      const caseId = selected.caseId;
      const asTest = !!aiFixProp.handId;
      setAiFixProp(null);
      await refresh();
      if (rerun) void start(asTest ? 'test' : 'one', caseId);
    } catch (e) {
      setUiError(stripIpcError(e));
    }
  };

  // ---- 会話の操作。状態は main が持ち、戻りか onChatUpdate で写しが来る ----
  const openChat = (from: string | null) => {
    leaveChat();
    setPickAs(defaultPick());
    setChatDraft({ from });
    void loadChatList();
    setSideTab('chat');
    focusChat();
  };
  const focusChat = () => setTimeout(() => focusAnyWindow('.centerchat textarea'), 30);
  /**
   * パネルの切り替え（ショートカット・パレットから）。アカウントは右の欄の「認証」、
   * note はテストの画面を開いて右のタブ、遷移図は本文に開く、会話は右のタブ「会話」の入力欄へ。
   */
  type BarPanel = 'accounts' | 'map' | 'notes' | 'chat';
  const showPanel = (id: BarPanel) => {
    if (id === 'accounts') return showAccounts();
    if (id === 'notes') {
      showTests(null);
      return setSideTab('notes');
    }
    if (id === 'map') return switchMode('map');
    if (!chatView && !chatDraft) setChatDraft({ from: null });
    setSideTab('chat');
    focusChat();
  };
  const togglePanel = showPanel;
  /** テストの詳しく（節の図・紙芝居）を本文に開く。id があればそのテストを開いて道を重ねる */
  const showTests = (id: string | null) => {
    setGitView(null);
    setTestsInitial(id);
    setSelected(null);
    openDetail();
    setStageTests(true);
    if (id) setPinnedTest(id);
  };
  // コードの画面で echo が鍵を決められなかったら、右の「認証」を開いて人に選んでもらう・登録してもらう
  useEffect(() => {
    if (!bState?.codeNeed) return;
    if (!project) return setBareAuth(true);
    setSideOpen(true);
    setSideTab('auth');
  }, [bState?.codeNeed]);
  /** 右の「認証」に出す、見えているタブのブラウザの名前 */
  const accountLabelOf = (id: string) => accounts.find((a) => a.id === id)?.label ?? id;
  const authBrowserLabel = (() => {
    const tab = bState?.tabs.find((x) => x.active);
    if (!tab) return null;
    if (tab.common) return t('共通のブラウザ');
    if (tab.fresh) return freshBrowserName(tab.fresh, tab.login ? accountLabelOf(tab.account) : undefined);
    return accountLabelOf(tab.account);
  })();
  /** アカウント（テスト先にログインする役割）・認証アプリ・保存したログインは右の欄の「認証」 */
  const showAccounts = () => {
    if (!project) return setBareAuth(true);
    setSideOpen(true);
    setSideTab('auth');
  };
  const openAuthRef = useRef(showAccounts);
  openAuthRef.current = showAccounts;
  // 結果を開いたときも「ブラウザ」から離れる（パレット・通知から開く場合）
  useEffect(() => {
    if (selected !== null) {
      setGitView(null);
      openDetail();
    }
  }, [selected]);
  useEffect(() => {
    if (!git.status && sideTab === 'git') leaveSideTab('chat');
    if (!git.status) setGitView(null);
  }, [git.status === null]);
  const openGitView = (v: GitView | null) => {
    setGitView(v);
    if (!v) return;
    setStageTests(false);
    setSelected(null);
    openDetail();
  };
  /** いま本文にテストの詳しくが見えているか（ブラウザ・記録・結果を開いている間は隠れる） */
  // アプリが対象のプロジェクトは遷移図もブラウザも作れないので、テストの一覧を見せる
  const showingTests = (stageTests || (Boolean(project?.appTarget) && mode !== 'browser')) && !gitView && !selected && mode !== 'browser' && !showingConsult;
  // note のタブはテストの画面の間だけ。離れたら会話に戻す
  useEffect(() => {
    if (!showingTests && sideTab === 'notes') leaveSideTab('chat');
  }, [showingTests, sideTab]);
  /** いま本文に git の差分が見えているか */
  const showingGit = gitView !== null && !selected && mode !== 'browser' && !showingConsult;
  /** いま本文に遷移図が見えているか */
  const showingMap = !project?.appTarget && stage === null && !gitView && !selected && mode === 'map' && !showingConsult;
  const showingReview = mode === 'review' && !selected && !showingConsult && !project?.appTarget && Boolean(project);
  const showingChange = mode === 'change' && !selected && !showingConsult && !project?.appTarget && Boolean(project);
  const showingTasks = mode === 'tasks' && !selected && !showingConsult && !project?.appTarget && Boolean(project);
  // 承認待ちは 3 分ごとと「変更」を開いたときに読み直す（テスト先が GitLab でなければ main は通信しない）
  const loadApprovals = useCallback(() => { void window.echo.approvalList().then(setApprovals).catch(() => undefined); }, []);
  useEffect(() => {
    setApprovals(null);
    if (!project || project.appTarget) return;
    loadApprovals();
    const timer = setInterval(loadApprovals, 3 * 60_000);
    return () => clearInterval(timer);
  }, [project?.path, project?.appTarget, loadApprovals]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (showingChange && changeShown === null) loadApprovals(); }, [showingChange, changeShown, loadApprovals]);
  const changeBack = (
    <button type="button" className="chs-back" onClick={() => setChangeShown(null)}>{'← '}{t('変更')}</button>
  );
  const changeListView = project ? (
    <ChangeList key={project.path} approvals={<ApprovalBox view={approvals} onOpen={(id) => setChangeShown(`${APPROVAL_SHOWN}${id}`)} />} onTriggers={() => { setSettingsQuery(''); setSettingsTab('triggers'); setSettingsOpen(true); }} selected={null} onSelect={(id) => setChangeShown(id)} onAdd={() => { setReviewRange({ on: false }); switchMode('review'); }} range={flow && (flow.selected || flow.candidates.length > 0) ? <RangeRow flow={flow} on={false} onOpen={() => setChangeShown(RANGE_SHOWN)} onPick={(id) => void window.echo.reviewFlowSelect(id).then(setFlow).catch((e) => setUiError(ipcErrorMessage(e)))} onRange={() => openReviewRange(flow.selected?.id)} /> : undefined} onOpened={() => { setAiShown(null); switchMode('browser'); }} onError={(m) => setUiError(m)} />
  ) : null;
  // PR 用のタブ（#732）: 見えているタブが PR 用なら右の欄に「PR」を出し、そのタブへ移ったら自動でそれを選ぶ
  const reviewTabs = (bState?.tabs ?? []).filter((tab): tab is typeof tab & { review: NonNullable<typeof tab.review> } => Boolean(tab.review));
  const activeReview = bState?.tabs.find((tab) => tab.active)?.review;
  const activeReviewTab = activeReview ? bState?.tabs.find((tab) => tab.active)?.id : undefined;
  useEffect(() => {
    if (activeReviewTab) setSideTab('review');
    else if (sideTabRef.current === 'review') leaveSideTab('chat');
  }, [activeReviewTab]);
  /** いま本文にアプリ（Electron のアプリを別窓で開く・閉じる）が見えているか。ブラウザの代わり */
  const showingApp = mode === 'browser' && !selected && !showingConsult && Boolean(project?.appTarget);
  /** 見えているタブ（会話の AI・CLI が操作するのはこれ） */
  const pageTab = bState?.tabs.find((t) => t.active) ?? null;
  // AI が操作しているタブ。決まったタブを指しているとき（PR の確認 #733）はそのタブで、見えているタブとは限らない
  const pageAiTab = pageAi?.tabId ? (bState?.tabs.find((t) => t.id === pageAi.tabId) ?? null) : pageTab;
  /** テストが最後に落ちた節の画面を、その節のアカウント・端末のタブで開く（失敗の引き継ぎ。状態は作り直さない） */
  const openFailedAt = (at: NonNullable<TestSummary['failedAt']>) => {
    if (!project?.baseUrl) return;
    let url: string;
    try {
      url = new URL(at.path, project.baseUrl).toString();
    } catch {
      return;
    }
    switchMode('browser');
    window.echo
      .browserOpen({ account: at.account, ...(at.device ? { device: at.device } : {}), url })
      .then(setBState)
      .catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))));
  };
  /** チュートリアル（新しく入れた人だけ）。試すページを見ている間、帯を出して今の節の押す場所に印を付ける（lib/tutorial.ts） */
  const tutorialAt = tutorialOn && showingBrowser ? trySectionOf(pageTab?.url) : null;
  useEffect(() => {
    if (tutorialAt === null) delete document.body.dataset.tutorial;
    else document.body.dataset.tutorial = TRY_SECTIONS[tutorialAt];
  }, [tutorialAt]);
  const tutorialBar =
    tutorialAt === null
      ? null
      : {
          at: tutorialAt,
          total: TRY_SECTIONS.length,
          onEnd: () => {
            setTutorialOn(false);
            void window.echo.endTutorial();
          },
        };
  /** 本文を遷移図かブラウザに替える（テスト・git・結果を開いていれば閉じる） */
  const switchMode = (m: BodyMode) => {
    setGitView(null);
    setStageTests(false);
    setSelected(null);
    setMode(m);
  };
  // 人が始めた実行のテストのタブを中央に出す（#1420）。最初のタブではブラウザの画面へ移り、
  // 次のケースからは、人がまだ実行のタブを見ているときだけ切り替える（ほかを見ていれば邪魔しない）
  const showingBrowserRef = useRef(false);
  showingBrowserRef.current = showingBrowser && !aiShown;
  followTabRef.current = (tabId: string) => {
    if (sawRunTabRef.current && !showingBrowserRef.current) return;
    if (!sawRunTabRef.current) {
      setAiShown(null);
      switchMode('browser');
    }
    void window.echo.browserTab(tabId, 'a');
  };
  useEffect(() => {
    if (!followRunRef.current) return;
    const active = bState?.tabs.find((tab) => tab.active);
    if (!active) return;
    if (active.aiGroup?.startsWith(`run:${followRunIdRef.current}:`)) sawRunTabRef.current = true;
    else if (sawRunTabRef.current) followRunRef.current = false;
  }, [bState]);
  // URL 欄の予測（ペインごとに、そのページだけ隠す）
  const urlSuggestA = useMemo<UrlSuggestSource>(() => ({ local: window.echo.browserSuggest, search: window.echo.browserSuggestSearch, cover: (on) => window.echo.browserCover(on, 'a') }), []);
  const urlSuggestB = useMemo<UrlSuggestSource>(() => ({ local: window.echo.browserSuggest, search: window.echo.browserSuggestSearch, cover: (on) => window.echo.browserCover(on, 'b') }), []);
  // 何かのダイアログ（設定・ダウンロードのビューア等）やページに重なるメニュー（data-over-page）が開いている間。
  // ページ（native の view）はその上に出てしまうので隠す
  const [modalOpen, setModalOpen] = useState(false);
  useEffect(() => {
    const check = () => setModalOpen(document.querySelector('.modal-back, [data-over-page]') !== null);
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true });
    check();
    return () => mo.disconnect();
  }, []);
  // 右の欄の別窓で押したキー（⌘K・⌘, など）で元の窓に検索・ダイアログが出たら、元の窓を前に出す（続けて打つ文字をそちらへ）
  useEffect(() => {
    if ((paletteOpen || modalOpen) && !document.hasFocus()) window.focus();
  }, [paletteOpen, modalOpen]);
  // AI の欄で選んだ仕事が相談中なら、その相談
  const aiConsult = (() => {
    if (!aiShownView?.jobId || aiShownView.kind !== 'job') return null;
    const job = jobs.find((j) => j.id === aiShownView.jobId);
    const c = job?.consultations.find((x) => !x.answered);
    return job && c && job.status === 'consulting' ? { job, c } : null;
  })();
  /** AI の欄の行を止める口（会話の画面読みは止めるものが無い） */
  const aiStopOf = (v: AiBrowserView): (() => void) | null => {
    if (v.kind === 'explore' || v.kind === 'import') return () => void window.echo.mapCancel();
    if ((v.kind === 'job' || v.kind === 'check') && v.jobId) {
      const id = v.jobId;
      return () => void window.echo.jobStop(id);
    }
    if (v.kind === 'run') return () => void window.echo.cancelRun();
    return null;
  };
  /** 左の欄「AI」の行（ブラウザの枠の「AI が操作しています」も同じ行から引く #1517） */
  const aiRows: (AiRow & AiWorkRow)[] = [
    ...(pageAi && pageAiTab
      ? [
          {
            id: PAGE_AI_ROW,
            kind: pageAi.by,
            title: pageAiTab.title || t('ブラウザ'),
            running: pageAi.running,
            now: pageAi.now,
            doing: pageAi.doing ?? ('think' as const),
            on: aiShown === null && showingBrowser,
            onStop: () => void window.echo.browserAiStop(),
            halt: () => void window.echo.browserAiStop(),
            session: sessionKeyOf(pageAiTab),
            ...(pageAi.tabId ? { tabId: pageAi.tabId } : {}),
            account: pageAiTab.account,
            device: pageAiTab.device,
          },
        ]
      : []),
    ...aiHere.map((v) => {
    const o = v.ops[v.ops.length - 1];
    // 端末を持たないもの（探検・仕事・画面読み）は主の端末で走る
    const device = v.device ?? config?.devices[0] ?? 'pc';
    return {
      id: v.id,
      kind: AI_KIND_LABEL[v.kind],
      title: v.kind === 'explore' ? t('遷移図を作る') : v.title,
      running: v.running,
      waiting: v.waiting,
      now: o ? (o.result ? `${o.label} → ${o.result}` : o.label) : '',
      on: v.id === aiShown && showingBrowser,
      session: v.account ? sessionKeyOf({ account: v.account, device, ...((v.project ?? project?.path) ? { root: v.project ?? project?.path } : {}) }) : null,
      ...((v.project ?? project?.path) ? { root: v.project ?? project?.path } : {}),
      ...(v.tabId ? { tabId: v.tabId } : {}),
      ...(v.lease ? { lease: v.lease } : {}),
      ...(v.account ? { account: v.account } : {}),
      device,
      run: v.kind === 'run',
      halt: aiStopOf(v),
    };
    }),
  ];
  /** ペインの見えているタブを今 AI が動かしているか（枠と札を出す #1517） */
  const aiWorkA = aiAtWork(bState?.tabs.find((x) => x.active), aiRows, true);
  const aiWorkB = aiAtWork(paneB.state?.tabs.find((x) => x.active), aiRows, false);
  // 通知の描き先（ブラウザを見ている間だけ。null ならその場に行として出る）
  const [noticeHost, setNoticeHost] = useState<HTMLElement | null>(null);
  // ブラウザモードに入ったら開く（既定のアカウント・主の端末）。見えていない間は native の view を隠す（状態は残す）
  const pageVisible = !showingReview && !aiShownView && !modalOpen && adding === null;
  // 開いたプロジェクト。プロジェクトを替えても共通のセッションは開いたままなので、open だけでは開き直しを決められない
  const browserOpenedFor = useRef<string | null>(null);
  // テスト先のメニューで選んだブラウザを開いている間（#1540）。終わったら browserPicked で下の開き直しをもう一度見る
  const pickingBrowser = useRef(false);
  const [browserPicked, setBrowserPicked] = useState(0);
  useEffect(() => {
    if (!projectLoaded) return;
    if (!project) {
      // テスト先が無い間は共通のセッションのブラウザだけ（main が前の並びで開き直す）
      window.echo.browserVisible(pageVisible);
      // 人が最後のタブを閉じた（closed）なら開き直さない（閉じられないように見える #1320。＋ タブから開く）
      if ((!bState?.open && !bState?.closed) || browserOpenedFor.current !== '') {
        browserOpenedFor.current = '';
        window.echo
          .browserOpen({})
          .then(setBState)
          .catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))));
      }
      return;
    }
    // URL がまだ無いテスト先は URL を入れる画面だけ、権限を確かめていない対象は確かめる画面だけ（開くと main が断る）。
    // 共通のセッションのタブはテスト先を替えても開いたままなので、隠さないと画面の上に残る
    if ((!showingBrowser && !showingReview) || !project.baseUrl || projectOriginConfirmed !== true) {
      window.echo.browserVisible(false);
      return;
    }
    // 左の「PR の確認」は PR を選ぶ一覧だけ（選ぶと PR 用のタブを開いてブラウザに切り替わる）。その間ページは隠す
    if (showingReview) {
      window.echo.browserVisible(false);
      return;
    }
    window.echo.browserVisible(pageVisible);
    if (pickingBrowser.current) return;
    if ((!bState?.open && !bState?.closed) || browserOpenedFor.current !== project.path) {
      browserOpenedFor.current = project.path;
      window.echo
        .browserOpen({})
        .then(setBState)
        .catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))));
      window.echo
        .browserHistory()
        .then((h) => setHistory(h as HistoryItem[]))
        .catch(() => undefined);
    }
  }, [projectLoaded, showingBrowser, showingReview, pageVisible, project?.path, project?.baseUrl, projectOriginConfirmed, bState?.open, bState?.closed, browserPicked]);
  useEffect(() => {
    // 閉じてもモードは変えない（プロジェクトやブランチを替えたときは開き直す。⋯ の「閉じる」は main が browser:mode でテストの一覧に替える）
    const offState = window.echo.onBrowserState((s) => setBState(s));
    const offHistory = window.echo.onBrowserHistory((e) => setHistory((h) => [...h, e as HistoryItem]));
    const offPane = window.echo.onBrowserPane((pb) => setPaneB(pb));
    const offMode = window.echo.onBrowserMode((m) => onBrowserSignal(m, { browser: () => switchMode('browser'), tests: () => showTests(null) }));
    const offNotice = window.echo.onBrowserNotice((m) => setLoginNotice(m));
    return () => {
      offState();
      offHistory();
      offPane();
      offMode();
      offNotice();
    };
  }, []);
  useEffect(() => {
    setHistory([]);
    // ブラウザの状態は空にしない: どのテスト先のブラウザも 1 列に残る（#1346）ので、空にすると左の欄と本文が一瞬消える。
    // 替えた先の状態は main が知らせてくる
    // モードは戻さない
    // 今日の履歴は遷移図の「見た画面」にも使うので、ブラウザを開く前から読んでおく
    if (project) {
      window.echo
        .browserHistory()
        .then((h) => setHistory(h as HistoryItem[]))
        .catch(() => undefined);
      // 並べた B はテスト先を替えても閉じない（#1346）。空にする前に main が知らせているので、読み直して並べ直す
      window.echo
        .browserPaneState()
        .then((pb) => pb && setPaneB(pb))
        .catch(() => undefined);
    }
  }, [project?.path]);
  /** 今日ブラウザで見た画面のパス（遷移図を塗る） */
  const seenToday = useMemo(() => (project?.baseUrl ? seenPaths(history, project.baseUrl) : new Set<string>()), [history, project?.baseUrl]);
  /** 通信の細工（プロジェクトの _local）。main が変えたら（回数が尽きた・⋯ で止めた）知らせが来る */
  const [netRules, setNetRules] = useState<NetRule[]>([]);
  useEffect(() => {
    if (!project) return setNetRules([]);
    let alive = true;
    void window.echo
      .netRules()
      .then((r) => alive && setNetRules(r))
      .catch(() => undefined);
    const off = window.echo.onNetRules(setNetRules);
    return () => {
      alive = false;
      off();
    };
  }, [project?.path]);
  const netSubscribe = useCallback((fn: () => void) => window.echo.onNetChanged(fn), []);
  /** 下の列の通信速度（ペインごと）。見えているセッション・タブが替わったら読み直す */
  const [speeds, setSpeeds] = useState<{ a: NetSpeed | null; b: NetSpeed | null }>({ a: null, b: null });
  useEffect(() => window.echo.onNetSpeed(({ pane, speed }) => setSpeeds((s) => ({ ...s, [pane]: speed }))), []);
  const activeTabA = bState?.tabs.find((t) => t.active)?.id ?? null;
  /** 下の列の操作の時間計測（ペインごと） */
  const [timings, setTimings] = useState<{ a: ActionTiming[] | null; b: ActionTiming[] | null }>({ a: null, b: null });
  useEffect(() => window.echo.onBrowserTimings(({ pane, timings: list }) => setTimings((s) => ({ ...s, [pane]: list }))), []);
  useEffect(() => {
    void window.echo
      .browserTimings('a')
      .then((list) => setTimings((s) => ({ ...s, a: list })))
      .catch(() => undefined);
  }, [activeTabA]);
  useEffect(() => {
    void window.echo
      .netSpeed('a')
      .then((speed) => setSpeeds((s) => ({ ...s, a: speed })))
      .catch(() => undefined);
  }, [activeTabA]);
  const readMemoryA = useCallback(() => window.echo.browserMemory('a'), []);
  const readMemoryB = useCallback(() => window.echo.browserMemory('b'), []);
  const browserBounds = useCallback((r: { x: number; y: number; width: number; height: number }) => window.echo.browserBounds(r, 'a'), []);
  const devtoolsBounds = useCallback((r: { x: number; y: number; width: number; height: number } | null) => window.echo.devtoolsBounds(r), []);
  const browserBoundsB = useCallback((r: { x: number; y: number; width: number; height: number }) => window.echo.browserBounds(r, 'b'), []);
  /** data URL（写し）を File に。fetch(data:) は renderer の CSP（connect-src）が止めるので自分で開く */
  const dataUrlToFile = (url: string, name: string): File => {
    const [head, b64] = url.split(',', 2);
    const type = /^data:([^;,]+)/.exec(head)?.[1] ?? 'image/jpeg';
    const bin = atob(b64 ?? '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type });
  };
  /** ペットの会話の窓が開いているか（開いていなければ、落とした資料は会話の窓を開いて添える） */
  const chatOpen = petOpen;
  /** 会話を前に出す（ペットの会話の窓） */
  const showChat = () => {
    setSideTab('chat');
    focusChat();
  };
  /** ペットの顔（#1436）: 聞きたいこと（質問・相談・会話からのログインの頼み）> 考え中 > 閉じている間に来た返事 */
  const chatAsking = openConsultations(jobs).length > 0 || chatList.some((c) => c.asking) || Boolean(chatView && openQuestionMessage(chatView.messages)) || Boolean(loginWait?.chat);
  const chatBusy = chatSending || chatView?.phase === 'thinking';
  const [petUnread, setPetUnread] = useState(false);
  const chatBusyBefore = useRef(chatBusy);
  useEffect(() => {
    if (chatBusyBefore.current && !chatBusy && !petOpen) setPetUnread(true);
    chatBusyBefore.current = chatBusy;
  }, [chatBusy, petOpen]);
  useEffect(() => {
    if (petOpen) setPetUnread(false);
  }, [petOpen]);
  const petMood: ChatMood = chatAsking ? 'ask' : chatBusy ? 'busy' : petUnread ? 'reply' : 'idle';
  /** いまの画面の写しを会話に添える */
  const browserAttach = async () => {
    try {
      const url = await window.echo.browserScreenshot();
      if (!url) return;
      await aiAttach.addFiles([dataUrlToFile(url, `${t('画面 {time}', { time: clock(new Date().toISOString()) })}.jpg`)]);
      showChat();
    } catch (e) {
      setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
    }
  };
  /** バグ報告を会話に: 写しを添付し、本文を入力欄に入れる */
  const reportToChat = async (text: string, shots: string[]) => {
    try {
      const files: File[] = [];
      for (const f of shots.slice(0, 6)) {
        const url = await window.echo.browserShot(f).catch(() => null);
        if (!url) continue;
        files.push(dataUrlToFile(url, f.split('/').pop() ?? 'shot.jpg'));
      }
      if (files.length > 0) await aiAttach.addFiles(files);
      if (!chatView && !chatDraft) setChatDraft({ from: null });
      setChatSeed({ key: Date.now(), text });
      showChat();
    } catch (e) {
      setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
    }
  };
  /** いまの区切りの操作を AI にテストにしてもらう（AI は browser_history で操作を読む） */
  const historyToTest = async () => {
    if (historyTestChecking.current) return;
    historyTestChecking.current = true;
    const target = project?.path;
    try {
      const connections = await window.echo.aiConnections();
      if (historyProject.current !== target) return;
      chatForNewTopic();
      setChatSeed({ key: Date.now(), append: true, text: t('いまの区切りの操作をテストにしてください。確認（expect）も残してください。') });
      showChat();
      if (connections.length === 0) {
        setSettingsQuery('');
        setSettingsTab('connections');
        setHistoryAiSetup(true);
        setSettingsOpen(true);
      }
    } catch (e) {
      setUiError(stripIpcError(e));
    } finally {
      historyTestChecking.current = false;
    }
  };
  const resumeHistoryTest = async (connectionId: string) => {
    if (!historyAiActive.current) return;
    const target = project?.path;
    try {
      const chatId = chatViewRef.current?.id;
      if (chatId) await window.echo.chatSetConnection(chatId, connectionId);
      if (!historyAiActive.current || historyProject.current !== target) return;
      setPickAi({ connection: connectionId, model: '' });
      setHistoryAiSetup(false);
      setSettingsOpen(false);
      showChat();
    } catch (e) {
      setUiError(stripIpcError(e));
    }
  };
  /** いまの区切り（枠の下の列に名前と手数を出す） */
  const section = currentSection(history);
  const sectionInfo = { title: section.mark?.title ?? null, steps: section.rows.filter((r) => r.kind === 'step').length };
  /** お気に入り（URL 欄の下の列）。プロジェクトをまたいで echo 本体にある。main が変えたら知らせてくる */
  const [bookmarks, setBookmarks] = useState<{ rows: BookmarkRow[]; folders: BookmarkFolderRow[]; order: string[] }>({ rows: [], folders: [], order: [] });
  /** いま足したもの（列で光らせる）・名前を打ち込ませるフォルダ */
  const [bookmarkAdded, setBookmarkAdded] = useState<{ id: string; n: number } | null>(null);
  const [bookmarkEditing, setBookmarkEditing] = useState<string | null>(null);
  const reloadBookmarks = () =>
    Promise.all([window.echo.browserBookmarks(), window.echo.browserBookmarkLayout()])
      .then(([rows, l]) => setBookmarks({ rows: rows ?? [], folders: l?.folders ?? [], order: l?.order ?? [] }))
      .catch(() => undefined);
  // 節の右クリックの「名前を変える」: 左の欄のその節の名前を打ち込ませる
  const [sessionNameRequest, setSessionNameRequest] = useState<{ account: string; device: string; fresh?: number; pane: PaneId; seq: number } | null>(null);
  useEffect(() => window.echo.onBrowserSessionName((target) => setSessionNameRequest((p) => ({ ...target, seq: (p?.seq ?? 0) + 1 }))), []);
  useEffect(() => {
    void reloadBookmarks();
    return window.echo.onBrowserBookmarks((note) => {
      void reloadBookmarks();
      if (note.added) setBookmarkAdded((p) => ({ id: note.added as string, n: (p?.n ?? 0) + 1 }));
      if (note.edit) setBookmarkEditing(note.edit);
      if (note.error) setUiError(note.error);
    });
  }, []);
  // ⌘D（Windows は Ctrl+D）: アプリの画面（URL 欄・列など）に焦点があるときは、ここで見えているタブをお気に入りに。
  // ページに焦点があるときはページが先で、使わなかったときだけタブの preload が main に知らせる（メニューはキーを奪わない）
  const bookmarkKeyRef = useRef(false);
  bookmarkKeyRef.current = showingBrowser && Boolean(bState?.open);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = OS === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.shiftKey || e.altKey || e.repeat || !bookmarkKeyRef.current) return;
      if (e.key.toLowerCase() !== 'd' && !(e.code === 'KeyD' && !/^[a-z]$/i.test(e.key))) return;
      e.preventDefault();
      void window.echo.browserBookmarkAdd().catch((err) => setUiError(stripIpcError(err instanceof Error ? err.message : String(err))));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  /** ブラウザモードの左の欄（セッションとタブ）を出しているか。覚えておく */
  const [bsideOpen, setBsideOpen] = useState(() => {
    try {
      return localStorage.getItem('echo.bside') !== '0';
    } catch {
      return true;
    }
  });
  const toggleBside = () =>
    setBsideOpen((o) => {
      try {
        localStorage.setItem('echo.bside', o ? '0' : '1');
      } catch {
        // 覚えられなくても開け閉めはできる
      }
      return !o;
    });
  /** 人が「開く」をした回数。同じプロジェクトを開き直してもブラウザから始めるため */
  const [openCount, setOpenCount] = useState(0);
  // プロジェクトを開いたら（ブランチを替えたら）本文はブラウザから。会話も用意しておく
  useEffect(() => {
    if (project) {
      setGitView(null);
      setStageTests(false);
      setSelected(null);
      // 対象 URL がまだ無いプロジェクトは開けないので遷移図から
      // 開いたら最初はブラウザ（遷移図は裏の探検が作る。URL がまだ無ければ URL を入れる画面が出る）
      setMode('browser');
    }
    seenTestsRef.current = new Set();
    setRunSet(new Set());
    setPinnedTest(null);
    // 会話は全部のテスト先で共通なので、テスト先を替えても開いている会話はそのまま（その後の返事は新しいテスト先に対して動く）
    if (!project) return;
    void loadChatList();
  }, [project?.path, openCount]);
  // 新しく増えたテストは選んだ状態で一覧に足す（外したものは外したまま）
  useEffect(() => {
    const fresh = graphTests.filter((t) => !seenTestsRef.current.has(t.id));
    if (fresh.length === 0) return;
    for (const t of fresh) seenTestsRef.current.add(t.id);
    setRunSet((prev) => {
      const next = new Set(prev);
      for (const t of fresh) if (t.problems.length === 0) next.add(t.id);
      return next;
    });
  }, [graphTests]);
  /** 遷移図に重ねる道。選んだテストの道と、開いたテストの道 */
  const mapRoutes = useMemo(() => {
    const focusT = pinnedTest ? graphTests.find((t) => t.id === pinnedTest) : undefined;
    return {
      selected: graphTests.filter((t) => runSet.has(t.id) && t.route).map((t) => t.route as TestRoute),
      focus: focusT ? { title: focusT.title, route: focusT.route ?? null } : null,
    };
  }, [graphTests, runSet, pinnedTest]);
  /**
   * main の会話操作を呼ぶ。ログインが要ると返ってきたら、echo の中でログインしてもらってから続ける
   * （ログイン手順をテストにしないため。実行中の「対応待ち」と同じ小窓）。
   */
  const chatCall = async (fn: () => Promise<unknown>) => {
    setChatError(null);
    setChatSending(true);
    try {
      const r = (await fn()) as ChatView | { needLogin: { accountId: string; label: string; reason: 'missing' | 'expired' } } | null;
      if (r && 'needLogin' in r) {
        const id = chatViewRef.current?.id;
        await startLogin(r.needLogin.accountId, {
          then: t('会話を続ける'),
          chat: true,
          run: () => {
            if (id) void chatCall(() => window.echo.chatContinue(id));
          },
        });
        return;
      }
      // 返事を待つ間に別の会話へ移っていたら、引き戻さない
      if (r && 'messages' in r && !leftChats.current.includes(r.id)) setChatView(r);
    } catch (e) {
      setChatError(stripIpcError(e));
    } finally {
      setChatSending(false);
    }
  };
  /**
   * いま真ん中に出ているもの（会話の AI に、利用者と同じ画面を見せる）。並びは真ん中を描く条件の順と同じ。
   * 送るのは「どれを開いているか」だけで、中身は main が読み直す
   */
  const seeingNow = (): unknown => {
    if (!project) return null;
    if (showingConsult) return { kind: 'consult', jobId: consultShown!.job.id };
    if (showingReview) return { kind: 'review' };
    if (showingChange) return changeShown === RANGE_SHOWN || changeShown?.startsWith(APPROVAL_SHOWN) ? { kind: 'review' } : { kind: 'change', changeId: changeShown };
    // タスクのボードは会話の AI に見せる形がまだ無い（遷移図と取り違えさせない）
    if (showingTasks) return null;
    if (showingBrowser) return { kind: 'browser' };
    if (selected && result) return { kind: 'result', runId: selected.runId, caseId: selected.caseId };
    if (showingGit && gitView) return gitView.kind === 'file' ? { kind: 'git', file: gitView.path } : { kind: 'git', commit: gitView.sha };
    if (showingApp) return { kind: 'app' };
    if (showingTests) return { kind: 'tests' };
    return { kind: 'map' };
  };
  const chatSend = (text: string, consult?: { jobId: string; consultationId: string }) =>
    chatCall(async () => {
      let view = chatViewRef.current;
      if (!view) {
        const from = chatDraft?.from ?? null;
        view = (await window.echo.chatCreate({
          from: from ?? undefined,
          account: from ? undefined : chatAs,
          connection: pickAi.connection || undefined,
          model: pickAi.model || undefined,
        })) as ChatView;
        setChatView(view);
        chatViewRef.current = view;
        setChatDraft(null);
      }
      const items = aiAttach.items;
      aiAttach.clear();
      return window.echo.chatSend({ id: view.id, text, attachments: items, ...(consult ? { consult } : {}), seeing: seeingNow() });
    });
  const chatOpenId = (id: string) => {
    leftChats.current = leaveFor(leftChats.current, chatViewRef.current?.id, id);
    setLeftNews((n) => (n === id ? null : n));
    setChatDraft(null);
    void chatCall(() => window.echo.chatOpen(id));
  };
  /** 開いている会話から離れる（消さない。会話の一覧と「前の会話を続ける」から戻れる） */
  const leaveChat = () => {
    const id = chatViewRef.current?.id;
    leftChats.current = leaveFor(leftChats.current, id, undefined);
    chatViewRef.current = null;
    setChatError(null);
    setChatView(null);
  };
  const chatNew = () => {
    leaveChat();
    setPickAs(defaultPick());
    setChatDraft({ from: null });
    void loadChatList();
  };
  /** 別の用件（操作をテストに）を会話へ渡す前に、新しい会話にする（#1543）。AI が考えている・ログイン待ちの間は今の会話のまま */
  const chatForNewTopic = () => {
    const cur = chatViewRef.current;
    // まだ送っていない下書きでも、枝の下書き（「〜の先を作る」）なら別の用件なので替える
    if (cur ? cur.messages.length > 0 && cur.phase !== 'thinking' && !chatSending && !loginWait?.chat : !chatDraft || chatDraft.from) chatNew();
  };
  /** 左の欄の木: テスト先を開く（ブラウザから始まる）。いま開いているテスト先なら真ん中をブラウザに */
  /** そのテスト先を開く（替えられなければ理由を出して false） */
  const openTarget = async (path: string): Promise<boolean> => {
    try {
      if (path !== project?.path) {
        await window.echo.openProject(path);
        backToTree();
        await refresh();
      } else if (project?.baseUrl) switchMode('browser');
      return true;
    } catch (e) {
      setUiError(stripIpcError(e));
      return false;
    }
  };
  /** 左の欄のテスト先を 1 つ閉じる（一覧には残る） */
  const closeTarget = async (path: string) => {
    try {
      if (await window.echo.closeTarget(path)) backToTree();
      await refresh();
    } catch (e) {
      setUiError(stripIpcError(e));
    }
  };
  /** ほかのテスト先のタブ・ブラウザを触った: 先にそのテスト先に替える（タブは閉じずに 1 列に並んだまま #1346）。替えられなければ false */
  const followTarget = async (root: string | undefined): Promise<boolean> => (root && project && root !== project.path ? openTarget(root) : true);
  const tabRoot = (id: string) => [...(bState?.tabs ?? []), ...(paneB.state?.tabs ?? [])].find((x) => x.id === id)?.root;
  const targetNameOf = (root: string) => sessionTree.find((x) => x.path === root)?.name ?? root.split(/[\\/]/).pop() ?? root;
  /** そのテスト先の設定を開く（前に出しているタブのテスト先でなければ、先にそのテスト先に替える） */
  const openTargetSettings = (path: string) =>
    void followTarget(path).then((ok) => {
      // 替えられなかった: 元のテスト先の設定を開かない（選んだのと違うテスト先を直させない）
      if (!ok) return;
      setSettingsQuery('');
      setSettingsTab('service');
      setSettingsOpen(true);
    });
  /**
   * 本文に開くもの（ブラウザ・変更・タスク・テスト）。遷移図は見る人が少ないので設定の「対象サービス」に置く（#1544）。中身はそのテスト先のもの（#1346: 欄の上でなく、テスト先の見出しに置く）。
   * 出すのは前に出しているテスト先だけ（ほかのテスト先は、名前を押して前に出してから開く）
   */
  const viewItems = () => {
    const appTarget = Boolean(project?.appTarget);
    const failed = graphTests.some((x) => x.items.some((i) => i.last?.status === 'failed'));
    const pending = approvals?.items.length ?? 0;
    return [
      appTarget
        ? { key: 'app', label: t('アプリ'), on: showingApp, act: () => switchMode('browser'), icon: <><rect x="1.5" y="2.5" width="11" height="9" rx="1.5" /><path d="M1.5 5 H12.5" /></> }
        : { key: 'browser', label: t('ブラウザ'), on: showingBrowser && !aiShown, act: () => (setAiShown(null), switchMode('browser')), icon: <><circle cx="7" cy="7" r="5.5" /><path d="M1.5 7 H12.5 M7 1.5 C4.5 4.5 4.5 9.5 7 12.5 M7 1.5 C9.5 4.5 9.5 9.5 7 12.5" /></> },
      ...(appTarget || !project
        ? []
        : [{ key: 'change', label: t('変更'), on: showingChange, act: () => { if (showingChange) setChangeShown(null); switchMode('change'); }, count: pending, icon: <><circle cx="4" cy="3.5" r="1.5" /><circle cx="4" cy="10.5" r="1.5" /><circle cx="10" cy="7" r="1.5" /><path d="M4 5 V9 M5.4 4.2 C8 4.5 9 5.5 9 6" /></> }]),
      ...(appTarget || !project
        ? []
        : [{ key: 'tasks', label: t('タスク'), on: showingTasks, act: () => switchMode('tasks'), icon: <><rect x="1.5" y="2" width="3.2" height="10" rx="0.8" /><rect x="5.4" y="2" width="3.2" height="7" rx="0.8" /><rect x="9.3" y="2" width="3.2" height="4.5" rx="0.8" /></> }]),
      { key: 'tests', label: t('テスト'), on: showingTests, act: () => showTests(null), failed, icon: <path d="M2 3.5 L12 3.5 M2 7 L12 7 M2 10.5 L8 10.5" /> },
    ] as Array<{ key: string; label: string; on: boolean; act: () => void; icon: React.ReactNode; count?: number; failed?: boolean }>;
  };
  /** テスト先がまだ無いときだけの、欄の上の並び（名前つき） */
  const viewList = (
    <>
      {viewItems().map((v) => (
        <button key={v.key} type="button" data-nav={v.key} className={`bside-nav-item ${v.on ? 'on' : ''}`} aria-current={v.on ? 'page' : undefined} onClick={v.act}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">{v.icon}</svg>
          {v.label}
          {(v.count ?? 0) > 0 && <span className="apv-badge" title={t('承認待ち {n}', { n: v.count! })}>{v.count}</span>}
          {v.failed && <i className="sb-dot ng" />}
        </button>
      ))}
    </>
  );
  /** 前に出しているテスト先の見出しのボタン（アイコンだけ） */
  const viewIcons = () => (
    <div className="stree-views" role="group" aria-label={t('本文に開くもの')}>
      {viewItems().map((v) => (
        <button key={v.key} type="button" data-nav={v.key} className={`stree-view ${v.on ? 'on' : ''}`} aria-current={v.on ? 'page' : undefined} aria-label={v.label} title={v.label} onClick={v.act}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">{v.icon}</svg>
          {(v.count ?? 0) > 0 && <span className="stree-view-count">{v.count}</span>}
          {v.failed && <i className="sb-dot ng" />}
        </button>
      ))}
      {/* 右のタブを廃止したので、テスト先の道具（note・テストの材料・git）の入口はここ。押すと道具の窓に出す（#1436・#1580） */}
      {project && (
        <>
          <span className="stree-views-sep" aria-hidden="true" />
          {sideToolItems.map(([id, label]) => {
            const count = id === 'git' && git.status ? git.status.staged.length + git.status.unstaged.length + git.status.conflicts.length : 0;
            const on = sideOpen && !sidePopped && sideTab === id;
            return (
              <button key={id} type="button" data-tool={id} className={`stree-view ${on ? 'on' : ''}`} aria-pressed={on} aria-label={label} title={label} onClick={() => openTool(id)}>
                <SideTabIcon id={id} size={14} />
                {count > 0 && <span className="stree-view-count">{count > 99 ? '99+' : count}</span>}
              </button>
            );
          })}
        </>
      )}
    </div>
  );
  /** 左の欄のテスト先の見出しから開く道具（note はテストの画面の間だけ、git は git のテスト先だけ） */
  const sideToolItems = [
    ...(showingTests ? ([['notes', 'note']] as const) : []),
    ['files', t('テストの材料')],
    ...(git.status ? ([['git', 'git']] as const) : []),
  ] as const;
  /** 左の欄のテスト先のまとまりの見出し（どのテスト先も同じ形 #1346 段 5） */
  const targetHead = (root: string, front: boolean, plus: React.ReactNode) => (
    <TargetHead
      target={{ ...sessionTree.find((x) => x.path === root), path: root, name: targetNameOf(root) }}
      badge={front && project?.baseUrlLocal ? t('このブランチだけ') : null}
      onOpen={(path) => void openTarget(path)}
      onClose={(path) => void closeTarget(path)}
      onTargetMenu={showTargetMenu}
      onSettings={openTargetSettings}
      views={front && viewIcons()}
      plus={plus}
    />
  );
  const bookmarkBar = (
    <BookmarkBar
      bookmarks={bookmarks.rows}
      folders={bookmarks.folders}
      order={bookmarks.order}
      // 列が効くのは左のペイン。右で開いているものは「読み込んである」として見せる
      tabs={[...(bState?.tabs ?? []), ...(paneB.state?.tabs ?? []).map((x) => ({ ...x, active: false }))]}
      canAdd={Boolean(bState?.open)}
      marked={Boolean(pageTab && (pageTab.favorite || bookmarks.rows.some((b) => b.url === pageTab.url)))}
      added={bookmarkAdded}
      editing={bookmarkEditing}
      loadIcon={window.echo.browserShot}
      onOpen={(id) => void window.echo.browserBookmarkOpen(id)}
      onAdd={() => void window.echo.browserBookmarkAdd().catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))}
      onMenu={(id, at) => void window.echo.browserBookmarkMenu(id, at)}
      onFolderMenu={(id, at) => void window.echo.browserBookmarkFolderMenu(id, at)}
      onBarMenu={(at) => void window.echo.browserBookmarkBarMenu(at)}
      onMove={(id, to) => void window.echo.browserBookmarkMove(id, to).catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))}
      onRename={(id, title) => {
        setBookmarkEditing(null);
        if (title !== null && title.trim()) void window.echo.browserBookmarkFolderRename(id, title);
      }}
    />
  );
  /** 共通の画面「テスト先」（設定 ▸ アプリ ▸ テスト先）を開く。テスト先の一覧はここだけに置く（#1265 で左端の帯をやめた） */
  function openTargetsScreen() {
    setSettingsQuery('');
    setSettingsTab('targets');
    setSettingsOpen(true);
  }
  const reorderTargets = (order: string[]) => {
    // 先に画面を並べ替え、保存した結果で上書きする
    setSessionTree((tree) => order.map((p) => tree.find((x) => x.path === p)).filter((x): x is SessionTreeTarget => !!x));
    void window.echo.sessionReorder(order).then((tree) => setSessionTree(tree ?? []));
  };
  /** 左の欄の一番上: 登録したテスト先のアイコン（Dia のお気に入りのように #1433）。押すとそのテスト先へ */
  const targetFavs = (
    <TargetFavorites tree={sessionTree} onOpen={(path) => void openTarget(path)} onTargetMenu={showTargetMenu} onReorder={reorderTargets} />
  );
  /**
   * 左の欄の一番下: サインインの丸（押すと設定）、別のテスト先で AI が動いていればその印。テスト先が 1 つも無いときだけ「＋ テスト先を足す」も
   * （ふだんテスト先を足すのは、まとまりの ＋ タブ の一覧と共通の画面「テスト先」から。テスト先が 1 つの人には管理の入口を見せない）
   */
  const sideFootEl = (
    <>
      <AccountMark
        onOpen={(tab) => {
          if (tab) setSettingsTab(tab);
          setSettingsOpen(true);
        }}
      />
      <ElsewhereWork tree={sessionTree} onOpen={openTargetsScreen} />
      {sideFoot(sessionTree).addTarget && (
        <button type="button" className="bside-foot-add" onClick={() => void startNewProject()}>
          {t('＋ テスト先を足す')}
        </button>
      )}
    </>
  );
  const chatDelete = (id: string) =>
    chatCall(async () => {
      await window.echo.chatDelete(id);
      setChatView(null);
      setChatDraft({ from: null });
      void loadChatList();
      return null;
    });

  /** 失敗したステップが共有部分（use で取り込んだ手・テスト）にあるか。結果の読み解きを助ける。 */
  const failedInShared = result ? sharedFailure(result.caseId, result.steps) : null;

  const backToTree = () => {
    setSelected(null);
  };

  const openAiCreate = () => openChat(null);
  /** 何かのダイアログが開いているか（その上に AI の画面を重ねないための判定。状態を列挙するより確実）。 */
  const anyModalOpen = () => document.querySelector('.modal-back') !== null;

  // ---- ⌘K パレットの項目: テスト（まとまり含む）・操作・設定を 1 つの検索で ----
  const paletteItems: PaletteItem[] = [];
  for (const gt of graphTests) {
    paletteItems.push({
      id: `test:${gt.id}`,
      group: 'test',
      title: gt.title,
      sub: `${gt.features.join(t('・'))} · ${t('開く')} ⏎`,
      mark: gt.problems.length ? 'state' : gt.last ? (gt.last.status === 'passed' ? 'ok' : 'ng') : 'no',
      keywords: [gt.id, ...gt.features, ...gt.accounts],
      run: () => showTests(gt.id),
    });
  }
  const op = (item: Omit<PaletteItem, 'group'> & { shortcut?: ShortcutId }): PaletteItem => ({
    ...item,
    group: 'op',
    mark: 'op',
    keys: item.shortcut ? formatShortcut(item.shortcut, OS) : item.keys,
  });
  paletteItems.push(
    op({
      id: 'op:run-all',
      title: t('ぜんぶ実行（{n}）', { n: runAllCount }),
      keywords: ['run', 'all', '実行', '全部', 'すべて'],
      shortcut: 'run-all',
      frequent: true,
      disabled: busy || runAllCount === 0,
      run: () => void start('all'),
    }),
  );
  if (running) {
    paletteItems.push(
      op({
        id: 'op:cancel',
        title: t('実行を中止'),
        keywords: ['cancel', 'stop', '中止', '停止', 'キャンセル'],
        shortcut: 'cancel-run',
        frequent: true,
        run: () => void window.echo.cancelRun(),
      }),
    );
  }
  paletteItems.push(
    op({
      id: 'op:browser',
      title: t('🌐 ブラウザを開く'),
      keywords: ['browser', 'ブラウザ', '対象', '開く'],
      frequent: true,
      // 人が最後のタブを閉じた後は、ブラウザの画面にいても開き直せる（#1320）
      disabled: mode === 'browser' && !bState?.closed,
      run: () => {
        switchMode('browser');
        if (bState?.closed) void window.echo.browserOpen({}).then(setBState).catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))));
      },
    }),
    op({
      id: 'op:record',
      title: t('⏺ 記録で作成'),
      keywords: ['record', '記録', '作成', '新しいテスト'],
      frequent: true,
      disabled: busy,
      run: () => void startRecording(),
    }),
    op({
      id: 'op:ai',
      title: t('✨ AI と話して作る'),
      keywords: ['ai', '生成', '作成', '新しいテスト', 'claude', '会話', 'チャット'],
      frequent: true,
      disabled: busy,
      run: openAiCreate,
    }),
    op({
      id: 'op:map-explore',
      title: mapHere ? t('対象の探検を止める') : t('対象を探検して遷移図を作り直す'),
      keywords: ['map', 'model', 'explore', '探検', '地図', '遷移図', '画面', '遷移'],
      run: () => {
        if (mapHere) void window.echo.mapCancel();
        else window.echo.mapExplore(defaultPick()).catch((e: unknown) => setUiError(stripIpcError(e)));
      },
    }),
    op({
      id: 'op:map',
      title: t('遷移図（対象の画面と手）を開く'),
      keywords: ['map', 'model', '地図', '遷移図', '画面', '遷移', '探検'],
      shortcut: 'map',
      run: () => showPanel('map'),
    }),
    op({
      id: 'op:dock-notes',
      title: t('note（AI が覚えていること）を開く'),
      keywords: ['note', 'notes', 'memory', 'メモ', '覚え', '学び', '危険操作'],
      shortcut: 'dock-notes',
      run: () => showPanel('notes'),
    }),
    op({
      id: 'op:notes-reveal',
      title: t('note（AI が覚えていること）のフォルダを開く'),
      keywords: ['note', 'notes', 'memory', 'メモ', '覚え', '学び', '危険操作'],
      run: () => void window.echo.notesReveal().catch((e: unknown) => setUiError(stripIpcError(e))),
    }),
    op({
      id: 'op:model-import',
      title: t('操作（cases/）を遷移図に移す'),
      keywords: ['model', 'import', 'cases', '遷移図', '操作', '移す', '移し替え'],
      disabled: busy || !!mapProgress,
      run: () => {
        setLoginNotice(t('操作を遷移図に移しています…（木を根から再生するので数分かかります）'));
        window.echo
          .modelImportCases()
          .then((r: { placed: unknown[]; unplaced: Array<{ id: string; reason: string }>; screensAdded: unknown[]; problems: string[] }) => {
            setLoginNotice(
              t('操作を遷移図に移しました: 載せた {placed} 件・載せられなかった {unplaced} 件（開始画面からの操作として残しています）・足した画面 {screens}', {
                placed: r.placed.length,
                unplaced: r.unplaced.length,
                screens: r.screensAdded.length,
              }) +
                (r.unplaced.length
                  ? t('。載せられなかった: {list}', { list: r.unplaced.map((u) => t('{id}（{reason}）', { id: u.id, reason: u.reason })).join(t('、')) })
                  : '') +
                (r.problems.length ? t('。直すところ: {list}', { list: r.problems.join(' / ') }) : ''),
            );
          })
          .catch((e: unknown) => {
            setLoginNotice(null);
            setUiError(stripIpcError(e));
          });
      },
    }),
    op({
      id: 'op:map-reveal',
      title: t('遷移図のフォルダ（model/ の YAML）を開く'),
      keywords: ['map', 'model', 'yaml', '地図', '遷移図', '開発'],
      run: () => void window.echo.mapReveal().catch((e: unknown) => setUiError(stripIpcError(e))),
    }),
    op({
      id: 'op:dock-accounts',
      title: t('認証（アカウント・認証アプリ・保存したログイン）を開く'),
      keywords: ['account', 'login', 'session', 'ログイン', '誰として', 'セッション'],
      shortcut: 'dock-accounts',
      frequent: true,
      run: () => showPanel('accounts'),
    }),
    op({
      id: 'op:settings',
      title: t('設定を開く'),
      keywords: ['settings', 'preferences', '環境設定', 'プロジェクト設定'],
      shortcut: 'settings',
      frequent: true,
      run: () => setSettingsOpen(true),
    }),
    op({
      id: 'op:inboxes',
      title: t('受信口を開く'),
      keywords: ['inbox', 'mail', 'email', 'メール', '受信', '受信箱', 'mailpit', 'gmail', 'microsoft', 'outlook', 'imap', 'slack', 'echo-mail', 'expectmessage', '認証コード'],
      run: openInboxes,
    }),
    op({
      id: 'op:shortcuts',
      title: t('ショートカット一覧'),
      keywords: ['shortcut', 'keyboard', 'help', 'キー', 'ヘルプ'],
      shortcut: 'shortcuts',
      run: () => setShortcutsOpen(true),
    }),
    op({
      id: 'op:reveal',
      title: t('テスト先のフォルダを Finder で表示'),
      keywords: ['reveal', 'finder', 'explorer', 'folder', 'フォルダ', 'ファイル'],
      run: () => void window.echo.revealWorkspace(),
    }),
  );
  // テスト先の切り替え。左の欄（と左端の帯）を畳んでいても行き来できるように
  for (const target of sessionTree) {
    if (target.current) continue;
    paletteItems.push(
      op({
        id: `op:target:${target.path}`,
        title: t('テスト先「{name}」を開く', { name: target.name }),
        keywords: ['target', 'project', 'テスト先', '切り替え', target.name],
        run: () => void openTarget(target.path),
      }),
    );
  }
  for (const a of accounts) {
    // 名前付きアカウントがあるプロジェクトでは、暗黙の既定は出さない（一覧と同じ扱い）
    if (a.implicit && namedAccounts.length > 0) continue;
    paletteItems.push(
      op({
        id: `op:login:${a.id}`,
        title: a.saved ? t('「{label}」でログインし直す…', { label: a.label }) : t('「{label}」でログイン…', { label: a.label }),
        keywords: ['login', 'account', 'ログイン', 'アカウント', a.id, a.label],
        disabled: busy,
        run: () => void startLogin(a.id),
      }),
    );
  }
  for (const item of settingsItems) {
    paletteItems.push({
      id: `setting:${item.id}`,
      group: 'settings',
      title: item.title,
      sub: `${t('設定')} › ${tabLabel(item.tab)}`,
      mark: 'setting',
      keywords: [...item.keywords, item.description, tabLabel(item.tab)],
      run: () => gotoSetting(item),
    });
  }

  // ショートカットの処理本体。render のたびに最新の state を見る版に差し替える
  useEffect(() => {
    tabKeyRef.current = (key, pane) => {
      // ページが隠れている間（ダイアログ・差分・テスト先の追加・AI の画面）と、⌘K・⌘/・設定の上では動かさない
      if (!showingBrowser || !bState?.open || !pageVisible || paletteOpen || shortcutsOpen || settingsOpen) return false;
      void window.echo.browserTabKey(key, pane);
      return true;
    };
    keyHandlerRef.current = (id, e) => {
      switch (id) {
        case 'close':
          // 上に重なっているものから順に閉じる
          if (paletteOpen) return setPaletteOpen(false);
          if (shortcutsOpen) return setShortcutsOpen(false);
          setSettingsOpen(false);
          return;
        case 'palette':
          e.preventDefault();
          if (!project) return;
          setShortcutsOpen(false);
          setPaletteOpen((v) => !v);
          return;
        case 'shortcuts':
          e.preventDefault();
          setPaletteOpen(false);
          setShortcutsOpen((v) => !v);
          return;
      }
      if (!project) return;
      e.preventDefault();
      switch (id) {
        case 'issue':
          openIssueRef.current();
          return;
        case 'find':
          if (settingsOpen) settingsSearchRef.current?.focus();
          // ブラウザモードではページ内の検索（普通のブラウザと同じ）
          else if (mode === 'browser' && bState?.open) sendFrame('a', 'find');
          else {
            listSearchRef.current?.focus();
            listSearchRef.current?.select();
          }
          return;
        case 'run-open':
          if (busy) return;
          // 「テスト@端末」の結果ならその端末だけを走らせ直す
          if (selected) void start(graphTests.some((t) => t.id === parseRunItemKey(selected.caseId).test) ? 'test' : 'one', selected.caseId);
          return;
        case 'run-all':
          if (!busy && runAllCount > 0) void start('all');
          return;
        case 'cancel-run':
          if (running) void window.echo.cancelRun();
          return;
        case 'dock-accounts':
          togglePanel('accounts');
          return;
        case 'dock-chat':
          togglePanel('chat');
          return;
        case 'dock-notes':
          togglePanel('notes');
          return;
        case 'map':
          togglePanel('map');
          return;
      }
    };
  });


  /** 会話のパネル（右タブ「会話」） */
  const renderChat = () => (
    <ChatPanel
        shown={chatOpen}
        seed={chatSeed}
        onSeedApplied={() => setChatSeed(null)}
        context={showingMap ? mapPicks.filter((x) => !mapPickOff.has(pickKey(x))) : []}
        onClearContext={(x) => setMapPickOff((off) => new Set(off).add(pickKey(x)))}
        view={chatView}
        targetPath={project?.path ?? null}
        chats={chatList}
        draft={chatDraft}
        fromTitle={null}
        accounts={accounts}
        pickAs={chatAs}
        setPickAs={setPickAs}
        pickAi={pickAi}
        setPickAi={(connection, model) => {
          setPickAi({ connection, model });
          const chatId = chatViewRef.current?.id;
          if (chatId) void chatCall(() => window.echo.chatSetConnection(chatId, connection, model));
        }}
        attach={aiAttach}
        error={chatError}
        sending={chatSending}
        login={loginWait?.chat ? { label: loginWait.label, reason: loginWait.reason, ready: true, shown: showingBrowser, rejected: false } : null}
        onLoginDone={() => void window.echo.saveLogin()}
        onLoginCancel={() => void window.echo.cancelLogin()}
        onShowBrowser={() => switchMode('browser')}
        onNew={chatNew}
        previous={chatList.find((c) => c.id === leftNews) ?? chatList.find((c) => c.id === leftChats.current[leftChats.current.length - 1]) ?? chatList[0] ?? null}
        previousReplied={leftNews !== null && chatList.some((c) => c.id === leftNews)}
        onOpen={chatOpenId}
        onDelete={(id) => void chatDelete(id)}
        onSend={(text, consult) => void chatSend(text, consult)}
        onAnswer={(messageId, choice) => {
          const id = chatViewRef.current?.id;
          if (id) void chatCall(() => window.echo.chatAnswer(id, { messageId, choice }));
        }}
        onToggle={(messageId, side, index, selected) => {
          const id = chatViewRef.current?.id;
          if (id) void chatCall(() => window.echo.chatSetPlanItem({ id, messageId, side, index, selected }));
        }}
        onStart={() => {
          const id = chatViewRef.current?.id;
          if (id) void chatCall(() => window.echo.chatStart(id));
        }}
        onSetPush={(messageId, push) => {
          const id = chatViewRef.current?.id;
          if (id) void chatCall(() => window.echo.chatSetPush({ id, messageId, push }));
        }}
        onOpenPullRequest={(branch) => void window.echo.gitOpenPullRequest(branch).catch((e) => setUiError(stripIpcError(e)))}
        onOpenUrl={(url) => {
          const id = chatViewRef.current?.id;
          if (id) void window.echo.chatOpenUrl(id, url).catch((e) => setUiError(stripIpcError(e)));
        }}
        onStop={() => {
          const id = chatViewRef.current?.id;
          if (id) void chatCall(() => window.echo.chatStop(id));
        }}
        jobs={jobs}
        onJobAnswer={(jobId, consultationId, choice, note) => {
          void chatCall(() => window.echo.jobAnswer({ jobId, consultationId, choice, note }));
        }}
        onShowConsult={(jobId, consultationId) => showConsult(jobId, consultationId)}
        onShowJob={showJobBrowser}
        jobHasBrowser={(jobId) => jobBrowserOf(jobId) !== undefined}
        consultShown={showingConsult ? consultView : null}
        onJobStop={(jobId) => void chatCall(() => window.echo.jobStop(jobId))}
        onJobRetry={(jobId) => void chatCall(() => window.echo.jobRetry(jobId))}
        onOpenTest={(testId) => {
          showTests(testId);
          void window.echo.testsList().then(setGraphTests).catch(() => undefined);
        }}
      />
  );

  /** 道具の窓を元の窓に出しているか（別窓に出している間・PR の確認の画面では出さない） */
  const toolsShown = Boolean(project) && sideOpen && !sidePopped && !showingReview;
  const devtoolsShown = !modalOpen && adding === null && (project ? toolsShown && sideTab === 'devtools' : bareDevtools);
  /** native の view（ページ・開発者ツール）が見えているか。見えている間、会話と道具の窓はその上に重ねる */
  const overPage = (pageVisible && (showingBrowser || !project) && Boolean(bState?.open)) || devtoolsShown;
  const closeBareTool = () => {
    setBareDevtools(false);
    setBareAuth(false);
  };
  /** 道具の窓の中身（認証・データ・通信・開発者ツールなど）。別窓に出している間は、置き場ごとその窓へ移る */
  const renderTools = () => {
    const sideTabItems = [
      // PR の確認は PR 用のタブを開いている間だけ（#732）
      ...(activeReview && project ? ([['review', 'PR']] as const) : []),
      // 会話は道具の窓に置かない（ペットの会話の窓 #1436）
      ['auth', t('認証')],
      ['data', t('データ')],
      ['net', t('通信')],
      ['devtools', t('開発者ツール')],
      // 「報告」は使われていないので入口を隠している（ReportPanel と報告の口は残してある。戻すときはここに ['report', t('報告')] を足す）
      // note はテストの画面を出している間だけ
      ...(showingTests ? ([['notes', 'note']] as const) : []),
      ['files', t('テストの材料')],
      ...(git.status ? ([['git', 'git']] as const) : []),
    ] as const;
    // 道具の窓の「認証」に出すアカウント（テスト先を開いているとき。前は本文の「アカウント」の画面）
    const accountsBody = project ? (
      <div className="side-accounts">
      <div className="dock-head">
              <span className="sp" />
              <button className="link" disabled={busy} onClick={() => openAccountEditor()}>
                {t('＋ 追加')}
              </button>
            </div>
      <ul className="accounts">
        {accounts.map((a) => (
          <li key={a.id} className={`acc ${a.saved ? 'on' : ''}`}>
            <div className="acc-top">
              <span className="acc-label" title={a.note}>
                {a.label}
              </span>
              {a.saved ? (
                <span className="pill passed" title={a.savedAt}>
                  {t('ログイン済み')}
                </span>
              ) : (
                <span className="pill" title={t('このアカウントのテストを実行すると、ログインをお願いします')}>
                  {t('実行時にログイン')}
                </span>
              )}
            </div>
            {a.saved && a.savedAt && (
              <div className="acc-meta">
                <span className="s-at">{a.savedAt.slice(5, 16).replace('T', ' ')}</span>
              </div>
            )}
            <div className="s-btns">
              <button
                className={a.saved ? '' : 'primary'}
                disabled={busy}
                onClick={() => void startLogin(a.id)}
              >
                {a.saved ? t('ログインし直す') : t('先にログイン…')}
              </button>
              {a.saved && (
                <button disabled={busy} onClick={() => void clearSession(a.id)}>
                  {t('破棄')}
                </button>
              )}
              {!a.implicit && (
                <button className="link" disabled={busy} onClick={() => openAccountEditor(a)}>
                  {t('編集')}
                </button>
              )}
            </div>
            {(a.passkeys ?? []).map((k) => (
              <div key={k.id} className="acc-auto">
                <span className="pill">{t('パスキー')}</span>
                <span className="mono">{k.rpId}</span>
                <span>{k.userName}</span>
                <span className="sp" />
                <button className="link" disabled={busy} onClick={() => void autoLoginDo(() => window.echo.deleteAccountPasskey(a.id, k.id))}>
                  {t('消す')}
                </button>
              </div>
            ))}
            {a.mailCode && (
              <div className="acc-auto">
                <span className="pill">{t('メールのコード')}</span>
                <span className="mono">{a.mailCode.host}</span>
                <span>{t('← {inbox}', { inbox: a.mailCode.inbox })}</span>
                <span className="sp" />
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    const id = a.mailCode!.id;
                    void autoLoginDo(async () => (await window.echo.removeMailCode(id), window.echo.getSession()));
                  }}
                >
                  {t('外す')}
                </button>
              </div>
            )}
            {(a.autoLogin.saved || (a.passkeys?.length ?? 0) > 0) && (
              <div className="acc-auto">
                <label className="acc-auto-on">
                  <input
                    type="checkbox"
                    checked={a.autoLogin.auto}
                    disabled={busy}
                    onChange={(e) => void autoLoginDo(() => window.echo.setAutoLogin(a.id, e.target.checked))}
                  />
                  {t('自動ログイン')}
                </label>
                <span className="sp" />
                {a.autoLogin.saved && (
                  <button className="link" disabled={busy} onClick={() => void autoLoginDo(() => window.echo.forgetLogin(a.id))}>
                    {t('ログインを忘れる')}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
        {accounts.length === 0 && <li className="empty">{t('読み込み中…')}</li>}
      </ul>
      </div>
    ) : null;
    const side = (
    <aside
      className={sidePopped ? 'side popped' : 'side'}
      aria-label={t('道具')}
    >
      <nav className="side-tabs" role="tablist" data-tool-head="">
        {!sidePopped && <ToolGrip />}
        {sideTabItems
          // 開発者ツールは元の窓のページに重ねて出すので、別窓には置かない
          .filter(([id]) => !(sidePopped && id === 'devtools'))
          .map(([id, label]) => {
          const gitCount = id === 'git' && git.status ? git.status.staged.length + git.status.unstaged.length + git.status.conflicts.length : 0;
          return (
            <button key={id} role="tab" data-tab={id} aria-selected={sideOpen && sideTab === id} aria-label={label} title={label} className={sideOpen && sideTab === id ? 'on' : ''} onClick={() => setSideTab(id)}>
              <SideTabIcon id={id} />
              {id === 'auth' && bState?.codeNeed && <i className="sb-dot ask side-tab-dot" />}
              {gitCount > 0 && <span className="side-tab-badge">{gitCount > 99 ? '99+' : gitCount}</span>}
            </button>
          );
        })}
        {sidePopped ? (
          <button type="button" className="side-fold" title={t('元の窓に戻す')} aria-label={t('元の窓に戻す')} onClick={() => setSidePopped(false)}>
            <SideWindowIcon back />
          </button>
        ) : (
          sideOpen && (
            <button
              type="button"
              className="side-fold side-popout"
              title={t('別窓で開く')}
              aria-label={t('別窓で開く')}
              onClick={() => {
                if (sideTab === 'devtools') setSideTabOnly(sideTabBeforeDevtools.current === 'chat' ? 'auth' : sideTabBeforeDevtools.current);
                setSidePopped(true);
              }}
            >
              <SideWindowIcon />
            </button>
          )
        )}
        {!sidePopped && (
        <button type="button" className="side-fold" title={t('閉じる')} aria-label={t('道具の窓を閉じる')} onClick={() => setSideOpen(false)}>
          <CloseIcon />
        </button>
        )}
      </nav>
      <div className="side-body">
        {/* PR 用のタブごとの確認は、ほかのタブを見ている間も隠すだけ（書きかけの判断・AI の作成中を残す） */}
        {project && reviewTabs.map((tab) => (
          <div key={tab.review.key} className={`side-review ${sideTab === 'review' && activeReview?.key === tab.review.key ? 'on' : ''}`}>
            <ReviewTabPanel project={project.path} mark={tab.review} active={activeReview?.key === tab.review.key} browserState={bState} />
          </div>
        ))}
        {sideTab === 'data' && project && (
          <StoragePanel
            url={bState?.url ?? ''}
            load={() => window.echo.browserStorage('a')}
            setCookie={(input) => window.echo.browserCookieSet(input, 'a')}
            setStorage={(kind, name, value) => window.echo.browserStorageSet(kind, name, value, 'a')}
            deletePasskey={(id) => window.echo.browserPasskeyDelete(id, 'a')}
            audit={() => window.echo.browserAudit('a')}
            flash={(t) => window.echo.browserFlash(t, 'a')}
            busy={busy}
            setError={(m) => setUiError(m ? stripIpcError(m) : null)}
          />
        )}
        {sideOpen && sideTab === 'auth' && <AuthPanel url={bState?.url ?? ''} browser={authBrowserLabel} accounts={accountsBody} copy={(text) => void focusedWindow().navigator.clipboard.writeText(text)} />}
        {sideTab === 'net' && project && (
          <NetworkPanel
            baseUrl={project.baseUrl ?? ''}
            list={() => window.echo.netList('a')}
            detail={(id) => window.echo.netDetail(id, 'a')}
            clear={() => window.echo.netClear('a')}
            release={(id, how) => window.echo.netRelease(id, how, 'a')}
            rules={netRules}
            setRules={(r) => window.echo.netRulesSet(r).then(setNetRules)}
            subscribe={netSubscribe}
            setError={(m) => setUiError(m ? stripIpcError(m) : null)}
          />
        )}
        {sideOpen && !sidePopped && sideTab === 'devtools' && <DevToolsPanel shown={devtoolsShown} target={devtoolsTarget} report={devtoolsBounds} />}
        {sideTab === 'report' && project && (
          <ReportPanel
            history={history}
            loadShot={(f) => window.echo.browserShot(f)}
            busy={busy}
            build={(r) => window.echo.browserReportBuild(r)}
            ask={(r) => window.echo.browserReportAi(r)}
            onChat={(text, shots) => void reportToChat(text, shots)}
            onIssue={(title, body) => window.echo.browserReportIssue({ title, body })}
            onCopy={(text) => focusedWindow().navigator.clipboard.writeText(text)}
            setError={(m) => setUiError(m ? stripIpcError(m) : null)}
          />
        )}
        {sideTab === 'notes' && <NotesPanel onError={(m) => setUiError(m)} />}
        {sideTab === 'files' && project && <FilesPanel onView={(area, rel) => void openProjectFile(area, rel)} onError={(m) => setUiError(m)} />}
        {sideTab === 'git' && (
          <GitPanel
            status={git.status}
            tick={git.tick}
            reload={git.reload}
            busy={busy}
            view={gitView}
            onView={openGitView}
            testOf={gitTestOf}
            onRunTests={(ids) => void start('set', ids)}
            onFilesChanged={() => void refresh()}
            onAttachRepo={canAttachRepo ? () => setAdding('attach') : undefined}
          />
        )}
      </div>
    </aside>
    );
    // 道具はいつも同じ置き場（sideHost）に描き、置き場ごと道具の窓と別窓の間を動かす（作り直さないので書きかけの文・開いている物が残る）
    return (
      <>
        <div ref={sideSlot} className="side-slot" />
        {createPortal(side, sideHost)}
        {sidePopped && (
          <PopoutWindow
            title={project ? `${project.name} — gnosis-echo` : 'gnosis-echo'}
            width={400}
            node={sideHost}
            onClose={() => setSidePopped(false)}
            onWindow={(w) => (sidePopup.current = w)}
          />
        )}
      </>
    );
  };

  return (
    <NoticeHost.Provider value={noticeHost}>
    <div className={`app os-${OS}`} {...aiAttach.dropProps(() => project !== null && !busy && !chatOpen && !anyModalOpen(), showChat)}>
      {targetMenu && <TargetMenu {...targetMenu} onAction={menuAction} close={() => setTargetMenu(null)} />}
      {aiAttach.dragging && !chatOpen && (
        <div className="drop-veil" aria-hidden>
          <div className="drop-veil-card">
            <div className="drop-veil-title">{t('資料として添える')}</div>
          </div>
        </div>
      )}
      <header>
        {(OS !== 'mac' || window.echo.windowMenu) && <AppMenu />}
        {OS === 'mac' && (
          <span className="hd-info" title={[titlebar.name, titlebar.branch, titlebar.sync].filter(Boolean).join(' · ')}>
            {titlebar.name && <span className="hd-name">{titlebar.name}</span>}
            {titlebar.branch && (
              <span className="hd-branch">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <circle cx="6" cy="5" r="2.5" />
                  <circle cx="6" cy="19" r="2.5" />
                  <circle cx="18" cy="7" r="2.5" />
                  <path d="M6 7.5v9M18 9.5c0 5-6 4-11.5 7" />
                </svg>
                <span className="hd-branch-name">{titlebar.branch}</span>
                {titlebar.sync && <span className="hd-sync">{titlebar.sync}</span>}
              </span>
            )}
          </span>
        )}
        {/* 操作は OS のメニューバー（ファイル → …）に置く。ここは Zed / VS Code の
            タイトルバーと同じく、どこにいるかを示す帯。例外は中央の検索ボタンで、
            キーを知らなくても ⌘K パレットに辿り着けるようにする */}
        {project && (project.baseUrl || project.appTarget) && (
          <>
            <button
              className="find-btn"
              title={`${t('テスト・操作・設定を探す')} (${formatShortcut('palette', OS)})`}
              onClick={() => setPaletteOpen(true)}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-4-4" />
              </svg>
              {t('テスト・操作・設定を探す')}
              <kbd className="kbd">{formatShortcut('palette', OS)}</kbd>
            </button>
            <span className="hd-space" />
          </>
        )}
        {OS === 'mac' && titlebar.run && (
          <span className={`hd-status ${titlebar.run.wait ? 'wait' : 'run'}`}>
            <i className="hd-dot" />
            {titlebar.run.text}
          </span>
        )}
        {OS === 'mac' && titlebar.ai && (
          <span className="hd-status ai">
            <i className="hd-dot" />
            {titlebar.ai}
          </span>
        )}
        {project && (
          <CatchUpNotice
            state={git.catchUp}
            onChanged={() => {
              void git.reload();
              void git.reloadCatchUp();
            }}
          />
        )}
        {project && (
          <>
            {issueDone && <span className="hd-status hd-issue-done">{issueDone}</span>}
            <button className="hd-issue" title={t('いまの画面に書き込んで Issue を書く')} onPointerEnter={() => window.echo.issueHold(true)} onPointerLeave={() => !issueBusy && window.echo.issueHold(false)} disabled={issueBusy || issueShot !== null} onClick={() => void openIssue()} data-testid="issue-open" aria-label={t('Issue を書く')}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="1.5" fill="currentColor" />
              </svg>
              Issue
            </button>
          </>
        )}
        <UpdateNotice />
      </header>
      {issueShot && (
        <div className="issue-screen-place" style={{ top: issueShot.top }}>
          <IssueScreen
            capture={issueShot.capture}
            draft={issueDraft}
            onDraft={setIssueDraft}
            onClose={closeIssue}
            onSent={(r) => {
              closeIssue();
              const made = r.number ? t('Issue #{n} を作りました', { n: r.number }) : t('Issue を作りました');
              setIssueDone(
                [made, r.masked ? t('（秘密らしい値 {n} 件を伏せました）', { n: r.masked }) : '', r.dropped ? t('（付けられませんでした: {list}）', { list: r.dropped.join(', ') }) : ''].join(''),
              );
            }}
          />
        </div>
      )}

      {/* 改定のお知らせ。同意は取り直さない（同意が要る変更は、その機能を使う前の画面で聞く。ポリシー 9 章）。読んでも閉じても、この版では二度と出さない */}
      {privacyUpdated && (
        <Notice>
        <div className="consent-banner">
          <span>{t('プライバシーポリシーを更新しました')}</span>
          <span className="s-btns">
            <button onClick={() => void readPrivacyNotice(() => window.echo.openLegal('privacy'), () => onPrivacySeen?.())}>{t('読む')}</button>
            <button onClick={() => onPrivacySeen?.()}>{t('閉じる')}</button>
          </span>
        </div>
        </Notice>
      )}

      {adding === 'url' ? (
        <NewTargetScreen
          initialUrl={bState?.open && /^https?:/.test(bState.url ?? '') ? (bState.url ?? '') : ''}
          onDone={() => void afterAdd()}
          onCancel={() => setAdding(null)}
          onRepo={() => setAdding('repo')}
          onPickFolder={pickTargetFolder}
        />
      ) : adding === 'repo' ? (
        <RepoImportScreen key={`repo-${repoService}`} initialService={repoService} onTake={async (url) => afterAdd((await window.echo.importRepo(url)) as OpenDialogResult)} onCancel={() => setAdding(null)} onPickFolder={pickTargetFolder} />
      ) : adding === 'attach' ? (
        <RepoImportScreen key="attach" title={t('リポジトリの紐付け')} onTake={(url) => attachRepo(url)} onCancel={() => setAdding(null)} onPickFolder={() => attachRepo()} />
      ) : !project ? (
        // テスト先を開いていない: 共通のブラウザでふつうのブラウザとして使う（開いたらすぐ使えるように。テスト先は左上のアイコン・⌘K から）
        <div className="body">
          <div className="center">
            <main className="stage-browser">
              {uiError && (
                <Notice>
                  <div className="uierror" onClick={() => setUiError(null)}>
                    {uiError}{t('（クリックで閉じる）')}
                  </div>
                </Notice>
              )}
              <div className="bf-row">
                {bsideOpen && (bState?.open || bState?.closed) && (
                  <BrowserSide
                    panes={bState.open ? [{ id: 'a' as const, state: bState }] : []}
                    accountLabelOf={(id) => id}
                    onTab={(id, pane) => void window.echo.browserTab(id, pane)}
                    onTabClose={(id, pane) => void window.echo.browserTabClose(id, pane)}
                    onTabMove={(id, target, after, pane) => void window.echo.browserTabMove(id, target, after, pane)}
                    onSessionMove={(tabId, target, after, pane) => void window.echo.browserSessionMove(tabId, target, after, pane)}
                    onTabNew={(pane, identity) => void window.echo.browserTabOpen(identity, pane).catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))}
                    onNewTab={openNewTab}
                    onSessionRegister={() => undefined}
                    onSideMenu={(at, target, pane) => void window.echo.browserSideMenu(at, target, pane)}
                    ai={[]}
                    onAi={() => undefined}
                    onAiClose={() => undefined}
                    onUngroup={(group, pane, session) => void window.echo.browserUngroup(group, pane, session)}
                    targetHead={targetHead}
                    targetOrder={sessionTree.map((x) => x.path)}
                    foot={sideFootEl}
                    favorites={targetFavs}
                  />
                )}
                <div className="bf-panes">
                  <BrowserFrame
                    sideOpen={bsideOpen}
                    onToggleSide={toggleBside}
                    marks={bookmarkBar}
                    state={bState}
                    tutorial={tutorialBar}
                    onNav={(a) => void window.echo.browserNav(a)}
                    onReload={(how) => void window.echo.browserReload(how).catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))}
                    onGo={(u) => void window.echo.browserGo(u)}
                    suggest={urlSuggestA}
                    onBounds={browserBounds}
                    onMenu={(w, at) => void window.echo.browserMenu(w, at)}
                    onAttach={() => void browserAttach()}
                    aiWork={aiWorkA}
                    deviceSize={bState && isDeviceName(bState.device) ? DEVICES[bState.device].viewport : null}
                    onVerify={(on) => void window.echo.browserVerify(on ? 'inspect' : null, 'a')}
                    onPasskey={(c) => void window.echo.browserPasskeyChoice(c, 'a')}
                    onAuth={() => setBareAuth(!bareAuth)}
                    tool={{ id: bareDevtools ? 'devtools' : bareAuth ? 'auth' : '', need: Boolean(bState?.codeNeed) }}
                    onConsole={() => void window.echo.browserDevTools('a')}
                    speed={speeds.a}
                    readMemory={readMemoryA}
                    timings={timings.a}
                    command={frameCmd.a}
                    onFind={(text, opts) => void window.echo.browserFind(text, opts, 'a')}
                    onFindStop={(focusPage) => void window.echo.browserFindStop(focusPage, 'a')}
                    onZoomReset={() => void window.echo.browserZoom(0, 'a')}
                    onSavedLogin={(fill) => void window.echo.browserSavedLogin(fill, 'a')}
                    onChooseLogin={(account) => void window.echo.browserChooseLogin(account, 'a')}
                    accountLabelOf={accountLabelOf}
                    mailCode={mailCodeActions('a')}
                    onSavePrompt={(save) => void window.echo.browserSavePrompt(save, 'a')}
                  />
                </div>
              </div>
            </main>
            {/* テスト先を開いていない画面の道具は開発者ツールと認証だけ */}
            <ToolWindow open={bareDevtools || bareAuth} overPage={overPage} front onFront={() => bringFront('tools')} onClose={closeBareTool}>
              <aside className="side" aria-label={bareDevtools ? t('開発者ツール') : t('認証')}>
                <nav className="side-tabs" role="tablist" data-tool-head="">
                  <ToolGrip />
                  <button role="tab" aria-selected aria-label={bareDevtools ? t('開発者ツール') : t('認証')} title={bareDevtools ? t('開発者ツール') : t('認証')} className="on">
                    <SideTabIcon id={bareDevtools ? 'devtools' : 'auth'} />
                  </button>
                  <button type="button" className="side-fold" title={t('閉じる')} aria-label={t('道具の窓を閉じる')} onClick={closeBareTool}>
                    <CloseIcon />
                  </button>
                </nav>
                <div className="side-body">
                  {bareDevtools ? (
                    <DevToolsPanel shown={devtoolsShown} target={devtoolsTarget} report={devtoolsBounds} />
                  ) : (
                    bareAuth && <AuthPanel url={bState?.url ?? ''} browser={authBrowserLabel} accounts={null} copy={(text) => void focusedWindow().navigator.clipboard.writeText(text)} />
                  )}
                </div>
              </aside>
            </ToolWindow>
            <NoticeLayer overPage={pageVisible && Boolean(bState?.open)} onHost={setNoticeHost} />
          </div>
        </div>
      ) : !project.baseUrl && !project.appTarget ? (
        /* 新規リポジトリ（フォルダ）の画面。開いた直後は対象 URL が無く、実行・記録・AI は何も動かない。
           テスト一覧や下のバーを見せると「操作しなくても使える」と思わせるので、URL が入るまでこの画面だけを出す */
        <div className="welcome">
          <div className="w-inner">
            <h1>{project.name}</h1>
            {uiError && (
              <div className="uierror" onClick={() => setUiError(null)}>
                {uiError}{t('（クリックで閉じる）')}
              </div>
            )}

            <label className="setup-label">
              {t('対象サービスの URL')}
              <input
                className="set-input setup-input"
                autoFocus
                value={baseUrlDraft}
                onChange={(e) => {
                  setBaseUrlDraft(tidyUrlInput(e.target.value));
                  setOriginChecked(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void saveBaseUrl();
                }}
                placeholder="https://example.com"
                spellCheck={false}
              />
            </label>
            {newUrlConfirmed === false && <OriginCheck url={baseUrlDraft} checked={originChecked} onChange={setOriginChecked} />}
            <div className="w-actions">
              <button
                className="primary"
                disabled={!/^https?:\/\/.+/.test(baseUrlDraft.trim()) || newUrlConfirmed === null || (newUrlConfirmed === false && !originChecked)}
                onClick={() => void saveBaseUrl()}
              >
                {t('始める')}
              </button>
              {project.electronApp && (
                <button
                  onClick={() =>
                    void (async () => {
                      await window.echo.useElectronApp();
                      setUiError(null);
                      await refresh();
                    })().catch((e: unknown) => setUiError(stripIpcError(e)))
                  }
                >
                  {t('Electron のアプリとして試す')}
                </button>
              )}
              <button
                onClick={() =>
                  void (async () => {
                    await window.echo.closeProject();
                    backToTree();
                    await refresh();
                  })()
                }
              >
                {t('テスト先を閉じる')}
              </button>
            </div>
          </div>
        </div>
      ) : projectOriginConfirmed === null ? (
        /* 確かめ済みかを調べている間。いつもの画面（ブラウザが対象を開く）をまだ出さない */
        <div className="welcome" />
      ) : projectOriginConfirmed === false ? (
        /* 確かめていないオリジンを対象にしたプロジェクト（人から受け取ったリポジトリ等）。権限を確かめるまで開かない */
        <div className="welcome">
          <div className="w-inner">
            <h1>{project.name}</h1>
            {uiError && (
              <div className="uierror" onClick={() => setUiError(null)}>
                {uiError}{t('（クリックで閉じる）')}
              </div>
            )}
            <div className="setup-label">
              {t('対象サービスの URL')}
              <div className="set-input setup-input">{project.baseUrl}</div>
            </div>
            <OriginCheck url={project.baseUrl} checked={originChecked} onChange={setOriginChecked} />
            <div className="w-actions">
              <button
                className="primary"
                disabled={!originChecked}
                onClick={() =>
                  void (async () => {
                    try {
                      await window.echo.confirmOrigin(project.baseUrl);
                      setOriginChecked(false);
                      setOriginBump((b) => b + 1);
                    } catch (e) {
                      setUiError(e instanceof Error ? e.message : String(e));
                    }
                  })()
                }
              >
                {t('始める')}
              </button>
              <button
                onClick={() =>
                  void (async () => {
                    await window.echo.closeProject();
                    backToTree();
                    await refresh();
                  })()
                }
              >
                {t('テスト先を閉じる')}
              </button>
            </div>
          </div>
        </div>
      ) : (
      <>
      <div className="body">
        {/* 左の欄は本文に何を出していても残す（遷移図・テスト・ブラウザのタブを同じ並びから開く） */}
        {(bsideOpen || !showingBrowser) && (
          <BrowserSide
            panes={bState?.open ? [{ id: 'a' as const, state: bState }, ...(paneB.state ? [{ id: 'b' as const, state: paneB.state }] : [])] : []}
            accountLabelOf={accountLabelOf}
            onTab={(id, pane) => {
              setAiShown(null);
              const root = tabRoot(id);
              const other = Boolean(root && project && root !== project.path);
              // ほかのテスト先のタブ: 押したタブを先に前に出してから替える（替える間に、そのテスト先の別のタブを挟んで見せない）
              const before = other ? (pane === 'b' ? paneB.state : bState)?.tabs.find((x) => x.active)?.id : undefined;
              if (other) void window.echo.browserTab(id, pane);
              void followTarget(root).then((ok) => {
                // 替えられなかった: 前に出していたタブに戻す（左の欄と本文のテスト先を食い違わせない）
                if (!ok) return before ? window.echo.browserTab(before, pane) : undefined;
                switchMode('browser');
                return window.echo.browserTab(id, pane);
              });
            }}
            onTabClose={(id, pane) => void window.echo.browserTabClose(id, pane)}
            onTabMove={(id, target, after, pane) => void window.echo.browserTabMove(id, target, after, pane)}
            onSessionMove={(tabId, target, after, pane) => void window.echo.browserSessionMove(tabId, target, after, pane)}
            onTabNew={(pane, identity) =>
              void (setAiShown(null), followTarget(identity.root))
                .then((ok) => (ok ? (switchMode('browser'), window.echo.browserTabOpen(identity, pane)) : undefined))
                .catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))
            }
            onNewTab={openNewTab}
            tabless={(root) => Boolean(sessionTree.find((x) => x.path === root)?.appTarget)}
            onSessionRegister={(fresh, device, label, pane) =>
              void window.echo
                .browserSessionRegister(fresh, device, label, pane)
                .then((list) => setAccounts(list as AccountInfo[]))
                .catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))
            }
            canRenameAccount={(id) => accounts.some((a) => a.id === id && (!a.implicit || a.id === DEFAULT_ACCOUNT))}
            accountLabels={accounts.map((a) => a.label)}
            onSessionRename={(id, label) =>
              void window.echo
                .updateAccount({ id, label, note: accounts.find((a) => a.id === id)?.note })
                .then((list) => setAccounts(list as AccountInfo[]))
                .catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))
            }
            nameRequest={sessionNameRequest}
            onSideMenu={(at, target, pane, root) => void followTarget(target?.root ?? root).then((ok) => (ok ? window.echo.browserSideMenu(at, target, pane) : undefined))}
            currentRoot={project?.path ?? null}
            ai={aiRows}
            onAi={(id) => {
              const runTab = runTabOf(id);
              if (runTab) void window.echo.browserTab(runTab.id, runTab.pane);
              setAiShown(id === 'page' || runTab ? null : id);
              switchMode('browser');
            }}
            onAiClose={(id) => void window.echo.aiClear(id)}
            onUngroup={(group, pane, session) => void window.echo.browserUngroup(group, pane, session)}
            targetHead={targetHead}
                    targetOrder={sessionTree.map((x) => x.path)}
            foot={sideFootEl}
            favorites={targetFavs}
            pageOn={showingBrowser}
            nav={viewList}
          />
        )}
        <div className="center has-pet">
        <main className={showingBrowser || showingReview || showingChange || showingTasks ? 'stage-browser' : showingConsult || showingApp ? 'stage-consult' : showingMap ? 'stage-map' : undefined}>
          <Notice>
          {uiError && (
            <div className="uierror" onClick={() => setUiError(null)}>
              {uiError}{t('（クリックで閉じる）')}
            </div>
          )}

          {loginNotice && (
            <div className="notice" onClick={() => setLoginNotice(null)}>
              {loginNotice}{t('（クリックで閉じる）')}
            </div>
          )}

          {runBarView()}

          {mapNotice && mapNotice.root === project?.path && (
            <div className={mapNotice.error ? 'uierror' : 'notice'} onClick={() => setMapNotice(null)}>
              {mapNotice.text}{t('（クリックで閉じる）')}
            </div>
          )}
          </Notice>

          {showingConsult ? (
            // 相談している仕事のブラウザを映す（JPEG の中継。会話はこの上に浮き、返事は会話の入力欄から）
            <ConsultFrame job={consultShown!.job} c={consultShown!.c} onClose={() => setConsultView(null)} />
          ) : showingReview ? (
            <ReviewWorkspace key={project.path} projectName={project.name} browserState={bState} range={reviewRange.on} rangeId={reviewRange.id} onChange={(id) => { setChangeShown(id); switchMode('change'); }} onOpened={() => {
              switchMode('browser');
              setSideTab('review');
            }} />
          ) : showingTasks ? (
            <TasksView key={project!.path} onOpened={() => { setAiShown(null); switchMode('browser'); }} onError={(m) => setUiError(m)} />
          ) : showingChange ? (
            changeShown === null ? changeListView :
            changeShown.startsWith(APPROVAL_SHOWN) ? <>{changeBack}<ApprovalOverview key={changeShown} id={Number(changeShown.slice(APPROVAL_SHOWN.length))} view={approvals} onChanged={loadApprovals} onError={(m) => setUiError(m)} /></> :
            changeShown === RANGE_SHOWN ? <>{changeBack}<RangeOverview flow={flow} onOpenChange={(id) => setChangeShown(id)} onRange={openReviewRange} onError={(m) => setUiError(m)} /></> :
            <>{changeBack}<ChangeOverview key={changeShown} changeId={changeShown} onLook={() => { setAiShown(null); switchMode('browser'); }} onTests={() => showTests(null)} onGone={() => setChangeShown(null)} onError={(m) => setUiError(m)} /></>
          ) : showingBrowser ? (
            // アプリの中のブラウザ（echo-browser）。ページは main の native な view が描き、ここは枠だけ。
            // 「並べる」で右に 2 つ目（B）が付く。変更を選んでいれば、その上に変更の帯（行として置き、ページの領域を下げる）
            <>
            <div className="bf-row">
            {aiShownView && aiConsult ? (
              // 相談している仕事は、相談の画面（人が操作できる・AI が気にしている所に枠）をこの場所に出す
              <ConsultFrame job={aiConsult.job} c={aiConsult.c} onClose={() => setAiShown(null)} />
            ) : aiShownView ? (
              <AiBrowserPane
                view={aiShownView}
                accountLabel={aiShownView.account && aiShownView.kind !== 'explore' ? (accounts.find((a) => a.id === aiShownView.account)?.label ?? aiShownView.account) : aiShownView.kind === 'explore' ? (accounts.find((a) => a.id === aiShownView.account)?.label ?? null) : null}
                onStop={aiStopOf(aiShownView)}
                onClear={() => void window.echo.aiClear(aiShownView.id)}
              />
            ) : (
            <div className={`bf-panes ${paneB.state ? 'split' : ''}`}>
            <BrowserFrame
              sideOpen={bsideOpen}
              onToggleSide={toggleBside}
              marks={bookmarkBar}
              state={bState}
              tutorial={tutorialBar}
              section={sectionInfo}
              ops={
                runOfActiveTab && {
                  layer: runOpsOpen && <RunOpsLayer view={runOfActiveTab} overPage={pageVisible && Boolean(bState?.open)} onClose={() => setRunOpsOpen(false)} />,
                  onToggle: () => setRunOpsOpen((o) => !o),
                }
              }
              onMark={(t) => void window.echo.browserMark(t)}
              onMakeTest={() => void historyToTest()}
              onNav={(a) => void window.echo.browserNav(a)}
              onReload={(how) => void window.echo.browserReload(how).catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))}
              onGo={(u) => void window.echo.browserGo(u)}
              suggest={urlSuggestA}
              onBounds={browserBounds}
              onMenu={(w, at) => void window.echo.browserMenu(w, at)}
              onAttach={() => void browserAttach()}
              aiWork={aiWorkA}
              wait={loginWait ? { label: loginWait.label, then: loginWait.then } : null}
              onWaitDone={() => void window.echo.saveLogin()}
              onWaitCancel={() => void window.echo.cancelLogin()}
              deviceSize={bState && isDeviceName(bState.device) ? DEVICES[bState.device].viewport : null}
              sync={paneB.state ? { on: paneB.sync, onToggle: () => void window.echo.browserSync(!paneB.sync) } : null}
              onVerify={(on) => void window.echo.browserVerify(on ? 'inspect' : null, 'a')}
              onPasskey={(c) => void window.echo.browserPasskeyChoice(c, 'a')}
              onNet={() => openTool('net')}
              onAuth={() => openTool('auth')}
              onData={() => openTool('data')}
              tool={{ id: sideOpen && !sidePopped ? sideTab : '', need: Boolean(bState?.codeNeed) }}
              onConsole={() => void window.echo.browserDevTools('a')}
              speed={speeds.a}
              readMemory={readMemoryA}
              timings={timings.a}
              command={frameCmd.a}
              onFind={(text, opts) => void window.echo.browserFind(text, opts, 'a')}
              onFindStop={(focusPage) => void window.echo.browserFindStop(focusPage, 'a')}
              onZoomReset={() => void window.echo.browserZoom(0, 'a')}
                    onSavedLogin={(fill) => void window.echo.browserSavedLogin(fill, 'a')}
                    onChooseLogin={(account) => void window.echo.browserChooseLogin(account, 'a')}
                    accountLabelOf={accountLabelOf}
                    mailCode={mailCodeActions('a')}
                    onSavePrompt={(save) => void window.echo.browserSavePrompt(save, 'a')}
            />
            {paneB.state && (
              <BrowserFrame
                pane="b"
                // 列は左のペインだけ。左右のページの上端と高さを揃えるため同じ高さを空ける
                marks={<div className="bf-marks" aria-hidden="true" />}
                state={paneB.state}
                onNav={(a) => void window.echo.browserNav(a, 'b')}
                onReload={(how) => void window.echo.browserReload(how, 'b').catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))))}
                onGo={(u) => void window.echo.browserGo(u, 'b')}
                suggest={urlSuggestB}
                onBounds={browserBoundsB}
                aiWork={aiWorkB}
                onMenu={(w, at) => void window.echo.browserMenu(w, at, 'b')}
                onAttach={() => void browserAttach()}
                deviceSize={isDeviceName(paneB.state.device) ? DEVICES[paneB.state.device].viewport : null}
                sync={{ on: paneB.sync, onToggle: () => void window.echo.browserSync(!paneB.sync) }}
                onVerify={(on) => void window.echo.browserVerify(on ? 'inspect' : null, 'b')}
                onPasskey={(c) => void window.echo.browserPasskeyChoice(c, 'b')}
                onConsole={() => void window.echo.browserDevTools('b')}
                speed={speeds.b}
                readMemory={readMemoryB}
                timings={timings.b}
                command={frameCmd.b}
                onFind={(text, opts) => void window.echo.browserFind(text, opts, 'b')}
                onFindStop={(focusPage) => void window.echo.browserFindStop(focusPage, 'b')}
                onZoomReset={() => void window.echo.browserZoom(0, 'b')}
                    onSavedLogin={(fill) => void window.echo.browserSavedLogin(fill, 'b')}
                    onChooseLogin={(account) => void window.echo.browserChooseLogin(account, 'b')}
                    accountLabelOf={accountLabelOf}
                    mailCode={mailCodeActions('b')}
                    onSavePrompt={(save) => void window.echo.browserSavePrompt(save, 'b')}
              />
            )}
            </div>
            )}
            </div>
            </>
          ) : selected && result ? (
            <section className="review">
              <div className="rhead">
                <div>
                  <button className="back" onClick={backToTree}>{t('← ツリー')}</button>
                  <span className={`pill ${result.status}`}>
                    {result.status === 'passed' ? t('成功') : t('失敗')}
                  </span>
                  {/* 途中で人が操作した（人が直して通ったテストを、自動で通ったと読まない） */}
                  {result.steps.some((r) => r.by === 'human') && (
                    <span className="pill">{t('人の手 {n}', { n: result.steps.filter((r) => r.by === 'human').length })}</span>
                  )}
                  {result.finallyFailed && (
                    <span
                      className="pill failed"
                      title={t('必ず実行ルートで失敗がありました。対象サービスにテストの痕跡が残った可能性があります。該当ステップのスクリーンショットを確認してください')}
                    >
                      {t('必ず実行で失敗')}
                    </span>
                  )}
                  <span className="rtitle">{result.title}</span>
                  {result.device && <span className="pill">{deviceLabel(result.device)}</span>}
                </div>
                <div className="rbtns">
                  {result.status === 'failed' && (
                    <button
                      className="primary"
                      disabled={aiFixBusy || busy}
                      onClick={() => {
                        setAiFixNote('');
                        setAiFixOpen(true);
                      }}
                    >
                      {aiFixBusy ? t('✨ 修正案を考え中…') : t('✨ AIにテストを直させる')}
                    </button>
                  )}
                  <button
                    onClick={() =>
                      selected && void window.echo.openTrace(selected.runId, selected.caseId)
                    }
                  >
                    {t('trace を開く')}
                  </button>
                </div>
              </div>

              {result.status === 'failed' && <FailureReview key={`${selected.runId}/${selected.caseId}`} runId={selected.runId} caseId={selected.caseId} initial={result.diagnosis} initialError={result.diagnosisError} busy={busy} />}
              {resultHistory.length > 0 && (
                <div className="result-history">
                  {resultHistory.map(({ run, status, cancelled }) => (
                    <button
                      key={run.runId}
                      className={`rh-item ${cancelled ? 'stop' : status} ${run.runId === selected.runId ? 'sel' : ''}`}
                      title={run.commit ? `commit ${run.commit}${run.dirty ? t('（未コミットの変更あり）') : ''}` : undefined}
                      onClick={() => setSelected({ runId: run.runId, caseId: selected.caseId })}
                    >
                      <span className="rh-mark">{cancelled ? tc('status', '中止') : status === 'passed' ? '○' : '×'}</span>
                      <span>{fmtRunId(run.runId)}</span>
                      {run.by && <span className="rh-meta">{run.by}</span>}
                      {run.trigger === 'cli' && <span className="rh-meta">{t('コマンドライン')}</span>}
                      {run.trigger === 'schedule' && <span className="rh-meta">{t('時刻のきっかけ')}</span>}
                      {run.branch && (
                        <span className="rh-meta">
                          {run.branch}
                          {run.dirty ? '*' : ''}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {aiFixBusy && (
                <p className="defhint">{t('AI が直しています…')}</p>
              )}

              {failedInShared && (
                <div className="shared-fail">
                  {t('共有部分「{title}」で失敗しています。', { title: failedInShared.sourceTitle ?? '' })}{' '}
                  {t('この部分はほかのテストにも共有されているため、同じ経路を通るテストはすべて影響を受けます。')}
                </div>
              )}

              <div className="viewer">
                {videoUrl ? (
                  <ResultPlayer
                    src={videoUrl}
                    videoRef={videoRef}
                    startMs={result.videoStartMs ?? 0}
                    frame={result.videoFrame}
                    marks={playerMarks}
                    activeIndex={activeStep}
                    onMark={(idx) => {
                      const rec = playerMarks.find((m) => m.index === idx);
                      if (rec) void seekTo(rec);
                    }}
                    onTime={(ms) => {
                      // いま映っている手 = 始まりが再生の位置より前で、いちばん後の手（手へ送った位置は小数で 1ms ほど手前になるので幅を持たせる）
                      let cur: number | null = null;
                      for (const m of playerMarks) if (m.tStartMs <= ms + 20) cur = m.index;
                      setActiveStep((prev) => (prev === cur ? prev : cur));
                    }}
                  />
                ) : (
                  <div className="novideo">{t('録画がありません')}</div>
                )}
                {!videoUrl && shot && (
                  <ZoomableImage className="shot" src={shot} alt={t('このステップ時点の画面')} zoomed={shotZoomed} onZoom={setShotZoomed} />
                )}
              </div>

              <Storyboard
                detailId={result.caseId}
                steps={result.steps
                  .filter((r) => !r.phase && !r.by)
                  .map((r) => ({
                    step: { action: r.action, describe: r.describe },
                    sourceNode: r.sourceNode ?? result.caseId,
                    sourceTitle: r.sourceTitle ?? result.title,
                  }))}
                finallySteps={result.steps
                  .filter((r) => Boolean(r.phase) && !r.by)
                  .map((r) => ({
                    step: { action: r.action, describe: r.describe },
                    sourceNode: r.sourceNode ?? result.caseId,
                    sourceTitle: r.sourceTitle ?? result.title,
                  }))}
                isTest
                accountLabelText=""
                accountSaved
                shots={resultShots}
                recs={result.steps}
                onEditStep={(sourceNode, idx) => void openStepEditor(sourceNode, idx, result.caseId)}
                onOpenFile={(rel) => {
                  if (selected) void openDownload(selected.runId, selected.caseId, rel);
                }}
                onFrameClick={(idx) => {
                  const rec = result.steps.find((r) => r.index === idx && !r.by);
                  if (rec) void seekTo(rec);
                }}
                activeIndex={activeStep}
                screenForSource={(sourceNode) => resultScreen(result, sourceNode)}
              />
            </section>
          ) : showingGit && gitView ? (
            <GitDiffView
              view={gitView}
              tick={git.tick}
              busy={busy}
              testOf={gitTestOf}
              onRunTest={(id) => void start('test', id)}
              onOpenTest={(id) => showTests(id)}
              onBack={() => setGitView(null)}
              onChanged={() => void git.reload()}
            />
          ) : showingApp ? (
            <AppWindowPanel
              key={project.path}
              name={project.name}
              catchUp={git.catchUp}
              onCaughtUp={() => {
                void git.reload();
                void git.reloadCatchUp();
              }}
            />
          ) : showingTests ? (
            <>
            <TestsPanel
              busy={busy}
              initial={testsInitial}
              stateOf={stateOf}
              searchRef={listSearchRef}
              findShortcut={formatShortcut('find', OS)}
              onRun={(id) => void start('test', id)}
              onRunTags={(tags) => void start('tag', tags)}
              onChanged={() => void window.echo.testsList().then(setGraphTests)}
              onResult={(runId, id) => {
                setSelected({ runId, caseId: id });
              }}
              onOpenFile={(runId, id, rel) => void openDownload(runId, id, rel)}
              onOpenFailed={openFailedAt}
              onError={(m) => setUiError(m)}
              createButton={<CreateTestButton busy={busy} onRecord={() => void startRecording()} onAi={openAiCreate} onTask={() => setTaskForm(true)} />}
              taskForm={taskForm}
              onTaskFormClose={() => setTaskForm(false)}
            />
            </>
          ) : (
            <MapPanel
              accounts={accounts}
              initialAccount={defaultPick()}
              progress={mapHere}
              busy={busy}
              latestOf={(id) => {
                const l = latestOf.get(id);
                return l && !l.cancelled ? { status: l.status, runId: l.runId } : undefined;
              }}
              onRun={(id) => void start('one', id)}
              onResult={(runId, id) => setSelected({ runId, caseId: id })}
              onDismissError={() => setUiError(null)}
              onDismissNotice={() => {
                setLoginNotice(null);
                setMapNotice(null);
              }}
              onError={(m) => setUiError(stripIpcError(m))}
              routes={mapRoutes}
              onPick={(ps) => {
                setMapPicks(ps);
                const keys = new Set(ps.map(pickKey));
                setMapPickOff((off) => new Set([...off].filter((k) => keys.has(k))));
              }}
              now={bState?.open && project.baseUrl ? pathnameWithin(bState.url, project.baseUrl) : null}
              seen={seenToday}
              onOpenInBrowser={(s, account) => {
                if (!project.baseUrl) return;
                let url: string;
                try {
                  url = new URL(s.path, project.baseUrl).toString();
                } catch {
                  return;
                }
                switchMode('browser');
                window.echo
                  .browserOpen({ account, url })
                  .then(setBState)
                  .catch((e) => setUiError(stripIpcError(e instanceof Error ? e.message : String(e))));
              }}
            />
          )}
          {liveLog.length > 0 && showingTests && (
            <div className="lastlog">
              <h2>{running ? t('実行ログ') : t('直近の実行ログ')}</h2>
              <pre>{liveLog.join('\n')}</pre>
            </div>
          )}
        </main>
        {showingBrowser && <NoticeLayer overPage={pageVisible && Boolean(bState?.open)} onHost={setNoticeHost} />}
        <EchoPet
          overPage={overPage}
          open={petOpen}
          onToggle={(o) => (o ? showChat() : setPetOpen(false))}
          mood={petMood}
          face={<Pet mood={PET_FACE[petMood]} />}
          front={frontWindow === 'chat'}
          onFront={() => bringFront('chat')}
          beside={(chat) => (
            <ToolWindow open={toolsShown} overPage={overPage} front={frontWindow === 'tools'} onFront={() => bringFront('tools')} onClose={() => setSideOpen(false)} avoid={chat}>
              {renderTools()}
            </ToolWindow>
          )}
        >
          {renderChat()}
        </EchoPet>
        </div>
      </div>
      </>
      )}

      {/* 実況の小窓。実行中パネルを離れて他の画面を見ていても、隅で進み具合が分かる */}
      {/* 実行中は一覧の行に状態が出るので、本文は一覧のまま。実況は常にこの小窓（⤢ で拡大） */}
      {/* echo を最小化している間は、同じ小窓を echo の外（他のアプリより手前）に出す。対応待ちの入力は echo に戻ってから */}
      <PipLayer host={pipHost} overPage={pageVisible && showingBrowser && Boolean(bState?.open)} away={pipWin !== null}>
        {pipView}
      </PipLayer>
      {pipOut && (
        <PopoutWindow
          title={pipHeadText}
          width={340}
          name="echo-pip"
          boundsKey="echo.pipPopout"
          place="main"
          node={pipHost}
          onClose={() => setPipOutClosed(true)}
          onWindow={setPipWin}
        />
      )}

      {downloadView && (
        <DownloadViewer
          view={downloadView.view}
          loadError={downloadView.error}
          onReveal={() => {
            const at = downloadView.at;
            void ('area' in at ? window.echo.filesReveal(at.area, at.rel) : window.echo.revealResultFile(at.runId, at.caseId, at.rel));
          }}
          onClose={() => setDownloadView(null)}
        />
      )}
      {editing && (
        <div className="modal-back" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>
              {t('ステップを編集')}
              <span className="cid defid">
                {ACTION_LABEL[editAction]?.label ?? ''} / {editAction}
              </span>
            </h3>
            <label className="modal-label">
              {t('説明')}
              <input
                value={editVals.describe ?? ''}
                onChange={(e) => setEditVals((v) => ({ ...v, describe: e.target.value }))}
              />
            </label>
            {editAction === 'goto' && (
              <label className="modal-label">
                {t('パス')}
                <input
                  value={editVals.path ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, path: e.target.value }))}
                  placeholder="/login"
                />
              </label>
            )}
            {TARGETED.includes(editAction) && (
              <>
                <div className="edit-2col">
                  <label className="modal-label">
                    role
                    <select
                      value={editVals.role ?? ''}
                      onChange={(e) => setEditVals((v) => ({ ...v, role: e.target.value }))}
                    >
                      <option value="">{t('（なし）')}</option>
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="modal-label">
                    name
                    <input
                      value={editVals.name ?? ''}
                      onChange={(e) => setEditVals((v) => ({ ...v, name: e.target.value }))}
                    />
                  </label>
                </div>
                <label className="modal-label">
                  selector
                  <input
                    value={editVals.selector ?? ''}
                    onChange={(e) => setEditVals((v) => ({ ...v, selector: e.target.value }))}
                  />
                </label>
                <label className="modal-label">
                  text
                  <input
                    value={editVals.text ?? ''}
                    onChange={(e) => setEditVals((v) => ({ ...v, text: e.target.value }))}
                  />
                </label>
              </>
            )}
            {editAction === 'drag' && (
              <>
                <div className="edit-2col">
                  <label className="modal-label">
                    {t('落とす先の role')}
                    <select
                      value={editVals.toRole ?? ''}
                      onChange={(e) => setEditVals((v) => ({ ...v, toRole: e.target.value }))}
                    >
                      <option value="">{t('（なし）')}</option>
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="modal-label">
                    {t('落とす先の name')}
                    <input
                      value={editVals.toName ?? ''}
                      onChange={(e) => setEditVals((v) => ({ ...v, toName: e.target.value }))}
                    />
                  </label>
                </div>
                <label className="modal-label">
                  {t('落とす先の selector')}
                  <input
                    value={editVals.toSelector ?? ''}
                    onChange={(e) => setEditVals((v) => ({ ...v, toSelector: e.target.value }))}
                  />
                </label>
                <label className="modal-label">
                  {t('落とす先の text')}
                  <input
                    value={editVals.toText ?? ''}
                    onChange={(e) => setEditVals((v) => ({ ...v, toText: e.target.value }))}
                  />
                </label>
                <label className="modal-label">
                  {t('落とす位置')}
                  <select value={editVals.edge ?? ''} onChange={(e) => setEditVals((v) => ({ ...v, edge: e.target.value }))}>
                    <option value="">{t('中央')}</option>
                    {Object.entries(EDGE_LABEL).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {editAction === 'fill' && (
              <label className="modal-label">
                {t('入力する値')}
                <input
                  value={editVals.value ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, value: e.target.value }))}
                />
              </label>
            )}
            {editAction === 'select' && (
              <label className="modal-label">
                {t('選択肢')}
                <input
                  value={editVals.value ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, value: e.target.value }))}
                />
              </label>
            )}
            {editAction === 'press' && (
              <label className="modal-label">
                {t('キー')}
                <input
                  value={editVals.key ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, key: e.target.value }))}
                  placeholder="Enter"
                />
              </label>
            )}
            {editAction === 'upload' && (
              <label className="modal-label">
                {t('ファイル')}
                <input
                  value={editVals.file ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, file: e.target.value }))}
                  placeholder="sample.csv"
                />
                <span className="hintline">
                  <button className="link" onClick={() => void window.echo.revealFiles()}>
                    {t('files/ フォルダを開く')}
                  </button>
                </span>
              </label>
            )}
            {(editAction === 'expectText' || editAction === 'expectUrl') && (
              <label className="modal-label">
                {editAction === 'expectUrl' ? t('URL に含まれるべき文字列') : t('含まれるべき文字列')}
                <input
                  value={editVals.contains ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, contains: e.target.value }))}
                />
              </label>
            )}
            {editAction === 'expectValue' && (
              <div className="edit-2col">
                <label className="modal-label">
                  {t('比べ方')}
                  <select value={editVals.mode ?? 'contains'} onChange={(e) => setEditVals((v) => ({ ...v, mode: e.target.value }))}>
                    <option value="value">{t('完全一致')}</option>
                    <option value="contains">{t('含む')}</option>
                  </select>
                </label>
                <label className="modal-label">
                  {t('値')}
                  <input value={editVals.exact ?? ''} onChange={(e) => setEditVals((v) => ({ ...v, exact: e.target.value }))} />
                </label>
              </div>
            )}
            {editAction === 'expectAttribute' && (
              <>
                <label className="modal-label">
                  {t('属性')}
                  <input value={editVals.attribute ?? ''} onChange={(e) => setEditVals((v) => ({ ...v, attribute: e.target.value }))} placeholder="aria-pressed" />
                </label>
                <div className="edit-2col">
                  <label className="modal-label">
                    {t('比べ方')}
                    <select value={editVals.mode ?? 'exists'} onChange={(e) => setEditVals((v) => ({ ...v, mode: e.target.value }))}>
                      <option value="value">{t('値が一致')}</option>
                      <option value="exists">{t('あるだけ')}</option>
                    </select>
                  </label>
                  <label className="modal-label">
                    {t('値')}
                    <input disabled={editVals.mode === 'exists' || editVals.mode === undefined} value={editVals.exact ?? ''} onChange={(e) => setEditVals((v) => ({ ...v, exact: e.target.value }))} placeholder="true" />
                  </label>
                </div>
              </>
            )}
            {editAction === 'expectCount' && (
              <div className="edit-2col">
                {(['count', 'min', 'max'] as const).map((k) => (
                  <label key={k} className="modal-label">
                    {k === 'count' ? t('ちょうど') : k === 'min' ? t('以上') : t('以下')}
                    <input type="number" min={0} value={editVals[k] ?? ''} onChange={(e) => setEditVals((v) => ({ ...v, [k]: e.target.value }))} />
                  </label>
                ))}
              </div>
            )}
            {editAction === 'expectDownload' && (
              <>
                <label className="modal-label">
                  {t('中身に含まれる文字列')}
                  <input
                    value={editVals.contains ?? ''}
                    onChange={(e) => setEditVals((v) => ({ ...v, contains: e.target.value }))}
                    placeholder={t('渋谷店,1200')}
                  />
                </label>
                <label className="modal-label">
                  {t('中身に含まれてはいけない文字列')}
                  <input
                    value={editVals.notContains ?? ''}
                    onChange={(e) => setEditVals((v) => ({ ...v, notContains: e.target.value }))}
                    placeholder={t('新宿店,900')}
                  />
                </label>
                <label className="modal-label">
                  {t('ファイル名に含まれる文字列')}
                  <input
                    value={editVals.fileName ?? ''}
                    onChange={(e) => setEditVals((v) => ({ ...v, fileName: e.target.value }))}
                    placeholder=".csv"
                  />
                </label>
              </>
            )}
            {editAction !== 'awaitUser' && (
              <label className="modal-label">
                {t('待ち上限（秒）')}
                <input
                  value={editVals.timeoutSec ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, timeoutSec: e.target.value }))}
                  placeholder={t('既定')}
                  inputMode="numeric"
                />
              </label>
            )}
            {editAction === 'awaitUser' && (
              <label className="modal-label">
                {t('利用者への指示文')}
                <input
                  value={editVals.message ?? ''}
                  onChange={(e) => setEditVals((v) => ({ ...v, message: e.target.value }))}
                />
              </label>
            )}
            {editErr && <div className="uierror">{editErr}</div>}
            <div className="modal-btns">
              {confirmStepDelete ? (
                <button className="danger btn-left" onClick={() => void saveStepEdit({ remove: true })}>
                  {t('本当に削除する')}
                </button>
              ) : (
                <button className="btn-left" onClick={() => setConfirmStepDelete(true)}>
                  {t('このステップを削除…')}
                </button>
              )}
              {editing.rerunId && (
                <button className="primary" disabled={editAction === 'expectDownload' && Boolean(editVals.notContains?.trim()) && !editVals.contains?.trim()} onClick={() => void saveStepEdit({ rerun: true })}>
                  {t('保存して再実行')}
                </button>
              )}
              <button
                className={editing.rerunId ? '' : 'primary'}
                onClick={() => void saveStepEdit({})}
              >
                {t('保存')}
              </button>
              <button onClick={() => setEditing(null)}>{t('キャンセル')}</button>
            </div>
          </div>
        </div>
      )}

      {aiFixOpen && (
        <div className="modal-back" onClick={() => setAiFixOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{t('✨ AIにテストを直させる')}</h3>
            <label className="modal-label">
              {t('直してほしいこと（任意）')}
              <textarea
                autoFocus
                rows={3}
                value={aiFixNote}
                onChange={(e) => setAiFixNote(e.target.value)}
                placeholder={t('例: 分析が終わる前にダウンロードを押していそう。結果が出るまで待ってから押すようにして')}
              />
            </label>
            <div className="modal-btns">
              <button className="primary" onClick={() => void runAiFix(aiFixNote)}>
                {t('修正案を出させる')}
              </button>
              <button onClick={() => setAiFixOpen(false)}>{t('キャンセル')}</button>
            </div>
          </div>
        </div>
      )}

      {aiFixProp && (
        <div className="modal-back">
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <h3>
              {t('✨ AIの修正案')} <span className="cid defid">{aiFixProp.nodeTitle}</span>
            </h3>
            <p className="modal-hint">{aiFixProp.reason}</p>
            <div className="fix-diff">
              <div className="fix-col">
                <h4>{t('いま（失敗している・{n} ステップ）', { n: aiFixProp.oldSteps.length })}</h4>
                <ol className="fix-steps">
                  {aiFixProp.oldSteps.map((s, i) => (
                    <li key={i}>
                      <span className={`kchip ${ACTION_LABEL[s.action]?.kind ?? 'op'}`}>
                        {ACTION_LABEL[s.action]?.label ?? s.action}
                      </span>
                      <span className="d">{s.describe}</span>
                      <span className="dtarget">
                        {targetOf(s)} {extraOf(s)}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
              <div className="fix-col fix-new">
                <h4>{t('修正案（{n} ステップ・通し再生で通った）', { n: aiFixProp.steps.length })}</h4>
                <ol className="fix-steps">
                  {aiFixProp.steps.map((s, i) => (
                    <li key={i}>
                      <span className={`kchip ${ACTION_LABEL[s.action]?.kind ?? 'op'}`}>
                        {ACTION_LABEL[s.action]?.label ?? s.action}
                      </span>
                      <span className="d">{s.describe}</span>
                      <span className="dtarget">
                        {targetOf(s)} {extraOf(s)}
                      </span>
                    </li>
                  ))}
                </ol>
                {aiFixProp.finallySteps && aiFixProp.finallySteps.length > 0 && (
                  <>
                    <h4>{t('必ず実行（後始末・{n} ステップ）', { n: aiFixProp.finallySteps.length })}</h4>
                    <ol className="fix-steps">
                      {aiFixProp.finallySteps.map((s, i) => (
                        <li key={i}>
                          <span className={`kchip ${ACTION_LABEL[s.action]?.kind ?? 'op'}`}>
                            {ACTION_LABEL[s.action]?.label ?? s.action}
                          </span>
                          <span className="d">{s.describe}</span>
                          <span className="dtarget">
                            {targetOf(s)} {extraOf(s)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </>
                )}
              </div>
            </div>
            <div className="modal-btns">
              <button className="primary" onClick={() => void applyAiFix(true)}>
                {t('適用して再実行')}
              </button>
              <button onClick={() => void applyAiFix(false)}>{t('適用のみ')}</button>
              <button onClick={() => setAiFixProp(null)}>{t('破棄')}</button>
            </div>
          </div>
        </div>
      )}


      {settingsOpen && (
        <div className="modal-back" onClick={() => setSettingsOpen(false)}>
          <div className="settings-win" onClick={(e) => e.stopPropagation()}>
            <nav className="settings-nav">
              <div className="settings-search">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-4-4" />
                </svg>
                <input
                  ref={settingsSearchRef}
                  value={settingsQuery}
                  placeholder={t('設定を探す')}
                  spellCheck={false}
                  onChange={(e) => setSettingsQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && settingsHits.hits[0]) gotoSetting(settingsHits.hits[0].item);
                    if (e.key === 'Escape') {
                      if (settingsQuery) setSettingsQuery('');
                      else setSettingsOpen(false);
                    }
                  }}
                />
                {settingsQuery && (
                  <button className="settings-search-x" title={t('消す')} onClick={() => setSettingsQuery('')}>
                    ✕
                  </button>
                )}
              </div>
              {settingsQuery.trim() !== '' && (
                <div className="settings-hits">
                  {settingsHits.hits.length === 0 && <div className="empty">{t('該当する項目がありません')}</div>}
                  {settingsHits.hits.slice(0, 8).map((h) => (
                    <button key={h.item.id} className="settings-hit" onClick={() => gotoSetting(h.item)}>
                      <span className="settings-hit-t">
                        <Highlight text={h.item.title} query={settingsQuery} />
                      </span>
                      <span className="settings-hit-s">{tabLabel(h.item.tab)}</span>
                    </button>
                  ))}
                </div>
              )}
              {SETTINGS_SECTIONS.map((section) => (
                <Fragment key={section}>
                  <h2>{SECTION_LABEL[section]}</h2>
                  {/* どのテスト先の設定かを状態として出す（左の欄から来ても、別のテスト先を直さないように） */}
                  {section === 'project' && project && (
                    <div className="settings-nav-target" title={project.name}>
                      {project.name}
                    </div>
                  )}
                  {SETTINGS_TABS.filter((t) => t.section === section).map((t) => {
                    const n = settingsHits.countByTab[t.key];
                    const off = settingsQuery.trim() !== '' && !n;
                    return (
                      <button
                        key={t.key}
                        className={`settings-nav-item ${settingsTab === t.key ? 'on' : ''} ${off ? 'off' : ''}`}
                        aria-current={settingsTab === t.key ? 'page' : undefined}
                        onClick={() => setSettingsTab(t.key)}
                      >
                        {t.label}
                        {n ? <span className="settings-hitn">{n}</span> : null}
                      </button>
                    );
                  })}
                </Fragment>
              ))}
            </nav>
            <div className="settings-main">
              <header className="settings-head">
                <h2>{tabLabel(settingsTab)}</h2>
                <button className="drawer-close settings-close" title={t('閉じる (Esc)')} onClick={() => setSettingsOpen(false)}>
                  ✕
                </button>
              </header>
              <div className="settings-body" key={settingsTab}>
              <div className="settings-page">
              {settingsTab === 'service' && (<>
                <section>
                  <h3 className="set-h">{t('基本')}</h3>
                  <div className="set-rows">
                    <div {...flashProps('service.name', 'set-row')}>
                      <span className="set-k">{t('名前')}</span>
                      <input
                        className="set-input"
                        value={projectNameDraft ?? config?.name ?? ''}
                        onChange={(e) => setProjectNameDraft(e.target.value)}
                        spellCheck={false}
                      />
                    </div>
                    {projectNameDraft !== null && projectNameDraft !== config?.name && (
                      <div className="set-row">
                        <span className="set-k" />
                        <span className="s-btns">
                          <button
                            className="primary"
                            disabled={!projectNameDraft.trim()}
                            onClick={() =>
                              void (async () => {
                                try {
                                  await window.echo.setConfig({ ...config, name: projectNameDraft.trim() });
                                  setProjectNameDraft(null);
                                  await loadSettingsPanel();
                                  // ヘッダーと最近のプロジェクトの名前も読み直す
                                  await refresh();
                                  setUiError(null);
                                } catch (e) {
                                  setUiError(e instanceof Error ? e.message : String(e));
                                }
                              })()
                            }
                          >
                            {t('保存')}
                          </button>
                          <button onClick={() => setProjectNameDraft(null)}>{t('取消')}</button>
                        </span>
                      </div>
                    )}
                    {currentTarget && (
                      <TargetLookEditor
                        key={currentTarget.path}
                        target={currentTarget}
                        rowProps={flashProps('service.icon', 'set-row')}
                        onSave={async (look) => setSessionTree(await window.echo.setTargetLook(look))}
                        onReload={() => window.echo.reloadTargetIcon()}
                      />
                    )}
                    {/* URL だけで始めたテスト先にだけ。紐付けたら消える（#1570 #1600） */}
                    {canAttachRepo && (
                      <div {...flashProps('service.repo', 'set-row')}>
                        <span className="set-k">{t('リポジトリ')}</span>
                        <span className="s-btns">
                          <button
                            disabled={busy}
                            onClick={() => {
                              setSettingsOpen(false);
                              setAdding('attach');
                            }}
                          >
                            {t('紐付ける…')}
                          </button>
                        </span>
                      </div>
                    )}
                    {git.status && (
                      <div {...flashProps('service.trackBranch', 'set-row')}>
                        <span className="set-k">{t('追うブランチ')}</span>
                        <input
                          className="set-input"
                          aria-label={t('追うブランチ')}
                          value={trackBranchDraft ?? config?.trackBranch ?? ''}
                          placeholder={git.catchUp?.against === 'default' && git.catchUp.target ? git.catchUp.target.slice(git.catchUp.target.indexOf('/') + 1) : ''}
                          onChange={(e) => setTrackBranchDraft(e.target.value)}
                          spellCheck={false}
                        />
                      </div>
                    )}
                    {trackBranchDraft !== null && trackBranchDraft.trim() !== (config?.trackBranch ?? '') && (
                      <div className="set-row">
                        <span className="set-k" />
                        <span className="s-btns">
                          <button
                            className="primary"
                            onClick={() =>
                              void (async () => {
                                try {
                                  const { trackBranch: _old, ...rest } = config ?? ({} as ProjectConfigView);
                                  const next = trackBranchDraft.trim();
                                  await window.echo.setConfig(next ? { ...rest, trackBranch: next } : rest);
                                  setTrackBranchDraft(null);
                                  await loadSettingsPanel();
                                  await git.reloadCatchUp();
                                  setUiError(null);
                                } catch (e) {
                                  setUiError(e instanceof Error ? e.message : String(e));
                                }
                              })()
                            }
                          >
                            {t('保存')}
                          </button>
                          <button onClick={() => setTrackBranchDraft(null)}>{t('取消')}</button>
                        </span>
                      </div>
                    )}
                    {!project?.appTarget && (
                      <div {...flashProps('service.map', 'set-row')}>
                        <span className="set-k">{t('遷移図')}</span>
                        <span className="s-btns">
                          <button
                            data-open-map
                            disabled={!project}
                            onClick={() => {
                              setSettingsOpen(false);
                              switchMode('map');
                            }}
                          >
                            {t('遷移図を開く')}
                          </button>
                        </span>
                      </div>
                    )}
                  </div>
                </section>
                <section>
                  <h3 className="set-h">{t('アクセス先')}</h3>
                  <div className="set-rows">
                    {!project?.appTarget && (<>
                    <div {...flashProps('service.url', 'set-row')}>
                      <span className="set-k">URL</span>
                      <input
                        className="set-input"
                        value={urlDraft ?? config?.baseUrl ?? ''}
                        onChange={(e) => {
                          setUrlDraft(tidyUrlInput(e.target.value));
                          setUrlOriginChecked(false);
                        }}
                        spellCheck={false}
                      />
                    </div>
                    {urlDraft !== null && urlDraft !== config?.baseUrl && urlDraftConfirmed === false && (
                      <div className="set-row">
                        <span className="set-k" />
                        <OriginCheck url={urlDraft ?? ''} checked={urlOriginChecked} onChange={setUrlOriginChecked} />
                      </div>
                    )}
                    {urlDraft !== null && urlDraft !== config?.baseUrl && (
                      <div className="set-row">
                        <span className="set-k" />
                        <span className="s-btns">
                          <button
                            className="primary"
                            disabled={urlDraftConfirmed === null || (urlDraftConfirmed === false && !urlOriginChecked)}
                            onClick={() =>
                              void (async () => {
                                try {
                                  if (urlOriginChecked) await window.echo.confirmOrigin(urlDraft);
                                  await window.echo.setConfig({ ...config, baseUrl: urlDraft });
                                  setUrlOriginChecked(false);
                                  setOriginBump((b) => b + 1);
                                  setUrlDraft(null);
                                  await loadSettingsPanel();
                                  setUiError(null);
                                } catch (e) {
                                  setUiError(e instanceof Error ? e.message : String(e));
                                }
                              })()
                            }
                          >
                            {t('保存')}
                          </button>
                          <button onClick={() => setUrlDraft(null)}>{t('取消')}</button>
                        </span>
                      </div>
                    )}
                    <div className="set-row">
                      <span className="set-k">{t('このブランチだけの URL')}</span>
                      <input
                        className="set-input"
                        value={localUrlDraft ?? config?.localBaseUrl ?? ''}
                        onChange={(e) => {
                          setLocalUrlDraft(tidyUrlInput(e.target.value));
                          setLocalOriginChecked(false);
                        }}
                        spellCheck={false}
                      />
                    </div>
                    {localUrlDraft !== null && localUrlDraft !== (config?.localBaseUrl ?? '') && localDraftConfirmed === false && (
                      <div className="set-row">
                        <span className="set-k" />
                        <OriginCheck url={localUrlDraft ?? ''} checked={localOriginChecked} onChange={setLocalOriginChecked} />
                      </div>
                    )}
                    {((localUrlDraft !== null && localUrlDraft !== (config?.localBaseUrl ?? '')) || config?.localBaseUrl) && (
                      <div className="set-row">
                        <span className="set-k" />
                        <span className="s-btns">
                          {localUrlDraft !== null && localUrlDraft !== (config?.localBaseUrl ?? '') && (
                            <>
                              <button
                                className="primary"
                                disabled={
                                  !/^https?:\/\/.+/.test(localUrlDraft.trim()) ||
                                  localDraftConfirmed === null ||
                                  (localDraftConfirmed === false && !localOriginChecked)
                                }
                                onClick={() =>
                                  void (async () => {
                                    try {
                                      if (localOriginChecked) await window.echo.confirmOrigin(localUrlDraft.trim());
                                      await window.echo.setLocalUrl(localUrlDraft.trim());
                                      setLocalOriginChecked(false);
                                      setOriginBump((b) => b + 1);
                                      setLocalUrlDraft(null);
                                      await loadSettingsPanel();
                                      await refresh();
                                      setUiError(null);
                                    } catch (e) {
                                      setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
                                    }
                                  })()
                                }
                              >
                                {t('保存')}
                              </button>
                              <button onClick={() => setLocalUrlDraft(null)}>{t('取消')}</button>
                            </>
                          )}
                          {config?.localBaseUrl && (
                            <button
                              onClick={() =>
                                void (async () => {
                                  try {
                                    await window.echo.setLocalUrl(null);
                                    setLocalUrlDraft(null);
                                    await loadSettingsPanel();
                                    await refresh();
                                  } catch (e) {
                                    setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
                                  }
                                })()
                              }
                            >
                              {t('上書きをやめる')}
                            </button>
                          )}
                        </span>
                      </div>
                    )}
                    </>)}
                    <NetSelectRow
                      value={config?.net}
                      disabled={!config || busy}
                      flash={flashProps}
                      onImport={(name) => {
                        setNetImportName(name);
                        setSettingsTab('vpn');
                      }}
                      onChange={(net) => void setProjectNet(net)}
                    />
                  </div>
                </section>
                <section>
                  <h3 className="set-h">{t('実行')}</h3>
                  <div className="set-rows">
                    {!project?.appTarget && (
                    <div {...flashProps('service.device', 'set-row')}>
                      <span className="set-k">{t('端末')}</span>
                      <span className="set-devices">
                        {DEVICE_IDS.map((d) => {
                          const on = config?.devices.includes(d) ?? false;
                          return (
                            <label key={d} className="set-check">
                              <input
                                type="checkbox"
                                checked={on}
                                // 最後の 1 つは外せない（どの端末でも走らないテストになる）
                                disabled={!config || busy || (on && config.devices.length === 1)}
                                onChange={() =>
                                  void (async () => {
                                    if (!config) return;
                                    try {
                                      // 並びは一覧の順（先頭が主の端末。ログイン・探検はこれで開く）
                                      const devices = DEVICE_IDS.filter((x) => (x === d ? !on : config.devices.includes(x)));
                                      await window.echo.setConfig({ ...config, devices });
                                      await loadSettingsPanel();
                                      setUiError(null);
                                    } catch (err) {
                                      setUiError(err instanceof Error ? err.message : String(err));
                                    }
                                  })()
                                }
                              />
                              {deviceLabel(d)}
                            </label>
                          );
                        })}
                      </span>
                    </div>
                    )}
                    <div {...flashProps('service.trackers', 'set-row')}>
                      <span className="set-k">{t('計測・広告の送信')}</span>
                      <span className="set-devices">
                        {(
                          [
                            [undefined, t('ユーザー設定に従う')],
                            ['block', tc('trackers', '止める')],
                            ['mark', t('GA に印を付けて送る')],
                            ['send', t('送る')],
                          ] as const
                        ).map(([mode, label]) => (
                          <label key={mode ?? 'user'} className="set-check">
                            <input
                              type="radio"
                              name="project-trackers"
                              checked={config?.trackers?.mode === mode}
                              disabled={!config || busy}
                              onChange={() =>
                                void (async () => {
                                  if (!config) return;
                                  try {
                                    // mode を書かない = ユーザー設定に従う
                                    const trackers = { hosts: config.trackers?.hosts ?? [], ...(mode ? { mode } : {}) };
                                    await window.echo.setConfig({ ...config, trackers });
                                    await loadSettingsPanel();
                                    setUiError(null);
                                  } catch (err) {
                                    setUiError(err instanceof Error ? err.message : String(err));
                                  }
                                })()
                              }
                            />
                            {label}
                          </label>
                        ))}
                      </span>
                    </div>
                    <div {...flashProps('service.env', 'set-row')}>
                      <span className="set-k">{t('実行環境')}</span>
                      <span className="set-v">
                        {config
                          ? (() => {
                              const main = config.devices[0];
                              const vp = isDeviceName(main) ? DEVICES[main].viewport : config.viewport;
                              return `${config.browser} · ${vp.width}×${vp.height} · ${t('ステップ上限 {n}秒', { n: Math.round(config.stepTimeoutMs / 1000) })}`;
                            })()
                          : '…'}
                      </span>
                    </div>
                  </div>
                </section>
              </>)}

              {settingsTab === 'refs' && (
                <section>
                  <ul {...flashProps('refs.list', 'refs')}>
                    {refs.map((r) => (
                      <li key={r.id} className={`ref ${r.available ? '' : 'off'}`}>
                        <div className="acc-top">
                          <span className="acc-label">
                            {r.available ? '✓' : '✗'} {r.id}
                          </span>
                          <span className="pill">{r.implicit ? t('自動') : REF_SERVICE_LABEL[r.service]}</span>
                          {!r.available && !r.url && !r.blocked && <span className="pill failed">{t('見つからない')}</span>}
                          {r.blocked === 'needs-allow' && <span className="pill">{t('リポジトリの外')}</span>}
                          {(r.blocked === 'too-broad' || r.blocked === 'secret') && <span className="pill failed">{t('読めない場所')}</span>}
                          {!r.available && r.url && r.resolved && <span className="pill">{t('未取得')}</span>}
                          <span className="ref-actions">
                            {r.url && r.resolved && (
                              <button
                                className="link"
                                disabled={busy || syncingRefs.has(r.id)}
                                title={t('clone / pull で最新にする（認証はこの PC の git 設定を使う）')}
                                onClick={() => void syncRef(r.id)}
                              >
                                {syncingRefs.has(r.id) ? t('取得中…') : r.available ? t('更新') : t('取得')}
                              </button>
                            )}
                            {r.blocked === 'needs-allow' && (
                              <button className="link" disabled={busy} onClick={() => void allowRef(r.id)}>
                                {t('許可')}
                              </button>
                            )}
                            {(r.available || (r.url && !r.resolved)) && (
                              <button
                                className="link"
                                title={r.resolved ? t('Finder で開く') : t('ブラウザで開く')}
                                onClick={() => void openRef(r.id)}
                              >
                                {t('開く')}
                              </button>
                            )}
                            {!r.implicit && (
                              <button
                                className="link"
                                disabled={busy}
                                onClick={() =>
                                  void saveRefs(
                                    refs
                                      .filter((x) => x.id !== r.id && !x.implicit)
                                      .map(({ id, path, url, kind, note }) => ({ id, path, url, kind, note })),
                                  )
                                }
                              >
                                {t('削除')}
                              </button>
                            )}
                          </span>
                        </div>
                        {r.note && <div className="ref-note">{r.note}</div>}
                        <div className="ref-path" title={r.resolved ?? r.url}>
                          {r.resolved ?? r.url}
                        </div>
                      </li>
                    ))}
                    {refs.length === 0 && !refDraft && (
                      <li className="empty">{t('まだ登録されていません')}</li>
                    )}
                  </ul>
                  <div {...flashProps('refs.add', 'ref-add')}>
                  {refDraft ? (
                    <div className="ref-form">
                      {refDraft.mode === 'local' ? (
                        <div className="ref-path">{refDraft.path}</div>
                      ) : (
                        <input
                          className="set-input"
                          autoFocus
                          value={refDraft.url}
                          onChange={(e) =>
                            setRefDraft({
                              ...refDraft,
                              url: e.target.value,
                              id: suggestIdFromUrl(e.target.value),
                            })
                          }
                          placeholder={
                            refDraft.mode === 'git'
                              ? t('https://github.com/org/repo（GitLab や社内 Git も可）')
                              : refDraft.mode === 'notion'
                                ? t('https://www.notion.so/…（ページの URL）')
                                : refDraft.mode === 'gdrive'
                                  ? t('https://drive.google.com/drive/folders/…（フォルダや Docs の URL）')
                                  : t('https://…（ドキュメントのページ URL）')
                          }
                          spellCheck={false}
                        />
                      )}
                      <input
                        className="set-input"
                        value={refDraft.id}
                        onChange={(e) => setRefDraft({ ...refDraft, id: e.target.value })}
                        placeholder={t('id（英数字と . _ -）')}
                        spellCheck={false}
                      />
                      <input
                        className="set-input"
                        value={refDraft.note}
                        onChange={(e) => setRefDraft({ ...refDraft, note: e.target.value })}
                        placeholder={t('メモ')}
                      />
                      {(refDraft.mode === 'notion' || refDraft.mode === 'gdrive') &&
                        !connections.find((c) => c.service === (refDraft.mode as 'notion' | 'gdrive'))
                          ?.connected && <p className="s-hint">{t('未接続（「接続」タブで認証）')}</p>}
                      <span className="s-btns">
                        <button
                          className="primary"
                          disabled={
                            !refDraft.id ||
                            (refDraft.mode !== 'local' && !/^https?:\/\/.+/.test(refDraft.url.trim()))
                          }
                          onClick={() =>
                            void (async () => {
                              if (refs.some((x) => x.id === refDraft.id)) {
                                setUiError(t('参照 {id} はすでにあります', { id: `"${refDraft.id}"` }));
                                return;
                              }
                              const entry =
                                refDraft.mode === 'local'
                                  ? { id: refDraft.id, path: refDraft.path, note: refDraft.note.trim() || undefined }
                                  : {
                                      id: refDraft.id,
                                      url: refDraft.url.trim(),
                                      kind: (refDraft.mode === 'git' ? 'git' : 'web') as 'git' | 'web',
                                      note: refDraft.note.trim() || undefined,
                                    };
                              await saveRefs([
                                ...refs.filter((x) => !x.implicit).map(({ id, path, url, kind, note }) => ({ id, path, url, kind, note })),
                                entry,
                              ]);
                              // git / Notion / Drive はすぐ取得を始める（未接続ならエラーで案内が出る）
                              const willSync =
                                refDraft.mode === 'git' ||
                                (refDraft.mode !== 'local' &&
                                  refDraft.mode !== 'web' &&
                                  connections.find((c) => c.service === refDraft.mode)?.connected);
                              const newId = refDraft.id;
                              setRefDraft(null);
                              if (willSync) void syncRef(newId);
                            })()
                          }
                        >
                          {t('追加')}
                        </button>
                        <button onClick={() => setRefDraft(null)}>{t('取消')}</button>
                      </span>
                    </div>
                  ) : refMenuOpen ? (
                    <div className="ref-add-menu">
                      <button
                        onClick={() => {
                          setRefMenuOpen(false);
                          void addRefFromDialog();
                        }}
                      >
                        {t('ローカルフォルダ…')}
                      </button>
                      <button
                        onClick={() => {
                          setRefMenuOpen(false);
                          setRefDraft({ mode: 'git', id: '', url: '', note: '' });
                        }}
                      >
                        {t('Git リポジトリ…')}
                      </button>
                      <button
                        onClick={() => {
                          setRefMenuOpen(false);
                          setRefDraft({ mode: 'notion', id: '', url: '', note: '' });
                        }}
                      >
                        {t('Notion ページ…')}
                      </button>
                      <button
                        onClick={() => {
                          setRefMenuOpen(false);
                          setRefDraft({ mode: 'gdrive', id: '', url: '', note: '' });
                        }}
                      >
                        Google Drive…
                      </button>
                      <button
                        onClick={() => {
                          setRefMenuOpen(false);
                          setRefDraft({ mode: 'web', id: '', url: '', note: '' });
                        }}
                      >
                        {t('その他の Web ページ…')}
                      </button>
                      <button className="link" onClick={() => setRefMenuOpen(false)}>
                        {t('キャンセル')}
                      </button>
                    </div>
                  ) : (
                    <button className="link" disabled={busy} onClick={() => setRefMenuOpen(true)}>
                      {t('＋ 追加…')}
                    </button>
                  )}
                  </div>
                </section>
              )}

              {settingsTab === 'materials' && (<>
                <section>
                  <h3 className="set-h">{t('ログイン情報')}</h3>
                  <ul {...flashProps('login.accounts', 'set-list')}>
                    {accounts.map((a) => (
                      <li key={a.id} className="set-row">
                        <span className="set-k" title={a.note}>
                          {a.label}
                        </span>
                        {a.saved ? (
                          <span className="pill passed" title={a.savedAt}>
                            {t('ログイン済み')}
                          </span>
                        ) : (
                          <span className="pill">{t('未ログイン')}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                  <button
                    className="link"
                    onClick={() => {
                      setSettingsOpen(false);
                      showPanel('accounts');
                    }}
                  >
                    {t('アカウントの管理へ →')}
                  </button>
                </section>
                <section>
                  <h3 className="set-h">{t('シークレット')}</h3>
                  <ul {...flashProps('secrets.list', 'set-list')}>
                    {(secretsInfo?.secrets ?? []).map((s) => (
                      <li key={s.name} className="set-row">
                        <span className="set-k mono">{s.name}</span>
                        {s.source ? (
                          <span className="pill passed">
                            {s.source === 'keyring' ? t('キーチェーン') : t('環境変数')}
                          </span>
                        ) : (
                          <span className="pill failed">{t('未登録')}</span>
                        )}
                      </li>
                    ))}
                    {secretsInfo && secretsInfo.secrets.length === 0 && (
                      <li className="empty">{t('テストはまだシークレットを使っていません')}</li>
                    )}
                  </ul>
                  <button
                    className="link"
                    onClick={() => {
                      setSettingsOpen(false);
                      setSideTab('files');
                    }}
                  >
                    {t('テストの材料で管理 →')}
                  </button>
                  {secretsInfo && !secretsInfo.keyring && (
                    <p className="s-hint">{t('OS キーチェーンが使えないため、環境変数 GNOSIS_ECHO_SECRET_<名前> を読みます')}</p>
                  )}
                </section>
                <section>
                  <h3 className="set-h">{t('受信口')}</h3>
                  <ul {...flashProps('inboxes.list', 'set-list')}>
                    {(inboxesInfo ?? []).map((b) => (
                      <li key={b.id} className="set-row">
                        <span className="set-k mono">{b.id}</span>
                        <span className="pill">{INBOX_KIND[kindOf(b)]}</span>
                      </li>
                    ))}
                    {inboxesInfo && inboxesInfo.length === 0 && <li className="empty">{t('まだありません')}</li>}
                  </ul>
                  <button
                    className="link"
                    onClick={() => {
                      setSettingsOpen(false);
                      openInboxes();
                    }}
                  >
                    {t('テストの材料で管理 →')}
                  </button>
                </section>
              </>)}

              {settingsTab === 'triggers' && (
                <SchedulePanel
                  rowProps={flashProps}
                  onError={setUiError}
                  onLogin={(accountId) => {
                    // 設定の後ろにページが隠れないよう、閉じてからログインに進む
                    setSettingsOpen(false);
                    void startLogin(accountId);
                  }}
                />
              )}

              {settingsTab === 'targets' && (
                <TargetsPanel
                  tree={sessionTree}
                  onOpen={(path) => {
                    setSettingsOpen(false);
                    void openTarget(path);
                  }}
                  onAdd={() => {
                    setSettingsOpen(false);
                    void startNewProject();
                  }}
                  onTargetMenu={showTargetMenu}
                  onSettings={(path) =>
                    void (async () => {
                      try {
                        if (path !== project?.path) {
                          await window.echo.openProject(path);
                          backToTree();
                          await refresh();
                        }
                        setSettingsQuery('');
                        setSettingsTab('service');
                      } catch (e) {
                        setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
                      }
                    })()
                  }
                  onRemove={(path) =>
                    void (async () => {
                      // ⋯ の「一覧から外す」と同じ。いま開いているテスト先を外したら設定を閉じて共通のブラウザへ
                      try {
                        if (await window.echo.sessionRemoveTarget(path)) {
                          setSettingsOpen(false);
                          backToTree();
                        }
                      } catch (e) {
                        setUiError(stripIpcError(e instanceof Error ? e.message : String(e)));
                      }
                      await refresh();
                    })()
                  }
                  onReorder={reorderTargets}
                />
              )}

              {settingsTab === 'browser' && (<>
                <section>
                  <div className="set-rows">
                    <div {...flashProps('browser.tabIdle', 'set-row')}>
                      <span className="set-k">{t('使っていないタブを閉じる')}</span>
                      <select
                        aria-label={t('使っていないタブを閉じる')}
                        value={String(tabIdleHours)}
                        onChange={(e) =>
                          void (async () => {
                            try {
                              setTabIdleHours(await window.echo.setTabIdleHours(Number(e.target.value)));
                              setUiError(null);
                            } catch (err) {
                              setUiError(err instanceof Error ? err.message : String(err));
                            }
                          })()
                        }
                      >
                        {/* 設定ファイルで選択肢に無い時間にしてあっても、その値を出す */}
                        {[...new Set([1, 4, 12, 24, 168, tabIdleHours].filter((h) => h > 0))].sort((a, b) => a - b).map((h) => (
                          <option key={h} value={String(h)}>
                            {h === 168 ? t('1 週間後') : h % 24 === 0 ? t('{n} 日後', { n: h / 24 }) : t('{n} 時間後', { n: h })}
                          </option>
                        ))}
                        <option value="0">{t('閉じない')}</option>
                      </select>
                    </div>
                    <div {...flashProps('run.trackers', 'set-row')}>
                      <span className="set-k">{t('計測・広告の送信')}</span>
                      <span className="set-devices">
                        {(
                          [
                            ['block', tc('trackers', '止める')],
                            ['mark', t('GA に印を付けて送る')],
                            ['send', t('送る')],
                          ] as const
                        ).map(([mode, label]) => (
                          <label key={mode} className="set-check">
                            <input
                              type="radio"
                              name="user-trackers"
                              checked={userTrackers === mode}
                              onChange={() =>
                                void (async () => {
                                  try {
                                    setUserTrackers(await window.echo.setTrackers(mode));
                                    setUiError(null);
                                  } catch (e) {
                                    setUiError(e instanceof Error ? e.message : String(e));
                                  }
                                })()
                              }
                            />
                            {label}
                          </label>
                        ))}
                      </span>
                    </div>
                  </div>
                </section>
                <CarrySitesPanel flash={flashProps} />
              </>)}

              {settingsTab === 'run' && (<>
                <section>
                  <div className="set-rows">
                    <div {...flashProps('run.concurrency', 'set-row')}>
                      <span className="set-k">
                        {t('同時に走らせるテストの数')} <span className="pill">{t('ベータ')}</span>
                      </span>
                      <span className="conn-form">
                        <input
                          className="set-input set-input-num"
                          type="number"
                          min={1}
                          max={8}
                          step={1}
                          value={concDraft}
                          onChange={(e) => setConcDraft(e.target.value)}
                        />
                        <span className="s-hint">{t('件')}</span>
                        <button
                          disabled={concDraft === concSaved || !(Number(concDraft) >= 1 && Number(concDraft) <= 8)}
                          onClick={() =>
                            void (async () => {
                              try {
                                const v = String(await window.echo.setRunConcurrency(Number(concDraft)));
                                setConcDraft(v);
                                setConcSaved(v);
                                setUiError(null);
                              } catch (e) {
                                setUiError(e instanceof Error ? e.message : String(e));
                              }
                            })()
                          }
                        >
                          {t('保存')}
                        </button>
                      </span>
                    </div>
                    <div {...flashProps('run.browser', 'set-row')}>
                      <span className="set-k">{t('テストを走らせるブラウザ')}</span>
                      <span className="conn-form">
                        {(
                          [
                            ['account', t('アカウントのブラウザ')],
                            ['fresh', t('テストごとに新しいブラウザ')],
                          ] as const
                        ).map(([value, label]) => (
                          <label key={value} className="set-check">
                            <input
                              type="radio"
                              name="test-browser"
                              checked={testBrowser === value}
                              onChange={() =>
                                void (async () => {
                                  try {
                                    setTestBrowser(await window.echo.setTestBrowser(value));
                                    setUiError(null);
                                  } catch (e) {
                                    setUiError(e instanceof Error ? e.message : String(e));
                                  }
                                })()
                              }
                            />
                            {label}
                          </label>
                        ))}
                      </span>
                    </div>
                  </div>
                </section>
                <CiHostPanel flash={flashProps} />
              </>)}

              {settingsTab === 'vpn' && (
                <NetPanel
                  key={netImportName ?? ''}
                  flash={flashProps}
                  initialName={netImportName}
                  target={config ? { name: config.name, net: config.net } : null}
                  onUse={(net) => void setProjectNet(net)}
                />
              )}

              {settingsTab === 'storage' && (
                <section>
                  <div className="set-rows">
                    <div {...flashProps('storage.quota', 'set-row')}>
                      <span className="set-k">{t('実行記録の保存上限')}</span>
                      <span className="conn-form">
                        <input
                          className="set-input set-input-num"
                          type="number"
                          min={0}
                          step={50}
                          value={quotaDraft}
                          onChange={(e) => setQuotaDraft(e.target.value)}
                        />
                        <span className="s-hint">MB</span>
                        <button
                          disabled={
                            !storage ||
                            quotaDraft.trim() === '' ||
                            !Number.isFinite(Number(quotaDraft)) ||
                            Number(quotaDraft) < 0 ||
                            Math.round(Number(quotaDraft)) === storage.quotaMB
                          }
                          onClick={() =>
                            void (async () => {
                              try {
                                const st = (await window.echo.setStorageQuota(Number(quotaDraft))) as StorageView;
                                setStorage(st);
                                setQuotaDraft(String(st.quotaMB));
                                setUiError(null);
                              } catch (e) {
                                setUiError(e instanceof Error ? e.message : String(e));
                              }
                            })()
                          }
                        >
                          {t('保存')}
                        </button>
                      </span>
                    </div>
                    <div {...flashProps('storage.usage', 'set-row')}>
                      <span className="set-k">{t('いま使っている容量')}</span>
                      <span className="set-v">
                        {storage?.usage ? (
                          <>
                            {formatMB(storage.usage.bytes)}{t('（{n} 回の実行）', { n: storage.usage.runs })}
                            {storage.quotaMB > 0 && storage.usage.bytes > storage.quotaMB * 1024 * 1024 ? (
                              <span className="pill failed">{t('上限を超えています')}</span>
                            ) : null}
                            <button
                              className="set-inline-btn"
                              disabled={pruning || running || storage.quotaMB <= 0}
                              title={
                                storage.quotaMB <= 0
                                  ? t('上限が 0（消さない）のため整理できません')
                                  : running
                                    ? t('実行が終わってから整理できます')
                                    : t('上限を超えたぶんを古い実行から消します')
                              }
                              onClick={() =>
                                void (async () => {
                                  setPruning(true);
                                  try {
                                    const r = (await window.echo.pruneRuns()) as StorageView & {
                                      result: { deleted: string[]; bytesBefore: number; bytesAfter: number } | null;
                                    };
                                    setStorage({ quotaMB: r.quotaMB, defaultMB: r.defaultMB, usage: r.usage });
                                    setRuns(await window.echo.listRuns());
                                    setUiError(null);
                                    if (r.result && r.result.deleted.length > 0) {
                                      setLiveLog((l) => [
                                        ...l,
                                        t('古い実行記録 {n} 件を消しました（{before} → {after}）', { n: r.result!.deleted.length, before: formatMB(r.result!.bytesBefore), after: formatMB(r.result!.bytesAfter) }),
                                      ]);
                                    }
                                  } catch (e) {
                                    setUiError(e instanceof Error ? e.message : String(e));
                                  } finally {
                                    setPruning(false);
                                  }
                                })()
                              }
                            >
                              {pruning ? t('整理中…') : t('いま整理する')}
                            </button>
                          </>
                        ) : (
                          <span className="s-hint">{t('テスト先を開くと表示されます')}</span>
                        )}
                      </span>
                    </div>
                  </div>
                </section>
              )}

              {settingsTab === 'plan' && <PlanPanel flash={flashProps} workspace={planWorkspace} />}

              {settingsTab === 'shortcuts' && (
                <section {...flashProps('shortcuts.table', '')}>
                  <ShortcutTable os={OS} />
                </section>
              )}

              {settingsTab === 'general' && (
                <>
                  <section>
                    <h3 className="set-h">{t('実行記録に残す名前')}</h3>
                    <div className="set-rows">
                      <div {...flashProps('you.name', 'set-row')}>
                        <span className="set-k">{t('あなたの名前')}</span>
                        <span className="conn-form">
                          <input
                            className="set-input"
                            type="text"
                            value={nameDraft}
                            placeholder={t('空なら PC の名前が出ます')}
                            spellCheck={false}
                            onChange={(e) => setNameDraft(e.target.value)}
                          />
                          <button
                            disabled={!identity || nameDraft.trim() === (identity.name ?? '')}
                            onClick={() =>
                              void (async () => {
                                try {
                                  const me = (await window.echo.setIdentity({ name: nameDraft })) as IdentityView;
                                  setIdentity(me);
                                  setNameDraft(me.name ?? '');
                                  setUiError(null);
                                } catch (e) {
                                  setUiError(e instanceof Error ? e.message : String(e));
                                }
                              })()
                            }
                          >
                            {t('保存')}
                          </button>
                        </span>
                      </div>
                      <div {...flashProps('you.host', 'set-row')}>
                        <span className="set-k">{t('この PC の名前')}</span>
                        <span className="conn-form">
                          <input
                            className="set-input"
                            type="text"
                            value={hostDraft}
                            placeholder={t('例: 開発用の MacBook')}
                            spellCheck={false}
                            onChange={(e) => setHostDraft(e.target.value)}
                          />
                          <button
                            disabled={!identity || hostDraft.trim() === (identity.hostLabel ?? '')}
                            onClick={() =>
                              void (async () => {
                                try {
                                  const me = (await window.echo.setIdentity({ hostLabel: hostDraft })) as IdentityView;
                                  setIdentity(me);
                                  setHostDraft(me.hostLabel ?? '');
                                  setUiError(null);
                                } catch (e) {
                                  setUiError(e instanceof Error ? e.message : String(e));
                                }
                              })()
                            }
                          >
                            {t('保存')}
                          </button>
                        </span>
                      </div>
                    </div>
                  </section>
                  <section>
                    <h3 className="set-h">{t('外観')}</h3>
                    <div className="set-rows">
                      <div {...flashProps('look.theme', 'set-row')}>
                        <label className="set-k" htmlFor="set-theme">{t('配色')}</label>
                        <select
                          id="set-theme"
                          value={theme}
                          onChange={(e) =>
                            void window.echo.setTheme(asTheme(e.target.value)).then(
                              () => setUiError(null),
                              (err) => setUiError(err instanceof Error ? err.message : String(err)),
                            )
                          }
                        >
                          <option value="system">{t('OS に合わせる')}</option>
                          <option value="light">{t('ライト')}</option>
                          <option value="dark">{t('ダーク')}</option>
                        </select>
                      </div>
                    </div>
                  </section>
                  <section>
                    <h3 className="set-h">{t('言語')}</h3>
                    <div className="set-rows">
                      <div {...flashProps('language.ui', 'set-row')}>
                        <span className="set-k">{t('画面の言語')}</span>
                        <select
                          value={language}
                          onChange={(e) =>
                            void (async () => {
                              try {
                                // 変えると main が画面を読み直す
                                setLanguage(await window.echo.setLanguage(e.target.value as 'system' | 'ja' | 'en'));
                              } catch (err) {
                                setUiError(err instanceof Error ? err.message : String(err));
                              }
                            })()
                          }
                        >
                          <option value="system">{t('OS に合わせる')}</option>
                          <option value="ja">日本語</option>
                          <option value="en">English</option>
                        </select>
                      </div>
                    </div>
                  </section>
                  <section>
                    <h3 className="set-h">{t('通知')}</h3>
                    <div className="set-rows">
                      {NOTIFICATION_SETTING_ITEMS.map((item) => (
                        // 検索の対象は lib/settings-search.ts の notify.* 項目（名前・説明・言いかえ語）
                        <div key={item.key} {...flashProps(`notify.${item.key}`, 'set-row set-row-tall')}>
                          <label className="privacy-toggle set-toggle">
                            <input
                              type="checkbox"
                              checked={notif?.[item.key] ?? true}
                              onChange={(e) => void chooseNotif(item.key, e.target.checked)}
                            />
                            <span className="set-toggle-text">
                              <span className="set-name">{item.name}</span>
                            </span>
                          </label>
                        </div>
                      ))}
                    </div>
                  </section>
                </>
              )}

              {settingsTab === 'account' && (
                <SignInPanel flash={flashProps} project={project ? { path: project.path, name: project.name } : null} />
              )}

              {settingsTab === 'connections' && <>
                {historyAiSetup && <div className="uihint" role="status">
                  <strong>{t('記録した操作をテストにするため、AI を接続しましょう')}</strong>
                  <p>{t('操作の記録は残っています。接続を保存すると会話に戻ります。依頼文を確認して送信し、作られたテストを実行してください。')}</p>
                </div>}
                <AiConnections flash={flashProps} startAdding={historyAiSetup} onSaved={historyAiSetup ? (id) => void resumeHistoryTest(id) : undefined} />
                <ServiceConnections
                  flash={flashProps}
                  list={connections}
                  onChange={setConnections}
                  onRepos={(service) => {
                    setRepoService(service);
                    setAdding('repo');
                    setSettingsOpen(false);
                  }}
                />
              </>}

              {settingsTab === 'prompts' && <PromptsPanel flash={flashProps} />}

              {settingsTab === 'phone' && <MobilePanel flash={flashProps} />}

              {settingsTab === 'cli' && (
                <section {...flashProps('cli.install', '')}>
                  {cliInfo && !cliInfo.supported && <p className="s-hint">{cliInfo.reason}</p>}
                  {cliInfo?.supported && (
                    <div className="set-rows">
                      <div className="set-row">
                        <span className="set-k">{t('状態')}</span>
                        {cliInfo.installed ? (
                          <span className="pill passed">{t('インストール済み')}</span>
                        ) : (
                          <span className="pill">{t('未インストール')}</span>
                        )}
                        <span className="ref-actions">
                          <button
                            className={cliInfo.installed ? 'link' : 'primary'}
                            disabled={cliBusy}
                            onClick={() =>
                              void (async () => {
                                setCliBusy(true);
                                setCliError(null);
                                try {
                                  setCliInfo(
                                    (await (cliInfo.installed
                                      ? window.echo.uninstallCli()
                                      : window.echo.installCli())) as CliInstallStatus,
                                  );
                                } catch (e) {
                                  setCliError(e instanceof Error ? e.message : String(e));
                                } finally {
                                  setCliBusy(false);
                                }
                              })()
                            }
                          >
                            {cliBusy
                              ? t('処理中…')
                              : cliInfo.installed
                                ? t('削除')
                                : t('コマンドラインツールをインストール')}
                          </button>
                        </span>
                      </div>
                      <div className="set-row">
                        <span className="set-k">{t('場所')}</span>
                        <code>{cliInfo.location}</code>
                      </div>
                    </div>
                  )}
                  {cliInfo?.note && <p className="s-hint">{cliInfo.note}</p>}
                  {cliError && <p className="s-hint">✗ {cliError}</p>}
                </section>
              )}

              {settingsTab === 'privacy' && (
                <PrivacySettings
                  telemetry={telemetry}
                  flashProps={flashProps}
                  onTelemetry={(on) => void chooseTelemetry(on)}
                  onCrash={(on) => void chooseCrashReports(on)}
                />
              )}
              </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {paletteOpen && project && (
        <Palette items={paletteItems} os={OS} onClose={() => setPaletteOpen(false)} />
      )}
      {shortcutsOpen && <ShortcutsModal os={OS} onClose={() => setShortcutsOpen(false)} />}

      {choosing && (
        <div className="modal-back" onClick={() => setChoosing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{t('どのテスト先を開きますか')}</h3>
            <ul className="w-recents">
              {choosing.projects.map((p) =>
                p.ok ? (
                  <li key={p.dir}>
                    <button
                      className="w-open"
                      onClick={async () => {
                        try {
                          await window.echo.openProject(p.dir);
                          setChoosing(null);
                          backToTree();
                          await refresh();
                        } catch (e) {
                          setUiError(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    >
                      <span className="w-name">{p.name}</span>
                      <span className="w-url">{p.baseUrl}</span>
                    </button>
                    <span className="w-path">{p.relative}</span>
                  </li>
                ) : (
                  <li key={p.dir} className="w-broken">
                    <span className="w-path">{p.relative}</span>
                    <span className="w-err">{t('開けません: {error}', { error: p.error ?? '' })}</span>
                  </li>
                ),
              )}
            </ul>
            <div className="modal-btns">
              <button onClick={() => setChoosing(null)}>{t('キャンセル')}</button>
            </div>
          </div>
        </div>
      )}

      {accEdit && (
        <div className="modal-back" onClick={() => setAccEdit(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{accEdit.mode === 'add' ? t('アカウントを追加') : t('アカウントを編集')}</h3>
            <label className="modal-label">
              {t('表示名')}
              <input
                autoFocus
                value={accForm.label}
                onChange={(e) => setAccForm((f) => ({ ...f, label: e.target.value }))}
                placeholder={t('例: 管理者（tenant-a / admin）')}
              />
            </label>
            <label className="modal-label">
              {t('id（空なら自動）')}
              <input
                value={accForm.id}
                disabled={accEdit.mode === 'edit'}
                onChange={(e) => setAccForm((f) => ({ ...f, id: e.target.value }))}
                placeholder={accForm.label ? suggestAccountId(accForm.label) : 'admin'}
              />
            </label>
            <label className="modal-label">
              {t('メモ')}
              <input
                value={accForm.note}
                onChange={(e) => setAccForm((f) => ({ ...f, note: e.target.value }))}
                placeholder={t('例: テナント tenant-a の admin ロール。管理画面の検証用')}
              />
            </label>
            {accErr && <div className="uierror">{accErr}</div>}
            <div className="modal-btns">
              {accEdit.mode === 'edit' && (
                <button className="danger btn-left" onClick={() => void removeAccount(accForm.id)}>
                  {t('削除')}
                </button>
              )}
              <button className="primary" disabled={!accForm.label.trim()} onClick={() => void submitAccount()}>
                {t('保存')}
              </button>
              <button onClick={() => setAccEdit(null)}>{t('キャンセル')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </NoticeHost.Provider>
  );
}

/** 右のタブのアイコン（名前は title と aria-label に出す） */
/** 右の欄を別窓で開く（back なら元の窓に戻す）ボタンの絵 */
function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 3 L11 11 M11 3 L3 11" />
    </svg>
  );
}

function SideWindowIcon({ back = false }: { back?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 2.5H2.5v9h9V8" />
      <path d={back ? 'M12 2 7 7M7 3.5V7h3.5' : 'M7 7l5-5M8.5 2H12v3.5'} />
    </svg>
  );
}

function SideTabIcon({ id, size = 18 }: { id: 'notes' | 'files' | 'git' | 'chat' | 'auth' | 'data' | 'net' | 'devtools' | 'report' | 'review'; size?: number }) {
  const paths: Record<typeof id, React.ReactNode> = {
    auth: (
      <>
        <rect x="5" y="10.5" width="14" height="10" rx="1.5" />
        <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v2.5" />
      </>
    ),
    review: (
      <>
        <circle cx="6.5" cy="5.5" r="2" />
        <circle cx="6.5" cy="18.5" r="2" />
        <circle cx="17.5" cy="18.5" r="2" />
        <path d="M6.5 7.5v9M17.5 16.5V10a3 3 0 0 0-3-3H11M13 4.5 10.5 7l2.5 2.5" />
      </>
    ),
    devtools: (
      <>
        <path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5" />
        <path d="M13.5 5l-3 14" />
      </>
    ),
    net: (
      <>
        <path d="M7 4v13M4 14l3 3 3-3" />
        <path d="M17 20V7M14 10l3-3 3 3" />
      </>
    ),
    data: (
      <>
        <ellipse cx="12" cy="6" rx="7" ry="2.5" />
        <path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
      </>
    ),
    report: (
      <>
        <path d="M6 3.5h9l4 4V20.5H6z" />
        <path d="M15 3.5v4h4" />
        <path d="M12 10v5M12 17.5v.5" />
      </>
    ),
    chat: (
      <>
        <path d="M4 5.5h16v10.5H10l-4.5 3.5v-3.5H4z" />
        <path d="M8 10.5h8M8 13.5h5" />
      </>
    ),
    files: (
      <>
        <path d="M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z" />
        <path d="M3.5 10.5h17" />
      </>
    ),
    notes: (
      <>
        <path d="M6 3.5h9l3.5 3.5v13.5H6z" />
        <path d="M14.5 3.5V7h4M9 12h6M9 16h6" />
      </>
    ),
    git: (
      <>
        <circle cx="6.5" cy="5.5" r="2" />
        <circle cx="6.5" cy="18.5" r="2" />
        <circle cx="17.5" cy="8.5" r="2" />
        <path d="M6.5 7.5v9M17.5 10.5c0 4-5.5 3-10 6.5" />
      </>
    ),
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[id]}
    </svg>
  );
}
